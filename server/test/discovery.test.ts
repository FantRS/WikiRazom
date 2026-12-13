import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import {
    clampLimit,
    DISCOVERY_MAX,
    EXCERPT_CHARS,
    excerptOf,
    listFavorites,
    pageNeighbours,
    recentChanges,
    VIEW_THROTTLE_MINUTES,
} from "../src/discovery.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

// Fixture (S1 is the reader's space; every id below is created in beforeAll):
//   S1 Документація   vstup (root)  ├─ start, dovidka          procesy (root) ├─ zvit (hidden for reader and agent), arhiv
//                     chern (root, draft owned by admin)
//   S2 Таємний        s2page: no grant for the reader, invisible to them
//   S3 Старий         s3page: reader has read here; archived by one test at the end
//   Reader: edit on S1, read on S3, none on zvit. Agent: read on S1 and S3, token scoped to S1, none on zvit.

const PASSWORD = "password-123";
const ORIGIN = "http://localhost:80";
const PAGE_MISSING = { error: { code: "not_found", message: "Сторінку не знайдено" } };

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let adminCookie: string;
let adminId: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const spaceKey = (prefix: string): string => `${prefix}${++seq}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

interface Human {
    id: string;
    name: string;
    cookie: string;
    actor: Actor;
}

interface Fixture {
    s1: SpaceDto;
    s2: SpaceDto;
    s3: SpaceDto;
    vstup: PageDto;
    start: PageDto;
    dovidka: PageDto;
    procesy: PageDto;
    zvit: PageDto;
    arhiv: PageDto;
    chern: PageDto;
    s2page: PageDto;
    s3page: PageDto;
    reader: Human;
    agent: { id: string; token: string; actor: Actor };
}

let F: Fixture;

interface Auth {
    cookie?: string;
    token?: string;
}

function call(method: string, url: string, auth: Auth = {}, opts: { payload?: unknown; origin?: string } = {}) {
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
    const email = `${uid("h")}@discovery.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [id, email, name, await hashPassword(PASSWORD)]);
    return {
        id,
        name,
        cookie: await login(email, PASSWORD),
        actor: { type: "user", id, name, email, isAdmin: false },
    };
}

const minutesAgo = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();

async function setUpdated(pageId: string, minutes: number): Promise<void> {
    await db.query("UPDATE pages SET updated_at = $2 WHERE id = $1", [pageId, minutesAgo(minutes)]);
}

async function viewedAt(userId: string, pageId: string): Promise<number | undefined> {
    const row = await db.one<{ viewed_at: Date | string }>("SELECT viewed_at FROM page_views WHERE user_id = $1 AND page_id = $2", [userId, pageId]);
    return row === undefined ? undefined : new Date(row.viewed_at).getTime();
}

async function setViewed(userId: string, pageId: string, minutes: number): Promise<void> {
    await db.query("UPDATE page_views SET viewed_at = $3 WHERE user_id = $1 AND page_id = $2", [userId, pageId, minutesAgo(minutes)]);
}

async function setStarred(userId: string, pageId: string, minutes: number): Promise<void> {
    await db.query("UPDATE favorites SET created_at = $3 WHERE user_id = $1 AND page_id = $2", [userId, pageId, minutesAgo(minutes)]);
}

async function makeSpace(name: string): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: spaceKey("DS"), name });
}

async function makePage(actor: Actor, spaceId: string, title: string, contentMd: string, parentId?: string, status?: "draft" | "published"): Promise<PageDto> {
    return svc.createPage(actor, { spaceId, title, contentMd, parentId, status });
}

