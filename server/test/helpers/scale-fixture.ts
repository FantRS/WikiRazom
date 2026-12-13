/**
 * Shared fixtures for the 2000-page scale tests. scale-volume.test.ts checks query counts and payload sizes on this data;
 * perf-scale.test.ts times the same calls. Both make the same calls in the same order, so the access cache is in the same
 * state in each file. Fixtures are inserted with SQL in batches; only the measured calls go through services.
 */
import { performance } from "node:perf_hooks";
import type { Services } from "../../src/contract.js";
import { type Db, newId, openDb } from "../../src/db.js";
import { backfillSearchIndex } from "../../src/search/store.js";
import { createServices } from "../../src/services.js";
import type { Actor } from "../../src/types.js";

export const DAY_MS = 86_400_000;

// ---- metering --------------------------------------------------------------------

export interface Meter {
    queries: number;
    rowBytes: number;
    reset(): void;
}

const bytesOf = (v: unknown): number => {
    if (v === undefined) return 0;
    try {
        return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))?.length ?? 0;
    } catch {
        return 0;
    }
};

/**
 * Wraps a Db: counts every round trip (a transaction counts once) and the serialized size of the rows it returns.
 * The wrapper stays on in the timing file too, so the measured time includes the same bookkeeping.
 */
export function meter(inner: Db): { db: Db; m: Meter } {
    const m: Meter = {
        queries: 0,
        rowBytes: 0,
        reset() {
            this.queries = 0;
            this.rowBytes = 0;
        },
    };
    const wrap = (d: Db, inTx = false): Db => ({
        query: async (s, p) => {
            m.queries++;
            const r = await d.query(s, p);
            m.rowBytes += bytesOf(r);
            return r;
        },
        one: async (s, p) => {
            m.queries++;
            const r = await d.one(s, p);
            m.rowBytes += bytesOf(r);
            return r;
        },
        tx: (fn) => {
            m.queries++;
            return d.tx((t) => fn(wrap(t, true)));
        },
        close: () => d.close(),
        inTx,
    });
    return { db: wrap(inner), m };
}

export async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
    const t0 = performance.now();
    const value = await fn();
    return { value, ms: performance.now() - t0 };
}

/** Runs fn with the given meter reset first; returns the value with its time, queries and row bytes. */
export async function measure<T>(m: Meter, fn: () => Promise<T>): Promise<{ value: T; ms: number; queries: number; rowBytes: number }> {
    m.reset();
    const { value, ms } = await timed(fn);
    return { value, ms, queries: m.queries, rowBytes: m.rowBytes };
}

// ---- fixtures (SQL, batched) ------------------------------------------------------

let seq = 0;
export const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

/** Deterministic PRNG (mulberry32) so every run builds the same tree. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export async function insertRows(db: Db, table: string, cols: string[], rows: unknown[][]): Promise<void> {
    const BATCH = 200;
    for (let s = 0; s < rows.length; s += BATCH) {
        const params: unknown[] = [];
        const tuples = rows.slice(s, s + BATCH).map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(", ")})`);
        await db.query(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")}`, params);
    }
}

export interface Seeded {
    spaceId: string;
    ids: string[];
    parents: Map<string, string | null>;
    deepestId: string;
    /** Pages at depth 2: roots of the subtrees granted read to the reader group. */
    grantedRoots: string[];
}

/**
 * A space of `pages` pages in `maxDepth` layers: page i sits at depth i % maxDepth, its parent drawn at random from
 * the layer above. Every fifth page is stale (review due 30 days after an update 90 days old). Bodies are `bodyChars`.
 * The first 40 pages of depth 2 are granted read to `groupId`.
 */
export async function seedSpace(db: Db, o: { key: string; pages: number; maxDepth: number; bodyChars: number; adminId: string; groupId: string; text?: string }): Promise<Seeded> {
    const spaceId = newId();
    await db.query("INSERT INTO spaces (id, key, name, created_by) VALUES ($1, $2, $3, $4)", [spaceId, o.key, `Простір ${o.key}`, o.adminId]);
    const rand = rng(o.pages * 31 + o.maxDepth + o.bodyChars);
    const word = o.text ?? "навантаження";
    const unit = `Опис сторінки для ${word}. `;
    const body = unit.repeat(Math.ceil(o.bodyChars / unit.length)).slice(0, o.bodyChars);
    const ids: string[] = [];
    const parents = new Map<string, string | null>();
    const layers: string[][] = Array.from({ length: o.maxDepth }, () => []);
    const rows: unknown[][] = [];
    const now = Date.now();
    for (let i = 0; i < o.pages; i++) {
        const depth = i % o.maxDepth;
        const above = depth > 0 ? layers[depth - 1] : [];
        const parent = depth === 0 ? null : above[Math.floor(rand() * above.length)];
        const id = newId();
        layers[depth].push(id);
        ids.push(id);
        parents.set(id, parent);
        const stale = i % 5 === 0;
        rows.push([
            id,
            spaceId,
            parent,
            `Сторінка ${i} ${word}`,
            `# Сторінка ${i}\n\n${body}`,
            1 + (i % 10),
            0,
            "published",
            "[]",
            stale ? 30 : null,
            "user",
            o.adminId,
            "user",
            o.adminId,
            new Date(now - 90 * DAY_MS),
            new Date(stale ? now - 90 * DAY_MS : now),
        ]);
    }
    await insertRows(
        db,
        "pages",
        ["id", "space_id", "parent_id", "title", "content_md", "version", "position", "status", "tags", "review_interval_days",
            "created_by_type", "created_by_id", "updated_by_type", "updated_by_id", "created_at", "updated_at"],
        rows,
    );
    const grantedRoots = layers[2].slice(0, 40);
    await insertRows(
        db,
        "grants",
        ["id", "resource_type", "resource_id", "principal_type", "principal_id", "level"],
        grantedRoots.map((pid) => [newId(), "page", pid, "group", o.groupId, "read"]),
    );
    return { spaceId, ids, parents, deepestId: layers[o.maxDepth - 1][0], grantedRoots };
}

