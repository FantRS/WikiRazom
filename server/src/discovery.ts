/**
 * Discovery: recent changes, recently viewed pages, favourites and neighbours in tree order (docs/design-audit.md,
 * "Discovery API"). Every read is filtered by the permission engine (permissions.ts): a page the actor cannot read
 * never appears in a list, a count or a neighbour, and an unreadable page answers exactly like a missing one.
 * Personal lists (views, favourites, my drafts, my pages to review) belong to humans; agents are refused.
 */
import { agentsEnabled } from "./auth.js";
import type { Db } from "./db.js";
import { ACL_TTL_MS, accessCache, pageChainLevels, spacesAccessBatch } from "./permissions.js";
import { markdownToPlain } from "./search/text.js";
import { type Actor, atLeast, forbidden, notFound } from "./types.js";

export const RECENT_DEFAULT = 20;
export const VIEWED_DEFAULT = 10;
/** Upper bound of every discovery list: a larger limit is cut to this, not refused. */
export const DISCOVERY_MAX = 50;
/** A repeated view inside this window does not write a row (the viewed time stays put). */
export const VIEW_THROTTLE_MINUTES = 10;
/** Excerpts are cut to this many characters (ellipsis included). */
export const EXCERPT_CHARS = 160;
/**
 * Characters of a body that a list reads for its excerpt. The excerpt needs EXCERPT_CHARS plain characters, which the start
 * of a body supplies; a body of 800 KB is not read whole for a list of 5 pages.
 */
export const EXCERPT_SOURCE_CHARS = 8000;
/** Favourites are capped as a safety bound; the sidebar shows far fewer. */
const MAX_FAVORITES = 200;
const MAX_ID_CHARS = 128;

const PAGE_NOT_FOUND = "Сторінку не знайдено";
const HUMANS_ONLY = "Ця функція доступна лише людям";

export interface DiscoveryActorRef {
    id: string;
    name: string;
    type: "user" | "agent";
}

export interface DiscoveryItem {
    pageId: string;
    title: string;
    icon: string; // one emoji, or '' for none
    spaceId: string;
    spaceKey: string;
    spaceName: string;
    spaceIcon: string;
    updatedAt: string;
    updatedBy: DiscoveryActorRef | null;
    version: number;
    excerpt: string;
}

export interface ViewedItem extends DiscoveryItem {
    viewedAt: string;
}

export interface FavoriteItem extends DiscoveryItem {
    starredAt: string;
}

export interface PageNeighbour {
    pageId: string;
    title: string;
}

export interface PageNeighbours {
    previous: PageNeighbour | null;
    next: PageNeighbour | null;
}

type DbDate = Date | string;

/** One row of every item list: the page, its space, and the author of its latest revision (or its last updater). */
interface ItemRow {
    page_id: string;
    title: string;
    page_icon: string;
    space_id: string;
    space_key: string;
    space_name: string;
    space_icon: string;
    updated_at: DbDate;
    version: number | string;
    content_md: string;
    by_type: string | null;
    by_id: string | null;
    by_name: string | null;
}

/** Select list shared by every item query. The author name comes from one LEFT JOIN per kind, so no lookup per row. */
const ITEM_SELECT = `SELECT p.id AS page_id, p.title, p.icon AS page_icon, p.space_id, s.key AS space_key, s.name AS space_name, s.icon AS space_icon,
       p.updated_at, p.version, left(p.content_md, ${EXCERPT_SOURCE_CHARS}) AS content_md,
       COALESCE(rv.actor_type, p.updated_by_type) AS by_type,
       COALESCE(rv.actor_id, p.updated_by_id) AS by_id,
       COALESCE(uu.name, ag.name) AS by_name`;

const ITEM_JOINS = `JOIN spaces s ON s.id = p.space_id
       LEFT JOIN LATERAL (SELECT r.actor_type, r.actor_id FROM revisions r WHERE r.page_id = p.id ORDER BY r.version DESC LIMIT 1) rv ON TRUE
       LEFT JOIN users uu ON COALESCE(rv.actor_type, p.updated_by_type) = 'user' AND uu.id = COALESCE(rv.actor_id, p.updated_by_id)
       LEFT JOIN agents ag ON COALESCE(rv.actor_type, p.updated_by_type) = 'agent' AND ag.id = COALESCE(rv.actor_id, p.updated_by_id)`;

