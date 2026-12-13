import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { relatedPages, RELATED_DEFAULT } from "../src/page-related.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

// Fixture (every id is created in beforeAll). Spaces: S (the reader reads it), T (the reader has no access), A (archived).
// Pages in S, all of them sharing or not sharing the tag "оплата" with the source "src":
//   tagged   shares the tag                         titled   same words in the title only
//   unrelated nothing in common                     hidden   shares the tag, the reader has no grant on it
//   deleted  shares the tag, then deleted           draft    shares the tag, a draft of the admin
//   big      the source of the count test; its 40 neighbours carry the tag "масове"
// Pages in T and A share the tag as well and must never be listed for the reader.

const PASSWORD = "password-123";
const ORIGIN = "http://localhost:80";
const PAGE_NOT_FOUND = { error: { code: "not_found", message: "Сторінку не знайдено" } };

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let seq = 0;

interface Human {
    id: string;
    cookie: string;
    actor: Actor;
}

let S: SpaceDto;
let T: SpaceDto;
let A: SpaceDto;
let src: PageDto;
let big: PageDto;
let tagged: PageDto;
let titled: PageDto;
let unrelated: PageDto;
let hidden: PageDto;
let deleted: PageDto;
let draft: PageDto;
let otherSpace: PageDto;
let archived: PageDto;
let reader: Human;
let outsider: Human;
let adminCookie: string;
let agentToken: string;

function call(method: string, url: string, auth: { cookie?: string; token?: string } = {}, opts: { payload?: unknown; origin?: string } = {}) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    if (opts.origin) headers.origin = opts.origin;
    return app.inject({ method: method as "GET", url, headers, payload: opts.payload as string | undefined });
}

async function login(email: string, password: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", {}, { payload: { email, password } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return match ? `wrz_session=${match[1]}` : "";
}

