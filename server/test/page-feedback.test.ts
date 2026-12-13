import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { buildApp } from "../src/http.js";
import { CROSS_SITE_MESSAGE } from "../src/origin.js";
import { cleanNote, FEEDBACK_NOTE_CHARS } from "../src/page-feedback.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

// Fixture (every id is created in beforeAll). One space, and in it:
//   pub    published page for the write tests
//   sum    page for the read and totals tests (answers are set in beforeAll of that block)
//   hidden page the reader has no access to; gone: deleted; owned: its owner is the "owner" user
// People: reader (read), editor (edit), owner (read, owns "owned"), outsider (no access). Agent: read, token scoped to the space.

const PASSWORD = "password-123";
const ORIGIN = "http://localhost:80";
const PAGE_NOT_FOUND = { error: { code: "not_found", message: "Сторінку не знайдено" } };
const NO_PAGE = "00000000-0000-0000-0000-000000000000";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let adminCookie: string;
let seq = 0;

interface Human {
    id: string;
    cookie: string;
    actor: Actor;
}

interface Auth {
    cookie?: string;
    token?: string;
}

let space: SpaceDto;
let pub: PageDto;
let sum: PageDto;
let hidden: PageDto;
let gone: PageDto;
let owned: PageDto;
let reader: Human;
let editor: Human;
let owner: Human;
let outsider: Human;
let agentToken: string;

function call(method: string, url: string, auth: Auth = {}, opts: { payload?: unknown; origin?: string } = {}) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    if (opts.origin) headers.origin = opts.origin;
    return app.inject({ method: method as "GET", url, headers, payload: opts.payload as string | undefined });
}

/** A write from the browser: same origin, as the page sends it. */
const write = (method: string, url: string, auth: Auth, payload?: unknown) => call(method, url, auth, { origin: ORIGIN, payload });

async function login(email: string, password: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", {}, { payload: { email, password } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return match ? `wrz_session=${match[1]}` : "";
}

