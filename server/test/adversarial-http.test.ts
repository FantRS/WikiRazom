import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";

/**
 * Adversarial HTTP boundary tests. Each it() asserts the secure or correct behaviour; failing cases
 * are real findings (or "design" questions where the right answer is a judgement call).
 */

let db: Db;
let app: FastifyInstance;
let adminCookie: string;
let spaceId: string;
let pageId: string;
let agentToken: string;
let agentId: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const ADMIN_EMAIL = "admin@adv-http.test";
const ADMIN_PASSWORD = "admin-pass-123";
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BIDI_CONTROL = /[‪-‮⁦-⁩‎‏]/;

beforeAll(async () => {
    delete process.env.MAX_UPLOAD_MB;
    db = await openDb({ pgliteDir: "memory" });
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [newId(), ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    app = await buildApp({ db });
    adminCookie = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);

    const sp = await api("POST", "/api/spaces", { cookie: adminCookie }, { key: uid("ADV"), name: "Адверсарний простір" });
    spaceId = sp.json().id;
    const pg = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "Тестова сторінка", contentMd: "Текст." });
    pageId = pg.json().id;

    const ag = await api("POST", "/api/admin/agents", { cookie: adminCookie }, { name: uid("agent") });
    agentId = ag.json().id;
    const tok = await api("POST", `/api/admin/agents/${agentId}/tokens`, { cookie: adminCookie }, { name: "main", maxLevel: "edit" });
    agentToken = tok.json().token;
    await api("POST", "/api/grants", { cookie: adminCookie }, {
        resourceType: "space",
        resourceId: spaceId,
        principalType: "agent",
        principalId: agentId,
        level: "edit",
    });
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

// ---- helpers ---------------------------------------------------------------------

interface Auth {
    cookie?: string;
    authorization?: string;
}

function api(method: string, url: string, auth: Auth = {}, json?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.authorization) headers.authorization = auth.authorization;
    if (json !== undefined) headers["content-type"] = "application/json";
    return app.inject({ method: method as "GET", url, headers, payload: json === undefined ? undefined : JSON.stringify(json) });
}

/** Sends an arbitrary raw body with explicit headers, for malformed-input cases. */
function raw(method: string, url: string, body: string | Buffer | Readable, headers: Record<string, string> = {}) {
    return app.inject({ method: method as "POST", url, headers, payload: body as string });
}

async function loginCookie(email: string, password: string): Promise<string> {
    const res = await api("POST", "/api/auth/login", {}, { email, password });
    const header = res.headers["set-cookie"];
    const first = Array.isArray(header) ? header[0] : (header ?? "");
    const match = /wrz_session=([^;]+)/.exec(first);
    return match ? `wrz_session=${match[1]}` : "";
}

async function makeUser(): Promise<{ id: string; cookie: string }> {
    const email = `${uid("u")}@adv-http.test`;
    const created = await api("POST", "/api/admin/users", { cookie: adminCookie }, { email, name: "Читач", password: "password-123" });
    expect(created.statusCode).toBe(201);
    return { id: created.json().id, cookie: await loginCookie(email, "password-123") };
}

