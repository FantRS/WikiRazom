/**
 * Related pages for the footer of an article ("Схожі сторінки"): pages that share a tag with this page, or words of its
 * title and tags, found in the search index (search_tsv: the same stems the search uses). The page itself is never
 * listed. Candidates come only from the spaces where the reader can read something, so the best 60 are 60 the reader may
 * see (a big closed space cannot crowd the open pages out). They are cached for a minute per page version and set of
 * spaces, which most readers share. Who may see each candidate page is still decided per request, so the cache holds
 * nothing a reader could not see.
 */
import { createHash } from "node:crypto";
import type { Db } from "./db.js";
import { readableSetsOf, stillValid } from "./discovery.js";
import { searchDocument } from "./search/text.js";
import { type Actor, notFound } from "./types.js";

export const RELATED_DEFAULT = 5;
export const RELATED_MAX = 10;
/** Candidates kept per page version, before the reader's rules pick from them. */
const CANDIDATES = 60;
const CACHE_MS = 60_000;
const CACHE_ENTRIES = 500;
const MAX_QUERY_STEMS = 32;
const MAX_ID_CHARS = 128;
const PAGE_NOT_FOUND = "Сторінку не знайдено";

export interface RelatedPage {
    id: string;
    title: string;
    spaceId: string;
    spaceKey: string;
    spaceName: string;
    updatedAt: string;
}

interface SourceRow {
    id: string;
    space_id: string;
    title: string;
    tags: unknown;
    version: number | string;
}

interface CandidateRow {
    id: string;
    space_id: string;
    title: string;
    tags: unknown;
    status: string;
    owner_id: string | null;
    updated_at: Date | string;
    space_key: string;
    space_name: string;
    text_rank: number | string;
    tag_match: boolean;
}

/** A candidate as cached: nothing in it depends on who asks. */
interface Candidate {
    id: string;
    title: string;
    spaceId: string;
    spaceKey: string;
    spaceName: string;
    tags: string[];
    published: boolean;
    ownerId: string | null;
    updatedAt: string;
    textRank: number;
}

interface CacheEntry {
    builtAt: number;
    candidates: Candidate[];
}

/** Candidate lists of one database handle. Bounded: the oldest entry goes first. */
const caches = new WeakMap<Db, Map<string, CacheEntry>>();

const plausibleId = (id: string): boolean => id.length > 0 && id.length <= MAX_ID_CHARS && !id.includes("\u0000");

/** Tags as stored (a JSON array); anything else reads as no tags. */
function tagsOf(v: unknown): string[] {
    const arr = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(arr) ? arr.map(String).filter((t) => t !== "") : [];
}

/**
 * The search query of a page: the stems of its title and tags, as the index stores them, joined with "or". Quoted, so
 * websearch_to_tsquery reads each stem as one word and never fails on punctuation.
 */
function queryOf(title: string, tags: string[]): string {
    const stems = searchDocument(title, tags.join("\n")).stems.split(" ").filter(Boolean).slice(0, MAX_QUERY_STEMS);
    return stems.map((stem) => `"${stem.replace(/"/g, " ")}"`).join(" or ");
}

// Pages that share a tag come first, then the best text matches. The limit applies after that order.
const CANDIDATE_SQL = `
    SELECT p.id, p.space_id, p.title, p.tags, p.status, p.owner_id, p.updated_at, s.key AS space_key, s.name AS space_name,
           COALESCE(ts_rank(p.search_tsv, websearch_to_tsquery('simple', $2)), 0) AS text_rank,
           p.tags ?| $3::text[] AS tag_match
    FROM pages p JOIN spaces s ON s.id = p.space_id
    WHERE p.id <> $1 AND p.deleted_at IS NULL AND s.archived_at IS NULL
      AND p.space_id = ANY($5::text[])
      AND (p.search_tsv @@ websearch_to_tsquery('simple', $2) OR p.tags ?| $3::text[])
    ORDER BY tag_match DESC, text_rank DESC, p.updated_at DESC, p.id DESC
    LIMIT $4`;

