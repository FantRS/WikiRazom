/**
 * Security probe: the diagram studio behind the wiki bridge (/studio/...). Cookie-authenticated writes must be
 * refused for a foreign Origin, the studio must not trust forged forwarding headers, logout must not be
 * forgeable cross-site, and no CORS grant may leak responses. Raw node:http is used so Origin and Host are exact.
 * Failing tests are findings; they are not to be weakened.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import { createStudio, type StudioBridge } from "../src/studio.js";
import type { Actor } from "../src/types.js";

let db: Db;
let svc: Services;
let studio: StudioBridge;
let app: FastifyInstance;
let port = 0;
let dir: string;
let adminCookie = "";
let userCookie = "";
let pid = "";
const EVIL = "https://evil.example";
const ADMIN_EMAIL = "sec-studio-admin@sec.test";
const ADMIN_PASSWORD = "admin-pass-123";

interface Raw {
    status: number;
    headers: IncomingHttpHeaders;
    text: string;
}

function raw(method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<Raw> {
    return new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path, method, headers: { ...(opts.headers ?? {}) } }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
            res.on("error", reject);
        });
        req.on("error", reject);
        if (opts.body !== undefined) req.write(opts.body);
        req.end();
    });
}

const JSON_HDR = { "content-type": "application/json" };
const nodeBody = (text: string) => JSON.stringify({ type: "process", text, x: 0, y: 0, w: 220, h: 84 });

/** Opens the SSE stream with the cookie and returns its connection id; the stream is closed by the caller. */
function openStream(cookie: string): Promise<{ cid: string; close: () => void }> {
    return new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "/studio/api/stream", method: "GET", headers: { cookie, accept: "text/event-stream" } }, (res) => {
            let buf = "";
            res.on("data", (c: Buffer) => {
                buf += c.toString("utf8");
                const m = /event: hello\ndata: (\{[^\n]*\})/.exec(buf);
                if (m) resolve({ cid: JSON.parse(m[1]).cid as string, close: () => req.destroy() });
            });
            res.on("error", () => undefined);
        });
        req.on("error", (err) => reject(err));
        req.end();
    });
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    dir = mkdtempSync(join(tmpdir(), "wrz-sec-studio-"));
    studio = await createStudio({ db, dataDir: dir, log: { log: () => undefined, error: () => undefined } });
    app = await buildApp({ db, services: svc, studio });
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;

    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        ADMIN_EMAIL,
        "Адмін студії",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін студії", email: ADMIN_EMAIL, isAdmin: true };
    const space = await svc.createSpace(admin, { key: "ss", name: "Простір" });
    pid = (await studio.createProject(space.id, { name: "Схема" }, adminId)).id;

    adminCookie = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
    const uEmail = "sec-studio-user@sec.test";
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [
        newId(),
        uEmail,
        "Звичайний",
        await hashPassword("password-123"),
    ]);
    userCookie = await loginCookie(uEmail, "password-123");
}, 120_000);

