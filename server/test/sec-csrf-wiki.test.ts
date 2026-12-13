/**
 * Security probe: CSRF on the wiki API. A cross-site page can send form posts (urlencoded, multipart, text/plain)
 * with the victim's session cookie. Expected defences: the body type is refused, or the request is refused
 * for its foreign Origin. Tests that fail here are findings: they must not be weakened.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";

let db: Db;
let app: FastifyInstance;
let webDir: string;
let adminCookie = "";
let spaceId = "";
let seq = 0;

const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;
const EVIL = "https://evil.example";
const ADMIN_EMAIL = "sec-csrf-admin@sec.test";
const ADMIN_PASSWORD = "admin-pass-123";

function multipart(fileName: string, mime: string, content: string): { payload: string; contentType: string } {
    const boundary = "----secprobe" + Date.now().toString(36);
    const payload =
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
        `Content-Type: ${mime}\r\n\r\n${content}\r\n--${boundary}--\r\n`;
    return { payload, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function call(
    method: string,
    url: string,
    opts: { cookie?: string; headers?: Record<string, string>; payload?: unknown } = {},
) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.cookie) headers.cookie = opts.cookie;
    return app.inject({ method: method as "GET", url, headers, payload: opts.payload as string | undefined });
}

async function loginCookie(email: string, password: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", { payload: { email, password } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    if (!match) throw new Error("no session cookie in login response");
    return `wrz_session=${match[1]}`;
}

async function count(sql: string, params: unknown[]): Promise<number> {
    const row = await db.one<{ n: number }>(sql, params);
    return Number(row?.n ?? 0);
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        newId(),
        ADMIN_EMAIL,
        "Адмін CSRF",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    webDir = mkdtempSync(join(tmpdir(), "wrz-sec-web-"));
    writeFileSync(join(webDir, "index.html"), '<!doctype html><title>WikiRazom</title><div id="root"></div>');
    app = await buildApp({ db, webDist: webDir });
    adminCookie = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
    const space = await call("POST", "/api/spaces", { cookie: adminCookie, payload: { key: uid("CS"), name: uid("Простір") } });
    expect(space.statusCode).toBe(201);
    spaceId = space.json().id;
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

describe("CSRF on the wiki API: cross-site form posts with the session cookie", () => {
    it("control: a same-origin JSON write with the cookie works", async () => {
        const title = uid("Контроль");
        const res = await call("POST", "/api/pages", { cookie: adminCookie, headers: { origin: "http://localhost:80" }, payload: { spaceId, title, contentMd: "x" } });
        expect(res.statusCode).toBe(201);
        expect(await count("SELECT count(*)::int AS n FROM pages WHERE title = $1", [title])).toBe(1);
    });

    it("refuses a cross-site multipart attachment upload (multipart needs no preflight)", async () => {
        const title = uid("Вкладення");
        const page = await call("POST", "/api/pages", { cookie: adminCookie, payload: { spaceId, title, contentMd: "x" } });
        const pageId = page.json().id as string;
        const body = multipart("probe.txt", "text/plain", "csrf probe");
        const before = await count("SELECT count(*)::int AS n FROM attachments WHERE page_id = $1", [pageId]);
        const res = await call("POST", `/api/pages/${pageId}/attachments`, {
            cookie: adminCookie,
            headers: { origin: EVIL, "content-type": body.contentType },
            payload: body.payload,
        });
        // Expected: refused for the foreign Origin. Actual today: no Origin or custom-header check exists in http.ts.
        expect(res.statusCode).toBe(403);
        expect(await count("SELECT count(*)::int AS n FROM attachments WHERE page_id = $1", [pageId])).toBe(before);
    });

    it("refuses a cross-site JSON-bodied page creation sent with Origin evil.example", async () => {
        const title = uid("Чужий");
        const res = await call("POST", "/api/pages", { cookie: adminCookie, headers: { origin: EVIL }, payload: { spaceId, title, contentMd: "x" } });
        expect(res.statusCode).toBe(403);
        expect(await count("SELECT count(*)::int AS n FROM pages WHERE title = $1", [title])).toBe(0);
    });

    it("refuses a cross-site agent token creation (token minting is a privileged write)", async () => {
        const agent = await call("POST", "/api/admin/agents", { cookie: adminCookie, payload: { name: uid("агент") } });
        expect(agent.statusCode).toBe(201);
        const agentId = agent.json().id as string;
        const res = await call("POST", `/api/admin/agents/${agentId}/tokens`, {
            cookie: adminCookie,
            headers: { origin: EVIL },
            payload: { name: "csrf", maxLevel: "edit" },
        });
        expect(res.statusCode).toBe(403);
        expect(await count("SELECT count(*)::int AS n FROM agent_tokens WHERE agent_id = $1", [agentId])).toBe(0);
    });

    it("refuses a cross-site logout, which would otherwise be a cheap forced sign-out", async () => {
        const email = `${uid("logout")}@sec.test`;
        await call("POST", "/api/admin/users", { cookie: adminCookie, payload: { email, name: "Вихід", password: "password-123" } });
        const cookie = await loginCookie(email, "password-123");
        const res = await call("POST", "/api/auth/logout", { cookie, headers: { origin: EVIL } });
        expect(res.statusCode).toBe(403);
        expect((await call("GET", "/api/auth/me", { cookie })).statusCode).toBe(200);
    });

    it("urlencoded form post cannot write: refused as 415, no row created", async () => {
        const title = uid("Форма");
        const res = await call("POST", "/api/pages", {
            cookie: adminCookie,
            headers: { origin: EVIL, "content-type": "application/x-www-form-urlencoded" },
            payload: `spaceId=${spaceId}&title=${title}&contentMd=x`,
        });
        expect(res.statusCode).toBe(415);
        expect(await count("SELECT count(*)::int AS n FROM pages WHERE title = $1", [title])).toBe(0);
    });

    it("text/plain form post cannot write: refused as 415, no row created", async () => {
        const title = uid("Плейн");
        const res = await call("POST", "/api/pages", {
            cookie: adminCookie,
            headers: { origin: EVIL, "content-type": "text/plain" },
            payload: `{"spaceId":"${spaceId}","title":"${title}","contentMd":"x"}`,
        });
        expect(res.statusCode).toBe(415);
        expect(await count("SELECT count(*)::int AS n FROM pages WHERE title = $1", [title])).toBe(0);
    });

    it("multipart form post to a JSON route cannot create a page", async () => {
        const title = uid("Мульти");
        const body = multipart("x.txt", "text/plain", `{"spaceId":"${spaceId}","title":"${title}"}`);
        const res = await call("POST", "/api/pages", {
            cookie: adminCookie,
            headers: { origin: EVIL, "content-type": body.contentType },
            payload: body.payload,
        });
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(await count("SELECT count(*)::int AS n FROM pages WHERE title = $1", [title])).toBe(0);
    });
});