const idsOf = (rows: { pageId: string }[]): string[] => rows.map((r) => r.pageId);

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@discovery.test",
        "Адмін",
        await hashPassword(PASSWORD),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@discovery.test", isAdmin: true };
    // The functional reads below make far more discovery calls a minute than the default budget allows. The budget itself
    // is tested at the end of this file, on an app of its own.
    app = await buildApp({ db, services: svc, runtime: { expensiveBurst: 1000, expensivePerMinute: 6000 } });
    adminCookie = await login("admin@discovery.test", PASSWORD);

    const s1 = await makeSpace("Документація");
    const s2 = await makeSpace("Таємний");
    const s3 = await makeSpace("Старий");
    const vstup = await makePage(admin, s1.id, "Вступ", "# Вступ\n\nЦе **важливо** і [посилання](https://example.com) тут.");
    const start = await makePage(admin, s1.id, "Старт", "Перші кроки для нових людей.", vstup.id);
    const dovidka = await makePage(admin, s1.id, "Довідка", "Довідкові матеріали.", vstup.id);
    const procesy = await makePage(admin, s1.id, "Процеси", "Опис процесів команди.");
    const zvit = await makePage(admin, s1.id, "Звіт", "ТАЄМНИЙ-ЗВІТ лише для керівництва.", procesy.id);
    const arhiv = await makePage(admin, s1.id, "Архів", "Архівні записи.", procesy.id);
    const chern = await makePage(admin, s1.id, "Чернетка адміна", "Ще не готово.", undefined, "draft");
    const s2page = await makePage(admin, s2.id, "Секрет S2", "SEKRET-S2 таємний вміст.");
    const s3page = await makePage(admin, s3.id, "Старий розділ", "Старий текст розділу.");

    const reader = await makeHuman("Читач");
    const agentRecord = await svc.createAgent(admin, { name: uid("agent") });
    const minted = await svc.createToken(admin, agentRecord.id, { name: "main", maxLevel: "read", spaceIds: [s1.id], pageIds: null, tools: null });
    const agentActor = await agentFromToken(db, minted.token);
    if (!agentActor) throw new Error("токен агента не розпізнано");

    await svc.setGrant(admin, { resourceType: "space", resourceId: s1.id, principalType: "user", principalId: reader.id, level: "edit" });
    await svc.setGrant(admin, { resourceType: "page", resourceId: zvit.id, principalType: "user", principalId: reader.id, level: "none" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: s3.id, principalType: "user", principalId: reader.id, level: "read" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: s1.id, principalType: "agent", principalId: agentRecord.id, level: "read" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: s3.id, principalType: "agent", principalId: agentRecord.id, level: "read" });
    await svc.setGrant(admin, { resourceType: "page", resourceId: zvit.id, principalType: "agent", principalId: agentRecord.id, level: "none" });

    // Fixed times, so every ordering assertion is deterministic.
    await setUpdated(vstup.id, 50);
    await setUpdated(start.id, 40);
    await setUpdated(dovidka.id, 30);
    await setUpdated(procesy.id, 20);
    await setUpdated(s3page.id, 15);
    await setUpdated(arhiv.id, 10);
    await setUpdated(chern.id, 5);
    await setUpdated(zvit.id, 1);
    await setUpdated(s2page.id, 3);

    F = {
        s1,
        s2,
        s3,
        vstup,
        start,
        dovidka,
        procesy,
        zvit,
        arhiv,
        chern,
        s2page,
        s3page,
        reader,
        agent: { id: agentRecord.id, token: minted.token, actor: agentActor },
    };
}, 120_000);

afterAll(async () => {
    await flushSearchIndex();
    await app?.close();
    await db?.close();
});

// ---- recent changes ---------------------------------------------------------------------------

describe("recent changes", () => {
    it("lists readable published pages newest first, and no hidden, foreign or other people's draft pages", async () => {
        const res = await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie });
        expect(res.statusCode).toBe(200);
        expect(idsOf(res.json())).toEqual([F.arhiv.id, F.s3page.id, F.procesy.id, F.dovidka.id, F.start.id, F.vstup.id]);
        const all = res.body;
        for (const id of [F.zvit.id, F.chern.id, F.s2page.id]) expect(all).not.toContain(id);
    });

    it("returns the item shape: the space, the author of the latest revision, and a plain excerpt", async () => {
        const res = await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie });
        const item = (res.json() as Record<string, unknown>[]).find((i) => i.pageId === F.vstup.id) as Record<string, unknown>;
        expect(Object.keys(item).sort()).toEqual(
            ["excerpt", "icon", "pageId", "spaceIcon", "spaceId", "spaceKey", "spaceName", "title", "updatedAt", "updatedBy", "version"].sort(),
        );
        expect(item).toMatchObject({
            pageId: F.vstup.id,
            title: "Вступ",
            spaceId: F.s1.id,
            spaceKey: F.s1.key,
            spaceName: "Документація",
            spaceIcon: "",
            version: 1,
            updatedBy: { id: adminId, name: "Адмін", type: "user" },
        });
        // The "# Вступ" heading repeats the title, so the excerpt starts with the first paragraph.
        expect(item.excerpt).toBe("Це важливо і посилання https://example.com тут.");
        expect(Date.parse(item.updatedAt as string)).not.toBeNaN();
    });

    it("takes the updater from the latest revision, and keeps the excerpt within 160 characters", async () => {
        const long = "Слово довгого абзацу. ".repeat(60);
        const updated = await svc.updatePage(F.reader.actor, F.arhiv.id, { baseVersion: 1, contentMd: long, message: "оновлено" });
        expect(updated.version).toBe(2);
        const res = await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie });
        const item = (res.json() as { pageId: string; updatedBy: unknown; excerpt: string; version: number }[]).find((i) => i.pageId === F.arhiv.id);
        expect(item?.updatedBy).toEqual({ id: F.reader.id, name: "Читач", type: "user" });
        expect(item?.version).toBe(2);
        expect([...(item?.excerpt ?? "")].length).toBeLessThanOrEqual(EXCERPT_CHARS);
        expect(item?.excerpt.endsWith("…")).toBe(true);
        // The changed page is the newest in the feed.
        expect(idsOf(res.json())[0]).toBe(F.arhiv.id);
    });

    it("shows an author's own draft to that author only", async () => {
        const reader = await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie });
        const adminView = await call("GET", "/api/discovery/recent-changes", { cookie: adminCookie });
        expect(adminView.json().map((i: { pageId: string }) => i.pageId)).toContain(F.chern.id);
        expect(reader.body).not.toContain(F.chern.id);
    });

    it("applies the limit (default 20, at most 50) and the space filter", async () => {
        const two = await call("GET", "/api/discovery/recent-changes?limit=2", { cookie: F.reader.cookie });
        expect(two.json()).toHaveLength(2);
        const huge = await call("GET", "/api/discovery/recent-changes?limit=5000", { cookie: F.reader.cookie });
        expect(huge.json().length).toBeLessThanOrEqual(DISCOVERY_MAX);
        const inS3 = await call("GET", `/api/discovery/recent-changes?spaceId=${F.s3.id}`, { cookie: F.reader.cookie });
        expect(idsOf(inS3.json())).toEqual([F.s3page.id]);
        const inS2 = await call("GET", `/api/discovery/recent-changes?spaceId=${F.s2.id}`, { cookie: F.reader.cookie });
        expect(inS2.json()).toEqual([]);
        const unknown = await call("GET", "/api/discovery/recent-changes?spaceId=no-such-space", { cookie: F.reader.cookie });
        expect(unknown.json()).toEqual([]);
    });

    it("serves an agent only what its token and grants allow", async () => {
        const res = await call("GET", "/api/discovery/recent-changes", { token: F.agent.token });
        expect(res.statusCode).toBe(200);
        const ids = new Set(idsOf(res.json()));
        expect(ids).toEqual(new Set([F.arhiv.id, F.procesy.id, F.dovidka.id, F.start.id, F.vstup.id]));
    });

    it("answers 401 to an agent whose token was revoked", async () => {
        const record = await svc.createAgent(admin, { name: uid("revoked") });
        const minted = await svc.createToken(admin, record.id, { name: "gone", maxLevel: "read", spaceIds: null, pageIds: null, tools: null });
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.s1.id, principalType: "agent", principalId: record.id, level: "read" });
        expect((await call("GET", "/api/discovery/recent-changes", { token: minted.token })).statusCode).toBe(200);
        await svc.revokeToken(admin, minted.info.id);
        expect((await call("GET", "/api/discovery/recent-changes", { token: minted.token })).statusCode).toBe(401);
    });
});