/** Ids are opaque strings from the URL: anything implausible is "not found", never a database error. */
const plausibleId = (id: unknown): id is string =>
    typeof id === "string" && id.length > 0 && id.length <= MAX_ID_CHARS && !id.includes("\u0000");

const iso = (v: DbDate): string => new Date(v).toISOString();

/** A limit from user input: a number or numeric text, floored and kept in 1..DISCOVERY_MAX. Anything else is the fallback. */
export function clampLimit(raw: unknown, fallback: number): number {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    if (!Number.isFinite(n)) return fallback;
    return Math.min(DISCOVERY_MAX, Math.max(1, Math.floor(n)));
}

const normalizeTitle = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The body without its first line when that line is a heading repeating the page title ("# <title>"), so the excerpt
 * starts with the first real paragraph. Only the first non-blank line is looked at.
 */
function withoutTitleHeading(markdown: string, title: string): string {
    const wanted = normalizeTitle(title);
    if (wanted === "") return markdown;
    let start = 0;
    while (start < markdown.length) {
        const newline = markdown.indexOf("\n", start);
        const end = newline === -1 ? markdown.length : newline;
        const line = markdown.slice(start, end);
        if (line.trim() !== "") {
            const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line);
            if (heading === null || normalizeTitle(markdownToPlain(heading[1])) !== wanted) return markdown;
            return end < markdown.length ? markdown.slice(end + 1) : "";
        }
        start = end + 1;
    }
    return markdown;
}

/**
 * Plain-text excerpt of a page: a leading heading that repeats the title is dropped, the rest is stripped of Markdown
 * by the linear-time converter, and the text is cut to EXCERPT_CHARS with an ellipsis.
 */
export function excerptOf(markdown: string, title = ""): string {
    const plain = markdownToPlain(withoutTitleHeading(markdown, title));
    const chars = [...plain];
    if (chars.length <= EXCERPT_CHARS) return plain;
    return `${chars
        .slice(0, EXCERPT_CHARS - 1)
        .join("")
        .trimEnd()}…`;
}

/** An agent is only as valid as its token right now: a token revoked or expired after authentication stops reading. */
export async function stillValid(db: Db, actor: Actor): Promise<boolean> {
    if (actor.type !== "agent" || !actor.token) return true;
    if (!agentsEnabled(db)) return false;
    const row = await db.one(
        `SELECT 1 AS ok FROM agent_tokens t JOIN agents a ON a.id = t.agent_id
         WHERE t.id = $1 AND t.revoked_at IS NULL AND NOT a.disabled AND (t.expires_at IS NULL OR t.expires_at > now())`,
        [actor.token.id],
    );
    return row !== undefined;
}

/**
 * Readable page ids of one space for one actor, kept under the access versions they were built from. An entry is valid
 * while the global version and that space's own version are unchanged and it is younger than ACL_TTL_MS, so a grant,
 * membership, token or page change rebuilds only the entries of the space it touches.
 */
interface ReadableEntry {
    globalTag: number;
    spaceTag: number;
    builtAt: number;
    ids: ReadonlySet<string>;
}

/**
 * Entries of one database handle, bounded by the total number of cached page ids (about 50 MB at the bound). A miss costs
 * one access pass over one space, so the bound only limits memory. The oldest entries are dropped first.
 */
interface ReadableStore {
    entries: Map<string, ReadableEntry>;
    ids: number;
}

const READABLE_CACHE_MAX_IDS = 500_000;
const readableCaches = new WeakMap<Db, ReadableStore>();

function readableStoreOf(db: Db): ReadableStore {
    let store = readableCaches.get(db);
    if (!store) {
        store = { entries: new Map(), ids: 0 };
        readableCaches.set(db, store);
    }
    return store;
}

