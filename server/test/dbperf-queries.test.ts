/**
 * Database work per request: query counts must not grow with the amount of data, list payloads stay small, and list
 * pagination returns each row once. Every Db call goes through a counting wrapper. Each endpoint is called once before
 * it is measured, so the access cache is warm: the count measures the steady state, not the first request after a change.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { getFeedback } from "../src/page-feedback.js";
import { relatedPages } from "../src/page-related.js";
import { myDrafts, myStale } from "../src/discovery.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

interface Counter {
    db: Db;
    count(): number;
    reset(): void;
}

/** Wraps a Db and counts round trips (a transaction counts once). */
function counting(inner: Db): Counter {
    let n = 0;
    const wrap = (d: Db): Db => ({
        query: (s, p) => {
            n++;
            return d.query(s, p);
        },
        one: (s, p) => {
            n++;
            return d.one(s, p);
        },
        tx: (fn) => {
            n++;
            return d.tx((t) => fn(wrap(t)));
        },
        close: () => d.close(),
    });
    return { db: wrap(inner), count: () => n, reset: () => (n = 0) };
}

/** Queries issued by one call, after a warm-up call of the same function. */
async function queriesOf<T>(c: Counter, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
    await fn();
    c.reset();
    const value = await fn();
    return { value, queries: c.count() };
}

let raw: Db;
let c: Counter;
let svc: Services;
let admin: Actor;
let reader: Actor;
let app: FastifyInstance;
let webDir: string;
let readerToken: string;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    raw = await openDb({ pgliteDir: "memory" });
    c = counting(raw);
    svc = createServices(c.db);
    const adminId = newId();
    await raw.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@dbperf-q.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@dbperf-q.test", isAdmin: true };
    const u = await svc.createUser(admin, { email: "reader@dbperf-q.test", name: "Читач", password: "password-123" });
    reader = { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
    readerToken = await createSession(raw, u.id);
    webDir = mkdtempSync(join(tmpdir(), "wrz-dbperf-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>WikiRazom</title>");
    app = await buildApp({ db: raw, webDist: webDir });
}, 120_000);