/** True when `a` is an ancestor of `b` (or equal) in the seeded tree. */
export function isAncestorInTree(parents: Map<string, string | null>, a: string, b: string): boolean {
    let cur: string | null | undefined = b;
    for (let guard = 0; cur && guard < 10_000; guard++) {
        if (cur === a) return true;
        cur = parents.get(cur);
    }
    return false;
}

// ---- shared world -----------------------------------------------------------------

export interface ScaleWorld {
    base: Db;
    adminId: string;
    admin: Actor;
    reader: Actor;
    big: Seeded;
    small: Seeded;
    readerSvc: Services;
    adminSvc: Services;
    rMeter: Meter;
    aMeter: Meter;
}

/** Opens the in-memory database and seeds the BIG, SML and HID spaces, as both scale files need them. */
export async function openScaleWorld(): Promise<ScaleWorld> {
    const base = await openDb({ pgliteDir: "memory" });
    const adminId = newId();
    const readerId = newId();
    const groupId = newId();
    await base.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [adminId, "admin-perf@test.local", "Адмін"]);
    await base.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', FALSE)", [readerId, "reader-perf@test.local", "Читач"]);
    await base.query("INSERT INTO groups (id, name) VALUES ($1, $2)", [groupId, "Читачі-перф"]);
    await base.query("INSERT INTO group_members (group_id, member_type, member_id) VALUES ($1, 'user', $2)", [groupId, readerId]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "admin-perf@test.local", isAdmin: true };
    const reader: Actor = { type: "user", id: readerId, name: "Читач", email: "reader-perf@test.local", isAdmin: false };

    const big = await seedSpace(base, { key: "BIG", pages: 2000, maxDepth: 50, bodyChars: 1000, adminId, groupId });
    const small = await seedSpace(base, { key: "SML", pages: 50, maxDepth: 50, bodyChars: 1000, adminId, groupId });
    // Matches the search term in 2000 pages of a space the reader has no grant on.
    await seedSpace(base, { key: "HID", pages: 2000, maxDepth: 50, bodyChars: 600, adminId, groupId: newId(), text: "прихованийтермін" });

    // Fixtures are raw rows, which have no search stems yet: the backfill indexes them, as an upgraded wiki would.
    await backfillSearchIndex(base);
    const r = meter(base);
    const a = meter(base);
    return {
        base,
        adminId,
        admin,
        reader,
        big,
        small,
        readerSvc: createServices(r.db),
        adminSvc: createServices(a.db),
        rMeter: r.m,
        aMeter: a.m,
    };
}

// ---- rows for individual tests ----------------------------------------------------

/** `count` comments on one page, each by a different author. */
export async function addComments(db: Db, pageId: string, count: number): Promise<void> {
    const rows: unknown[][] = [];
    for (let i = 0; i < count; i++) rows.push([newId(), pageId, `Коментар ${i}`, "user", newId()]);
    await insertRows(db, "comments", ["id", "page_id", "body", "author_type", "author_id"], rows);
}

/** `groups` groups with `membersEach` members each. */
export async function addGroups(db: Db, groups: number, membersEach: number): Promise<void> {
    const groupRows: unknown[][] = [];
    const memberRows: unknown[][] = [];
    for (let g = 0; g < groups; g++) {
        const gid = newId();
        groupRows.push([gid, uid("Група")]);
        for (let k = 0; k < membersEach; k++) memberRows.push([gid, "user", newId()]);
    }
    await insertRows(db, "groups", ["id", "name"], groupRows);
    await insertRows(db, "group_members", ["group_id", "member_type", "member_id"], memberRows);
}

/** A space with 2000 pages and 300 principals granted on it, plus a depth-1 page to move and a legal target at depth 2. */
export async function seedCrowdedMoveSpace(base: Db, adminId: string): Promise<{ movable: string; target: string }> {
    // pinAudienceForMove evaluates each granted principal: one query each, and two full access passes per principal.
    const seeded = await seedSpace(base, { key: uid("MVS"), pages: 2000, maxDepth: 50, bodyChars: 200, adminId, groupId: newId() });
    const grants: unknown[][] = [];
    for (let i = 0; i < 300; i++) grants.push([newId(), "space", seeded.spaceId, "user", newId(), "read"]);
    await insertRows(base, "grants", ["id", "resource_type", "resource_id", "principal_type", "principal_id", "level"], grants);
    const movable = seeded.ids[1]; // depth 1
    // A depth-2 page that is not below the moved page, so the move is legal.
    const target = seeded.ids.find((id, i) => i % 50 === 2 && !isAncestorInTree(seeded.parents, movable, id))!;
    return { movable, target };
}
