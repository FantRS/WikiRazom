/**
 * Indexes of the current schema. The primary key of page_feedback starts with page_id, so a separate index on page_id is
 * dead weight on every write. "My drafts" and "my pages to review" filter by owner and status, and the index that serves
 * them must exist and must match the live-page condition the queries use.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, openDb } from "../src/db.js";

let db: Db;

async function indexNames(table: string): Promise<string[]> {
    const rows = await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = $1", [table]);
    return rows.map((r) => r.indexname);
}

/** The plan of one statement with sequential scans turned off, so the planner shows which index it would use. */
async function planOf(sql: string): Promise<string> {
    await db.query("SET enable_seqscan = off");
    try {
        const rows = await db.query<Record<string, string>>(`EXPLAIN ${sql}`);
        return rows.map((r) => Object.values(r).join(" ")).join("\n");
    } finally {
        await db.query("SET enable_seqscan = on");
    }
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
}, 120_000);

afterAll(async () => {
    await db?.close();
});

describe("indexes of the current schema", () => {
    it("page_feedback has no index on page_id: its primary key already starts with it", async () => {
        expect(await indexNames("page_feedback")).not.toContain("page_feedback_page_idx");
    });

    it("pages has an owner index over live pages, by owner, status and newest update", async () => {
        const rows = await db.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE indexname = 'pages_owner_live_idx'");
        expect(rows).toHaveLength(1);
        expect(rows[0]?.indexdef).toMatch(/\(owner_id, status, updated_at DESC\)/);
        expect(rows[0]?.indexdef).toMatch(/WHERE \(?deleted_at IS NULL\)?$/);
    });

    it("the planner uses the owner index for «My drafts» and «My pages to review»", async () => {
        const drafts = await planOf(
            "SELECT p.id FROM pages p WHERE p.deleted_at IS NULL AND p.status = 'draft' AND p.owner_id = 'someone' ORDER BY p.updated_at DESC, p.id DESC LIMIT 80",
        );
        expect(drafts).toContain("pages_owner_live_idx");
        const stale = await planOf(
            "SELECT p.id FROM pages p WHERE p.deleted_at IS NULL AND p.status = 'published' AND p.owner_id = 'someone' AND p.review_interval_days IS NOT NULL LIMIT 80",
        );
        expect(stale).toContain("pages_owner_live_idx");
    });
});
