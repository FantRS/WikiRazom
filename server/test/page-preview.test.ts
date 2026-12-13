import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { cutAtWord, PREVIEW_CACHE_TTL_MS, PREVIEW_EXCERPT_CHARS, previewExcerpt } from "../src/routes/page-preview.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

// Fixture: S1 is the reader's space (edit), S2 is not granted to the reader. The agent reads S1 only.
// Every page below is created in beforeAll, except the ones a test makes for itself.

const PASSWORD = "password-123";
const READER_NAME = "Читач";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let s1: SpaceDto;
let s2: SpaceDto;
let vstup: PageDto;
let longPage: PageDto;
let htmlTitle: PageDto;
let chartPage: PageDto;
let draftS1: PageDto;
let draftS2: PageDto;
let secretS2: PageDto;
let gone: PageDto;
let readerCookie: string;
let agentToken: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const spaceKey = (prefix: string): string => `${prefix}${++seq}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

async function call(method: string, url: string, auth: { cookie?: string; token?: string } = {}, payload?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method: method as "GET", url, headers, payload: payload as string | undefined });
}

const previewOf = (id: string, auth: { cookie?: string; token?: string } = { cookie: readerCookie }) =>
    call("GET", `/api/pages/${encodeURIComponent(id)}/preview`, auth);

async function login(email: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", {}, { email, password: PASSWORD });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return match ? `wrz_session=${match[1]}` : "";
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@preview.test",
        "Адмін",
        await hashPassword(PASSWORD),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@preview.test", isAdmin: true };
    app = await buildApp({ db, services: svc });

    s1 = await svc.createSpace(admin, { key: spaceKey("PV"), name: "Документація" });
    s2 = await svc.createSpace(admin, { key: spaceKey("PW"), name: "Таємний" });

    vstup = await svc.createPage(admin, {
        spaceId: s1.id,
        title: "Вступ",
        contentMd: "# Вступ\n\nЦе **важливо** і [посилання](https://example.com) тут.\n\n```js\nconst secret = 1;\n```\n",
    });
    longPage = await svc.createPage(admin, {
        spaceId: s1.id,
        title: "Довгий текст",
        contentMd: Array.from({ length: 60 }, (_, i) => `слово${i}`).join(" ") + ".",
    });
    htmlTitle = await svc.createPage(admin, { spaceId: s1.id, title: '<img src=x onerror="alert(1)">', contentMd: "Текст зі сторонньою назвою." });
    chartPage = await svc.createPage(admin, {
        spaceId: s1.id,
        title: "Графіки",
        contentMd: [
            "Підсумок кварталу.",
            "",
            "```chart",
            '{"type":"bar","labels":["Січ","Лют"],"series":[{"name":"Продажі","values":[11,22]}]}',
            "```",
            "",
            "> [!NOTE]",
            "> Важлива примітка.",
            "",
            "```mermaid",
            "graph TD; A-->B",
            "```",
            "",
            "```",
            "незакритий блок коду",
        ].join("\n"),
    });
    draftS1 = await svc.createPage(admin, { spaceId: s1.id, title: "Чернетка S1", contentMd: "Ще в роботі.", status: "draft" });
    draftS2 = await svc.createPage(admin, { spaceId: s2.id, title: "Чернетка S2", contentMd: "Таємна чернетка.", status: "draft" });
    secretS2 = await svc.createPage(admin, { spaceId: s2.id, title: "Секрет S2", contentMd: "SEKRET-S2 таємний вміст." });
    gone = await svc.createPage(admin, { spaceId: s1.id, title: "Видалена", contentMd: "Колись тут був текст." });
    await svc.deletePage(admin, gone.id);

    const readerId = newId();
    const readerEmail = `${uid("r")}@preview.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [readerId, readerEmail, READER_NAME, await hashPassword(PASSWORD)]);
    readerCookie = await login(readerEmail);
    await svc.setGrant(admin, { resourceType: "space", resourceId: s1.id, principalType: "user", principalId: readerId, level: "edit" });

    const agent = await svc.createAgent(admin, { name: uid("agent") });
    const minted = await svc.createToken(admin, agent.id, { name: "main", maxLevel: "read", spaceIds: [s1.id], pageIds: null, tools: null });
    if (!(await agentFromToken(db, minted.token))) throw new Error("токен агента не розпізнано");
    agentToken = minted.token;
    await svc.setGrant(admin, { resourceType: "space", resourceId: s1.id, principalType: "agent", principalId: agent.id, level: "read" });
});

afterAll(async () => {
    await app?.close();
});

describe("who can see a preview", () => {
    it("answers one 404 for a missing, a deleted and an unreadable page, the same as GET /api/pages/:id", async () => {
        const missing = await previewOf("no-such-page");
        const deleted = await previewOf(gone.id);
        const unreadable = await previewOf(secretS2.id);
        expect(missing.statusCode).toBe(404);
        expect(deleted.statusCode).toBe(404);
        expect(unreadable.statusCode).toBe(404);
        expect(deleted.body).toBe(missing.body);
        expect(unreadable.body).toBe(missing.body);

        const direct = await call("GET", `/api/pages/${secretS2.id}`, { cookie: readerCookie });
        expect(direct.statusCode).toBe(404);
        expect(unreadable.body).toBe(direct.body);
    });

    it("answers 404, not a server error, for an implausibly long id", async () => {
        const res = await previewOf("x".repeat(300));
        expect(res.statusCode).toBe(404);
    });

    it("shows a draft to those who can read its space and to nobody else", async () => {
        expect((await previewOf(draftS1.id)).statusCode).toBe(200);
        expect((await previewOf(draftS1.id, { token: agentToken })).statusCode).toBe(200);
        expect((await previewOf(draftS2.id)).statusCode).toBe(404);
        expect((await previewOf(draftS2.id, { token: agentToken })).statusCode).toBe(404);
    });

    it("refuses an agent token for a space outside its scope, as the page read does", async () => {
        expect((await previewOf(secretS2.id, { token: agentToken })).statusCode).toBe(404);
    });
});

describe("what a preview holds", () => {
    it("names the page, its space, its owner and the time of the last change", async () => {
        const res = await previewOf(vstup.id);
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body).toMatchObject({ id: vstup.id, title: "Вступ", spaceId: s1.id, spaceKey: s1.key, spaceName: "Документація" });
        expect(typeof body.updatedAt).toBe("string");
        expect(Number.isNaN(Date.parse(body.updatedAt))).toBe(false);
        expect(body.owner === null || (typeof body.owner.name === "string" && typeof body.owner.type === "string")).toBe(true);
        expect(body).not.toHaveProperty("contentMd");
    });

    it("gives the excerpt as plain text: no heading, emphasis, link target or code", async () => {
        const body = (await previewOf(vstup.id)).json();
        expect(body.excerpt).toBe("Це важливо і посилання тут.");
        expect(body.excerpt).not.toContain("secret");
        expect(body.excerpt).not.toContain("#");
        expect(body.excerpt).not.toContain("**");
        expect(body.excerpt).not.toContain("```");
        expect(body.excerpt).not.toContain("https://");
    });

    it("leaves chart, diagram and unclosed code out of the excerpt, and keeps the text of a callout", async () => {
        const body = (await previewOf(chartPage.id)).json();
        expect(body.excerpt).toBe("Підсумок кварталу. Важлива примітка.");
        expect(body.excerpt).not.toContain("labels");
        expect(body.excerpt).not.toContain("graph TD");
        expect(body.excerpt).not.toContain("незакритий");
        expect(body.excerpt).not.toContain("[!NOTE]");
    });

    it("cuts a long text to at most 180 characters at a word, with an ellipsis", async () => {
        const excerpt = (await previewOf(longPage.id)).json().excerpt as string;
        const chars = [...excerpt];
        expect(chars.length).toBeLessThanOrEqual(PREVIEW_EXCERPT_CHARS);
        expect(chars.length).toBeGreaterThan(PREVIEW_EXCERPT_CHARS - 20);
        expect(excerpt.endsWith("…")).toBe(true);
        // The cut falls on a word: the last word before the ellipsis is whole.
        expect(/слово\d+…$/.test(excerpt)).toBe(true);
    });

    it("returns a title with HTML in it as plain text, unchanged", async () => {
        const body = (await previewOf(htmlTitle.id)).json();
        expect(body.title).toBe('<img src=x onerror="alert(1)">');
    });

    it("serves the new excerpt after the page changes, and the old one until then", async () => {
        const page = await svc.createPage(admin, { spaceId: s1.id, title: "Зміна", contentMd: "Перша версія." });
        expect((await previewOf(page.id)).json().excerpt).toBe("Перша версія.");
        const updated = await svc.updatePage(admin, page.id, { baseVersion: page.version, contentMd: "Друга версія." });
        expect(updated.version).toBeGreaterThan(page.version);
        expect((await previewOf(page.id)).json().excerpt).toBe("Друга версія.");
    });

    it("does not read the space again for a version it has already described", async () => {
        const page = await svc.createPage(admin, { spaceId: s1.id, title: "Кеш", contentMd: "Тіло для кешу." });
        const getSpace = vi.spyOn(svc, "getSpace");
        try {
            const first = await previewOf(page.id);
            expect(first.statusCode).toBe(200);
            expect(getSpace).toHaveBeenCalledTimes(1);

            const second = await previewOf(page.id, { token: agentToken });
            expect(second.statusCode).toBe(200);
            expect(getSpace).toHaveBeenCalledTimes(1);
            expect(second.json()).toEqual(first.json());
        } finally {
            getSpace.mockRestore();
        }
    });
});