afterAll(async () => {
    await app?.close();
    await raw?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

/** A space with a root page, `pages` children, comments and revisions on the root, and `proposals` open proposals. */
async function fixture(pages: number, proposals: number, opts: { spaceId?: string; rootId?: string } = {}) {
    let spaceId = opts.spaceId;
    if (!spaceId) {
        const sp = await svc.createSpace(admin, { key: uid("DP"), name: "Перф" });
        spaceId = sp.id;
        await raw.query(
            "INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')",
            [newId(), spaceId, reader.id],
        );
    }
    const rootId = opts.rootId ?? newId();
    if (!opts.rootId) {
        await raw.query(
            "INSERT INTO pages (id, space_id, title, content_md, created_by_type, created_by_id, updated_by_type, updated_by_id) VALUES ($1, $2, 'Корінь', 'текст', 'user', $3, 'user', $3)",
            [rootId, spaceId, admin.id],
        );
        await raw.query("INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id) VALUES ($1, $2, 1, 'Корінь', 'текст', 'user', $3)", [newId(), rootId, admin.id]);
    }
    const ids: string[] = [];
    for (let i = 0; i < pages; i++) {
        const id = newId();
        ids.push(id);
        await raw.query(
            "INSERT INTO pages (id, space_id, parent_id, title, content_md, position, created_by_type, created_by_id, updated_by_type, updated_by_id) VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, 'user', $7)",
            [id, spaceId, i % 3 === 0 ? rootId : ids[Math.floor(i / 2)] ?? rootId, `Сторінка ${i}`, "рядок\n".repeat(200), i, admin.id],
        );
    }
    for (let i = 0; i < proposals; i++) {
        // The line counts are written with the row, as createProposal does; rows without them are filled by the list (proposal-diffstat.test.ts).
        await raw.query(
            `INSERT INTO proposals (id, kind, space_id, page_id, base_version, title, content_md, rationale, author_type, author_id, added_lines, removed_lines)
             VALUES ($1, 'edit', $2, $3, 1, $4, $5, 'обґрунтування', 'user', $6, 400, 0)`,
            [newId(), spaceId, rootId, `Пропозиція ${i}`, "зміна\n".repeat(400), reader.id],
        );
    }
    return { spaceId, rootId, pageIds: ids };
}

async function addComments(pageId: string, n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
        await raw.query("INSERT INTO comments (id, page_id, body, author_type, author_id) VALUES ($1, $2, $3, 'user', $4)", [
            newId(),
            pageId,
            `Коментар ${i}`,
            admin.id,
        ]);
    }
}

describe("query counts stay constant as the data grows", () => {
    it("tree, page, stale, comments, revisions, proposals and spaces issue the same queries at 5 and 400 pages", { timeout: 240_000 }, async () => {
        const f = await fixture(5, 1);
        // A few comments first: the author-name lookup runs only when there are rows to name, so both sizes need some.
        await addComments(f.rootId, 3);
        const small = {
            tree: await queriesOf(c, () => svc.getTree(reader, f.spaceId)),
            page: await queriesOf(c, () => svc.getPage(reader, f.rootId)),
            stale: await queriesOf(c, () => svc.listStale(reader, { spaceId: f.spaceId })),
            comments: await queriesOf(c, () => svc.listComments(reader, f.rootId)),
            revisions: await queriesOf(c, () => svc.listRevisions(reader, f.rootId)),
            proposals: await queriesOf(c, () => svc.listProposals(reader, {})),
            spaces: await queriesOf(c, () => svc.listSpaces(reader)),
        };

        // Grow the same space: 400 pages, 120 comments, 300 proposals, a deeper tree below the root.
        await fixture(395, 300, { spaceId: f.spaceId, rootId: f.rootId });
        await addComments(f.rootId, 120);

        const big = {
            tree: await queriesOf(c, () => svc.getTree(reader, f.spaceId)),
            page: await queriesOf(c, () => svc.getPage(reader, f.rootId)),
            stale: await queriesOf(c, () => svc.listStale(reader, { spaceId: f.spaceId })),
            comments: await queriesOf(c, () => svc.listComments(reader, f.rootId)),
            revisions: await queriesOf(c, () => svc.listRevisions(reader, f.rootId)),
            proposals: await queriesOf(c, () => svc.listProposals(reader, {})),
            spaces: await queriesOf(c, () => svc.listSpaces(reader)),
        };

        for (const key of Object.keys(small) as (keyof typeof small)[]) {
            expect(big[key].queries, `${key}: ${small[key].queries} queries at 5 pages, ${big[key].queries} at 400`).toBe(small[key].queries);
        }
        expect(big.tree.value.length).toBeGreaterThanOrEqual(400);
        expect(big.proposals.value.length).toBe(50);
        expect(big.comments.value.length).toBe(100);
    });
});

it("порожнє дерево видиме лише за наявності простору й доступу", async () => {
    const sp = await svc.createSpace(admin, { key: uid("EMPTY"), name: "Порожній" });
    expect(await svc.getTree(admin, sp.id)).toEqual([]);
    await expect(svc.getTree(reader, sp.id)).rejects.toThrow("Простір не знайдено");
    await expect(svc.getTree(admin, newId())).rejects.toThrow("Простір не знайдено");
});

describe("list payloads", () => {
    it("the proposals list is under 50 KB for 300 proposals with 6 KB bodies, and carries no bodies or diffs", { timeout: 120_000 }, async () => {
        await fixture(0, 300);
        const rows = await svc.listProposals(admin, {});
        const bytes = JSON.stringify(rows).length;
        expect(bytes, `proposals list is ${bytes} bytes`).toBeLessThan(50_000);
        for (const r of rows) {
            expect(r).not.toHaveProperty("contentMd");
            expect(r).not.toHaveProperty("diff");
        }
    });

    it("GET /api/proposals is paged: 50 by default, the cursor walks every row once, and /count gives the total", { timeout: 120_000 }, async () => {
        const total = await svc.countProposals(admin, { status: "open" });
        expect(total).toBeGreaterThanOrEqual(300);

        const seen = new Set<string>();
        let cursor: string | null = null;
        let pages = 0;
        do {
            const q: string = cursor === null ? "/api/proposals?limit=100" : `/api/proposals?limit=100&cursor=${encodeURIComponent(cursor)}`;
            const res = await app.inject({ method: "GET", url: q, cookies: { wrz_session: await createSession(raw, admin.id) } });
            expect(res.statusCode).toBe(200);
            const items = JSON.parse(res.body) as { id: string; contentMd?: string }[];
            for (const it of items) {
                expect(it.contentMd).toBeUndefined();
                expect(seen.has(it.id), `proposal ${it.id} came back twice`).toBe(false);
                seen.add(it.id);
            }
            cursor = (res.headers["x-next-cursor"] as string | undefined) ?? null;
            pages++;
            expect(pages).toBeLessThan(100);
        } while (cursor !== null);
        expect(seen.size).toBe(total);

        const first = await app.inject({ method: "GET", url: "/api/proposals", cookies: { wrz_session: readerToken } });
        expect(JSON.parse(first.body).length).toBeLessThanOrEqual(50);

        const count = await app.inject({ method: "GET", url: "/api/proposals/count?status=open", cookies: { wrz_session: readerToken } });
        expect(JSON.parse(count.body)).toEqual({ count: await svc.countProposals(reader, { status: "open" }) });
    });

    it("comments are paged: 100 by default, the cursor reaches the rest once each", { timeout: 120_000 }, async () => {
        const f = await fixture(1, 0);
        await addComments(f.rootId, 230);
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const q: string = cursor === null ? `/api/pages/${f.rootId}/comments` : `/api/pages/${f.rootId}/comments?cursor=${encodeURIComponent(cursor)}`;
            const res = await app.inject({ method: "GET", url: q, cookies: { wrz_session: readerToken } });
            expect(res.statusCode).toBe(200);
            const items = JSON.parse(res.body) as { id: string }[];
            if (cursor === null) expect(items.length).toBe(100);
            seen.push(...items.map((i) => i.id));
            cursor = (res.headers["x-next-cursor"] as string | undefined) ?? null;
        } while (cursor !== null);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen.length).toBeGreaterThanOrEqual(230);
        const count = await app.inject({ method: "GET", url: `/api/pages/${f.rootId}/comments/count`, cookies: { wrz_session: readerToken } });
        expect(JSON.parse(count.body).count).toBe(seen.length);
    });

    it("a malformed cursor or an oversized limit is a 400, not a database error", async () => {
        for (const url of ["/api/proposals?cursor=%%%", "/api/proposals?limit=201", "/api/stale?cursor=bogus", "/api/pages/x/comments?limit=0"]) {
            const res = await app.inject({ method: "GET", url, cookies: { wrz_session: readerToken } });
            expect(res.statusCode, url).toBe(400);
        }
    });
});

