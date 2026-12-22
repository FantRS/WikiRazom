/**
 * Operator tools, run as child processes against a PGlite directory as an operator runs them. `setup.ts --needed` tells
 * deploy.sh whether the database still needs the setup. scripts/reset-password.ts gives an administrator a generated
 * password, or WIKIRAZOM_ADMIN_PASSWORD only with --password-from-env, and ends every session. The password rules stored
 * in the workspace apply; a given password is never echoed, and a missing email, a regular user or a password the rules
 * refuse change nothing.
 */
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth.js";
import { newId, openDb } from "../src/db.js";

const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));
const ADMIN = "Admin@Example.com";
const USER = "user@example.com";
const FIRST = "first-password-2026";
/** Stored in the workspace, above the built-in minimum of 10, so a check that skipped the stored rules would show. */
const MIN_LENGTH = 30;

let dir: string;

beforeAll(async () => {
    dir = join(mkdtempSync(join(tmpdir(), "wrz-reset-")), "pglite");
    const db = await openDb({ pgliteDir: dir });
    try {
        const admin = newId();
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', $3, TRUE)", [admin, ADMIN.toLowerCase(), await hashPassword(FIRST)]);
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Читач', $3, FALSE)", [newId(), USER, await hashPassword(FIRST)]);
        await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('t1', $1, now() + interval '1 day')", [admin]);
        await db.query("INSERT INTO settings (key, value) VALUES ('security.passwordMinLength', $1::jsonb)", [JSON.stringify(MIN_LENGTH)]);
    } finally {
        await db.close();
    }
}, 120_000);

afterAll(() => {
    rmSync(join(dir, ".."), { recursive: true, force: true });
});

function run(script: string, args: string[], pgliteDir = dir, password?: string): SpawnSyncReturns<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, PGLITE_DIR: pgliteDir };
    delete env.DATABASE_URL;
    delete env.WIKIRAZOM_ADMIN_PASSWORD;
    if (password !== undefined) env.WIKIRAZOM_ADMIN_PASSWORD = password;
    return spawnSync(process.execPath, ["--import", "tsx", script, ...args], { cwd: SERVER_DIR, env, encoding: "utf8", timeout: 180_000 });
}

const reset = (args: string[], password?: string) => run("scripts/reset-password.ts", args, dir, password);
const FROM_ENV = "--password-from-env";

async function state(email: string): Promise<{ hash: string; sessions: number }> {
    const db = await openDb({ pgliteDir: dir });
    try {
        const row = await db.one<{ hash: string; sessions: number }>(
            "SELECT u.password_hash AS hash, (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id) AS sessions FROM users u WHERE u.email = $1",
            [email],
        );
        return row!;
    } finally {
        await db.close();
    }
}

describe("setup --needed", () => {
    it("exits 0 for an empty database and 10 once it has users", () => {
        const empty = join(dir, "..", "empty");
        expect(run("src/setup.ts", ["--needed"], empty).status).toBe(0);
        expect(run("src/setup.ts", ["--needed"]).status).toBe(10);
    }, 180_000);
});

describe("reset-password", () => {
    it("refuses without --email, for an unknown email, for a regular user, for a password below the stored minimum and for --password-from-env without the variable, changing nothing", async () => {
        const before = await state(ADMIN.toLowerCase());
        const usage = reset([]);
        expect(usage.status).toBe(1);
        expect(usage.stdout).toContain("--email");
        expect(reset(["--email", "nobody@example.com"]).stderr).toContain("Активного користувача nobody@example.com немає");
        expect(reset(["--email", USER]).stderr).toContain("не адміністратор");
        const short = reset(["--email", ADMIN, FROM_ENV], "long-enough-by-default-1");
        expect(short.status).toBe(1);
        expect(short.stderr).toContain(`Пароль має містити щонайменше ${MIN_LENGTH}`);
        expect(reset(["--email", ADMIN, FROM_ENV]).stderr).toContain("--password-from-env потребує WIKIRAZOM_ADMIN_PASSWORD");
        expect(await state(ADMIN.toLowerCase())).toEqual(before);
        expect(await verifyPassword(FIRST, (await state(USER)).hash)).toBe(true);
    }, 300_000);

    it("with --password-from-env sets the given password without printing it and ends every session of the account", async () => {
        const given = "given-password-that-is-long-2026";
        const result = reset(["--email", ADMIN, FROM_ENV], given);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).not.toContain(given);
        const after = await state(ADMIN.toLowerCase());
        expect(await verifyPassword(given, after.hash)).toBe(true);
        expect(after.sessions).toBe(0);
    }, 180_000);

    it("prints a generated password of the stored minimum length, ignoring a WIKIRAZOM_ADMIN_PASSWORD left from the setup", async () => {
        const stale = "stale-setup-password-from-env-2026";
        const result = reset(["--email", ADMIN], stale);
        expect(result.status, result.stderr).toBe(0);
        const printed = /Новий пароль [^:]+: (\S+)/.exec(result.stdout)?.[1];
        expect(printed).toMatch(new RegExp(`^[\\w-]{${MIN_LENGTH}}$`));
        expect(await verifyPassword(stale, (await state(ADMIN.toLowerCase())).hash)).toBe(false);
        expect(await verifyPassword(printed!, (await state(ADMIN.toLowerCase())).hash)).toBe(true);
    }, 180_000);
});
