/**
 * pages_fts (a GIN index over the whole title and body) was never read by a query, yet every page write maintained it.
 * schema.sql no longer creates it, and its DROP INDEX runs on every start, so a database created while it existed loses
 * it on the next start. The search indexes on the stored stem vectors stay.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Db, openDb } from "../src/db.js";

const pageIndexNames = async (db: Db): Promise<string[]> =>
    (
        await db.query<{ indexname: string }>(
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'pages' ORDER BY indexname",
        )
    ).map((r) => r.indexname);

let tmpRoot: string | undefined;

afterAll(() => {
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
});

describe("pages_fts", () => {
    it("is not created on a fresh database, and the search indexes are still there", async () => {
        const db = await openDb({ pgliteDir: "memory" });
        try {
            const names = await pageIndexNames(db);
            expect(names).not.toContain("pages_fts");
            expect(names).toEqual(expect.arrayContaining(["pages_search_gin", "pages_title_stems_gin", "pages_title_trgm"]));
        } finally {
            await db.close();
        }
    }, 120_000);

    it("is dropped on the next start of a database that was created with it, and later starts keep it dropped", async () => {
        tmpRoot = mkdtempSync(join(tmpdir(), "wrz-fts-"));
        const dir = join(tmpRoot, "pglite");

        const first = await openDb({ pgliteDir: dir });
        // The statement schema.sql used to run on every start.
        await first.query("CREATE INDEX pages_fts ON pages USING gin (to_tsvector('simple', title || ' ' || content_md))");
        expect(await pageIndexNames(first)).toContain("pages_fts");
        await first.close();

        const second = await openDb({ pgliteDir: dir });
        try {
            expect(await pageIndexNames(second)).not.toContain("pages_fts");
        } finally {
            await second.close();
        }

        const third = await openDb({ pgliteDir: dir });
        try {
            expect(await pageIndexNames(third)).not.toContain("pages_fts");
            expect(await pageIndexNames(third)).toContain("pages_search_gin");
        } finally {
            await third.close();
        }
    }, 120_000);
});