/** Stores an entry as the newest one, then drops the oldest entries while the total is over the bound. */
function rememberReadable(store: ReadableStore, key: string, entry: ReadableEntry): void {
    const old = store.entries.get(key);
    if (old) {
        store.ids -= old.ids.size;
        store.entries.delete(key);
    }
    store.entries.set(key, entry);
    store.ids += entry.ids.size;
    for (const oldestKey of store.entries.keys()) {
        if (store.ids <= READABLE_CACHE_MAX_IDS) break;
        store.ids -= store.entries.get(oldestKey)?.ids.size ?? 0;
        store.entries.delete(oldestKey);
    }
}

/** Who the actor is for the access rules: a user's admin flag, or an agent's token and its scope. */
function actorKeyOf(actor: Actor): string {
    if (actor.type === "user") return `user:${actor.id}:${actor.isAdmin ? "admin" : "member"}`;
    const t = actor.token;
    return `agent:${actor.id}:${t ? [t.id, t.maxLevel, JSON.stringify(t.spaceIds), JSON.stringify(t.pageIds)].join("|") : "-"}`;
}

/**
 * The readable page ids (level read or more) of each given space, for the actor. Entries still valid under the current
 * versions are served from the cache; the rest come from one access pass through permissions.ts. Inside a transaction
 * nothing is cached, because the transaction may hold uncommitted grants. The returned sets are shared: never mutate them.
 */
export async function readableSetsOf(db: Db, actor: Actor, spaceIds: string[]): Promise<Map<string, ReadonlySet<string>>> {
    const c = await accessCache(db);
    // The versions are read here, before any row is loaded below, so an entry never claims a newer state than its data.
    const builtAt = Date.now();
    const globalTag = c?.version ?? 0;
    const spaceTags = new Map([...new Set(spaceIds)].map((sid) => [sid, c?.spaceVersions.get(sid) ?? 0] as const));
    const store = c ? readableStoreOf(db) : undefined;
    const key = actorKeyOf(actor);
    const out = new Map<string, ReadonlySet<string>>();
    const missing: string[] = [];
    for (const [sid, spaceTag] of spaceTags) {
        const hit = store?.entries.get(`${key}|${sid}`);
        if (hit && hit.globalTag === globalTag && hit.spaceTag === spaceTag && builtAt - hit.builtAt <= ACL_TTL_MS) out.set(sid, hit.ids);
        else missing.push(sid);
    }
    if (missing.length === 0) return out;
    const access = await spacesAccessBatch(db, actor, missing);
    for (const sid of missing) {
        const acc = access.get(sid);
        const ids = new Set<string>();
        if (acc && !acc.archived) for (const [pageId, level] of acc.levels) if (atLeast(level, "read")) ids.add(pageId);
        out.set(sid, ids);
        if (store) rememberReadable(store, `${key}|${sid}`, { globalTag, spaceTag: spaceTags.get(sid) ?? 0, builtAt, ids });
    }
    return out;
}

/** A candidate row of a newest-first query: the page and its space. The access check needs nothing else. */
interface PageCandidate {
    page_id: string;
    space_id: string;
}

/** Candidate rows of the viewed and starred lists also carry the time that orders them. */
interface ViewCandidate extends PageCandidate {
    viewed_at: DbDate;
}

interface StarCandidate extends PageCandidate {
    starred_at: DbDate;
}

/**
 * The first `limit` candidates the actor can read, in the order `fetch` returns them (newest first). Candidates come in
 * batches from the top of the list, and a batch is filtered by the readable sets of the spaces it touches. A batch that
 * does not yet hold enough readable rows is refetched with a batch four times larger, so the work follows the rows the
 * actor can see, not the size of the wiki, and no page id list is sent to the database.
 */
async function visibleNewest<R extends PageCandidate>(db: Db, actor: Actor, limit: number, fetch: (batch: number) => Promise<R[]>): Promise<R[]> {
    let batch = Math.max(limit * 4, 50);
    for (;;) {
        const rows = await fetch(batch);
        if (rows.length === 0) return [];
        const sets = await readableSetsOf(db, actor, [...new Set(rows.map((r) => r.space_id))]);
        const visible: R[] = [];
        for (const row of rows) {
            if (!sets.get(row.space_id)?.has(row.page_id)) continue;
            visible.push(row);
            if (visible.length === limit) return visible;
        }
        if (rows.length < batch) return visible;
        batch *= 4;
    }
}