afterAll(async () => {
    await studio?.close();
    await app?.close();
    await db?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

async function loginCookie(email: string, password: string): Promise<string> {
    const res = await raw("POST", "/api/auth/login", { headers: JSON_HDR, body: JSON.stringify({ email, password }) });
    const set = res.headers["set-cookie"];
    const header = Array.isArray(set) ? set[0] : (set ?? "");
    const m = /wrz_session=([^;]+)/.exec(header);
    if (!m) throw new Error(`no session cookie (status ${res.status})`);
    return `wrz_session=${m[1]}`;
}

const writeReq = (cookie: string, origin?: string, extra: Record<string, string> = {}) => ({
    headers: { ...JSON_HDR, cookie, ...(origin ? { origin } : {}), ...extra },
    body: nodeBody("probe"),
});

describe("studio Origin check on cookie-authenticated writes", () => {
    it("control: a same-origin write with the session cookie is accepted", async () => {
        const origin = `http://127.0.0.1:${port}`;
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/ctl1`, writeReq(adminCookie, origin));
        expect(res.status).toBe(200);
    });

    it("refuses PUT /studio/api/db/... from Origin evil.example", async () => {
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/evil1`, writeReq(adminCookie, EVIL));
        expect(res.status).toBe(403);
    });

    it("refuses POST /studio/api/batch from Origin evil.example", async () => {
        const body = JSON.stringify({
            ops: [{ op: "set", path: `projects/${pid}/nodes/evil2`, data: { type: "process", text: "x", x: 0, y: 0, w: 220, h: 84 } }],
        });
        const res = await raw("POST", "/studio/api/batch", { headers: { ...JSON_HDR, cookie: adminCookie, origin: EVIL }, body });
        expect(res.status).toBe(403);
    });

    it("refuses a file upload to /studio/api/files/{pid} from Origin evil.example", async () => {
        const res = await raw("POST", `/studio/api/files/${pid}?name=probe.txt`, {
            headers: { "content-type": "text/plain", cookie: adminCookie, origin: EVIL },
            body: "csrf probe",
        });
        expect(res.status).toBe(403);
    });

    it("refuses an SSE subscription (POST /studio/api/stream/{cid}/sub) from Origin evil.example", async () => {
        const stream = await openStream(adminCookie);
        try {
            const res = await raw("POST", `/studio/api/stream/${stream.cid}/sub`, {
                headers: { ...JSON_HDR, cookie: adminCookie, origin: EVIL },
                body: JSON.stringify({ col: `projects/${pid}/nodes`, on: true }),
            });
            expect(res.status).toBe(403);
        } finally {
            stream.close();
        }
    });

    it("refuses a write whose Origin is the literal string null", async () => {
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/null1`, writeReq(adminCookie, "null"));
        expect(res.status).toBe(403);
    });

    it("refuses when Host differs from the Origin host (Host header mismatch)", async () => {
        const origin = `http://127.0.0.1:${port}`;
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/host1`, writeReq(adminCookie, origin, { host: "evil.example" }));
        expect(res.status).toBe(403);
    });

    it("ignores X-Forwarded-Host when no TRUST_PROXY is configured (spoofed forwarding header)", async () => {
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/xfh1`, writeReq(adminCookie, EVIL, { "x-forwarded-host": "evil.example" }));
        expect(res.status).toBe(403);
    });

    it("refuses a cookie write that carries neither Origin nor Referer (Origin-less write is the gap)", async () => {
        // Modern browsers always send Origin on a cross-site POST, so this is defence in depth, not a browser exploit.
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/noorig1`, writeReq(adminCookie));
        expect(res.status).toBe(403);
    });

    it("refuses a cookie write when the Authorization header is Basic, since the Origin check is skipped for Basic", async () => {
        // app.js:434 treats any Basic header as non-cookie auth and skips the Origin check; studio.ts principalFor then
        // falls back to the cookie. A cross-site page cannot set Authorization without a preflight, so severity is low.
        const res = await raw("PUT", `/studio/api/db/projects/${pid}/nodes/basic1`, {
            headers: { ...JSON_HDR, cookie: adminCookie, origin: EVIL, authorization: "Basic Zm9vOmJhcg==" },
            body: nodeBody("basic"),
        });
        expect(res.status).toBe(403);
    });
});

describe("studio logout and identity endpoints", () => {
    it("refuses a cross-site POST /studio/api/auth/logout and keeps the session alive", async () => {
        // studio.ts:241 handles logout in the bridge before app.js runs its Origin check.
        const res = await raw("POST", "/studio/api/auth/logout", { headers: { cookie: userCookie, origin: EVIL } });
        expect(res.status).toBe(403);
        const me = await raw("GET", "/studio/api/auth/me", { headers: { cookie: userCookie } });
        expect(me.status === 200 && JSON.parse(me.text).user !== null).toBe(true);
    });

    it("a cross-site logout request does not end the signed-in session", async () => {
        const email = "sec-studio-logout@sec.test";
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [newId(), email, "Вихід студія", await hashPassword("password-123")]);
        const cookie = await loginCookie(email, "password-123");
        await raw("POST", "/studio/api/auth/logout", { headers: { cookie, origin: EVIL } });
        const me = await raw("GET", "/studio/api/auth/me", { headers: { cookie } });
        expect(me.status === 200 && JSON.parse(me.text).user !== null).toBe(true);
    });

    it("does not answer CORS: no Access-Control-Allow-Origin for a foreign Origin on reads", async () => {
        const res = await raw("GET", `/studio/api/projects/${pid}/text`, { headers: { cookie: adminCookie, origin: EVIL } });
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("answers no CORS preflight grant to evil.example", async () => {
        const res = await raw("OPTIONS", `/studio/api/db/projects/${pid}/nodes/x`, {
            headers: { origin: EVIL, "access-control-request-method": "PUT", "access-control-request-headers": "content-type" },
        });
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("keeps the studio-native login, setup and admin user routes closed behind the bridge", async () => {
        expect((await raw("POST", "/studio/api/auth/login", { headers: JSON_HDR, body: "{}" })).status).toBe(404);
        expect((await raw("POST", "/studio/api/auth/setup", { headers: JSON_HDR, body: "{}" })).status).toBe(404);
        expect((await raw("GET", "/studio/api/admin/users", { headers: { cookie: adminCookie } })).status).toBe(404);
    });
});

describe("studio guard reads the path the studio routes on (dot segments, encodings, backslashes, //host)", () => {
    // Each probe reaches a real studio handler when the guard lets it through: login/setup answer 4xx from the studio, and admin
    // reads answer 200. A 404 here can only come from BLOCKED.
    const probes: Array<[string, string]> = [
        ["POST", "/studio/api/auth/%2e/login"],
        ["POST", "/studio/api/auth/./setup"],
        ["POST", "/studio/api/auth/%2e%2e/auth/login"],
        ["POST", "/studio//x/api/auth/login"],
        ["GET", "/studio/api/x/../admin/users"],
        ["GET", "/studio/api/admin/%2e/tokens"],
        ["GET", "/studio/api/x\\..\\admin\\tokens"],
        ["GET", "/studio//x/api/admin/users"],
    ];

    it.each(probes)("refuses %s %s with the wiki's own 404 before the studio routes it", async (method, path) => {
        const res = await raw(method, path, { headers: { ...JSON_HDR, cookie: adminCookie }, body: "{}" });
        expect(res.status).toBe(404);
        expect(res.text).toContain("WikiRazom");
    });

    it("a harmless dot segment that resolves to an allowed route still reaches that route", async () => {
        const res = await raw("GET", `/studio/api/projects/${pid}/./text`, { headers: { cookie: adminCookie } });
        expect(res.status).toBe(200);
    });

    it("a same-origin logout written with a dot segment still ends the wiki session", async () => {
        const email = "sec-studio-dot-logout@sec.test";
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [newId(), email, "Вихід крапки", await hashPassword("password-123")]);
        const cookie = await loginCookie(email, "password-123");
        const out = await raw("POST", "/studio/api/auth/./logout", { headers: { cookie, origin: `http://127.0.0.1:${port}` } });
        expect(out.status).toBe(200);
        const me = await raw("GET", "/studio/api/auth/me", { headers: { cookie } });
        expect(JSON.parse(me.text).user).toBeNull();
    });
});
