/**
 * Seed admin password, run as child processes because seed.ts starts itself on import. The Docker image runs with
 * NODE_ENV=production and must not create an admin with the public demo password. A database that already has users
 * must not get it either. A password the operator supplies is never echoed to the console.
 */
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";

const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));
const ADMIN_EMAIL = "admin@wikirazom.local";
const OPERATOR_PASSWORD = "Operator-Seed-Pass-2026";

let root: string;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wrz-seed-admin-"));
});

afterAll(() => {
    rmSync(root, { recursive: true, force: true });
});

/** Runs src/seed.ts against the PGlite directory `dir` in a clean environment, plus the variables in `extra`. */
function runSeed(dir: string, extra: Record<string, string> = {}): SpawnSyncReturns<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, PGLITE_DIR: dir };
    delete env.DATABASE_URL;
    delete env.NODE_ENV;
    delete env.SEED_ADMIN_PASSWORD;
    return spawnSync(process.execPath, ["--import", "tsx", "src/seed.ts"], {
        cwd: SERVER_DIR,
        env: { ...env, ...extra },
        encoding: "utf8",
        timeout: 180_000,
    });
}

async function withDb<T>(dir: string, fn: (db: Db) => Promise<T>): Promise<T> {
    const db = await openDb({ pgliteDir: dir });
    try {
        return await fn(db);
    } finally {
        await db.close();
    }
}

async function countRows(dir: string, table: "users" | "spaces"): Promise<number> {
    return withDb(dir, async (db) => Number((await db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`))?.n ?? 0));
}

async function adminHash(dir: string): Promise<string | undefined> {
    return withDb(dir, async (db) => (await db.one<{ password_hash: string }>("SELECT password_hash FROM users WHERE email = $1", [ADMIN_EMAIL]))?.password_hash);
}

describe("seed admin password", () => {
    it("production without SEED_ADMIN_PASSWORD refuses to create the admin and writes nothing", async () => {
        const dir = join(root, "prod-no-password");
        const run = runSeed(dir, { NODE_ENV: "production" });
        expect(run.status, run.stderr).not.toBe(0);
        expect(run.stderr).toContain("SEED_ADMIN_PASSWORD");
        expect(await countRows(dir, "users")).toBe(0);
        expect(await countRows(dir, "spaces")).toBe(0);
    }, 240_000);

    it("production with SEED_ADMIN_PASSWORD sets that password, prints no password, and a later run leaves the admin alone", async () => {
        const dir = join(root, "prod-with-password");
        const first = runSeed(dir, { NODE_ENV: "production", SEED_ADMIN_PASSWORD: OPERATOR_PASSWORD });
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).toContain("Засів створено");
        expect(first.stdout).not.toContain(OPERATOR_PASSWORD);
        expect(first.stdout).not.toContain("admin12345");

        const hash = await adminHash(dir);
        expect(await verifyPassword(OPERATOR_PASSWORD, hash ?? "")).toBe(true);
        expect(await verifyPassword("admin12345", hash ?? "")).toBe(false);

        // A later run without the variable completes nothing and resets nothing.
        const second = runSeed(dir, { NODE_ENV: "production" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).toContain("засів пропущено");
        expect(await adminHash(dir)).toBe(hash);
    }, 240_000);

    it("outside production, a fresh database gets the demo admin with the documented default password", async () => {
        const dir = join(root, "demo-default");
        const run = runSeed(dir);
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toContain("admin12345");
        expect(await verifyPassword("admin12345", (await adminHash(dir)) ?? "")).toBe(true);
    }, 240_000);

    it("outside production, a database that already has users but no seeded admin is not given the default password", async () => {
        const dir = join(root, "users-no-admin");
        await withDb(dir, async (db) => {
            await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Читач', $3, FALSE)", [
                newId(),
                "reader@wikirazom.local",
                await hashPassword("reader-pass-123"),
            ]);
        });

        const refused = runSeed(dir);
        expect(refused.status, refused.stdout).not.toBe(0);
        expect(refused.stderr).toContain("SEED_ADMIN_PASSWORD");
        expect(await adminHash(dir)).toBeUndefined();
        expect(await countRows(dir, "users")).toBe(1);
        expect(await countRows(dir, "spaces")).toBe(0);

        // The operator can still create the admin on such a database, with a password of their own choosing.
        const explicit = runSeed(dir, { SEED_ADMIN_PASSWORD: OPERATOR_PASSWORD });
        expect(explicit.status, explicit.stderr).toBe(0);
        expect(await verifyPassword(OPERATOR_PASSWORD, (await adminHash(dir)) ?? "")).toBe(true);
    }, 240_000);
});