/** The item rows of the given pages, by page id. A page deleted since the candidate read simply has no row. */
async function itemRowsOf(db: Db, pageIds: string[]): Promise<Map<string, ItemRow>> {
    if (pageIds.length === 0) return new Map();
    const rows = await db.query<ItemRow>(`${ITEM_SELECT} FROM pages p ${ITEM_JOINS} WHERE p.id = ANY($1::text[])`, [pageIds]);
    return new Map(rows.map((row) => [row.page_id, row] as const));
}

/** The space of a page the actor can read, or undefined: a missing, deleted, archived or hidden page all look the same. */
async function readableSpaceOf(db: Db, actor: Actor, pageId: string): Promise<string | undefined> {
    if (!plausibleId(pageId) || !(await stillValid(db, actor))) return undefined;
    const chain = await pageChainLevels(db, actor, pageId);
    if (!chain) return undefined;
    return atLeast(chain.levels.get(pageId) ?? "none", "read") ? chain.spaceId : undefined;
}

/** Only the owner of a draft sees it in the feed; published pages are seen by everyone who can read them. */
const ownerOf = (actor: Actor): string | null => (actor.type === "user" ? actor.id : null);

function itemOf(row: ItemRow): DiscoveryItem {
    return {
        pageId: row.page_id,
        title: row.title,
        icon: row.page_icon,
        spaceId: row.space_id,
        spaceKey: row.space_key,
        spaceName: row.space_name,
        spaceIcon: row.space_icon,
        updatedAt: iso(row.updated_at),
        updatedBy:
            row.by_id === null ? null : { id: row.by_id, name: row.by_name ?? "—", type: row.by_type === "agent" ? "agent" : "user" },
        version: Number(row.version),
        excerpt: excerptOf(row.content_md, row.title),
    };
}

export interface RecentChangesOptions {
    limit?: number;
    spaceId?: string;
}

/**
 * Latest updated pages the actor can read: published pages, and drafts the actor owns. Deleted pages and archived
 * spaces never appear. Newest first.
 */
export async function recentChanges(db: Db, actor: Actor, opts: RecentChangesOptions = {}): Promise<DiscoveryItem[]> {
    const limit = clampLimit(opts.limit, RECENT_DEFAULT);
    if (opts.spaceId !== undefined && !plausibleId(opts.spaceId)) return [];
    if (!(await stillValid(db, actor))) return [];
    const spaceId = opts.spaceId ?? null;
    // Newest first: candidates are read in that order and only the ones the actor can read are kept.
    const picked = await visibleNewest(db, actor, limit, (batch) =>
        db.query<PageCandidate>(
            `SELECT p.id AS page_id, p.space_id FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.deleted_at IS NULL AND s.archived_at IS NULL
               AND (p.status = 'published' OR (p.status = 'draft' AND p.owner_id = $1))
               AND ($2::text IS NULL OR p.space_id = $2::text)
             ORDER BY p.updated_at DESC, p.id DESC LIMIT $3`,
            [ownerOf(actor), spaceId, batch],
        ),
    );
    const items = await itemRowsOf(db, picked.map((c) => c.page_id));
    return picked.flatMap((c) => {
        const row = items.get(c.page_id);
        return row ? [itemOf(row)] : [];
    });
}

/** Pages the human viewed, most recent view first, readable ones only. Humans only. */
export async function recentlyViewed(db: Db, actor: Actor, limit?: number): Promise<ViewedItem[]> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    const n = clampLimit(limit, VIEWED_DEFAULT);
    const picked = await visibleNewest(db, actor, n, (batch) =>
        db.query<ViewCandidate>(
            `SELECT pv.page_id, p.space_id, pv.viewed_at
             FROM page_views pv JOIN pages p ON p.id = pv.page_id JOIN spaces s ON s.id = p.space_id
             WHERE pv.user_id = $1 AND p.deleted_at IS NULL AND s.archived_at IS NULL
             ORDER BY pv.viewed_at DESC, p.id DESC LIMIT $2`,
            [actor.id, batch],
        ),
    );
    const items = await itemRowsOf(db, picked.map((c) => c.page_id));
    return picked.flatMap((c) => {
        const row = items.get(c.page_id);
        return row ? [{ ...itemOf(row), viewedAt: iso(c.viewed_at) }] : [];
    });
}

