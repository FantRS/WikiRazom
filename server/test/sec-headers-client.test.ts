/**
 * Security probe: response headers of the wiki SPA, the wiki API, attachments and /studio; and the escaping helpers
 * of the studio client (evaluated from the real source files, not copies). Failing tests are findings.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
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
let app: FastifyInstance;
let studio: StudioBridge;
let webDir: string;
let studioDir: string;
let port = 0;
let adminCookie = "";
let spaceId = "";
let userCookieValue = "";
const ADMIN_EMAIL = "sec-hdr-admin@sec.test";
const ADMIN_PASSWORD = "admin-pass-123";
const USER_EMAIL = "sec-hdr-user@sec.test";
const XSS_NAME = "<img src=x onerror=alert(1)>";

const CLIENT = new URL("../../studio/client/src/js/", import.meta.url);

interface Raw {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
}

function raw(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Raw> {
    return new Promise((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

async function loginCookie(email: string, password: string): Promise<string> {
    const res = await raw("POST", "/api/auth/login", { "content-type": "application/json" }, JSON.stringify({ email, password }));
    const set = res.headers["set-cookie"];
    const header = Array.isArray(set) ? set[0] : (set ?? "");
    const m = /wrz_session=([^;]+)/.exec(header);
    if (!m) throw new Error(`no session cookie (status ${res.status})`);
    return `wrz_session=${m[1]}`;
}

/** Evaluates one `const NAME = …;` declaration from a client source file, plus the named helpers it needs. */
function evalClientHelper(file: string, names: string[], target: string): (s: string) => string {
    const src = readFileSync(new URL(file, CLIENT), "utf8");
    const lines = src.split("\n");
    const decl = (name: string): string => {
        const line = lines.find((l) => new RegExp(`^\\s*const ${name} = `).test(l));
        if (!line) throw new Error(`${name} not found in ${file}`);
        return line.trim();
    };
    const code = [...names.map(decl), `return ${target};`].join("\n");
    return new Function(code)() as (s: string) => string;
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    webDir = mkdtempSync(join(tmpdir(), "wrz-sec-hdr-web-"));
    writeFileSync(join(webDir, "index.html"), '<!doctype html><title>WikiRazom</title><div id="root"></div>');
    studioDir = mkdtempSync(join(tmpdir(), "wrz-sec-hdr-studio-"));
    studio = await createStudio({ db, dataDir: studioDir, log: { log: () => undefined, error: () => undefined } });
    app = await buildApp({ db, services: svc, webDist: webDir, studio });
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;

    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        ADMIN_EMAIL,
        "Адмін заголовки",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін заголовки", email: ADMIN_EMAIL, isAdmin: true };
    const space = await svc.createSpace(admin, { key: "hd", name: "Простір заголовків" });
    spaceId = space.id;
    await studio.createProject(space.id, { name: "Схема заголовків" }, adminId);
    adminCookie = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);

    // A wiki user whose name is markup: the studio mirrors it into its directory on the user's first studio request.
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [
        newId(),
        USER_EMAIL,
        XSS_NAME,
        await hashPassword("password-123"),
    ]);
    userCookieValue = await loginCookie(USER_EMAIL, "password-123");
}, 120_000);

afterAll(async () => {
    await studio?.close();
    await app?.close();
    await db?.close();
    for (const d of [webDir, studioDir]) if (d) rmSync(d, { recursive: true, force: true });
});