describe("bulk grants of one principal", () => {
    it("GET /api/admin/grants: admin gets every grant with its space and title in one query; others are refused", async () => {
        const f = await fixture(2, 0);
        const agentId = newId();
        await raw.query("INSERT INTO agents (id, name, created_by) VALUES ($1, $2, $3)", [agentId, "Агент-грант", admin.id]);
        await raw.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'agent', $3, 'read')", [newId(), f.spaceId, agentId]);
        await raw.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'page', $2, 'agent', $3, 'none')", [newId(), f.rootId, agentId]);
        const ok = await app.inject({ method: "GET", url: `/api/admin/grants?principalType=agent&principalId=${agentId}`, cookies: { wrz_session: await createSession(raw, admin.id) } });
        expect(ok.statusCode).toBe(200);
        const list = JSON.parse(ok.body) as { resourceType: string; spaceId: string; resourceTitle: string | null; principalName: string }[];
        expect(list).toHaveLength(2);
        expect(list.every((g) => g.spaceId === f.spaceId)).toBe(true);
        expect(list.find((g) => g.resourceType === "page")?.resourceTitle).toBe("Корінь");
        expect(list[0]?.principalName).toBe("Агент-грант");
        const denied = await app.inject({ method: "GET", url: `/api/admin/grants?principalType=agent&principalId=${agentId}`, cookies: { wrz_session: readerToken } });
        expect(denied.statusCode).toBe(403);
    });
});

describe("proposals written without line counts", () => {
    /** Open proposals with NULL counts on one page: rows written before the counts existed. The list fills them lazily. */
    async function insertUnfilled(f: { spaceId: string; rootId: string }, n: number): Promise<string[]> {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) {
            const id = newId();
            ids.push(id);
            await raw.query(
                `INSERT INTO proposals (id, kind, space_id, page_id, base_version, title, content_md, rationale, author_type, author_id)
                 VALUES ($1, 'edit', $2, $3, 1, $4, $5, 'обґрунтування', 'user', $6)`,
                [id, f.spaceId, f.rootId, `Без рядків ${i}`, "зміна\n".repeat(20), admin.id],
            );
        }
        return ids;
    }

    async function countsMissing(ids: string[]): Promise<number> {
        const rows = await raw.query<{ n: number }>("SELECT count(*)::int AS n FROM proposals WHERE id = ANY($1::text[]) AND added_lines IS NULL", [ids]);
        return rows[0]?.n ?? 0;
    }

    it("a list fills at most 5 of them per request, so 12 rows take three requests", async () => {
        const f = await fixture(1, 0);
        const ids = await insertUnfilled(f, 12);
        expect(await countsMissing(ids)).toBe(12);
        await svc.listProposals(admin, {});
        expect(await countsMissing(ids)).toBe(7);
        await svc.listProposals(admin, {});
        expect(await countsMissing(ids)).toBe(2);
        await svc.listProposals(admin, {});
        expect(await countsMissing(ids)).toBe(0);
    });

    it("once the counts are stored, a list issues no fill queries: a fill is one read and one write", async () => {
        const f = await fixture(1, 0);
        await insertUnfilled(f, 3);
        // A warm-up list: it fills the three rows and warms the access cache, so the counts below measure the fill alone.
        await svc.listProposals(admin, {});
        const ids = await insertUnfilled(f, 3);
        c.reset();
        await svc.listProposals(admin, {});
        const filling = c.count();
        c.reset();
        await svc.listProposals(admin, {});
        const filled = c.count();
        c.reset();
        await svc.listProposals(admin, {});
        const again = c.count();
        expect(await countsMissing(ids)).toBe(0);
        expect(filling).toBe(filled + 2);
        expect(again).toBe(filled);
    });
});

