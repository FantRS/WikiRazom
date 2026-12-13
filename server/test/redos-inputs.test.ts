/**
 * Results for the pathological inputs that perf-redos.test.ts times: a page full of "[" is still found by its title,
 * a 100 KB file name is sanitized to at most 200 characters, and normalized Markdown does not expand past its input size.
 * The inputs match perf-redos.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sanitizeFileName } from "../src/attachments.js";
import { type Db, newId, openDb } from "../src/db.js";
import { normalizeMarkdown } from "../src/markdown.js";
import { backfillSearchIndex } from "../src/search/store.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const N = 100_000;
const MD_TIMEOUT = 300_000;

let db: Db;
let svc: ReturnType<typeof createServices>;
let admin: Actor;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'admin-redos@test.local', 'Адмін', 'x', TRUE)", [id]);
    admin = { type: "user", id, name: "Адмін", email: "admin-redos@test.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

describe("1. regexes on exported code paths (results)", () => {
    it("stripMarkdown link pattern (services.ts:337) via search: a page of 100 KB \"[\" is found by its title", async () => {
        const spaceId = newId();
        await db.query("INSERT INTO spaces (id, key, name, created_by) VALUES ($1, $2, 'Пошук', $3)", [spaceId, `RX${Date.now().toString(36)}`, admin.id]);
        const adv = newId();
        const ctl = newId();
        await db.query("INSERT INTO pages (id, space_id, title, content_md) VALUES ($1, $2, 'zzqadversarial', $3), ($4, $2, 'zzqcontrol', $5)", [
            adv,
            spaceId,
            "[".repeat(N) + " zzqadversarial",
            ctl,
            "a".repeat(N) + " zzqcontrol",
        ]);
        await backfillSearchIndex(db); // raw rows have no stems yet
        const hits = await svc.search(admin, "zzqadversarial", { limit: 5 });
        expect(hits.length).toBe(1);
    }, 120_000);

    it("sanitizeFileName (attachments.ts:112): a 100 KB name comes back at most 200 characters", () => {
        expect(sanitizeFileName("x".repeat(N), "txt").length).toBeLessThanOrEqual(200);
    });
});

describe("3. normalizeMarkdown on pathological Markdown (results)", () => {
    it("normalizeMarkdown output stays within the input size (no runaway expansion)", async () => {
        const out = await normalizeMarkdown("- ".repeat(20_000));
        expect(out.length).toBeLessThan(20 * 20_000);
    }, MD_TIMEOUT);
});
