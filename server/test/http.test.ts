import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";

type Level = "read" | "comment" | "propose" | "edit";
interface Auth {
    cookie?: string;
    token?: string;
}

let db: Db;
let app: FastifyInstance;
let webDir: string;
let adminCookie: string;
let seq = 0;

/** Unique suffix so keys, names and emails never collide inside the shared in-memory database. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

const ADMIN_EMAIL = "admin@http.test";
const ADMIN_PASSWORD = "admin-pass-123";

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [newId(), ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    webDir = mkdtempSync(join(tmpdir(), "wrz-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>WikiRazom</title><div id=\"root\"></div>");
    app = await buildApp({ db, webDist: webDir });
    adminCookie = (await login(ADMIN_EMAIL, ADMIN_PASSWORD)).cookie;
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

// ---- helpers -------------------------------------------------------------------

function call(method: string, url: string, auth: Auth = {}, payload?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method: method as "GET", url, headers, payload: payload as string | undefined });
}

async function login(email: string, password: string) {
    const res = await call("POST", "/api/auth/login", {}, { email, password });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return { res, cookie: match ? `wrz_session=${match[1]}` : "", setCookie: header };
}

async function makeUser(name: string, isAdmin = false): Promise<{ id: string; email: string; cookie: string }> {
    const email = `${uid("u")}@http.test`;
    const created = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name, password: "password-123", isAdmin });
    expect(created.statusCode).toBe(201);
    const session = await login(email, "password-123");
    return { id: created.json().id, email, cookie: session.cookie };
}

async function makeAgent(maxLevel: Level): Promise<{ id: string; token: string }> {
    const agent = await call("POST", "/api/admin/agents", { cookie: adminCookie }, { name: uid("agent") });
    expect(agent.statusCode).toBe(201);
    const id = agent.json().id as string;
    const tok = await call("POST", `/api/admin/agents/${id}/tokens`, { cookie: adminCookie }, { name: "main", maxLevel });
    expect(tok.statusCode).toBe(201);
    return { id, token: tok.json().token as string };
}

async function makeSpace(): Promise<{ id: string; key: string }> {
    const key = uid("SP");
    const res = await call("POST", "/api/spaces", { cookie: adminCookie }, { key, name: uid("Простір") });
    expect(res.statusCode).toBe(201);
    return { id: res.json().id, key };
}

async function makePage(spaceId: string, title = uid("Сторінка"), contentMd = "# Текст\n\nПерший абзац."): Promise<{ id: string; version: number }> {
    const res = await call("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title, contentMd });
    expect(res.statusCode).toBe(201);
    return { id: res.json().id, version: res.json().version };
}

// ---- auth ------------------------------------------------------------------------

describe("login and sessions", () => {
    it("logs in with the right password and sets an HttpOnly session cookie", async () => {
        const { res, setCookie } = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ email: ADMIN_EMAIL, isAdmin: true, name: "Адмін" });
        expect(res.json()).not.toHaveProperty("password_hash");
        expect(setCookie).toMatch(/HttpOnly/);
        expect(setCookie).toMatch(/SameSite=Lax/);
        expect(setCookie).toMatch(/Path=\//);
        expect(setCookie).toMatch(/Max-Age=2592000/);
        expect(setCookie).not.toMatch(/Secure/);
    });

    it("answers the same 401 for a wrong password and for an unknown email", async () => {
        const wrong = await login(ADMIN_EMAIL, "not-the-password");
        const unknown = await login(`${uid("ghost")}@http.test`, "whatever-123");
        expect(wrong.res.statusCode).toBe(401);
        expect(unknown.res.statusCode).toBe(401);
        expect(wrong.res.json().error).toEqual(unknown.res.json().error);
        expect(wrong.res.json().error.code).toBe("unauthorized");
    });

    it("matches the email case-insensitively", async () => {
        const { res } = await login(ADMIN_EMAIL.toUpperCase(), ADMIN_PASSWORD);
        expect(res.statusCode).toBe(200);
    });

    it("blocks an email after 10 failed logins, even with the right password, and answers 429", async () => {
        const user = await makeUser("Ліміт");
        for (let i = 0; i < 10; i++) {
            const res = await login(user.email, "wrong-password");
            expect(res.res.statusCode).toBe(401);
        }
        const blocked = await login(user.email, "password-123");
        expect(blocked.res.statusCode).toBe(429);
        expect(blocked.res.json().error.code).toBe("rate_limited");
        expect(blocked.res.headers["retry-after"]).toBe("900");
    });

    it("rejects requests without a session with 401", async () => {
        const res = await call("GET", "/api/spaces");
        expect(res.statusCode).toBe(401);
        expect(res.json().error.code).toBe("unauthorized");
    });

    it("rejects a forged session cookie with 401", async () => {
        const res = await call("GET", "/api/spaces", { cookie: "wrz_session=forged-value" });
        expect(res.statusCode).toBe(401);
    });

    it("returns the current human from /api/auth/me", async () => {
        const res = await call("GET", "/api/auth/me", { cookie: adminCookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ email: ADMIN_EMAIL, isAdmin: true });
    });

    it("returns type agent from /api/auth/me for a bearer token", async () => {
        const agent = await makeAgent("read");
        const res = await call("GET", "/api/auth/me", { token: agent.token });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ id: agent.id, name: expect.any(String), type: "agent" });
    });

    it("Завершує всі сеанси лише поточного користувача", async () => {
        const one = await makeUser("Два сеанси");
        const two = await login(one.email, "password-123");
        const who = (cookie: string) => call("GET", "/api/auth/me", { cookie });
        expect((await who(two.cookie)).statusCode).toBe(200);
        const agent = await makeAgent("read");
        expect((await call("POST", "/api/auth/logout-all", { token: agent.token })).statusCode).toBe(403);
        expect((await call("POST", "/api/auth/logout-all", { cookie: one.cookie })).statusCode).toBe(204);
        expect((await who(one.cookie)).statusCode).toBe(401);
        expect((await who(two.cookie)).statusCode).toBe(401);
        expect((await who(adminCookie)).statusCode).toBe(200);
    });

    it("destroys the session on logout and clears the cookie", async () => {
        const session = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
        const out = await call("POST", "/api/auth/logout", { cookie: session.cookie });
        expect(out.statusCode).toBe(204);
        expect(out.headers["set-cookie"]).toMatch(/wrz_session=;/);
        const after = await call("GET", "/api/auth/me", { cookie: session.cookie });
        expect(after.statusCode).toBe(401);
    });

    it("refuses login for a disabled account with 403", async () => {
        const user = await makeUser("Вимкнений");
        const id = (await call("GET", "/api/auth/me", { cookie: user.cookie })).json().id;
        const patch = await call("PATCH", `/api/admin/users/${id}`, { cookie: adminCookie }, { disabled: true });
        expect(patch.statusCode).toBe(200);
        const res = await login(user.email, "password-123");
        expect(res.res.statusCode).toBe(403);
        expect(res.res.json().error.code).toBe("forbidden");
    });
});

// ---- errors, validation, health ---------------------------------------------------

describe("validation and errors", () => {
    it("is public for health", async () => {
        const res = await call("GET", "/api/health");
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true });
    });

    it("answers 400 bad_request with a readable Ukrainian message for a missing field", async () => {
        const res = await call("POST", "/api/spaces", { cookie: adminCookie }, { key: "missingname" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
        expect(res.json().error.message).toBe("Поле «name» є обов'язковим");
    });

    it("answers 400 for a malformed JSON body", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/spaces",
            headers: { cookie: adminCookie, "content-type": "application/json" },
            payload: "{not json",
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
    });

    it("treats an empty JSON body as no body", async () => {
        // An endpoint whose body is optional (reject takes only an optional note): an empty JSON body is not a parse error.
        const space = await makeSpace();
        const proposal = await call("POST", "/api/proposals", { cookie: adminCookie }, { kind: "create", spaceId: space.id, title: uid("Пропозиція"), contentMd: "# Текст" });
        expect(proposal.statusCode).toBe(201);
        const res = await app.inject({
            method: "POST",
            url: `/api/proposals/${proposal.json().id}/reject`,
            headers: { cookie: adminCookie, "content-type": "application/json" },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().status).toBe("rejected");
    });

    it("returns JSON 404 for an unknown API route", async () => {
        const res = await call("GET", "/api/no-such-thing", { cookie: adminCookie });
        expect(res.statusCode).toBe(404);
        expect(res.headers["content-type"]).toMatch(/application\/json/);
        expect(res.json().error.code).toBe("not_found");
    });

    it("returns 404 for a page the actor cannot read, without revealing it exists", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id);
        const stranger = await makeUser("Сторонній");
        const res = await call("GET", `/api/pages/${page.id}`, { cookie: stranger.cookie });
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe("not_found");
    });
});

// ---- spaces and pages ----------------------------------------------------------------

describe("spaces and pages over REST", () => {
    it("creates a space and a page, and reads them back by key and by id", async () => {
        const space = await makeSpace();
        const byKey = await call("GET", `/api/spaces/${space.key}`, { cookie: adminCookie });
        expect(byKey.statusCode).toBe(200);
        expect(byKey.json().id).toBe(space.id);

        const page = await makePage(space.id, "Онбординг", "# Онбординг");
        const read = await call("GET", `/api/pages/${page.id}`, { cookie: adminCookie });
        expect(read.statusCode).toBe(200);
        expect(read.json()).toMatchObject({ title: "Онбординг", version: 1, spaceKey: space.key });
    });

    it("answers 409 conflict on a PATCH with a stale baseVersion", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id);
        const first = await call("PATCH", `/api/pages/${page.id}`, { cookie: adminCookie }, { baseVersion: 1, contentMd: "# Нова версія" });
        expect(first.statusCode).toBe(200);
        expect(first.json().version).toBe(2);

        const stale = await call("PATCH", `/api/pages/${page.id}`, { cookie: adminCookie }, { baseVersion: 1, contentMd: "# Конфлікт" });
        expect(stale.statusCode).toBe(409);
        expect(stale.json().error.code).toBe("conflict");
    });

    it("lists revisions and returns a diff between two versions", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id, "Історія", "рядок один");
        await call("PATCH", `/api/pages/${page.id}`, { cookie: adminCookie }, { baseVersion: 1, contentMd: "рядок два" });

        const revs = await call("GET", `/api/pages/${page.id}/revisions`, { cookie: adminCookie });
        expect(revs.json()).toHaveLength(2);
        expect(revs.json()[0].version).toBe(2);

        const diff = await call("GET", `/api/pages/${page.id}/diff?from=1&to=2`, { cookie: adminCookie });
        expect(diff.statusCode).toBe(200);
        expect(diff.json()).toEqual(expect.arrayContaining([{ op: "del", text: "рядок один" }, { op: "add", text: "рядок два" }]));
    });

    it("returns the tree and the markdown export of a space", async () => {
        const space = await makeSpace();
        const parent = await makePage(space.id, "Батько");
        const child = await call("POST", "/api/pages", { cookie: adminCookie }, { spaceId: space.id, parentId: parent.id, title: "Дитина", contentMd: "текст" });
        expect(child.statusCode).toBe(201);

        const tree = await call("GET", `/api/spaces/${space.id}/tree`, { cookie: adminCookie });
        expect(tree.json()).toHaveLength(2);
        const exported = await call("GET", `/api/spaces/${space.id}/export`, { cookie: adminCookie });
        expect(exported.json().map((f: { path: string }) => f.path)).toEqual(expect.arrayContaining(["Батько/Дитина.md"]));
    });

    it("answers 400 for a non-integer version in a revision path", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id);
        const res = await call("GET", `/api/pages/${page.id}/revisions/abc`, { cookie: adminCookie });
        expect(res.statusCode).toBe(400);
    });
});

// ---- proposals via an agent token -------------------------------------------------------

describe("agent tokens and proposals", () => {
    it("refuses a direct edit with 403 when the token caps the agent at propose", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id);
        const agent = await makeAgent("propose");
        const grant = await call("POST", "/api/grants", { cookie: adminCookie }, {
            resourceType: "space",
            resourceId: space.id,
            principalType: "agent",
            principalId: agent.id,
            level: "edit",
        });
        expect(grant.statusCode).toBe(200);

        const direct = await call("PATCH", `/api/pages/${page.id}`, { token: agent.token }, { baseVersion: 1, contentMd: "напряму" });
        expect(direct.statusCode).toBe(403);
        expect(direct.json().error.code).toBe("forbidden");
    });

    it("lets the agent propose an edit, lists it as mine, and only a human editor accepts it", async () => {
        const space = await makeSpace();
        const page = await makePage(space.id, "Правила", "старе правило");
        const agent = await makeAgent("propose");
        await call("POST", "/api/grants", { cookie: adminCookie }, {
            resourceType: "space",
            resourceId: space.id,
            principalType: "agent",
            principalId: agent.id,
            level: "propose",
        });

        const created = await call("POST", "/api/proposals", { token: agent.token }, {
            kind: "edit",
            pageId: page.id,
            baseVersion: 1,
            contentMd: "нове правило",
            rationale: "оновлено",
        });
        expect(created.statusCode).toBe(201);
        const proposalId = created.json().id as string;
        expect(created.json()).toMatchObject({ status: "open", kind: "edit", currentVersion: 1 });

        const mine = await call("GET", "/api/proposals?mine=1", { token: agent.token });
        expect(mine.json().map((p: { id: string }) => p.id)).toContain(proposalId);

        const agentAccept = await call("POST", `/api/proposals/${proposalId}/accept`, { token: agent.token }, {});
        expect(agentAccept.statusCode).toBe(403);

        const detail = await call("GET", `/api/proposals/${proposalId}`, { cookie: adminCookie });
        expect(detail.json().diff).toEqual(expect.arrayContaining([{ op: "del", text: "старе правило" }]));

        const accepted = await call("POST", `/api/proposals/${proposalId}/accept`, { cookie: adminCookie }, { note: "ок" });
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toMatchObject({ status: "accepted", reviewNote: "ок" });

        const updated = await call("GET", `/api/pages/${page.id}`, { cookie: adminCookie });
        expect(updated.json()).toMatchObject({ version: 2, contentMd: "нове правило" });
    });

    it("answers 400 for a proposal with an unknown kind", async () => {
        const res = await call("POST", "/api/proposals", { cookie: adminCookie }, { kind: "delete", pageId: "x", contentMd: "" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toContain("kind");
    });
});

// ---- grants -------------------------------------------------------------------------------

describe("grants", () => {
    it("sets, lists, explains and removes a grant", async () => {
        const space = await makeSpace();
        const reader = await makeUser("Читач");

        const before = await call("GET", `/api/grants/effective?principalType=user&principalId=${reader.id}&resourceType=space&resourceId=${space.id}`, { cookie: adminCookie });
        expect(before.json()).toEqual({ level: "none" });

        const set = await call("POST", "/api/grants", { cookie: adminCookie }, {
            resourceType: "space",
            resourceId: space.id,
            principalType: "user",
            principalId: reader.id,
            level: "comment",
        });
        expect(set.statusCode).toBe(200);
        expect(set.json()).toMatchObject({ level: "comment", principalName: "Читач" });

        const list = await call("GET", `/api/grants?resourceType=space&resourceId=${space.id}`, { cookie: adminCookie });
        expect(list.json()).toHaveLength(1);

        const effective = await call("GET", `/api/grants/effective?principalType=user&principalId=${reader.id}&resourceType=space&resourceId=${space.id}`, { cookie: adminCookie });
        expect(effective.json()).toEqual({ level: "comment" });

        const removed = await call("DELETE", `/api/grants/${set.json().id}`, { cookie: adminCookie });
        expect(removed.statusCode).toBe(204);
        const gone = await call("GET", `/api/grants?resourceType=space&resourceId=${space.id}`, { cookie: adminCookie });
        expect(gone.json()).toHaveLength(0);
    });

    it("forbids a reader without admin on the space from listing its grants", async () => {
        const space = await makeSpace();
        const reader = await makeUser("Читач-2");
        await call("POST", "/api/grants", { cookie: adminCookie }, {
            resourceType: "space",
            resourceId: space.id,
            principalType: "user",
            principalId: reader.id,
            level: "read",
        });
        const res = await call("GET", `/api/grants?resourceType=space&resourceId=${space.id}`, { cookie: reader.cookie });
        expect(res.statusCode).toBe(403);
    });

    it("rejects an unknown level with 400", async () => {
        const space = await makeSpace();
        const res = await call("POST", "/api/grants", { cookie: adminCookie }, {
            resourceType: "space",
            resourceId: space.id,
            principalType: "group",
            principalId: "everyone",
            level: "superuser",
        });
        expect(res.statusCode).toBe(400);
    });
});

// ---- admin area -----------------------------------------------------------------------

describe("admin endpoints", () => {
    it("forbids admin endpoints for non-admin users and for agents", async () => {
        const reader = await makeUser("Не адмін");
        const agent = await makeAgent("edit");
        for (const auth of [{ cookie: reader.cookie }, { token: agent.token }]) {
            const users = await call("GET", "/api/admin/users", auth);
            expect(users.statusCode).toBe(403);
            const audit = await call("GET", "/api/admin/audit", auth);
            expect(audit.statusCode).toBe(403);
            const created = await call("POST", "/api/admin/groups", auth, { name: uid("Група") });
            expect(created.statusCode).toBe(403);
        }
    });

    it("lets the admin create users, reject duplicates with 409, and read the audit log", async () => {
        const email = `${uid("dup")}@http.test`;
        const first = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name: "Перший", password: "password-123" });
        expect(first.statusCode).toBe(201);
        expect(first.json()).not.toHaveProperty("passwordHash");

        const dup = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name: "Другий", password: "password-123" });
        expect(dup.statusCode).toBe(409);

        const audit = await call("GET", "/api/admin/audit?limit=5", { cookie: adminCookie });
        expect(audit.statusCode).toBe(200);
        expect(Array.isArray(audit.json())).toBe(true);
    });

    it("creates groups, sets their members and issues a token that is shown once", async () => {
        const group = await call("POST", "/api/admin/groups", { cookie: adminCookie }, { name: uid("Група") });
        expect(group.statusCode).toBe(201);
        const agent = await call("POST", "/api/admin/agents", { cookie: adminCookie }, { name: uid("agent") });
        const members = await call("PUT", `/api/admin/groups/${group.json().id}/members`, { cookie: adminCookie }, {
            members: [{ type: "agent", id: agent.json().id }],
        });
        expect(members.statusCode).toBe(200);
        expect(members.json().members).toHaveLength(1);

        const token = await call("POST", `/api/admin/agents/${agent.json().id}/tokens`, { cookie: adminCookie }, { name: "t", maxLevel: "read" });
        expect(token.json().token).toMatch(/^wrz_/);
        const list = await call("GET", `/api/admin/agents/${agent.json().id}/tokens`, { cookie: adminCookie });
        expect(list.json()[0]).not.toHaveProperty("token");
    });
});

// ---- security headers, static files, SPA fallback ------------------------------------

describe("headers and static hosting", () => {
    it("sets security headers on API responses, errors and 404s", async () => {
        for (const url of ["/api/health", "/api/no-such-route"]) {
            const res = await call("GET", url);
            expect(res.headers["x-content-type-options"]).toBe("nosniff");
            expect(res.headers["referrer-policy"]).toBe("same-origin");
            expect(res.headers["x-frame-options"]).toBe("DENY");
        }
        const unauth = await call("GET", "/api/spaces");
        expect(unauth.headers["x-frame-options"]).toBe("DENY");
    });

    it("serves index.html at the root and as a fallback for client-side routes", async () => {
        const root = await call("GET", "/");
        expect(root.statusCode).toBe(200);
        expect(root.body).toContain("WikiRazom");

        const spa = await call("GET", "/spaces/instr/page/42");
        expect(spa.statusCode).toBe(200);
        expect(spa.headers["content-type"]).toMatch(/text\/html/);
        expect(spa.body).toContain("<div id=\"root\">");
    });

    it("does not fall back to index.html for unknown API routes or non-GET requests", async () => {
        const api = await call("GET", "/api/unknown/thing", { cookie: adminCookie });
        expect(api.statusCode).toBe(404);
        expect(api.headers["content-type"]).toMatch(/application\/json/);
        expect(api.json().error.code).toBe("not_found");

        const post = await call("POST", "/some/page", {}, {});
        expect(post.statusCode).toBe(404);
        expect(post.json().error.code).toBe("not_found");
    });
});
