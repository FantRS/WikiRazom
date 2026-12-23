/**
 * Seed idempotency (run as a real child process, because seed.ts starts itself on import) and time handling:
 * ISO week keys across year boundaries, the digest scheduler's once-per-week rule, and review deadlines measured in
 * absolute time (not calendar days), checked around a DST change.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { buildDigest, Digest, DigestScheduler, isoWeekKey } from "../src/digest.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));
const ADMIN_EMAIL = "admin@wikirazom.local";

let root: string;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wrz-seed-"));
});

afterAll(() => {
    rmSync(root, { recursive: true, force: true });
});

/** Runs src/seed.ts in a child process against the PGlite directory `dir`. Returns its console output. */
function runSeed(dir: string): string {
    const env: NodeJS.ProcessEnv = { ...process.env, PGLITE_DIR: dir };
    delete env.DATABASE_URL;
    return execFileSync(process.execPath, ["--import", "tsx", "src/seed.ts"], { cwd: SERVER_DIR, env, encoding: "utf8", timeout: 180_000 });
}

async function tableCounts(dir: string): Promise<{ users: number; spaces: number; pages: number; agents: number }> {
    const db = await openDb({ pgliteDir: dir });
    try {
        const one = async (sql: string) => Number((await db.query<{ n: number }>(sql))[0].n);
        return {
            users: await one("SELECT COUNT(*)::int AS n FROM users"),
            spaces: await one("SELECT COUNT(*)::int AS n FROM spaces"),
            pages: await one("SELECT COUNT(*)::int AS n FROM pages"),
            agents: await one("SELECT COUNT(*)::int AS n FROM agents"),
        };
    } finally {
        await db.close();
    }
}

describe("seed", () => {
    it("running the seed a second time changes nothing and says so", async () => {
        const dir = join(root, "twice");
        const first = runSeed(dir);
        expect(first).toContain("Засів створено");
        const afterFirst = await tableCounts(dir);
        expect(afterFirst.spaces).toBe(4);

        const second = runSeed(dir);
        expect(second).toContain("засів пропущено");
        expect(await tableCounts(dir)).toEqual(afterFirst);
    }, 240_000);

    it("a seed that was interrupted after the admin row was written is completed by the next run", async () => {
        const dir = join(root, "interrupted");
        const db: Db = await openDb({ pgliteDir: dir });
        // What an interrupted first run leaves behind: the admin account, and nothing else.
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адміністратор', $3, TRUE)", [
            newId(),
            ADMIN_EMAIL,
            await hashPassword("admin12345"),
        ]);
        await db.close();

        runSeed(dir);
        const counts = await tableCounts(dir);
        expect(counts.spaces).toBe(4);
        expect(counts.agents).toBe(3);
    }, 240_000);
});

describe("ISO week keys", () => {
    it("year boundaries follow ISO 8601 (weeks run Monday to Sunday, week 1 holds the first Thursday)", () => {
        expect(isoWeekKey(new Date(2025, 11, 29, 12))).toBe("2026-W01"); // Monday, 2025-12-29
        expect(isoWeekKey(new Date(2026, 11, 28, 12))).toBe("2026-W53"); // Monday, 2026-12-28
        expect(isoWeekKey(new Date(2026, 11, 31, 23, 59))).toBe("2026-W53");
        expect(isoWeekKey(new Date(2027, 0, 3, 23, 59))).toBe("2026-W53"); // Sunday, still the last week of 2026
        expect(isoWeekKey(new Date(2027, 0, 4, 0, 0))).toBe("2027-W01"); // Monday, first week of 2027
    });
});