function multipartBody(parts: { name: string; filename?: string; contentType?: string; data: Buffer }[]) {
    const boundary = `----advBoundary${Date.now().toString(36)}`;
    const chunks: Buffer[] = [];
    for (const p of parts) {
        const disp = p.filename === undefined ? `name="${p.name}"` : `name="${p.name}"; filename="${p.filename}"`;
        const type = p.contentType ? `\r\nContent-Type: ${p.contentType}` : "";
        chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; ${disp}${type}\r\n\r\n`, "utf8"), p.data, Buffer.from("\r\n", "utf8"));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
    return { payload: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function uploadPng(name: string, data: Buffer = PNG_HEAD, target = pageId) {
    const body = multipartBody([{ name: "file", filename: name, contentType: "image/png", data }]);
    return raw("POST", `/api/pages/${target}/attachments`, body.payload, { cookie: adminCookie, "content-type": body.contentType });
}

const ENVELOPE_KEYS = ["code", "message"];

// ---- body parsing ----------------------------------------------------------------

describe("body parsing", () => {
    it.each([
        ["truncated object", '{"spaceId": "x", "title": '],
        ["single quotes", "{'spaceId': 'x', 'title': 'y'}"],
        ["trailing comma", '{"spaceId": "x", "title": "y",}'],
        ["bare NaN", '{"spaceId": "x", "title": NaN}'],
        ["bare undefined", "undefined"],
    ])("malformed JSON (%s) gets a 400 in the standard error envelope", async (_label, body) => {
        const res = await raw("POST", "/api/pages", body, { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
        expect(Object.keys(res.json().error).sort()).toEqual(ENVELOPE_KEYS);
    });

    it("design: a UTF-8 BOM before the JSON body is ignored, so the login still parses", async () => {
        const body = `﻿${JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })}`;
        const res = await raw("POST", "/api/auth/login", body, { "content-type": "application/json" });
        expect(res.statusCode).toBe(200);
    });

    it("rejects a body over the 1 MB limit with 413 in the standard envelope", async () => {
        const huge = JSON.stringify({ spaceId: spaceId, title: "x", contentMd: "a".repeat(2 * 1024 * 1024) });
        const res = await raw("POST", "/api/pages", huge, { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(413);
        expect(res.json().error.code).toBe("bad_request");
        expect(res.json().error.message).not.toMatch(/limit|bodyLimit|FST_/i);
    });

    it("rejects a streamed (chunked, no Content-Length) body over the limit with 413", async () => {
        const huge = JSON.stringify({ spaceId, title: "x", contentMd: "b".repeat(2 * 1024 * 1024) });
        const stream = Readable.from([Buffer.from(huge)]);
        const res = await raw("POST", "/api/pages", stream, { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(413);
        expect(res.json().error).toBeDefined();
    });

    it("a form-urlencoded body is refused with 415 in the JSON envelope", async () => {
        const res = await raw("POST", "/api/pages", "spaceId=x&title=y", { cookie: adminCookie, "content-type": "application/x-www-form-urlencoded" });
        expect(res.statusCode).toBe(415);
        expect(res.headers["content-type"]).toMatch(/json/);
        expect(res.json().error.code).toBe("bad_request");
    });

    it("design: a text/plain body is refused at the content-type layer with 415 (Fastify's default text parser runs first and it becomes a 400)", async () => {
        const res = await raw("POST", "/api/pages", JSON.stringify({ spaceId, title: "x" }), { cookie: adminCookie, "content-type": "text/plain" });
        expect(res.statusCode).toBe(415);
        expect(res.json().error.code).toBe("bad_request");
    });

    it.each([
        ["POST /api/pages", "POST", "/api/pages"],
        ["PATCH /api/pages/:id", "PATCH", `/api/pages/${pageId}`],
        ["POST /api/auth/login", "POST", "/api/auth/login"],
        ["POST /api/admin/users", "POST", "/api/admin/users"],
    ])("a JSON array where an object is expected is a 400 (%s)", async (_label, method, url) => {
        const res = await raw(method, url, "[]", { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
    });

    it("a JSON null body on a create route is a 400 for missing fields, not a 500", async () => {
        const res = await raw("POST", "/api/pages", "null", { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(400);
    });

    it("a __proto__ key in a user-create body cannot grant admin rights", async () => {
        const email = `${uid("pp")}@adv-http.test`;
        const body = `{"email":"${email}","name":"Прототип","password":"password-123","__proto__":{"isAdmin":true}}`;
        const res = await raw("POST", "/api/admin/users", body, { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(201);
        expect(res.json().isAdmin).toBe(false);
        expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
    });

    it("a constructor.prototype key in a user-create body cannot grant admin rights", async () => {
        const email = `${uid("cp")}@adv-http.test`;
        const body = `{"email":"${email}","name":"Конструктор","password":"password-123","constructor":{"prototype":{"isAdmin":true}}}`;
        const res = await raw("POST", "/api/admin/users", body, { cookie: adminCookie, "content-type": "application/json" });
        expect(res.statusCode).toBe(201);
        expect(res.json().isAdmin).toBe(false);
    });

    it("a string where an integer is expected (baseVersion \"1\") is rejected, not coerced", async () => {
        const res = await api("PATCH", `/api/pages/${pageId}`, { cookie: adminCookie }, { baseVersion: "1", title: "Новий" });
        expect(res.statusCode).toBe(400);
    });

    it("a fractional baseVersion (1.5) is rejected", async () => {
        const res = await api("PATCH", `/api/pages/${pageId}`, { cookie: adminCookie }, { baseVersion: 1.5, title: "Новий" });
        expect(res.statusCode).toBe(400);
    });

    it("a string reviewIntervalDays (\"30\") is rejected, not coerced", async () => {
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "Строк", reviewIntervalDays: "30" });
        expect(res.statusCode).toBe(400);
    });

    it("a string boolean (isAdmin: \"true\") is rejected for user creation", async () => {
        const email = `${uid("sb")}@adv-http.test`;
        const res = await api("POST", "/api/admin/users", { cookie: adminCookie }, { email, name: "Т", password: "password-123", isAdmin: "true" });
        expect(res.statusCode).toBe(400);
    });
});

// ---- path and query parameters ---------------------------------------------------

describe("path and query parameters", () => {
    it.each([
        ["NUL byte", "%00"],
        ["encoded traversal", "%2e%2e%2fetc%2fpasswd"],
        ["plain traversal", "..%2F..%2F..%2Fsecret"],
        ["RTL override", "%E2%80%AE"],
        ["SQL quote", "a'%20OR%20'1'%3D'1"],
        ["emoji", "%F0%9F%92%A9"],
        ["malformed percent escape", "%zz"],
        ["10k characters", "a".repeat(10_000)],
    ])("page id with %s gets a 4xx in the standard error envelope, never 500", async (_label, id) => {
        const res = await api("GET", `/api/pages/${id}`, { cookie: adminCookie });
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(res.statusCode).toBeLessThan(500);
        expect(res.json().error.code).toBeTypeOf("string");
    });

    it("a negative revision version returns 400 or 404, never 500", async () => {
        const res = await api("GET", `/api/pages/${pageId}/revisions/-1`, { cookie: adminCookie });
        expect([400, 404]).toContain(res.statusCode);
    });

    it("a revision version beyond the INTEGER range returns 400 or 404, never 500", async () => {
        const res = await api("GET", `/api/pages/${pageId}/revisions/99999999999999999999`, { cookie: adminCookie });
        expect([400, 404]).toContain(res.statusCode);
    });

    it("a revision version of 2147483648 (one past INT4) returns 400 or 404, never 500", async () => {
        const res = await api("GET", `/api/pages/${pageId}/revisions/2147483648`, { cookie: adminCookie });
        expect([400, 404]).toContain(res.statusCode);
    });

    it.each([
        ["exponent form", "1e0"],
        ["hex", "0x1"],
        ["encoded space", "%201"],
        ["decimal", "1.0"],
    ])("design: revision version as %s is rejected (intParam promises a strict integer)", async (_label, v) => {
        const res = await api("GET", `/api/pages/${pageId}/revisions/${v}`, { cookie: adminCookie });
        expect(res.statusCode).toBe(400);
    });

    it("diff with from/to beyond the INTEGER range returns 400 or 404, never 500", async () => {
        const res = await api("GET", `/api/pages/${pageId}/diff?from=99999999999&to=1`, { cookie: adminCookie });
        expect([400, 404]).toContain(res.statusCode);
    });

    it("design: diff with an empty from= is rejected with 400, not treated as version 0", async () => {
        const res = await api("GET", `/api/pages/${pageId}/diff?from=&to=1`, { cookie: adminCookie });
        expect(res.statusCode).toBe(400);
    });

    it.each([
        ["repeated from", `/api/pages/${pageId}/diff?from=1&from=1&to=1`],
        ["repeated q", "/api/search?q=a&q=b"],
    ])("design: repeated query parameter (%s) is rejected with 400, not silently coerced", async (_label, url) => {
        const res = await api("GET", url, { cookie: adminCookie });
        expect(res.statusCode).toBe(400);
    });

    it.each([
        ["fractional limit", "/api/stale?limit=1.5"],
        ["non-numeric limit", "/api/stale?limit=abc"],
        ["unsafe integer limit", "/api/stale?limit=99999999999999999999"],
    ])("a %s on /api/stale is a 400", async (_label, url) => {
        const res = await api("GET", url, { cookie: adminCookie });
        expect(res.statusCode).toBe(400);
    });
});

// ---- authentication headers ------------------------------------------------------

describe("authentication headers", () => {
    it("a valid Bearer token wins over a valid admin session cookie", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: adminCookie, authorization: `Bearer ${agentToken}` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: agentId, type: "agent" });
    });

    it("an invalid Bearer token does not fall back to the admin session cookie", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: adminCookie, authorization: "Bearer wrz_not-a-real-token" });
        expect(res.statusCode).toBe(401);
    });

    it("a lowercase 'bearer' scheme with an invalid token does not fall back to the admin cookie", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: adminCookie, authorization: "bearer wrz_not-a-real-token" });
        expect(res.statusCode).toBe(401);
    });

    it("a bare 'Bearer' header with no token does not fall back to the admin cookie", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: adminCookie, authorization: "Bearer" });
        expect(res.statusCode).toBe(401);
    });

    it("design: a lowercase 'bearer' scheme with a valid agent token authenticates (RFC 7235 schemes are case-insensitive)", async () => {
        const res = await api("GET", "/api/auth/me", { authorization: `bearer ${agentToken}` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: agentId, type: "agent" });
    });

    it("extra spaces around the Bearer token are tolerated", async () => {
        const res = await api("GET", "/api/auth/me", { authorization: `Bearer    ${agentToken}   ` });
        expect(res.statusCode).toBe(200);
        expect(res.json().type).toBe("agent");
    });

    it("a token without the wrz_ prefix is rejected even with a valid session cookie", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: adminCookie, authorization: "Bearer plainstring" });
        expect(res.statusCode).toBe(401);
    });

    it("a tampered session cookie is rejected with 401", async () => {
        const good = adminCookie.split("=")[1];
        const res = await api("GET", "/api/auth/me", { cookie: `wrz_session=${good}x` });
        expect(res.statusCode).toBe(401);
    });

    it("an SQL-looking session cookie is rejected with 401, not a database error", async () => {
        const res = await api("GET", "/api/auth/me", { cookie: "wrz_session=' OR '1'='1" });
        expect(res.statusCode).toBe(401);
    });

    it("an unknown /api route is a JSON 404 for anonymous and signed-in callers", async () => {
        const anon = await api("GET", "/api/nope-adv");
        const authed = await api("GET", "/api/nope-adv", { cookie: adminCookie });
        for (const res of [anon, authed]) {
            expect(res.statusCode).toBe(404);
            expect(res.headers["content-type"]).toMatch(/json/);
            expect(res.json().error.code).toBe("not_found");
        }
    });
});

// ---- methods ---------------------------------------------------------------------

describe("HTTP methods", () => {
    it("HEAD on the public health route returns 200 with no body", async () => {
        const res = await app.inject({ method: "HEAD", url: "/api/health" });
        expect(res.statusCode).toBe(200);
        expect(res.body).toBe("");
    });

    it("HEAD on a protected page without auth returns 401", async () => {
        const res = await app.inject({ method: "HEAD", url: `/api/pages/${pageId}` });
        expect(res.statusCode).toBe(401);
    });

    it("a CORS preflight OPTIONS gets no Access-Control-Allow-Origin header (CORS is off)", async () => {
        const res = await app.inject({
            method: "OPTIONS",
            url: "/api/pages",
            headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
        });
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
        expect(res.statusCode).not.toBe(204);
    });

    it("a cross-origin GET gets no Access-Control-Allow-Origin header", async () => {
        const res = await api("GET", "/api/health", {});
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("design: GET on POST-only routes answers the same status everywhere (404 or 405, but consistent)", async () => {
        const urls = ["/api/auth/login", `/api/pages/${pageId}/move`, `/api/pages/${pageId}/verify`, "/api/pages"];
        const statuses = [];
        for (const url of urls) statuses.push((await api("GET", url, { cookie: adminCookie })).statusCode);
        expect(new Set(statuses).size).toBe(1);
        expect([404, 405]).toContain(statuses[0]);
    });
});

// ---- error bodies ----------------------------------------------------------------

describe("error bodies", () => {
    it("error responses for hostile inputs never contain stack frames or SQL or driver text", async () => {
        const responses = [
            await api("GET", `/api/pages/%00`, { cookie: adminCookie }),
            await api("GET", `/api/pages/${pageId}/revisions/99999999999999999999`, { cookie: adminCookie }),
            await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "x", reviewIntervalDays: 2147483648 }),
            await raw("POST", "/api/pages", "{bad", { cookie: adminCookie, "content-type": "application/json" }),
        ];
        const leak = /\n\s+at\s|\bSELECT\b|\bINSERT\b|pglite|postgres|ERROR:|out of range|invalid byte sequence|node_modules/i;
        for (const res of responses) expect(res.body).not.toMatch(leak);
    });

    it("design: a 500 response body is exactly the generic internal envelope", async () => {
        const res = await api("GET", `/api/pages/${pageId}/revisions/99999999999999999999`, { cookie: adminCookie });
        if (res.statusCode === 500) {
            expect(res.json()).toEqual({ error: { code: "internal", message: "Внутрішня помилка" } });
        } else {
            expect(res.statusCode).toBeLessThan(500);
        }
    });

    it("reviewIntervalDays beyond the INTEGER column range is rejected with 400, not 500", async () => {
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "Великий інтервал", reviewIntervalDays: 2147483648 });
        expect(res.statusCode).toBe(400);
    });

    it("an unreadable page and a missing page return identical 404 bodies (no existence oracle)", async () => {
        const hiddenSpace = await api("POST", "/api/spaces", { cookie: adminCookie }, { key: uid("HID"), name: "Прихований" });
        const hidden = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId: hiddenSpace.json().id, title: "Таємна", contentMd: "x" });
        const reader = await makeUser();
        const a = await api("GET", `/api/pages/${hidden.json().id}`, { cookie: reader.cookie });
        const b = await api("GET", `/api/pages/${newId()}`, { cookie: reader.cookie });
        expect(a.statusCode).toBe(404);
        expect(b.statusCode).toBe(404);
        expect(a.json()).toEqual(b.json());
    });
});

// ---- security headers ------------------------------------------------------------

describe("security headers", () => {
    it.each([
        ["401", () => api("GET", `/api/pages/${pageId}`)],
        ["404", () => api("GET", "/api/nope-adv", { cookie: adminCookie })],
        ["400", () => raw("POST", "/api/pages", "{bad", { cookie: adminCookie, "content-type": "application/json" })],
        ["415", () => raw("POST", "/api/pages", "x", { cookie: adminCookie, "content-type": "text/plain" })],
        ["413", () => raw("POST", "/api/pages", "a".repeat(1_100_000), { cookie: adminCookie, "content-type": "application/json" })],
        ["200", () => api("GET", "/api/health")],
    ])("a %s response carries nosniff, DENY framing and a referrer policy", async (_code, send) => {
        const res = await send();
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["x-frame-options"]).toBe("DENY");
        expect(res.headers["referrer-policy"]).toBe("same-origin");
    });
});

// ---- login guard -----------------------------------------------------------------

describe("login guard", () => {
    it("the 11th consecutive wrong password for one email is refused with 429 and Retry-After", async () => {
        const email = `${uid("seq")}@adv-http.test`;
        for (let i = 0; i < 10; i++) {
            const r = await api("POST", "/api/auth/login", {}, { email, password: "wrong-pass-1" });
            expect(r.statusCode).toBe(401);
        }
        const locked = await api("POST", "/api/auth/login", {}, { email, password: "wrong-pass-1" });
        expect(locked.statusCode).toBe(429);
        expect(locked.headers["retry-after"]).toBeDefined();
        expect(locked.json().error.code).toBe("rate_limited");
    });

    it("the lock keys on the normalised email, so case and whitespace variants share the budget", async () => {
        const base = `${uid("norm")}@adv-http.test`;
        const variants = [base, base.toUpperCase(), `  ${base}  `];
        for (let i = 0; i < 10; i++) {
            await api("POST", "/api/auth/login", {}, { email: variants[i % variants.length], password: "wrong-pass-1" });
        }
        const res = await api("POST", "/api/auth/login", {}, { email: base, password: "wrong-pass-1" });
        expect(res.statusCode).toBe(429);
    });

    it("BUG: a concurrent burst of wrong passwords cannot exceed the 10-failure budget", async () => {
        const email = `${uid("burst")}@adv-http.test`;
        const attempts = await Promise.all(
            Array.from({ length: 25 }, () => api("POST", "/api/auth/login", {}, { email, password: "wrong-pass-1" })),
        );
        const unauthorized = attempts.filter((r) => r.statusCode === 401).length;
        expect(unauthorized).toBeLessThanOrEqual(10);
    }, 60_000);
});

// ---- page content sizes and Unicode ----------------------------------------------

describe("page content sizes and Unicode", () => {
    it("a 500-character Ukrainian title (1000 UTF-8 bytes) is stored whole", async () => {
        const title = "ї".repeat(500);
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title, contentMd: "x" });
        expect(res.statusCode).toBe(201);
        expect(res.json().title).toBe(title);
    });

    it("a whitespace-only title is a 400", async () => {
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "   \n\t  ", contentMd: "x" });
        expect(res.statusCode).toBe(400);
    });

    it("a 600 KB Ukrainian page (over 600,000 UTF-8 bytes, well under the body limit) is accepted", async () => {
        const para = "Це абзац тексту українською мовою для перевірки розміру сторінки.\n\n";
        let md = "";
        while (Buffer.byteLength(md, "utf8") <= 600_000) md += para;
        expect(Buffer.byteLength(md, "utf8")).toBeLessThan(1_000_000);
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "Велика сторінка", contentMd: md });
        expect(res.statusCode).toBe(201);
    }, 120_000);

    it("a 1.2 MB Ukrainian page is refused with 413 because the body limit counts bytes", async () => {
        const md = "я".repeat(600_000);
        expect(md.length).toBeLessThan(1_000_000);
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title: "Надто велика", contentMd: md });
        expect(res.statusCode).toBe(413);
    });

    it("design: a title of 300 emoji (600 UTF-16 code units) is accepted, since length is counted in characters", async () => {
        const title = "🙂".repeat(300);
        const res = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title, contentMd: "x" });
        expect(res.statusCode).toBe(201);
    });
});

// ---- attachments -----------------------------------------------------------------

describe("attachments", () => {
    it("an upload whose multipart field is not named 'file' is refused with 400", async () => {
        const body = multipartBody([{ name: "upload", filename: "a.png", contentType: "image/png", data: PNG_HEAD }]);
        const res = await raw("POST", `/api/pages/${pageId}/attachments`, body.payload, { cookie: adminCookie, "content-type": body.contentType });
        expect(res.statusCode).toBe(400);
    });

    it("design: two files in one multipart request are refused with 400 rather than silently dropping the second", async () => {
        const body = multipartBody([
            { name: "file", filename: "one.png", contentType: "image/png", data: PNG_HEAD },
            { name: "file", filename: "two.png", contentType: "image/png", data: PNG_HEAD },
        ]);
        const res = await raw("POST", `/api/pages/${pageId}/attachments`, body.payload, { cookie: adminCookie, "content-type": body.contentType });
        expect(res.statusCode).toBe(400);
    });

    it("an empty file is refused with 400", async () => {
        const body = multipartBody([{ name: "file", filename: "empty.png", contentType: "image/png", data: Buffer.alloc(0) }]);
        const res = await raw("POST", `/api/pages/${pageId}/attachments`, body.payload, { cookie: adminCookie, "content-type": body.contentType });
        expect(res.statusCode).toBe(400);
    });

    it.each([
        ["../../etc/evil.png", "evil.png"],
        ["..\\..\\evil.png", "evil.png"],
        ["/abs/path/evil.png", "evil.png"],
    ])("a file name with path separators (%s) is reduced to its base name", async (name, expected) => {
        const res = await uploadPng(name);
        expect(res.statusCode).toBe(201);
        expect(res.json().fileName).toBe(expected);
    });

    it("RTL override and other bidi controls are stripped from a stored file name", async () => {
        const res = await uploadPng("invoice‮gnp.png");
        expect(res.statusCode).toBe(201);
        expect(res.json().fileName).not.toMatch(BIDI_CONTROL);
    });

    it("a 21 MB upload (default MAX_UPLOAD_MB 20) is refused with 413 in the JSON envelope", async () => {
        const big = Buffer.concat([PNG_HEAD, Buffer.alloc(21 * 1024 * 1024 - PNG_HEAD.length, 0x41)]);
        const res = await uploadPng("big.png", big);
        expect(res.statusCode).toBe(413);
        expect(res.json().error.code).toBe("too_large");
    }, 60_000);

    it("the Content-Disposition of a Ukrainian download is ASCII-safe in its fallback filename", async () => {
        const up = await uploadPng("знімок.png");
        expect(up.statusCode).toBe(201);
        const down = await api("GET", `/api/attachments/${up.json().id}`, { cookie: adminCookie });
        const disp = String(down.headers["content-disposition"]);
        const fallback = /filename="([^"]*)"/.exec(disp)?.[1] ?? "";
        expect(fallback).toMatch(/^[\x20-\x7e]*$/);
        expect(disp).toContain("filename*=UTF-8''");
    });
});

// ---- agent scope on HTTP ---------------------------------------------------------

describe("agent scope on HTTP", () => {
    it("an agent token cannot read a page in a space it has no grant on (404, same as missing)", async () => {
        const other = await api("POST", "/api/spaces", { cookie: adminCookie }, { key: uid("OTH"), name: "Чужий" });
        const secret = await api("POST", "/api/pages", { cookie: adminCookie }, { spaceId: other.json().id, title: "Секрет", contentMd: "s" });
        const a = await api("GET", `/api/pages/${secret.json().id}`, { authorization: `Bearer ${agentToken}` });
        const b = await api("GET", `/api/pages/${newId()}`, { authorization: `Bearer ${agentToken}` });
        expect(a.statusCode).toBe(404);
        expect(a.json()).toEqual(b.json());
    });
});