describe("query counts of the newer endpoints stay constant as the space grows", () => {
    /** Drafts and review-due pages the admin owns in a space, so the mine lists have rows at both sizes. */
    async function ownedRows(spaceId: string, rootId: string, drafts: number, due: number): Promise<void> {
        for (let i = 0; i < drafts + due; i++) {
            const isDraft = i < drafts;
            await raw.query(
                `INSERT INTO pages (id, space_id, parent_id, title, content_md, position, status, owner_id, review_interval_days, created_by_type, created_by_id, updated_by_type, updated_by_id)
                 VALUES ($1, $2, $3, $4, 'текст власника', $5, $6, $7, $8, 'user', $7, 'user', $7)`,
                [newId(), spaceId, rootId, `${isDraft ? "Чернетка" : "На перевірку"} ${i}`, 2000 + i, isDraft ? "draft" : "published", admin.id, isDraft ? null : 1],
            );
        }
    }

    it("start-here, pages-meta, my drafts, my stale pages, related pages and feedback issue the same queries at 5 and 400 pages", { timeout: 240_000 }, async () => {
        const f = await fixture(5, 0);
        await svc.updateSpace(admin, f.spaceId, { pinnedPageIds: f.pageIds.slice(0, 3) });
        await ownedRows(f.spaceId, f.rootId, 3, 3);
        const measure = async () => ({
            startHere: await queriesOf(c, () => svc.getStartHere(reader, f.spaceId)),
            pagesMeta: await queriesOf(c, () => svc.getPagesMeta(reader, f.spaceId)),
            myDrafts: await queriesOf(c, () => myDrafts(c.db, admin, 20)),
            myStale: await queriesOf(c, () => myStale(c.db, admin, 20)),
            related: await queriesOf(c, () => relatedPages(c.db, reader, f.rootId)),
            feedback: await queriesOf(c, () => getFeedback(c.db, reader, f.rootId)),
        });
        const small = await measure();

        // Grow the same space to about 400 pages, and add more drafts and review-due pages to it.
        await fixture(395, 0, { spaceId: f.spaceId, rootId: f.rootId });
        await ownedRows(f.spaceId, f.rootId, 20, 20);
        const big = await measure();

        for (const key of Object.keys(small) as (keyof typeof small)[]) {
            // A call that touches no table would match at every size; each one must really read the database.
            expect(small[key].queries, `${key} reads the database`).toBeGreaterThan(0);
            expect(big[key].queries, `${key}: ${small[key].queries} queries at 5 pages, ${big[key].queries} at 400`).toBe(small[key].queries);
        }
        expect(big.startHere.value).toHaveLength(3);
        expect(big.pagesMeta.value.length).toBeGreaterThanOrEqual(400);
        expect(big.myDrafts.value.length).toBe(20);
        expect(big.myStale.value.length).toBeGreaterThan(0);
    });
});

it("список проходить приховану першу порцію і не пропускає доступні пропозиції", async () => {
    const { spaceId, rootId } = await fixture(0, 3);
    const hidden = await fixture(0, 24, { spaceId });
    await raw.query("UPDATE proposals SET created_at = now() - interval '1 day' WHERE page_id = $1", [rootId]);
    await raw.query(
        "INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'page', $2, 'user', $3, 'none')",
        [newId(), hidden.rootId, reader.id],
    );
    const first = await svc.listProposals(reader, { spaceId, status: "open", limit: 2 });
    expect(first.map(row => row.pageId)).toEqual([rootId, rootId]);
    expect(first[0].id).not.toBe(first[1].id);
    expect(await svc.countProposals(reader, { spaceId })).toBe(3);
    expect(await svc.countProposals(admin, { spaceId })).toBe(27);
});