/**
 * Records that the human opened the page. A page viewed less than VIEW_THROTTLE_MINUTES ago is not written again. The
 * page must be readable (else 404, the same as a missing page). Humans only.
 */
export async function recordView(db: Db, actor: Actor, pageId: string): Promise<void> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    if (!(await readableSpaceOf(db, actor, pageId))) throw notFound(PAGE_NOT_FOUND);
    await db.query(
        `INSERT INTO page_views (user_id, page_id, viewed_at) VALUES ($1, $2, now())
         ON CONFLICT (user_id, page_id) DO UPDATE SET viewed_at = now()
         WHERE page_views.viewed_at < now() - interval '${VIEW_THROTTLE_MINUTES} minutes'`,
        [actor.id, pageId],
    );
}

/** The human's favourites, most recently starred first. Pages that are hidden or deleted drop out silently. Humans only. */
export async function listFavorites(db: Db, actor: Actor): Promise<FavoriteItem[]> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    if (!(await stillValid(db, actor))) return [];
    const picked = await visibleNewest(db, actor, MAX_FAVORITES, (batch) =>
        db.query<StarCandidate>(
            `SELECT f.page_id, p.space_id, f.created_at AS starred_at
             FROM favorites f JOIN pages p ON p.id = f.page_id JOIN spaces s ON s.id = p.space_id
             WHERE f.user_id = $1 AND p.deleted_at IS NULL AND s.archived_at IS NULL
             ORDER BY f.created_at DESC, p.id DESC LIMIT $2`,
            [actor.id, batch],
        ),
    );
    const items = await itemRowsOf(db, picked.map((c) => c.page_id));
    return picked.flatMap((c) => {
        const row = items.get(c.page_id);
        return row ? [{ ...itemOf(row), starredAt: iso(c.starred_at) }] : [];
    });
}

/** Stars a readable page for the human. Starring twice keeps the first time. Humans only; read access required. */
export async function addFavorite(db: Db, actor: Actor, pageId: string): Promise<void> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    if (!(await readableSpaceOf(db, actor, pageId))) throw notFound(PAGE_NOT_FOUND);
    await db.query("INSERT INTO favorites (user_id, page_id) VALUES ($1, $2) ON CONFLICT (user_id, page_id) DO NOTHING", [actor.id, pageId]);
}

/** Removes a favourite. Idempotent, and needs no read access (a lost page can still be unstarred). Humans only. */
export async function removeFavorite(db: Db, actor: Actor, pageId: string): Promise<void> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    if (!plausibleId(pageId)) return;
    await db.query("DELETE FROM favorites WHERE user_id = $1 AND page_id = $2", [actor.id, pageId]);
}

/** Limit of the personal "mine" lists: the default and the cap are both MINE_MAX. */
export const MINE_MAX = 20;
/** A page whose review falls due within this many days is listed in mine/stale as "soon" (the weekly digest's window). */
export const REVIEW_SOON_DAYS = 7;

export function clampMineLimit(raw: unknown): number {
    return Math.min(MINE_MAX, clampLimit(raw, MINE_MAX));
}

/** A page on the review list: its due time ((verified or last change) + interval) and whether that time has passed. */
export interface ReviewDueItem extends DiscoveryItem {
    reviewIntervalDays: number;
    reviewDueAt: string;
    stale: boolean;
}

interface DueCandidate extends PageCandidate {
    review_interval_days: number;
    due_at: DbDate;
}

/**
 * Drafts the human owns, newest first. Only the owner sees a draft (as in recentChanges), so a draft of someone else never
 * appears here even when the actor could read its space. Humans only.
 */
export async function myDrafts(db: Db, actor: Actor, limit?: number): Promise<DiscoveryItem[]> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    const n = clampMineLimit(limit);
    const picked = await visibleNewest(db, actor, n, (batch) =>
        db.query<PageCandidate>(
            `SELECT p.id AS page_id, p.space_id FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'draft' AND p.owner_id = $1
             ORDER BY p.updated_at DESC, p.id DESC LIMIT $2`,
            [actor.id, batch],
        ),
    );
    const items = await itemRowsOf(db, picked.map((c) => c.page_id));
    return picked.flatMap((c) => {
        const row = items.get(c.page_id);
        return row ? [itemOf(row)] : [];
    });
}