describe("excerpts and limits", () => {
    it("strips Markdown with the linear converter and cuts to the excerpt length with an ellipsis", () => {
        expect(excerptOf("# Заголовок\n\nТекст **жирний** і [код](https://x.test/a).")).toBe("Заголовок Текст жирний і код https://x.test/a.");
        const cut = excerptOf("слово ".repeat(400));
        expect([...cut]).toHaveLength(EXCERPT_CHARS);
        expect(cut.endsWith("…")).toBe(true);
        expect(excerptOf("")).toBe("");
    });

    it("drops a leading heading that repeats the title, and keeps any other heading", () => {
        expect(excerptOf("\n\n# Заголовок\n\nПерший абзац.", "заголовок")).toBe("Перший абзац.");
        expect(excerptOf("# Інший розділ\n\nПерший абзац.", "Заголовок")).toBe("Інший розділ Перший абзац.");
        expect(excerptOf("Текст без заголовка.", "Заголовок")).toBe("Текст без заголовка.");
        expect(excerptOf("# Заголовок", "Заголовок")).toBe("");
    });

    it("leaves diagram and formula bodies and callout markers out of the excerpt", () => {
        const md = "> [!WARNING]\n> Увага: перевірте доступи.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```chart\n{\"type\": \"bar\"}\n```\nКінець.";
        expect(excerptOf(md, "Інше")).toBe("Увага: перевірте доступи. Кінець.");
    });

    it("clamps limits to 1..50 and falls back on anything that is not a number", () => {
        expect(clampLimit(undefined, 20)).toBe(20);
        expect(clampLimit("abc", 20)).toBe(20);
        expect(clampLimit("", 10)).toBe(10);
        expect(clampLimit("0", 20)).toBe(1);
        expect(clampLimit("7.9", 20)).toBe(7);
        expect(clampLimit(500, 20)).toBe(DISCOVERY_MAX);
        expect(VIEW_THROTTLE_MINUTES).toBe(10);
    });
});

// ---- neighbours -------------------------------------------------------------------------------

describe("neighbours in tree order", () => {
    it("gives the previous and next page depth-first, skipping pages the reader cannot read", async () => {
        const dovidka = await call("GET", `/api/pages/${F.dovidka.id}/neighbours`, { cookie: F.reader.cookie });
        expect(dovidka.statusCode).toBe(200);
        expect(dovidka.json()).toEqual({
            previous: { pageId: F.start.id, title: "Старт" },
            next: { pageId: F.procesy.id, title: "Процеси" },
        });
        const procesy = await call("GET", `/api/pages/${F.procesy.id}/neighbours`, { cookie: F.reader.cookie });
        expect(procesy.json()).toEqual({
            previous: { pageId: F.dovidka.id, title: "Довідка" },
            next: { pageId: F.arhiv.id, title: "Архів" },
        });
        const first = await call("GET", `/api/pages/${F.vstup.id}/neighbours`, { cookie: F.reader.cookie });
        expect(first.json()).toEqual({ previous: null, next: { pageId: F.start.id, title: "Старт" } });
        const last = await call("GET", `/api/pages/${F.chern.id}/neighbours`, { cookie: F.reader.cookie });
        expect(last.json()).toEqual({ previous: { pageId: F.arhiv.id, title: "Архів" }, next: null });
    });

    it("answers 404 for a hidden page, a page of another space and a missing page, all with the same body", async () => {
        const hidden = await call("GET", `/api/pages/${F.zvit.id}/neighbours`, { cookie: F.reader.cookie });
        const foreign = await call("GET", `/api/pages/${F.s2page.id}/neighbours`, { cookie: F.reader.cookie });
        const missing = await call("GET", "/api/pages/00000000-0000-0000-0000-000000000000/neighbours", { cookie: F.reader.cookie });
        for (const res of [hidden, foreign, missing]) {
            expect(res.statusCode).toBe(404);
            expect(res.json()).toEqual(PAGE_MISSING);
        }
    });

    it("gives an agent the same tree as far as its token allows", async () => {
        const res = await call("GET", `/api/pages/${F.dovidka.id}/neighbours`, { token: F.agent.token });
        expect(res.json()).toEqual({
            previous: { pageId: F.start.id, title: "Старт" },
            next: { pageId: F.procesy.id, title: "Процеси" },
        });
        expect((await call("GET", `/api/pages/${F.zvit.id}/neighbours`, { token: F.agent.token })).statusCode).toBe(404);
    });
});

