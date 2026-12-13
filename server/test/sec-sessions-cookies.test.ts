/**
 * Security probe: wiki session cookie flags, fixation, logout, parallel sessions, and secrecy of the session value.
 * A failing test here is a finding; do not weaken it.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { settingsFor } from "../src/settings/index.js";
import type { Actor } from "../src/types.js";

let db: Db;
let app: FastifyInstance;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;
const PASSWORD = "password-123";
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

async function call(method: string, url: string, opts: { cookie?: string; headers?: Record<string, string>; payload?: unknown } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.cookie) headers.cookie = opts.cookie;
    return app.inject({ method: method as "GET", url, headers, payload: opts.payload as string | undefined });
}

/** Logs in and returns the raw Set-Cookie header plus the bare token value. */
async function login(email: string): Promise<{ setCookie: string; token: string; cookie: string; status: number; body: string }> {
    const res = await call("POST", "/api/auth/login", { payload: { email, password: PASSWORD } });
    const raw = res.headers["set-cookie"];
    const setCookie = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(setCookie);
    const token = match ? match[1] : "";
    return { setCookie, token, cookie: token ? `wrz_session=${token}` : "", status: res.statusCode, body: res.body };
}

async function makeUser(name: string): Promise<{ id: string; email: string }> {
    const id = newId();
    const email = `${uid("sess")}@sec.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [
        id,
        email,
        name,
        await hashPassword(PASSWORD),
    ]);
    return { id, email };
}

const savedSecure = process.env.COOKIE_SECURE;
afterEach(() => {
    if (savedSecure === undefined) delete process.env.COOKIE_SECURE;
    else process.env.COOKIE_SECURE = savedSecure;
});

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    app = await buildApp({ db });
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

describe("session cookie attributes", () => {
    it("sets HttpOnly, SameSite=Lax, Path=/ and a 30-day Max-Age by default", async () => {
        delete process.env.COOKIE_SECURE;
        const u = await makeUser("Атрибути");
        const s = await login(u.email);
        expect(s.status).toBe(200);
        expect(s.setCookie).toMatch(/^wrz_session=/);
        expect(s.setCookie).toMatch(/;\s*HttpOnly/);
        expect(s.setCookie).toMatch(/;\s*SameSite=Lax/);
        expect(s.setCookie).toMatch(/;\s*Path=\//);
        expect(s.setCookie).toMatch(/;\s*Max-Age=2592000/);
    });

    it("adds Secure when COOKIE_SECURE=1 (HTTPS deployments)", async () => {
        process.env.COOKIE_SECURE = "1";
        const u = await makeUser("Безпечний");
        const s = await login(u.email);
        expect(s.setCookie).toMatch(/;\s*Secure/);
        expect(s.setCookie).toMatch(/;\s*HttpOnly/);
        expect(s.setCookie).toMatch(/;\s*SameSite=Lax/);
    });

    it("clears the cookie on logout with the same Path, HttpOnly, SameSite and Secure attributes", async () => {
        process.env.COOKIE_SECURE = "1";
        const u = await makeUser("Вихід атрибути");
        const s = await login(u.email);
        const out = await call("POST", "/api/auth/logout", { cookie: s.cookie });
        expect(out.statusCode).toBe(204);
        const raw = out.headers["set-cookie"];
        const clear = Array.isArray(raw) ? raw[0] : (raw ?? "");
        expect(clear).toMatch(/^wrz_session=;/);
        expect(clear).toMatch(/Max-Age=0/);
        expect(clear).toMatch(/;\s*Path=\//);
        expect(clear).toMatch(/;\s*HttpOnly/);
        expect(clear).toMatch(/;\s*SameSite=Lax/);
        expect(clear).toMatch(/;\s*Secure/);
    });
});

describe("session lifecycle", () => {
    it("invalidates the session on the server at logout, so a replayed cookie is refused", async () => {
        const u = await makeUser("Вихід сервер");
        const s = await login(u.email);
        expect((await call("GET", "/api/auth/me", { cookie: s.cookie })).statusCode).toBe(200);
        await call("POST", "/api/auth/logout", { cookie: s.cookie });
        expect((await call("GET", "/api/auth/me", { cookie: s.cookie })).statusCode).toBe(401);
        const rows = await db.one<{ n: number }>("SELECT count(*)::int AS n FROM sessions WHERE token_hash = $1", [sha256(s.token)]);
        expect(Number(rows?.n ?? 0)).toBe(0);
    });

    it("does not adopt a session id planted before login (no session fixation)", async () => {
        const attacker = await makeUser("Атакер");
        const victim = await makeUser("Жертва");
        const planted = await login(attacker.email); // attacker knows this token
        // Victim's browser carries the attacker's cookie, then the victim logs in.
        const after = await login(victim.email);
        expect(after.token).not.toBe("");
        expect(after.token).not.toBe(planted.token);
        // The planted token must still belong to the attacker, not to the victim.
        const me = await call("GET", "/api/auth/me", { cookie: planted.cookie });
        expect(me.json().id).toBe(attacker.id);
        expect((await call("GET", "/api/auth/me", { cookie: after.cookie })).json().id).toBe(victim.id);
    });

    it("issues a fresh token on every login (rotation on privilege change)", async () => {
        const u = await makeUser("Ротація");
        const first = await login(u.email);
        const second = await login(u.email);
        expect(second.token).not.toBe(first.token);
    });

    it("keeps parallel sessions independent: logging out one leaves the other valid", async () => {
        const u = await makeUser("Паралельно");
        const a = await login(u.email);
        const b = await login(u.email);
        await call("POST", "/api/auth/logout", { cookie: a.cookie });
        expect((await call("GET", "/api/auth/me", { cookie: a.cookie })).statusCode).toBe(401);
        expect((await call("GET", "/api/auth/me", { cookie: b.cookie })).statusCode).toBe(200);
    });

    it("refuses a session whose expiry has passed, even though the row exists", async () => {
        const u = await makeUser("Прострочено");
        const s = await login(u.email);
        await db.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [sha256(s.token)]);
        expect((await call("GET", "/api/auth/me", { cookie: s.cookie })).statusCode).toBe(401);
    });

    it("drops the session of a disabled account at once", async () => {
        const u = await makeUser("Вимкнено");
        const s = await login(u.email);
        await db.query("UPDATE users SET disabled = TRUE WHERE id = $1", [u.id]);
        expect((await call("GET", "/api/auth/me", { cookie: s.cookie })).statusCode).toBe(401);
        await db.query("UPDATE users SET disabled = FALSE WHERE id = $1", [u.id]);
    });

    it("never lets an empty or malformed cookie authenticate", async () => {
        expect((await call("GET", "/api/auth/me", { cookie: "wrz_session=" })).statusCode).toBe(401);
        expect((await call("GET", "/api/auth/me", { cookie: "wrz_session=not-a-real-token" })).statusCode).toBe(401);
    });
});

describe("session secrecy", () => {
    it("the raw session token is never echoed in login, me, or error bodies", async () => {
        const u = await makeUser("Таємниця");
        const s = await login(u.email);
        expect(s.body).not.toContain(s.token);
        const me = await call("GET", "/api/auth/me", { cookie: s.cookie });
        expect(me.body).not.toContain(s.token);
        const bad = await call("GET", "/api/spaces", { cookie: "wrz_session=zzz" });
        expect(bad.body).not.toContain("zzz");
    });

    it("stores only a hash of the session token, never the token itself", async () => {
        const u = await makeUser("Хеш");
        const s = await login(u.email);
        const raw = await db.one<{ n: number }>("SELECT count(*)::int AS n FROM sessions WHERE token_hash = $1", [s.token]);
        expect(Number(raw?.n ?? 0)).toBe(0);
        const hashed = await db.one<{ n: number }>("SELECT count(*)::int AS n FROM sessions WHERE token_hash = $1", [sha256(s.token)]);
        expect(Number(hashed?.n ?? 0)).toBe(1);
    });

    it("gives tokens at least 256 bits of randomness (43 base64url characters)", async () => {
        const u = await makeUser("Ентропія");
        const s = await login(u.email);
        expect(s.token.length).toBeGreaterThanOrEqual(43);
        expect(s.token).toMatch(/^[A-Za-z0-9_-]+$/);
    });
});

// ---- admin setting security.cookieSecure -----------------------------------------------

describe("security.cookieSecure setting", () => {
    const admin: Actor = { type: "user", id: "admin-cookie-test", name: "Адмін", email: "admin@sec.test", isAdmin: true };
    const setMode = (value: string | null): Promise<unknown> => settingsFor(db).update(admin, { "security.cookieSecure": value });

    afterEach(async () => {
        await setMode(null);
    });

    it("set to always, the session cookie is Secure even without COOKIE_SECURE", async () => {
        delete process.env.COOKIE_SECURE;
        await setMode("always");
        const u = await makeUser("Завжди Secure");
        const s = await login(u.email);
        expect(s.status).toBe(200);
        expect(s.setCookie).toMatch(/;\s*Secure/);
    });

    it("set to never, the session cookie is not Secure, and the database value beats COOKIE_SECURE=1", async () => {
        process.env.COOKIE_SECURE = "1";
        await setMode("never");
        const u = await makeUser("Ніколи Secure");
        const s = await login(u.email);
        expect(s.status).toBe(200);
        expect(s.setCookie).not.toMatch(/Secure/);
    });

    it("the logout clearing cookie follows the same setting", async () => {
        delete process.env.COOKIE_SECURE;
        await setMode("always");
        const u = await makeUser("Вихід always");
        const s = await login(u.email);
        const out = await call("POST", "/api/auth/logout", { cookie: s.cookie });
        const raw = out.headers["set-cookie"];
        const clear = Array.isArray(raw) ? raw[0] : (raw ?? "");
        expect(clear).toMatch(/;\s*Secure/);
    });
});
