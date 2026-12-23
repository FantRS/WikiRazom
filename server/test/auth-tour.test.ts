/**
 * The first-login tour flag: GET /api/auth/me reports tourSeen for people, POST /api/auth/tour marks it once. The flag
 * lives on the server (users.tour_seen_at), so it follows the person to every browser. A failing test here is a finding.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentToken, createSession, hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";

let db: Db;
let app: FastifyInstance;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;
const PASSWORD = "password-123";

async function call(method: string, url: string, opts: { cookie?: string; headers?: Record<string, string>; payload?: unknown } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.cookie) headers.cookie = opts.cookie;
    return app.inject({ method: method as "GET", url, headers, payload: opts.payload as string | undefined });
}

async function makeUser(name: string): Promise<{ id: string; email: string; cookie: string }> {
    const id = newId();
    const email = `${uid("tour")}@tour.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [
        id,
        email,
        name,
        await hashPassword(PASSWORD),
    ]);
    const token = await createSession(db, id);
    return { id, email, cookie: `wrz_session=${token}` };
}

async function tourStamp(userId: string): Promise<string | null> {
    const row = await db.one<{ at: string | null }>("SELECT tour_seen_at::text AS at FROM users WHERE id = $1", [userId]);
    return row?.at ?? null;
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    app = await buildApp({ db });
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

describe("first-login tour flag for people", () => {
    it("повертає стан інструкції без додаткового запиту /me", async () => {
        const user = await makeUser("Перший вхід");
        const payload = { email: user.email, password: PASSWORD };
        const first = await call("POST", "/api/auth/login", { payload });
        expect(first.statusCode).toBe(200);
        expect(first.json()).toMatchObject({ id: user.id, tourSeen: false });

        const saved = await call("POST", "/api/auth/tour", { cookie: user.cookie, payload: { seen: true } });
        expect(saved.statusCode).toBe(204);
        const next = await call("POST", "/api/auth/login", { payload });
        expect(next.statusCode).toBe(200);
        expect(next.json()).toMatchObject({ id: user.id, tourSeen: true });
    });

    it("is false for a new account and /api/auth/me reports it", async () => {
        const user = await makeUser("Нова людина");
        const me = await call("GET", "/api/auth/me", { cookie: user.cookie });
        expect(me.statusCode).toBe(200);
        expect(me.json()).toMatchObject({ id: user.id, tourSeen: false });
        expect(await tourStamp(user.id)).toBeNull();
    });

    it("POST /api/auth/tour answers 204 and /api/auth/me then reports true", async () => {
        const user = await makeUser("Пройшла екскурсію");
        const posted = await call("POST", "/api/auth/tour", { cookie: user.cookie, payload: { seen: true } });
        expect(posted.statusCode).toBe(204);
        const me = await call("GET", "/api/auth/me", { cookie: user.cookie });
        expect(me.json()).toMatchObject({ tourSeen: true });
        expect(await tourStamp(user.id)).not.toBeNull();
    });

    it("is idempotent: a repeated call keeps the first timestamp", async () => {
        const user = await makeUser("Двічі");
        await call("POST", "/api/auth/tour", { cookie: user.cookie, payload: { seen: true } });
        const first = await tourStamp(user.id);
        const again = await call("POST", "/api/auth/tour", { cookie: user.cookie, payload: { seen: true } });
        expect(again.statusCode).toBe(204);
        expect(await tourStamp(user.id)).toBe(first);
    });

    it("marks only the signed-in person, never another account", async () => {
        const alice = await makeUser("Аліса");
        const bob = await makeUser("Богдан");
        await call("POST", "/api/auth/tour", { cookie: alice.cookie, payload: { seen: true } });
        expect(await tourStamp(alice.id)).not.toBeNull();
        expect(await tourStamp(bob.id)).toBeNull();
        const bobMe = await call("GET", "/api/auth/me", { cookie: bob.cookie });
        expect(bobMe.json()).toMatchObject({ tourSeen: false });
    });

    it("answers 401 to both calls without a session", async () => {
        const me = await call("GET", "/api/auth/me");
        expect(me.statusCode).toBe(401);
        const posted = await call("POST", "/api/auth/tour", { payload: { seen: true } });
        expect(posted.statusCode).toBe(401);
    });

    it("refuses a body that is not seen: true, and writes nothing", async () => {
        const user = await makeUser("Неправильне тіло");
        const wrong = await call("POST", "/api/auth/tour", { cookie: user.cookie, payload: { seen: false } });
        expect(wrong.statusCode).toBe(400);
        expect(wrong.json()).toMatchObject({ error: { code: "bad_request" } });
        const empty = await call("POST", "/api/auth/tour", { cookie: user.cookie });
        expect(empty.statusCode).toBe(400);
        expect(await tourStamp(user.id)).toBeNull();
    });

    it("refuses a write sent from another site (CSRF rule of the wiki)", async () => {
        const user = await makeUser("Чужий сайт");
        const res = await call("POST", "/api/auth/tour", {
            cookie: user.cookie,
            headers: { origin: "https://evil.example" },
            payload: { seen: true },
        });
        expect(res.statusCode).toBe(403);
        expect(await tourStamp(user.id)).toBeNull();
    });
});

describe("agents do not take the tour", () => {
    it("/api/auth/me for an agent token has no tourSeen field, and the tour call is refused", async () => {
        const admin = await makeUser("Адмін для агента");
        const agentId = newId();
        await db.query("INSERT INTO agents (id, name, created_by) VALUES ($1, $2, $3)", [agentId, uid("Агент"), admin.id]);
        const { token } = await createAgentToken(db, {
            agentId,
            name: "тур-токен",
            spaceIds: null,
            pageIds: null,
            maxLevel: "read",
            tools: null,
            expiresAt: null,
            createdBy: admin.id,
        });
        const headers = { authorization: `Bearer ${token}` };

        const me = await call("GET", "/api/auth/me", { headers });
        expect(me.statusCode).toBe(200);
        expect(me.json()).toMatchObject({ id: agentId, type: "agent" });
        expect(me.json()).not.toHaveProperty("tourSeen");

        const posted = await call("POST", "/api/auth/tour", { headers, payload: { seen: true } });
        expect(posted.statusCode).toBe(403);
    });
});