// ---- views ------------------------------------------------------------------------------------

describe("views", () => {
    it("records a view as 204 with one row per user and page", async () => {
        const res = await call("POST", `/api/discovery/views/${F.vstup.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        expect(res.statusCode).toBe(204);
        expect(res.body).toBe("");
        const rows = await db.query("SELECT 1 FROM page_views WHERE user_id = $1 AND page_id = $2", [F.reader.id, F.vstup.id]);
        expect(rows).toHaveLength(1);
    });

    it("writes nothing for a repeat view inside the throttle window, and writes again once the window has passed", async () => {
        const before = await viewedAt(F.reader.id, F.vstup.id);
        expect((await call("POST", `/api/discovery/views/${F.vstup.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        expect(await viewedAt(F.reader.id, F.vstup.id)).toBe(before);

        await setViewed(F.reader.id, F.vstup.id, VIEW_THROTTLE_MINUTES + 1);
        const aged = await viewedAt(F.reader.id, F.vstup.id);
        expect((await call("POST", `/api/discovery/views/${F.vstup.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        expect(await viewedAt(F.reader.id, F.vstup.id)).toBeGreaterThan(aged ?? 0);
    });

    it("answers 404 for a hidden page or a missing page with the same body", async () => {
        const hidden = await call("POST", `/api/discovery/views/${F.zvit.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        const missing = await call("POST", "/api/discovery/views/00000000-0000-0000-0000-000000000000", { cookie: F.reader.cookie }, { origin: ORIGIN });
        expect(hidden.statusCode).toBe(404);
        expect(hidden.json()).toEqual(PAGE_MISSING);
        expect(missing.json()).toEqual(hidden.json());
        expect(await viewedAt(F.reader.id, F.zvit.id)).toBeUndefined();
    });

    it("refuses agents with 403 and writes nothing", async () => {
        const res = await call("POST", `/api/discovery/views/${F.vstup.id}`, { token: F.agent.token });
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe("forbidden");
    });

    it("refuses a cookie write from another origin (CSRF) and accepts the same origin", async () => {
        const foreign = await call("POST", `/api/discovery/views/${F.dovidka.id}`, { cookie: F.reader.cookie }, { origin: "http://evil.example" });
        expect(foreign.statusCode).toBe(403);
        expect(await viewedAt(F.reader.id, F.dovidka.id)).toBeUndefined();
        const same = await call("POST", `/api/discovery/views/${F.dovidka.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        expect(same.statusCode).toBe(204);
    });

    it("lists recently viewed pages, latest view first, with viewedAt and the item shape", async () => {
        for (const page of [F.vstup, F.start, F.dovidka, F.arhiv]) {
            expect((await call("POST", `/api/discovery/views/${page.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        }
        await setViewed(F.reader.id, F.vstup.id, 5);
        await setViewed(F.reader.id, F.start.id, 4);
        await setViewed(F.reader.id, F.dovidka.id, 3);
        await setViewed(F.reader.id, F.arhiv.id, 2);
        const res = await call("GET", "/api/discovery/recently-viewed", { cookie: F.reader.cookie });
        expect(res.statusCode).toBe(200);
        const rows = res.json() as Record<string, unknown>[];
        expect(idsOf(rows as { pageId: string }[])).toEqual([F.arhiv.id, F.dovidka.id, F.start.id, F.vstup.id]);
        expect(Object.keys(rows[0]).sort()).toEqual(
            ["excerpt", "icon", "pageId", "spaceIcon", "spaceId", "spaceKey", "spaceName", "title", "updatedAt", "updatedBy", "version", "viewedAt"].sort(),
        );
        expect(typeof rows[0].viewedAt).toBe("string");
        expect((await call("GET", "/api/discovery/recently-viewed?limit=2", { cookie: F.reader.cookie })).json()).toHaveLength(2);
    });

    it("drops a page from recently viewed once it is hidden, even when a view row exists", async () => {
        await db.query("INSERT INTO page_views (user_id, page_id, viewed_at) VALUES ($1, $2, now()) ON CONFLICT (user_id, page_id) DO NOTHING", [F.reader.id, F.zvit.id]);
        const res = await call("GET", "/api/discovery/recently-viewed", { cookie: F.reader.cookie });
        expect(res.body).not.toContain(F.zvit.id);
    });

    it("refuses agents on recently viewed with 403", async () => {
        expect((await call("GET", "/api/discovery/recently-viewed", { token: F.agent.token })).statusCode).toBe(403);
    });
});

// ---- favourites -------------------------------------------------------------------------------

describe("favourites", () => {
    it("stars a readable page with 204, again idempotently, and unstars it with 204", async () => {
        expect((await call("PUT", `/api/favorites/${F.start.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        expect((await call("PUT", `/api/favorites/${F.start.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        const rows = await db.query("SELECT 1 FROM favorites WHERE user_id = $1 AND page_id = $2", [F.reader.id, F.start.id]);
        expect(rows).toHaveLength(1);
        expect((await call("DELETE", `/api/favorites/${F.start.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        expect((await call("DELETE", `/api/favorites/${F.start.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(204);
        expect((await call("GET", "/api/favorites", { cookie: F.reader.cookie })).json()).toEqual([]);
    });

    it("lists favourites with starredAt, the most recent star first", async () => {
        await call("PUT", `/api/favorites/${F.vstup.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        await call("PUT", `/api/favorites/${F.procesy.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        await setStarred(F.reader.id, F.vstup.id, 10);
        await setStarred(F.reader.id, F.procesy.id, 5);
        const res = await call("GET", "/api/favorites", { cookie: F.reader.cookie });
        expect(res.statusCode).toBe(200);
        const rows = res.json() as Record<string, unknown>[];
        expect(idsOf(rows as { pageId: string }[])).toEqual([F.procesy.id, F.vstup.id]);
        expect(Object.keys(rows[0]).sort()).toEqual(
            ["excerpt", "icon", "pageId", "spaceIcon", "spaceId", "spaceKey", "spaceName", "starredAt", "title", "updatedAt", "updatedBy", "version"].sort(),
        );
        expect(Date.parse(rows[0].starredAt as string)).toBeGreaterThan(Date.parse(rows[1].starredAt as string));
    });

    it("answers 404 when starring a hidden or missing page, with the same body", async () => {
        const hidden = await call("PUT", `/api/favorites/${F.zvit.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        const foreign = await call("PUT", `/api/favorites/${F.s2page.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        const missing = await call("PUT", "/api/favorites/00000000-0000-0000-0000-000000000000", { cookie: F.reader.cookie }, { origin: ORIGIN });
        for (const res of [hidden, foreign, missing]) {
            expect(res.statusCode).toBe(404);
            expect(res.json()).toEqual(PAGE_MISSING);
        }
    });

    it("keeps hidden pages out of the list without an error, even when a favourite row exists", async () => {
        await db.query("INSERT INTO favorites (user_id, page_id) VALUES ($1, $2) ON CONFLICT (user_id, page_id) DO NOTHING", [F.reader.id, F.zvit.id]);
        const res = await call("GET", "/api/favorites", { cookie: F.reader.cookie });
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(F.zvit.id);
    });

    it("refuses every favourite call from an agent with 403", async () => {
        expect((await call("GET", "/api/favorites", { token: F.agent.token })).statusCode).toBe(403);
        expect((await call("PUT", `/api/favorites/${F.vstup.id}`, { token: F.agent.token })).statusCode).toBe(403);
        expect((await call("DELETE", `/api/favorites/${F.vstup.id}`, { token: F.agent.token })).statusCode).toBe(403);
    });

    it("refuses a cross-site favourite write", async () => {
        const res = await call("PUT", `/api/favorites/${F.vstup.id}`, { cookie: F.reader.cookie }, { origin: "http://evil.example" });
        expect(res.statusCode).toBe(403);
    });
});

// ---- lifecycle, archive and query count -------------------------------------------------------

describe("sandbox: deletes, drafts, archive and query count", () => {
    it("drops a page from every list and from neighbours once it is deleted", async () => {
        const space = F.s1;
        const temp = await makePage(admin, space.id, "Тимчасова", "Тимчасовий текст.", F.procesy.id);
        await setUpdated(temp.id, 0);
        await call("PUT", `/api/favorites/${temp.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        await call("POST", `/api/discovery/views/${temp.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        expect(idsOf((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).json())).toContain(temp.id);

        await svc.deletePage(admin, temp.id);
        expect((await call("GET", "/api/favorites", { cookie: F.reader.cookie })).body).not.toContain(temp.id);
        expect((await call("GET", "/api/discovery/recently-viewed", { cookie: F.reader.cookie })).body).not.toContain(temp.id);
        expect((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).body).not.toContain(temp.id);
        expect((await call("GET", `/api/pages/${temp.id}/neighbours`, { cookie: F.reader.cookie })).statusCode).toBe(404);
    });

    it("shows a draft to its owner only, and the owner's draft appears in the owner's feed", async () => {
        const draft = await makePage(F.reader.actor, F.s1.id, "Мій чорновик", "Чорновий текст.", undefined, "draft");
        expect(idsOf((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).json())).toContain(draft.id);
        expect((await call("GET", "/api/discovery/recent-changes", { cookie: adminCookie })).body).not.toContain(draft.id);
    });

    it("leaves archived spaces out of every list and answers 404 for their pages", async () => {
        await call("PUT", `/api/favorites/${F.s3page.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN });
        expect((await call("GET", "/api/favorites", { cookie: F.reader.cookie })).body).toContain(F.s3page.id);

        await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [F.s3.id]);
        expect((await call("GET", "/api/favorites", { cookie: F.reader.cookie })).body).not.toContain(F.s3page.id);
        expect((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).body).not.toContain(F.s3page.id);
        expect((await call("GET", `/api/pages/${F.s3page.id}/neighbours`, { cookie: F.reader.cookie })).statusCode).toBe(404);
        expect((await call("PUT", `/api/favorites/${F.s3page.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(404);
    });

    it("runs the same number of queries whatever the limit, with many readable pages", async () => {
        const bulk = await makeSpace("Пісочниця");
        await svc.setGrant(admin, { resourceType: "space", resourceId: bulk.id, principalType: "user", principalId: F.reader.id, level: "read" });
        for (let i = 0; i < 55; i++) {
            const page = await makePage(admin, bulk.id, `Запис ${i}`, `Текст запису номер ${i}. Ще трохи тексту.`);
            await setUpdated(page.id, 100 - i);
        }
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
        // Warm the access cache once, then compare the query counts of a small and a large read.
        await recentChanges(counting, F.reader.actor, { limit: 5 });
        counted.n = 0;
        const small = await recentChanges(counting, F.reader.actor, { limit: 5 });
        const smallCount = counted.n;
        counted.n = 0;
        const large = await recentChanges(counting, F.reader.actor, { limit: 50 });
        const largeCount = counted.n;
        expect(small).toHaveLength(5);
        expect(large).toHaveLength(50);
        expect(largeCount).toBe(smallCount);
        expect(largeCount).toBeLessThanOrEqual(6);

        // Over HTTP the default limit is 20 and the maximum is 50.
        expect((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).json()).toHaveLength(20);
        expect((await call("GET", "/api/discovery/recent-changes?limit=500", { cookie: F.reader.cookie })).json()).toHaveLength(50);
    });

    it("answers the favourites read directly with the same rules as the route", async () => {
        const favorites = await listFavorites(db, F.reader.actor);
        expect(favorites.every((f) => f.pageId !== F.zvit.id && f.pageId !== F.s3page.id)).toBe(true);
        const neighbours = await pageNeighbours(db, F.reader.actor, F.arhiv.id);
        expect(neighbours.previous).toEqual({ pageId: F.procesy.id, title: "Процеси" });
    });
});

// ---- permission isolation ---------------------------------------------------------------------

describe("permission isolation", () => {
    it("never exposes a page of a space the reader cannot see, in any discovery read", async () => {
        expect((await call("GET", "/api/discovery/recent-changes", { cookie: F.reader.cookie })).body).not.toContain(F.s2page.id);
        expect((await call("GET", "/api/discovery/recently-viewed", { cookie: F.reader.cookie })).body).not.toContain(F.s2page.id);
        expect((await call("GET", "/api/favorites", { cookie: F.reader.cookie })).body).not.toContain(F.s2page.id);
        expect((await call("GET", `/api/pages/${F.s2page.id}/neighbours`, { cookie: F.reader.cookie })).statusCode).toBe(404);
        expect((await call("POST", `/api/discovery/views/${F.s2page.id}`, { cookie: F.reader.cookie }, { origin: ORIGIN })).statusCode).toBe(404);
    });

    it("never shows the hidden page to the agent either", async () => {
        const feed = await call("GET", "/api/discovery/recent-changes", { token: F.agent.token });
        expect(feed.body).not.toContain(F.zvit.id);
        expect(feed.body).not.toContain(F.s3page.id);
        expect(feed.body).not.toContain("ТАЄМНИЙ-ЗВІТ");
    });
});

// ---- cached readable sets and the newest visible rows -----------------------------------------

describe("cached readable sets follow grants and pages on the next read", () => {
    it("reflects a new page, a revoked grant, a restored grant and a deleted page at once", async () => {
        const member = await makeHuman("Кеш");
        const space = await makeSpace("Кеш-простір");
        await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: member.id, level: "read" });
        const feed = async (): Promise<string[]> => idsOf((await call("GET", "/api/discovery/recent-changes", { cookie: member.cookie })).json());

        const first = await makePage(admin, space.id, "Перша кеш", "Текст першої.");
        await setUpdated(first.id, 2);
        expect(await feed()).toEqual([first.id]);

        // The new page is in the feed on the very next read, although the space's access was cached just before.
        const second = await makePage(admin, space.id, "Друга кеш", "Текст другої.");
        await setUpdated(second.id, 1);
        expect(await feed()).toEqual([second.id, first.id]);

        await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: member.id, level: "none" });
        expect(await feed()).toEqual([]);
        expect((await call("GET", `/api/pages/${second.id}/neighbours`, { cookie: member.cookie })).statusCode).toBe(404);

        await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: member.id, level: "read" });
        expect(await feed()).toEqual([second.id, first.id]);

        await svc.deletePage(admin, second.id);
        expect(await feed()).toEqual([first.id]);
    });

    it("keeps one actor's readable set apart from another's on the same space", async () => {
        const space = await makeSpace("Два читачі");
        const page = await makePage(admin, space.id, "Спільна сторінка", "Текст.");
        const viewer = await makeHuman("Глядач");
        const outsider = await makeHuman("Сторонній");
        await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: viewer.id, level: "read" });
        const seen = async (cookie: string): Promise<string[]> => idsOf((await call("GET", "/api/discovery/recent-changes", { cookie })).json());
        expect(await seen(viewer.cookie)).toEqual([page.id]);
        expect(await seen(outsider.cookie)).toEqual([]);
        expect(await seen(viewer.cookie)).toEqual([page.id]);
        expect(await seen(adminCookie)).toContain(page.id);
    });

    it("returns the newest readable rows when the newest pages of the wiki are hidden", async () => {
        const member = await makeHuman("Видимий");
        const hiddenSpace = await makeSpace("Закритий");
        const openSpace = await makeSpace("Відкритий");
        await svc.setGrant(admin, { resourceType: "space", resourceId: openSpace.id, principalType: "user", principalId: member.id, level: "read" });
        // More hidden pages than the first candidate batch, so the walk has to go on to a larger one.
        for (let i = 0; i < 60; i++) {
            const hidden = await makePage(admin, hiddenSpace.id, `Таємна ${i}`, "Прихований текст.");
            await setUpdated(hidden.id, i);
        }
        const visible: PageDto[] = [];
        for (let i = 0; i < 3; i++) {
            const page = await makePage(admin, openSpace.id, `Видима ${i}`, "Видимий текст.");
            await setUpdated(page.id, 100 + i);
            visible.push(page);
        }
        const top = await call("GET", "/api/discovery/recent-changes?limit=2", { cookie: member.cookie });
        expect(top.statusCode).toBe(200);
        expect(idsOf(top.json())).toEqual([visible[0].id, visible[1].id]);
        const all = await call("GET", "/api/discovery/recent-changes", { cookie: member.cookie });
        expect(idsOf(all.json())).toEqual(visible.map((p) => p.id));
        expect(all.body).not.toContain("Прихований текст");
    });
});

// ---- my drafts and pages to review ------------------------------------------------------------

describe("my drafts and pages to review", () => {
    const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
    type ReviewRow = { pageId: string; reviewIntervalDays: number; reviewDueAt: string; stale: boolean };

    /** Sets the review interval and the time of the last change, so the due date is updatedAt + interval. */
    async function setReview(pageId: string, intervalDays: number | null, updatedDaysAgo: number): Promise<void> {
        await db.query("UPDATE pages SET review_interval_days = $2, updated_at = $3 WHERE id = $1", [pageId, intervalDays, daysAgo(updatedDaysAgo)]);
    }

    let owner: Human;
    let ownDraft: PageDto;
    let ownDraftOld: PageDto;
    let ownPublished: PageDto;
    let ownSoon: PageDto;
    let ownLater: PageDto;
    let ownNoInterval: PageDto;
    let ownHidden: PageDto;
    let ownDeleted: PageDto;
    let otherSpaceOwned: PageDto;

    beforeAll(async () => {
        // A human of their own, so the drafts and review dates of the shared fixture do not leak into these lists.
        owner = await makeHuman("Власник огляду");
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.s1.id, principalType: "user", principalId: owner.id, level: "edit" });
        ownDraft = await makePage(owner.actor, F.s1.id, "Мій чорновик", "Ще пишу.", undefined, "draft");
        ownDraftOld = await makePage(owner.actor, F.s1.id, "Старий чорновик", "Давній.", undefined, "draft");
        await setReview(ownDraftOld.id, 30, 40); // a draft with a due date is still not on the review list
        ownPublished = await makePage(owner.actor, F.s1.id, "Огляд кварталу", "Текст огляду.");
        await setReview(ownPublished.id, 30, 40); // due 10 days ago: overdue
        ownSoon = await makePage(owner.actor, F.s1.id, "Огляд тижня", "Текст огляду тижня.");
        await setReview(ownSoon.id, 30, 25); // due in 5 days: soon
        ownLater = await makePage(owner.actor, F.s1.id, "Огляд пізніше", "Текст.");
        await setReview(ownLater.id, 30, 5); // due in 25 days: not yet
        ownNoInterval = await makePage(owner.actor, F.s1.id, "Без перегляду", "Текст.");
        await setReview(ownNoInterval.id, null, 90);
        ownHidden = await makePage(owner.actor, F.s1.id, "Прихований огляд", "Текст.");
        await setReview(ownHidden.id, 30, 40);
        await svc.setGrant(admin, { resourceType: "page", resourceId: ownHidden.id, principalType: "user", principalId: owner.id, level: "none" });
        ownDeleted = await makePage(owner.actor, F.s1.id, "Видалений огляд", "Текст.");
        await setReview(ownDeleted.id, 30, 40);
        await db.query("UPDATE pages SET deleted_at = now() WHERE id = $1", [ownDeleted.id]);
        // Owned by this human, but in a space they have no grant on: must not appear.
        otherSpaceOwned = await makePage(admin, F.s2.id, "Чужий огляд", "Текст.");
        await db.query("UPDATE pages SET owner_id = $2 WHERE id = $1", [otherSpaceOwned.id, owner.id]);
        await setReview(otherSpaceOwned.id, 30, 40);
    }, 120_000);

    it("lists the owner's drafts, newest change first, and never another person's draft", async () => {
        const res = await call("GET", "/api/discovery/mine/drafts", { cookie: owner.cookie });
        expect(res.statusCode).toBe(200);
        expect(idsOf(res.json())).toEqual([ownDraft.id, ownDraftOld.id]);
        expect(Object.keys(res.json()[0]).sort()).toEqual(
            ["excerpt", "icon", "pageId", "spaceIcon", "spaceId", "spaceKey", "spaceName", "title", "updatedAt", "updatedBy", "version"].sort(),
        );
        // The admin's draft (fixture) is the admin's: the reader never sees it, and the admin does.
        expect(idsOf((await call("GET", "/api/discovery/mine/drafts", { cookie: F.reader.cookie })).json())).not.toContain(F.chern.id);
        const adminDrafts = idsOf((await call("GET", "/api/discovery/mine/drafts", { cookie: adminCookie })).json());
        expect(adminDrafts).toContain(F.chern.id);
        expect(adminDrafts).not.toContain(ownDraft.id);
    });

    it("lists the owner's overdue and soon-due published pages, most overdue first, with the due date", async () => {
        const res = await call("GET", "/api/discovery/mine/stale", { cookie: owner.cookie });
        expect(res.statusCode).toBe(200);
        const rows = res.json() as ReviewRow[];
        expect(rows.map((r) => r.pageId)).toEqual([ownPublished.id, ownSoon.id]);
        expect(rows.map((r) => r.stale)).toEqual([true, false]);
        expect(rows.map((r) => r.reviewIntervalDays)).toEqual([30, 30]);
        expect(Date.parse(rows[0].reviewDueAt)).toBeLessThan(Date.parse(rows[1].reviewDueAt));
        expect(Object.keys(rows[0])).toEqual(expect.arrayContaining(["reviewIntervalDays", "reviewDueAt", "stale", "pageId", "title", "updatedAt"]));
    });

    it("never lists hidden, deleted, foreign-space or not-yet-due pages, or pages without a review interval", async () => {
        const stale = idsOf((await call("GET", "/api/discovery/mine/stale", { cookie: owner.cookie })).json());
        for (const id of [ownHidden.id, ownDeleted.id, otherSpaceOwned.id, ownLater.id, ownNoInterval.id]) expect(stale).not.toContain(id);
        const drafts = idsOf((await call("GET", "/api/discovery/mine/drafts", { cookie: owner.cookie })).json());
        for (const id of [ownHidden.id, ownDeleted.id, otherSpaceOwned.id]) expect(drafts).not.toContain(id);
        // The admin's stale list does not show the owner's pages.
        const adminStale = idsOf((await call("GET", "/api/discovery/mine/stale", { cookie: adminCookie })).json());
        expect(adminStale).not.toContain(ownPublished.id);
        expect(adminStale).not.toContain(ownSoon.id);
    });

    it("refuses agents on both lists, since agents own no pages", async () => {
        expect((await call("GET", "/api/discovery/mine/drafts", { token: F.agent.token })).statusCode).toBe(403);
        expect((await call("GET", "/api/discovery/mine/stale", { token: F.agent.token })).statusCode).toBe(403);
    });

    it("caps both lists at 20 rows; a limit above the cap or a bad limit is clamped or defaulted", async () => {
        for (let i = 0; i < 22; i += 1) await makePage(owner.actor, F.s1.id, `Чорновик ${i}`, "Текст.", undefined, "draft");
        const count = async (url: string): Promise<number> => ((await call("GET", url, { cookie: owner.cookie })).json() as unknown[]).length;
        expect(await count("/api/discovery/mine/drafts?limit=999")).toBe(20);
        expect(await count("/api/discovery/mine/drafts?limit=3")).toBe(3);
        expect(await count("/api/discovery/mine/drafts?limit=abc")).toBe(20);
        expect(await count("/api/discovery/mine/drafts")).toBe(20);
        expect(idsOf((await call("GET", "/api/discovery/mine/stale?limit=1", { cookie: owner.cookie })).json())).toEqual([ownPublished.id]);
    });
});

// ---- expensive-request budget -----------------------------------------------------------------

describe("discovery reads share the expensive-request budget, per actor", () => {
    it("answers 429 with Retry-After once an actor's budget is spent, and leaves other actors and routes alone", async () => {
        const throttled = await buildApp({ db, services: svc, runtime: { expensiveBurst: 2, expensivePerMinute: 1 } });
        try {
            const get = (url: string, cookie: string) => throttled.inject({ method: "GET", url, headers: { cookie } });
            const served = [await get("/api/discovery/recent-changes", F.reader.cookie), await get("/api/discovery/recent-changes", F.reader.cookie)];
            const refused = await get("/api/discovery/recent-changes", F.reader.cookie);
            expect(served.map((r) => r.statusCode)).toEqual([200, 200]);
            expect(refused.statusCode).toBe(429);
            expect(Number(refused.headers["retry-after"])).toBeGreaterThanOrEqual(1);
            expect(refused.json().error.code).toBe("rate_limited");
            // The same reader's favourites and recently viewed draw on the same budget.
            expect((await get("/api/favorites", F.reader.cookie)).statusCode).toBe(429);
            expect((await get("/api/discovery/recently-viewed", F.reader.cookie)).statusCode).toBe(429);
            // Another actor has a budget of its own, and ordinary routes are not counted.
            expect((await get("/api/discovery/recent-changes", adminCookie)).statusCode).toBe(200);
            expect((await get("/api/spaces", F.reader.cookie)).statusCode).toBe(200);
        } finally {
            await throttled.close();
        }
    });
});