/**
 * Published pages the human owns whose review is overdue or due within REVIEW_SOON_DAYS, the most overdue first. A page
 * without a review interval is not on the list, and drafts never are (the digest's rule). Humans only.
 */
export async function myStale(db: Db, actor: Actor, limit?: number): Promise<ReviewDueItem[]> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    const n = clampMineLimit(limit);
    const due = `COALESCE(p.verified_at, p.updated_at) + p.review_interval_days * interval '1 day'`;
    const picked = await visibleNewest(db, actor, n, (batch) =>
        db.query<DueCandidate>(
            `SELECT p.id AS page_id, p.space_id, p.review_interval_days, ${due} AS due_at
             FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'published' AND p.owner_id = $1
               AND p.review_interval_days IS NOT NULL AND ${due} < now() + interval '${REVIEW_SOON_DAYS} days'
             ORDER BY due_at ASC, p.id ASC LIMIT $2`,
            [actor.id, batch],
        ),
    );
    const items = await itemRowsOf(db, picked.map((c) => c.page_id));
    return picked.flatMap((c) => {
        const row = items.get(c.page_id);
        if (!row) return [];
        const dueAt = iso(c.due_at);
        return [{ ...itemOf(row), reviewIntervalDays: Number(c.review_interval_days), reviewDueAt: dueAt, stale: new Date(dueAt).getTime() < Date.now() }];
    });
}

interface TreeRow {
    id: string;
    parent_id: string | null;
    position: number;
    title: string;
}

/**
 * The page before and after it in tree order: depth-first, siblings by position then title (the order of the page tree).
 * Pages the actor cannot read are skipped; a readable child of an unreadable parent keeps its place in the walk.
 * A page the actor cannot read answers 404.
 */
export async function pageNeighbours(db: Db, actor: Actor, pageId: string): Promise<PageNeighbours> {
    const spaceId = await readableSpaceOf(db, actor, pageId);
    if (!spaceId) throw notFound(PAGE_NOT_FOUND);
    const rows = await db.query<TreeRow>("SELECT id, parent_id, position, title FROM pages WHERE space_id = $1 AND deleted_at IS NULL", [spaceId]);
    const visible = (await readableSetsOf(db, actor, [spaceId])).get(spaceId) ?? new Set<string>();

    const sorted = [...rows].sort((x, y) => x.position - y.position || x.title.localeCompare(y.title) || x.id.localeCompare(y.id));
    const live = new Set(rows.map((r) => r.id));
    const children = new Map<string, TreeRow[]>();
    const roots: TreeRow[] = [];
    for (const row of sorted) {
        if (row.parent_id !== null && row.parent_id !== row.id && live.has(row.parent_id)) {
            const list = children.get(row.parent_id) ?? [];
            list.push(row);
            children.set(row.parent_id, list);
        } else {
            roots.push(row);
        }
    }

    // Depth-first pre-order with an explicit stack (no depth limit). `seen` ends the walk on a parent loop.
    const order: string[] = [];
    const seen = new Set<string>();
    const walk = (start: TreeRow): void => {
        const stack: TreeRow[] = [start];
        while (stack.length > 0) {
            const cur = stack.pop() as TreeRow;
            if (seen.has(cur.id)) continue;
            seen.add(cur.id);
            order.push(cur.id);
            const kids = children.get(cur.id) ?? [];
            for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
        }
    };
    for (const root of roots) walk(root);
    // Pages only reachable through a parent loop still get a place, after the rest, in sorted order.
    for (const row of sorted) if (!seen.has(row.id)) walk(row);

    const titles = new Map(rows.map((r) => [r.id, r.title] as const));
    const readable = order.filter((id) => visible.has(id));
    const at = readable.indexOf(pageId);
    const pick = (id: string | undefined): PageNeighbour | null => (id === undefined ? null : { pageId: id, title: titles.get(id) ?? "" });
    if (at === -1) return { previous: null, next: null };
    return { previous: pick(readable[at - 1]), next: pick(readable[at + 1]) };
}