describe("digest scheduler across the year boundary", () => {
    it("sends once per ISO week on the configured day, including the first Monday of 2027", async () => {
        const db = await openDb({ pgliteDir: "memory" });
        let deliveries = 0;
        const hook = createServer((req, res) => {
            req.resume();
            deliveries++;
            res.writeHead(204).end();
        });
        try {
            // Невдалі канали мають окремий розклад повторів. Тут перевіряємо успішну доставку.
            hook.listen(0, "127.0.0.1");
            await once(hook, "listening");
            const address = hook.address();
            if (!address || typeof address === "string") throw new Error("Немає порту тестового webhook");
            const digest = new Digest(db, { webhookUrl: `http://127.0.0.1:${address.port}/hook`, allowPrivateWebhook: true });
            const scheduler = new DigestScheduler(db, digest, { day: 1, hour: 9 }, () => undefined);
            const sent = [
                await scheduler.tick(new Date(2026, 11, 28, 9, 0)), // Monday, W53
                await scheduler.tick(new Date(2026, 11, 28, 15, 0)), // same week, later the same day
                await scheduler.tick(new Date(2027, 0, 3, 10, 0)), // Sunday: not the configured day
                await scheduler.tick(new Date(2027, 0, 4, 8, 59)), // Monday before the hour
                await scheduler.tick(new Date(2027, 0, 4, 9, 0)), // Monday, W01: a new week, so it is sent
                await scheduler.tick(new Date(2027, 0, 4, 12, 0)), // same week again
            ];
            expect(sent).toEqual([true, false, false, false, true, false]);
            expect(deliveries).toBe(2);
        } finally {
            if (hook.listening) await new Promise<void>(resolve => hook.close(() => resolve()));
            await db.close();
        }
    }, 60_000);
});

describe("review deadlines are absolute instants", () => {
    const svcFor = (db: Db) => createServices(db);

    it("a page becomes overdue at exactly interval x 24 h after its last verification, across a DST change", async () => {
        const db = await openDb({ pgliteDir: "memory" });
        try {
            const svc = svcFor(db);
            const adminId = newId();
            await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', $3, TRUE)", [
                adminId,
                `${uid("dst")}@time.local`,
                await hashPassword("admin-pass-123"),
            ]);
            const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "x@time.local", isAdmin: true };
            const sp = await svc.createSpace(admin, { key: uid("DST"), name: "Часовий пояс" });
            const page = await svc.createPage(admin, { spaceId: sp.id, title: "Огляд", contentMd: "текст", reviewIntervalDays: 2 });
            // Last verified 2026-03-27 12:00 UTC; the EU clocks change on 2026-03-29, inside the interval.
            await db.query("UPDATE pages SET verified_at = '2026-03-27T12:00:00Z', updated_at = '2026-03-27T12:00:00Z' WHERE id = $1", [page.id]);
            const due = Date.parse("2026-03-29T12:00:00Z");

            const justBefore = await buildDigest(db, new Date(due - 60_000));
            const justAfter = await buildDigest(db, new Date(due + 60_000));
            expect(justBefore.counts.stale).toBe(0);
            expect(justBefore.counts.dueSoon).toBe(1);
            expect(justAfter.counts.stale).toBe(1);
            expect(justAfter.counts.dueSoon).toBe(0);
        } finally {
            await db.close();
        }
    }, 60_000);

    it("a change made in the last seven days counts, one made just before the window does not", async () => {
        const db = await openDb({ pgliteDir: "memory" });
        try {
            const svc = svcFor(db);
            const adminId = newId();
            await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', $3, TRUE)", [
                adminId,
                `${uid("win")}@time.local`,
                await hashPassword("admin-pass-123"),
            ]);
            const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "x@time.local", isAdmin: true };
            const sp = await svc.createSpace(admin, { key: uid("WIN"), name: "Вікно" });
            const page = await svc.createPage(admin, { spaceId: sp.id, title: "Вікно", contentMd: "а" });
            const now = Date.parse("2027-01-04T09:00:00Z");
            const inside = new Date(now - 7 * 86_400_000 + 1_000).toISOString();
            const outside = new Date(now - 7 * 86_400_000 - 1_000).toISOString();
            await db.query("UPDATE revisions SET created_at = $2 WHERE page_id = $1", [page.id, inside]);
            await db.query(
                "INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id, created_at) VALUES ($1, $2, 2, 'Вікно', 'б', 'user', $3, $4)",
                [newId(), page.id, adminId, outside],
            );
            const digest = await buildDigest(db, new Date(now));
            expect(digest.counts.versions).toBe(1);
            expect(digest.week).toBe("2027-W01");
        } finally {
            await db.close();
        }
    }, 60_000);
});