/** A short stable name for a set of space ids, for the cache key. */
const spaceSetKey = (spaceIds: readonly string[]): string => createHash("sha1").update(spaceIds.join(",")).digest("base64url").slice(0, 16);

async function candidatesOf(db: Db, source: SourceRow, sourceTags: string[], spaceIds: string[]): Promise<Candidate[]> {
    const key = `${source.id}:${Number(source.version)}:${spaceSetKey(spaceIds)}`;
    let store = caches.get(db);
    if (!store) {
        store = new Map();
        caches.set(db, store);
    }
    const now = Date.now();
    const hit = store.get(key);
    if (hit && now - hit.builtAt < CACHE_MS) return hit.candidates;

    const query = queryOf(source.title, sourceTags);
    const candidates: Candidate[] =
        query === "" && sourceTags.length === 0
            ? []
            : (await db.query<CandidateRow>(CANDIDATE_SQL, [source.id, query, sourceTags, CANDIDATES, spaceIds])).map((row) => ({
                  id: row.id,
                  title: row.title,
                  spaceId: row.space_id,
                  spaceKey: row.space_key,
                  spaceName: row.space_name,
                  tags: tagsOf(row.tags),
                  published: row.status === "published",
                  ownerId: row.owner_id,
                  updatedAt: new Date(row.updated_at).toISOString(),
                  textRank: Number(row.text_rank),
              }));

    // Deleted first: a Map keeps the place of an existing key, and a refreshed entry must count as the newest.
    store.delete(key);
    store.set(key, { builtAt: now, candidates });
    if (store.size > CACHE_ENTRIES) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
    }
    return candidates;
}

/**
 * Up to `limit` pages related to the given one, best first: shared tags, then text similarity, then the newest. Only
 * pages the actor can read are returned, drafts only to their owner, and never archived or deleted ones. A page the
 * actor cannot read answers 404.
 */
export async function relatedPages(db: Db, actor: Actor, pageId: string, limit = RELATED_DEFAULT): Promise<RelatedPage[]> {
    if (!plausibleId(pageId) || !(await stillValid(db, actor))) throw notFound(PAGE_NOT_FOUND);
    const source = await db.one<SourceRow>(
        `SELECT p.id, p.space_id, p.title, p.tags, p.version FROM pages p JOIN spaces s ON s.id = p.space_id
         WHERE p.id = $1 AND p.deleted_at IS NULL AND s.archived_at IS NULL`,
        [pageId],
    );
    if (!source) throw notFound(PAGE_NOT_FOUND);
    const sourceTags = tagsOf(source.tags);

    // What the reader can read, per space (cached per access version). Spaces with nothing readable supply no candidates.
    const spaceIds = (await db.query<{ id: string }>("SELECT id FROM spaces WHERE archived_at IS NULL ORDER BY id")).map((row) => row.id);
    const sets = await readableSetsOf(db, actor, spaceIds);
    if (!sets.get(source.space_id)?.has(source.id)) throw notFound(PAGE_NOT_FOUND);
    const candidates = await candidatesOf(
        db,
        source,
        sourceTags,
        spaceIds.filter((id) => (sets.get(id)?.size ?? 0) > 0),
    );

    const wanted = new Set(sourceTags);
    const ranked = candidates
        .filter((c) => (c.published || c.ownerId === actor.id) && sets.get(c.spaceId)?.has(c.id))
        .map((c) => ({ c, score: 2 * c.tags.filter((t) => wanted.has(t)).length + c.textRank }))
        .sort((a, b) => b.score - a.score || b.c.updatedAt.localeCompare(a.c.updatedAt) || b.c.id.localeCompare(a.c.id));

    return ranked.slice(0, Math.max(1, Math.min(limit, RELATED_MAX))).map(({ c }) => ({
        id: c.id,
        title: c.title,
        spaceId: c.spaceId,
        spaceKey: c.spaceKey,
        spaceName: c.spaceName,
        updatedAt: c.updatedAt,
    }));
}