describe("preview cache and a renamed space", () => {
    it("shows the new space name once the cached entry is a minute old, though the page did not change", async () => {
        const page = await svc.createPage(admin, { spaceId: s1.id, title: "Назва простору", contentMd: "Тіло." });
        const before = (await previewOf(page.id)).json();
        expect(before.spaceName).toBe(s1.name);
        await svc.updateSpace(admin, s1.id, { name: "Перейменований простір" });
        const realNow = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(realNow + PREVIEW_CACHE_TTL_MS + 1);
        try {
            expect((await previewOf(page.id)).json().spaceName).toBe("Перейменований простір");
        } finally {
            clock.mockRestore();
            await svc.updateSpace(admin, s1.id, { name: s1.name });
        }
    });
});

describe("previewExcerpt", () => {
    it("drops a leading heading that repeats the title, and keeps any other", () => {
        expect(previewExcerpt("# Вступ\n\nТекст.", "Вступ")).toBe("Текст.");
        expect(previewExcerpt("# Інше\n\nТекст.", "Вступ")).toBe("Інше Текст.");
    });

    it("removes a fence of any language, including one that never closes", () => {
        expect(previewExcerpt("Перед.\n\n```python\nprint(1)\n```\n\nПісля.")).toBe("Перед. Після.");
        expect(previewExcerpt("Перед.\n\n~~~\nбез кінця")).toBe("Перед.");
    });

    it("leaves no Markdown marks in the text", () => {
        const text = previewExcerpt("## Розділ\n\n**Жирний** і `код` та > цитата\n\n- пункт");
        expect(text).not.toMatch(/[#*`]/);
        expect(text).not.toContain("```");
    });

    it("cuts by code points, so an emoji is never split", () => {
        const out = cutAtWord("😀".repeat(300));
        expect([...out].length).toBe(PREVIEW_EXCERPT_CHARS);
        expect(out.endsWith("…")).toBe(true);
    });

    it("keeps a short text whole", () => {
        expect(cutAtWord("Коротко.")).toBe("Коротко.");
        expect(cutAtWord("x".repeat(PREVIEW_EXCERPT_CHARS))).toBe("x".repeat(PREVIEW_EXCERPT_CHARS));
    });
});