describe("response headers: wiki", () => {
    it("the wiki SPA index carries a Content-Security-Policy", async () => {
        // Decision: the SPA renders user-authored pages, so a CSP is expected as defence in depth. Absent today.
        const res = await app.inject({ method: "GET", url: "/" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-security-policy"]).toBeDefined();
    });

    it("the wiki SPA index refuses framing and MIME sniffing", async () => {
        const res = await app.inject({ method: "GET", url: "/" });
        expect(res.headers["x-frame-options"]).toBe("DENY");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("wiki API JSON carries X-Frame-Options and nosniff", async () => {
        const res = await app.inject({ method: "GET", url: "/api/health" });
        expect(res.headers["x-frame-options"]).toBe("DENY");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("a non-image attachment is served as a download under a sandbox CSP with nosniff", async () => {
        const page = await app.inject({
            method: "POST",
            url: "/api/pages",
            headers: { cookie: adminCookie, "content-type": "application/json" },
            payload: { spaceId, title: "Заголовки вкладення", contentMd: "x" },
        });
        expect(page.statusCode).toBe(201);
        const boundary = "----hdrprobe";
        const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`;
        const up = await app.inject({
            method: "POST",
            url: `/api/pages/${page.json().id}/attachments`,
            headers: { cookie: adminCookie, "content-type": `multipart/form-data; boundary=${boundary}` },
            payload,
        });
        expect(up.statusCode).toBe(201);
        const got = await app.inject({ method: "GET", url: `/api/attachments/${up.json().id}`, headers: { cookie: adminCookie } });
        expect(got.headers["content-security-policy"]).toContain("default-src 'none'");
        expect(got.headers["x-content-type-options"]).toBe("nosniff");
        expect(String(got.headers["content-disposition"])).toMatch(/^attachment/);
    });
});

describe("response headers: /studio", () => {
    it("the studio editor page carries CSP with frame-ancestors none, and refuses framing", async () => {
        const res = await raw("GET", "/studio/", { cookie: adminCookie });
        expect(res.status).toBe(200);
        const csp = String(res.headers["content-security-policy"] ?? "");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain("default-src 'self'");
        expect(res.headers["x-frame-options"]).toBe("DENY");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("an unauthenticated visit to /studio/ goes to the wiki login without a studio page", async () => {
        const res = await raw("GET", "/studio/", {});
        expect(res.status).toBe(302);
        expect(String(res.headers.location)).toContain("/login?next=");
    });

    it("bridged JSON and markdown responses carry X-Content-Type-Options nosniff", async () => {
        // studio/lib/util.js send() sets only Content-Type and Cache-Control; the wiki's onSend hook does not run on raw /studio responses.
        const users = await raw("GET", "/studio/api/users", { cookie: adminCookie });
        expect(users.status).toBe(200);
        expect(users.headers["x-content-type-options"]).toBe("nosniff");
        const docs = await raw("GET", "/studio/api/docs", { cookie: adminCookie });
        expect(docs.headers["x-content-type-options"]).toBe("nosniff");
    });
});

describe("studio names and client escaping", () => {
    it("a wiki user named with markup is mirrored and returned as plain JSON text (escaping is the client's job)", async () => {
        // The user's first studio request mirrors the identity into the studio directory (studio.ts mirror()).
        expect((await raw("GET", "/studio/api/auth/me", { cookie: userCookieValue })).status).toBe(200);
        const dir = await raw("GET", "/studio/api/users", { cookie: adminCookie });
        const names = (JSON.parse(dir.text).users as Array<{ name: string }>).map((u) => u.name);
        expect(names).toContain(XSS_NAME);
    });

    it("the client esc() helper escapes markup and quotes", () => {
        const esc = evalClientHelper("01-utilities.js", ["esc"], "esc");
        const out = esc(`${XSS_NAME}"'`);
        expect(out).not.toContain("<");
        expect(out).not.toContain(">");
        expect(out).not.toContain('"');
    });

    it("the draw.io export text helper escapes markup and quotes inside attributes", () => {
        const hv = evalClientHelper("40-export.js", ["xe", "hv"], "hv");
        const out = hv(`${XSS_NAME}" onmouseover="x`);
        expect(out).not.toContain("<");
        expect(out).not.toContain('"');
    });

    it("the studio client never renders names through innerHTML without esc (checked on the presence and comment paths)", () => {
        const presence = readFileSync(new URL("43-presence.js", CLIENT), "utf8");
        const comments = readFileSync(new URL("22-comments.js", CLIENT), "utf8");
        expect(presence).toMatch(/title="\$\{esc\(nm\)\}"/);
        expect(comments).toMatch(/<b>\$\{esc\(whoName\(c\.by\)\)\}<\/b>/);
    });
});
