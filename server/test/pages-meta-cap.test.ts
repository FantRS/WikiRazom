/**
 * The structure view's page list (getPagesMeta) replies with at most MAX_PAGE_META pages. A reader who can read every live
 * page of a space gets the same reply from a SQL cap of twice that size, and the database reads fewer rows. A reader with
 * hidden pages keeps the full read: a cap in SQL would drop readable pages that sort after the hidden ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const PAGES = 4100;
const CAP = 2000;
const HIDDEN = 2100;

let raw: Db;
let svc: Services;
let admin: Actor;
let reader: Actor;
let full: SpaceDto;
let partial: SpaceDto;

/** Wraps a Db and records the most rows the structure view's page query returned in one call. */
function counting(inner: Db): { db: Db; pageRows(): number } {
    let max = 0;
    const wrap = (d: Db): Db => ({
        query: async (sql, params) => {
            const rows = await d.query(sql, params);
            if (sql.includes("ORDER BY p.updated_at DESC, p.id")) max = Math.max(max, rows.length);
            return rows;
        },
        one: (sql, params) => d.one(sql, params),
        tx: (fn) => d.tx((t) => fn(wrap(t))),
        close: () => d.close(),
        inTx: d.inTx,
    });
    return { db: wrap(inner), pageRows: () => max };
}

/** A space of PAGES pages, one second apart: the first page is the newest. */
async function longSpace(key: string): Promise<SpaceDto> {
    const sp = await svc.createSpace(admin, { key, name: "Довгий простір" });
    await raw.query(
        "INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')",
        [newId(), sp.id, reader.id],
    );
    await raw.query(
        `INSERT INTO pages (id, space_id, title, content_md, position, created_by_type, created_by_id, updated_by_type, updated_by_id, updated_at)
         SELECT gen_random_uuid()::text, $1, 'Сторінка ' || g, 'текст', g, 'user', $2, 'user', $2, now() - (g * interval '1 second')
         FROM generate_series(1, $3) AS g`,
        [sp.id, admin.id, PAGES],
    );
    return sp;
}

const newestIds = async (spaceId: string, offset = 0): Promise<string[]> =>
    (
        await raw.query<{ id: string }>(
            "SELECT id FROM pages WHERE space_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC, id OFFSET $2 LIMIT $3",
            [spaceId, offset, CAP],
        )
    ).map((r) => r.id);

beforeAll(async () => {
    raw = await openDb({ pgliteDir: "memory" });
    svc = createServices(raw);
    const adminId = newId();
    await raw.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@pages-meta-cap.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@pages-meta-cap.test", isAdmin: true };
    const u = await svc.createUser(admin, { email: "reader@pages-meta-cap.test", name: "Читач", password: "password-123" });
    reader = { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
    full = await longSpace("PMF");
    partial = await longSpace("PMP");
    // The reader cannot see the newest HIDDEN pages of the partial space: their page-level grant says none.
    await raw.query(
        `INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level)
         SELECT gen_random_uuid()::text, 'page', p.id, 'user', $2, 'none'
         FROM (SELECT id FROM pages WHERE space_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC, id LIMIT $3) p`,
        [partial.id, reader.id, HIDDEN],
    );
}, 180_000);

afterAll(async () => {
    await raw?.close();
});

describe("getPagesMeta reply size", () => {
    it("a reader who can read every page gets the newest 2000, and the database reads at most twice that", async () => {
        const probe = counting(raw);
        const got = await createServices(probe.db).getPagesMeta(admin, full.id);
        expect(got.map((p) => p.id)).toEqual(await newestIds(full.id));
        expect(probe.pageRows()).toBeLessThanOrEqual(CAP * 2);

        const asReader = await svc.getPagesMeta(reader, full.id);
        expect(asReader.map((p) => p.id)).toEqual(await newestIds(full.id));
    });

    it("a reader with hidden pages gets the newest 2000 pages they can read, even though those sort after the hidden ones", async () => {
        const got = await svc.getPagesMeta(reader, partial.id);
        // The hidden pages are the newest; the readable ones start after them, so a SQL cap of twice the size would miss them.
        expect(got).toHaveLength(CAP);
        expect(got.map((p) => p.id)).toEqual(await newestIds(partial.id, HIDDEN));
    });
});