async function makeHuman(name: string): Promise<Human> {
    const id = newId();
    const email = `f${++seq}${Date.now().toString(36)}@feedback.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [id, email, name, await hashPassword(PASSWORD)]);
    return { id, cookie: await login(email, PASSWORD), actor: { type: "user", id, name, email, isAdmin: false } };
}

const grant = (principalId: string, level: Level) =>
    svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId, level });

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@feedback.test",
        "Адмін",
        await hashPassword(PASSWORD),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@feedback.test", isAdmin: true };
    app = await buildApp({ db, services: svc });
    adminCookie = await login("admin@feedback.test", PASSWORD);

    space = await svc.createSpace(admin, { key: "FB", name: "Відгуки" });
    pub = await svc.createPage(admin, { spaceId: space.id, title: "Тарифи", contentMd: "Текст про тарифи." });
    sum = await svc.createPage(admin, { spaceId: space.id, title: "Підсумки", contentMd: "Текст для підсумків." });
    hidden = await svc.createPage(admin, { spaceId: space.id, title: "Таємне", contentMd: "Секрет." });
    gone = await svc.createPage(admin, { spaceId: space.id, title: "Видалене", contentMd: "Текст." });
    owned = await svc.createPage(admin, { spaceId: space.id, title: "Моя сторінка", contentMd: "Текст моєї сторінки." });

    reader = await makeHuman("Читач");
    editor = await makeHuman("Редактор");
    owner = await makeHuman("Власник");
    outsider = await makeHuman("Сторонній");
    await grant(reader.id, "read");
    await grant(editor.id, "edit");
    await grant(owner.id, "read");
    await svc.setGrant(admin, { resourceType: "page", resourceId: hidden.id, principalType: "user", principalId: reader.id, level: "none" });
    await svc.updatePage(admin, owned.id, { baseVersion: owned.version, ownerId: owner.id });

    const agentRecord = await svc.createAgent(admin, { name: `feedback-agent-${++seq}` });
    await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "agent", principalId: agentRecord.id, level: "read" });
    const minted = await svc.createToken(admin, agentRecord.id, { name: "main", maxLevel: "read", spaceIds: [space.id], pageIds: null, tools: null });
    if (!(await agentFromToken(db, minted.token))) throw new Error("токен агента не розпізнано");
    agentToken = minted.token;

    await svc.deletePage(admin, gone.id);
}, 120_000);

afterAll(async () => {
    await app?.close();
});

describe("PUT /api/pages/:id/feedback", () => {
    it("stores a reader's answer and returns it; a second answer replaces the first", async () => {
        const first = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: reader.cookie }, { helpful: true });
        expect(first.statusCode).toBe(200);
        expect(first.json()).toEqual({ mine: { helpful: true, comment: "" }, summary: null });

        const second = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: reader.cookie }, { helpful: false, comment: "Бракує прикладів" });
        expect(second.json()).toEqual({ mine: { helpful: false, comment: "Бракує прикладів" }, summary: null });

        const rows = await db.query("SELECT helpful, comment, page_version FROM page_feedback WHERE page_id = $1 AND user_id = $2", [pub.id, reader.id]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ helpful: false, comment: "Бракує прикладів", page_version: pub.version });
    });

    it("cleans the note: control characters go, line breaks and tabs stay, the note is cut to the limit", async () => {
        const messy = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: editor.cookie }, { helpful: false, comment: "Перший\u0007 рядок\u0000\r\nДругий\tрядок  " });
        expect(messy.json().mine.comment).toBe("Перший рядок\nДругий\tрядок");

        const long = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: editor.cookie }, { helpful: false, comment: "😀".repeat(600) });
        expect([...(long.json().mine.comment as string)]).toHaveLength(FEEDBACK_NOTE_CHARS);
    });

    it("refuses a body that is not valid", async () => {
        const res = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: reader.cookie }, { helpful: "так" });
        expect(res.statusCode).toBe(400);
    });

    it("answers 404 to a reader without access, to a hidden or deleted page, and to a missing id; writes nothing", async () => {
        const out = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: outsider.cookie }, { helpful: true });
        expect(out.statusCode).toBe(404);
        expect(out.json()).toEqual(PAGE_NOT_FOUND);

        expect((await write("PUT", `/api/pages/${hidden.id}/feedback`, { cookie: reader.cookie }, { helpful: true })).statusCode).toBe(404);
        expect((await write("PUT", `/api/pages/${gone.id}/feedback`, { cookie: reader.cookie }, { helpful: true })).statusCode).toBe(404);
        expect((await write("PUT", `/api/pages/${NO_PAGE}/feedback`, { cookie: reader.cookie }, { helpful: true })).statusCode).toBe(404);

        const rows = await db.query("SELECT 1 FROM page_feedback WHERE user_id = $1", [outsider.id]);
        expect(rows).toHaveLength(0);
    });

    it("refuses agents with 403, and writes no answer for them", async () => {
        const before = await db.query("SELECT user_id, helpful FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [pub.id]);
        const res = await write("PUT", `/api/pages/${pub.id}/feedback`, { token: agentToken }, { helpful: true });
        expect(res.statusCode).toBe(403);
        expect(await db.query("SELECT user_id, helpful FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [pub.id])).toEqual(before);
    });

    it("refuses a write sent from another site with 403, and writes nothing", async () => {
        const before = await db.query("SELECT user_id, helpful FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [pub.id]);
        const res = await call("PUT", `/api/pages/${pub.id}/feedback`, { cookie: reader.cookie }, { origin: "https://evil.example", payload: { helpful: false } });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: { code: "forbidden", message: CROSS_SITE_MESSAGE } });
        expect(await db.query("SELECT user_id, helpful FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [pub.id])).toEqual(before);
    });

    it("needs a signed-in session", async () => {
        expect((await call("GET", `/api/pages/${pub.id}/feedback`)).statusCode).toBe(401);
    });

    it("limits a person to 30 answers a minute and says when to try again; other people are not affected", async () => {
        const burst = await makeHuman("Швидкий");
        await grant(burst.id, "read");
        for (let i = 0; i < 30; i++) {
            const ok = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: burst.cookie }, { helpful: i % 2 === 0 });
            expect(ok.statusCode).toBe(200);
        }
        const refused = await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: burst.cookie }, { helpful: true });
        expect(refused.statusCode).toBe(429);
        expect(Number(refused.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        expect((await write("PUT", `/api/pages/${pub.id}/feedback`, { cookie: reader.cookie }, { helpful: true })).statusCode).toBe(200);
    });
});

describe("GET /api/pages/:id/feedback", () => {
    beforeAll(async () => {
        // Reader: a note. Editor: a different answer with a different note. Neither note may reach the other person.
        await write("PUT", `/api/pages/${sum.id}/feedback`, { cookie: reader.cookie }, { helpful: false, comment: "Бракує прикладів" });
        await write("PUT", `/api/pages/${sum.id}/feedback`, { cookie: editor.cookie }, { helpful: true, comment: "Є приклади" });
    });

    it("gives a reader their own answer, no totals, and nobody else's note", async () => {
        const res = await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: reader.cookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ mine: { helpful: false, comment: "Бракує прикладів" }, summary: null });
        expect(res.body).not.toContain("Є приклади");
    });

    it("gives an agent no answer of its own and no totals", async () => {
        const res = await call("GET", `/api/pages/${sum.id}/feedback`, { token: agentToken });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ mine: null, summary: null });
    });

    it("shows totals to editors and admins, and never the notes of other people", async () => {
        const editorRes = await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: editor.cookie });
        expect(editorRes.json()).toEqual({ mine: { helpful: true, comment: "Є приклади" }, summary: { helpful: 1, notHelpful: 1 } });
        expect(editorRes.body).not.toContain("Бракує прикладів");

        const adminRes = await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: adminCookie });
        expect(adminRes.json().summary).toEqual({ helpful: 1, notHelpful: 1 });
        expect(adminRes.body).not.toContain("Бракує прикладів");
    });

    it("shows totals to the page owner, who has only read access", async () => {
        await write("PUT", `/api/pages/${owned.id}/feedback`, { cookie: reader.cookie }, { helpful: true });
        const res = await call("GET", `/api/pages/${owned.id}/feedback`, { cookie: owner.cookie });
        expect(res.json()).toEqual({ mine: null, summary: { helpful: 1, notHelpful: 0 } });
    });

    it("answers 404 to a page the actor cannot read", async () => {
        expect((await call("GET", `/api/pages/${hidden.id}/feedback`, { cookie: reader.cookie })).statusCode).toBe(404);
        expect((await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: outsider.cookie })).statusCode).toBe(404);
    });
});

describe("DELETE /api/pages/:id/feedback", () => {
    it("removes the person's own answer, twice without an error", async () => {
        expect((await write("DELETE", `/api/pages/${sum.id}/feedback`, { cookie: reader.cookie })).statusCode).toBe(204);
        expect((await write("DELETE", `/api/pages/${sum.id}/feedback`, { cookie: reader.cookie })).statusCode).toBe(204);
        const after = await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: reader.cookie });
        expect(after.json().mine).toBeNull();
        // The editor's answer is untouched.
        const editorRes = await call("GET", `/api/pages/${sum.id}/feedback`, { cookie: editor.cookie });
        expect(editorRes.json().summary).toEqual({ helpful: 1, notHelpful: 0 });
    });

    it("refuses agents with 403, and removes nothing", async () => {
        const before = await db.query("SELECT user_id FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [sum.id]);
        expect(before.length).toBeGreaterThan(0);
        expect((await write("DELETE", `/api/pages/${sum.id}/feedback`, { token: agentToken })).statusCode).toBe(403);
        expect(await db.query("SELECT user_id FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [sum.id])).toEqual(before);
    });

    it("refuses a delete sent from another site with 403, and removes nothing", async () => {
        const before = await db.query("SELECT user_id FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [sum.id]);
        const res = await call("DELETE", `/api/pages/${sum.id}/feedback`, { cookie: editor.cookie }, { origin: "https://evil.example" });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: { code: "forbidden", message: CROSS_SITE_MESSAGE } });
        expect(await db.query("SELECT user_id FROM page_feedback WHERE page_id = $1 ORDER BY user_id", [sum.id])).toEqual(before);
    });
});

describe("cleanNote", () => {
    it("keeps tabs and line breaks, drops other control characters, and trims", () => {
        expect(cleanNote("  a\u0001b\r\nc\td\u009f  ")).toBe("ab\nc\td");
    });
});
