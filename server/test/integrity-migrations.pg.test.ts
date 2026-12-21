/**
 * Migrations on a real PostgreSQL server: repeated and parallel starts, the first schema upgraded in place, time columns
 * and session expiry under a non-UTC server time zone. Uses the embedded-postgres binaries; skip with SKIP_PG=1.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, hashPassword, userFromSession } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { initdbArgs } from "../scripts/pg-initdb.js";

const skip = process.env.SKIP_PG === "1";

/** Архіви коду й нові клони працюють без історії старого репозиторію. */
function schemaAt(rev: string): string {
    return readFileSync(new URL(`./fixtures/schemas/${rev.replace("^", "-parent")}.sql`, import.meta.url), "utf8");
}

describe.skipIf(skip)("PostgreSQL migrations and time handling", () => {
    let pgCtl: (() => void) | undefined;
    let dir: string;
    let port = 0;
    let url = "";
    let pgAdmin: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>; end: () => Promise<void> };
    let seq = 0;
    const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

    const dbUrl = (name: string) => `postgres://wrz:wrz@127.0.0.1:${port}/${name}`;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), "wrz-mig-pg-"));
        port = 61000 + Math.floor(Math.random() * 3000);
        const bin = join(dirname(createRequire(import.meta.url).resolve(`@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`)), "..", "native", "bin");
        const exe = (name: string) => join(bin, process.platform === "win32" ? `${name}.exe` : name);
        const pwFile = join(dir, "pw.txt");
        writeFileSync(pwFile, "wrz");
        execFileSync(exe("initdb"), initdbArgs(join(dir, "data"), "wrz", pwFile), { stdio: "ignore" });
        pgCtl = () => execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"], { stdio: "ignore" });
        execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${port}`, "-l", join(dir, "log.txt"), "-w", "start"], { stdio: "ignore" });
        const { default: pgLib } = await import("pg");
        const c = new pgLib.Client({ connectionString: dbUrl("postgres") });
        await c.connect();
        await c.query("CREATE DATABASE wrz_mig");
        await c.end();
        url = dbUrl("wrz_mig");
        pgAdmin = new pgLib.Pool({ connectionString: dbUrl("postgres"), max: 2 }) as unknown as typeof pgAdmin;
    }, 180_000);

    afterAll(async () => {
        await pgAdmin?.end();
        pgCtl?.();
        rmSync(dir, { recursive: true, force: true });
    }, 60_000);

    it("starting twice in a row on the same database changes nothing", async () => {
        const first = await openDb({ url });
        const svc = createServices(first);
        const adminId = newId();
        await first.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', $3, TRUE)", [
            adminId,
            `${uid("two")}@pgm.local`,
            await hashPassword("admin-pass-123"),
        ]);
        const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "a@pgm.local", isAdmin: true };
        const sp = await svc.createSpace(admin, { key: uid("TWO"), name: "Двічі" });
        await svc.createPage(admin, { spaceId: sp.id, title: "Сторінка", contentMd: "т" });
        await first.close();

        const second = await openDb({ url });
        const everyone = await second.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM groups WHERE is_everyone");
        expect(everyone[0].n).toBe(1);
        const outbox = await second.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM webhook_outbox");
        const audit = await second.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_log");
        expect(outbox[0].n).toBe(audit[0].n);
        await second.close();
    }, 120_000);

    it("three processes starting at the same moment on a fresh database all succeed", async () => {
        const name = uid("race_db").replace(/[^a-z0-9_]/gi, "_").toLowerCase();
        await pgAdmin.query(`CREATE DATABASE ${name}`);
        const starts = await Promise.allSettled([openDb({ url: dbUrl(name) }), openDb({ url: dbUrl(name) }), openDb({ url: dbUrl(name) })]);
        const opened = starts.filter((s): s is PromiseFulfilledResult<Db> => s.status === "fulfilled");
        for (const s of opened) await s.value.close();
        const failures = starts.filter((s) => s.status === "rejected").map((s) => String((s as PromiseRejectedResult).reason));
        expect(failures).toEqual([]);
    }, 180_000);

    it("every timestamp column is timestamp with time zone", async () => {
        const db = await openDb({ url });
        const rows = await db.query<{ table_name: string; column_name: string }>(
            `SELECT table_name, column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'`,
        );
        await db.close();
        expect(rows).toEqual([]);
    });

    it("a session created under a non-UTC server time zone expires exactly 30 days later and still authenticates", async () => {
        await pgAdmin.query("ALTER DATABASE wrz_mig SET timezone TO 'America/Los_Angeles'");
        const db = await openDb({ url });
        try {
            const u = newId();
            await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'Зона', 'x')", [u, `${uid("tz")}@pgm.local`]);
            const token = await createSession(db, u);
            const row = await db.one<{ span_s: number }>(
                "SELECT EXTRACT(EPOCH FROM (s.expires_at - s.created_at))::float8 AS span_s FROM sessions s WHERE s.user_id = $1",
                [u],
            );
            expect(Math.round(Number(row?.span_s) / 86_400)).toBe(30);
            expect(await userFromSession(db, token)).not.toBeNull();
        } finally {
            await db.close();
            await pgAdmin.query("ALTER DATABASE wrz_mig RESET timezone");
        }
    }, 120_000);

    it("the first schema (a3e441f) upgrades in place on PostgreSQL: rows intact, new tables present", async () => {
        const name = "wrz_old_a3e441f";
        await pgAdmin.query(`CREATE DATABASE ${name}`);
        const { default: pgLib } = await import("pg");
        const c = new pgLib.Client({ connectionString: dbUrl(name) });
        await c.connect();
        const statements = schemaAt("a3e441f").split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);
        for (const stmt of statements) await c.query(stmt);
        const adminId = newId();
        const spaceId = newId();
        const pageId = newId();
        await c.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'old@pgm.local', 'Старий', $2, TRUE)", [adminId, await hashPassword("admin-pass-123")]);
        await c.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'OLDPG', 'Старий')", [spaceId]);
        await c.query("INSERT INTO pages (id, space_id, title, content_md) VALUES ($1, $2, 'Збережена', 'текст')", [pageId, spaceId]);
        await c.end();

        const db = await openDb({ url: dbUrl(name) });
        try {
            const tables = await db.query<{ table_name: string }>(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('attachments', 'webhooks', 'webhook_outbox', 'settings', 'studio_projects')",
            );
            expect(tables.map((t) => t.table_name).sort()).toEqual(["attachments", "settings", "studio_projects", "webhook_outbox", "webhooks"]);
            const page = await db.one<{ title: string }>("SELECT title FROM pages WHERE id = $1", [pageId]);
            expect(page?.title).toBe("Збережена");
        } finally {
            await db.close();
        }
    }, 120_000);
});