async function makeHuman(name: string): Promise<Human> {
    const id = newId();
    const email = `r${++seq}${Date.now().toString(36)}@related.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [id, email, name, await hashPassword(PASSWORD)]);
    return { id, cookie: await login(email, PASSWORD), actor: { type: "user", id, name, email, isAdmin: false } };
}

const spaceGrant = (spaceId: string, principalId: string, level: Level) =>
    svc.setGrant(admin, { resourceType: "space", resourceId: spaceId, principalType: "user", principalId, level });

const idsOf = (rows: { id: string }[]): string[] => rows.map((r) => r.id);

/** Related pages of a page, read through the HTTP route as the given person. */
async function relatedOver(pageId: string, auth: { cookie?: string; token?: string }, query = "") {
    return call("GET", `/api/pages/${pageId}/related${query}`, auth);
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@related.test",
        "Адмін",
        await hashPassword(PASSWORD),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@related.test", isAdmin: true };
    app = await buildApp({ db, services: svc });
    adminCookie = await login("admin@related.test", PASSWORD);

    S = await svc.createSpace(admin, { key: "RS", name: "Основний" });
    T = await svc.createSpace(admin, { key: "RT", name: "Чужий" });
    A = await svc.createSpace(admin, { key: "RA", name: "Архівний" });

    src = await svc.createPage(admin, { spaceId: S.id, title: "Тарифи", contentMd: "Опис тарифних планів для команд.", tags: ["оплата"] });
    tagged = await svc.createPage(admin, { spaceId: S.id, title: "Рахунки", contentMd: "Як виставити рахунок клієнту.", tags: ["оплата"] });
    titled = await svc.createPage(admin, { spaceId: S.id, title: "Тарифи для команд", contentMd: "Ціни та знижки.", tags: [] });
    unrelated = await svc.createPage(admin, { spaceId: S.id, title: "Погода", contentMd: "Сьогодні сонячно.", tags: ["прогноз"] });
    hidden = await svc.createPage(admin, { spaceId: S.id, title: "Тарифи секретні", contentMd: "Закрито.", tags: ["оплата"] });
    deleted = await svc.createPage(admin, { spaceId: S.id, title: "Тарифи старі", contentMd: "Минулі ціни.", tags: ["оплата"] });
    draft = await svc.createPage(admin, { spaceId: S.id, title: "Тарифи чернетка", contentMd: "Ще пишу.", tags: ["оплата"], status: "draft" });
    otherSpace = await svc.createPage(admin, { spaceId: T.id, title: "Тарифи клієнтам", contentMd: "Для іншого простору.", tags: ["оплата"] });
    archived = await svc.createPage(admin, { spaceId: A.id, title: "Тарифи архів", contentMd: "Давні ціни.", tags: ["оплата"] });
    await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [A.id]);

    big = await svc.createPage(admin, { spaceId: S.id, title: "Масовий розділ", contentMd: "Порівняння.", tags: ["масове"] });
    for (let i = 0; i < 40; i++) {
        await svc.createPage(admin, { spaceId: S.id, title: `Запис масовий ${i}`, contentMd: `Текст запису ${i}.`, tags: ["масове"] });
    }

    reader = await makeHuman("Читач");
    outsider = await makeHuman("Сторонній");
    await spaceGrant(S.id, reader.id, "read");
    await spaceGrant(T.id, outsider.id, "read");
    await svc.setGrant(admin, { resourceType: "page", resourceId: hidden.id, principalType: "user", principalId: reader.id, level: "none" });

    const agentRecord = await svc.createAgent(admin, { name: `related-agent-${++seq}` });
    await svc.setGrant(admin, { resourceType: "space", resourceId: S.id, principalType: "agent", principalId: agentRecord.id, level: "read" });
    const minted = await svc.createToken(admin, agentRecord.id, { name: "main", maxLevel: "read", spaceIds: [S.id], pageIds: null, tools: null });
    if (!(await agentFromToken(db, minted.token))) throw new Error("токен агента не розпізнано");
    agentToken = minted.token;

    await svc.deletePage(admin, deleted.id);
    await flushSearchIndex();
}, 120_000);

afterAll(async () => {
    await app?.close();
});

describe("GET /api/pages/:id/related", () => {
    it("lists pages that share a tag first, then pages with similar titles", async () => {
        const res = await relatedOver(src.id, { cookie: reader.cookie });
        expect(res.statusCode).toBe(200);
        const ids = idsOf(res.json());
        expect(ids[0]).toBe(tagged.id);
        expect(ids).toContain(titled.id);
        expect(ids.indexOf(tagged.id)).toBeLessThan(ids.indexOf(titled.id));
    });

    it("returns the fields the footer shows", async () => {
        const row = (await relatedOver(src.id, { cookie: reader.cookie })).json().find((r: { id: string }) => r.id === tagged.id);
        expect(row).toEqual({
            id: tagged.id,
            title: "Рахунки",
            spaceId: S.id,
            spaceKey: "RS",
            spaceName: "Основний",
            updatedAt: expect.any(String),
        });
    });

    it("never lists the page itself, unrelated pages, pages the reader cannot read, deleted or archived pages, or someone's draft", async () => {
        const ids = idsOf((await relatedOver(src.id, { cookie: reader.cookie })).json());
        expect(ids).not.toContain(src.id);
        for (const page of [unrelated, hidden, deleted, otherSpace, archived, draft]) expect(ids).not.toContain(page.id);
    });

    it("shows a draft to its owner only", async () => {
        const adminIds = idsOf((await relatedOver(src.id, { cookie: adminCookie })).json());
        expect(adminIds).toContain(draft.id);
        expect(adminIds).toContain(hidden.id);
        expect(adminIds).not.toContain(archived.id);
        const agentIds = idsOf((await relatedOver(src.id, { token: agentToken })).json());
        expect(agentIds).toContain(tagged.id);
        expect(agentIds).not.toContain(draft.id);
    });

    it("answers 404 for a page the actor cannot read, and for a deleted page", async () => {
        expect((await relatedOver(hidden.id, { cookie: reader.cookie })).json()).toEqual(PAGE_NOT_FOUND);
        expect((await relatedOver(otherSpace.id, { cookie: reader.cookie })).statusCode).toBe(404);
        expect((await relatedOver(deleted.id, { cookie: reader.cookie })).statusCode).toBe(404);
        expect((await relatedOver(src.id, { cookie: outsider.cookie })).statusCode).toBe(404);
    });

    it("gives at most the requested number, five by default, and refuses a limit outside 1 to 10", async () => {
        expect(RELATED_DEFAULT).toBe(5);
        expect(idsOf((await relatedOver(big.id, { cookie: reader.cookie })).json())).toHaveLength(5);
        expect(idsOf((await relatedOver(big.id, { cookie: reader.cookie }, "?limit=2")).json())).toHaveLength(2);
        expect((await relatedOver(big.id, { cookie: reader.cookie }, "?limit=0")).statusCode).toBe(400);
        expect((await relatedOver(big.id, { cookie: reader.cookie }, "?limit=11")).statusCode).toBe(400);
    });

    it("needs a signed-in session", async () => {
        expect((await call("GET", `/api/pages/${src.id}/related`)).statusCode).toBe(401);
    });

    it("keeps the number of database queries the same however many pages are related", async () => {
        const counted = { n: 0 };
        const counting: Db = {
            query: (sql, params) => {
                counted.n++;
                return db.query(sql, params);
            },
            one: (sql, params) => {
                counted.n++;
                return db.one(sql, params);
            },
            tx: (fn) => db.tx(fn),
            close: () => db.close(),
            inTx: db.inTx,
        };
        // Warm the caches once for each page, then count a read with 2 candidates and one with 40.
        await relatedPages(counting, reader.actor, src.id);
        await relatedPages(counting, reader.actor, big.id);
        counted.n = 0;
        const few = await relatedPages(counting, reader.actor, src.id);
        const fewCount = counted.n;
        counted.n = 0;
        const many = await relatedPages(counting, reader.actor, big.id, 10);
        const manyCount = counted.n;
        expect(few.length).toBeGreaterThan(0);
        expect(many).toHaveLength(10);
        expect(manyCount).toBe(fewCount);
        expect(manyCount).toBeLessThanOrEqual(4);
    });

    it("is not crowded out by a big space the reader cannot read", async () => {
        // A source of its own, with its own tag, so no cached candidates of the other tests are reused. The closed pages
        // match better (title and tag) and are more than the 60 candidates that are kept.
        const own = await svc.createPage(admin, { spaceId: S.id, title: "Інструкція витяг", contentMd: "Витяг.", tags: ["витяг-тест"] });
        const open = await svc.createPage(admin, { spaceId: S.id, title: "Сусідня нотатка", contentMd: "Нотатка.", tags: ["витяг-тест"] });
        const closedSpace = await svc.createSpace(admin, { key: "RC", name: "Закритий великий" });
        for (let i = 0; i < 65; i++) {
            await svc.createPage(admin, { spaceId: closedSpace.id, title: `Інструкція витяг ${i}`, contentMd: `Закрито ${i}.`, tags: ["витяг-тест"] });
        }
        await flushSearchIndex();
        const listed = idsOf((await relatedOver(own.id, { cookie: reader.cookie })).json());
        expect(listed).toEqual([open.id]);
        // A person who reads the closed space as well sees its pages first (they match better), the open one after.
        const insider = await makeHuman("Свій");
        await spaceGrant(S.id, insider.id, "read");
        await spaceGrant(closedSpace.id, insider.id, "read");
        const insiderList = idsOf((await relatedOver(own.id, { cookie: insider.cookie }, "?limit=10")).json());
        expect(insiderList).toHaveLength(10);
        expect(insiderList).not.toContain(own.id);
    });

    it("drops a page at once when it is deleted or its grant is taken away, though the candidates are cached", async () => {
        expect(idsOf((await relatedOver(src.id, { cookie: reader.cookie })).json())).toContain(tagged.id);
        await svc.setGrant(admin, { resourceType: "page", resourceId: tagged.id, principalType: "user", principalId: reader.id, level: "none" });
        expect(idsOf((await relatedOver(src.id, { cookie: reader.cookie })).json())).not.toContain(tagged.id);

        expect(idsOf((await relatedOver(src.id, { cookie: reader.cookie })).json())).toContain(titled.id);
        await svc.deletePage(admin, titled.id);
        expect(idsOf((await relatedOver(src.id, { cookie: reader.cookie })).json())).not.toContain(titled.id);
    });
});
