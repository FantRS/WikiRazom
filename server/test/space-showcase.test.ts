/**
 * Space showcase: pinned pages ("Почніть тут"), the pin rules, the cards a reader gets, the owners of a space and the
 * metadata the structure view joins to its tree. Covers the write rules (workspace admin only, like the other space
 * fields), validation, what a reader and an outsider see, a pinned page that goes away, and that the number of database
 * statements does not grow with the pins or with the pages.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import type { Actor } from "../src/types.js";
import { allowDirectAgentWrites } from "./helpers/agent-policy.js";

interface Counter {
    db: Db;
    count(): number;
    reset(): void;
}

/** Wraps a Db and counts round trips (a transaction counts once). */
function counting(inner: Db): Counter {
    let n = 0;
    const wrap = (d: Db): Db => ({
        query: (s, p) => {
            n++;
            return d.query(s, p);
        },
        one: (s, p) => {
            n++;
            return d.one(s, p);
        },
        tx: (fn) => {
            n++;
            return d.tx((t) => fn(wrap(t)));
        },
        close: () => d.close(),
    });
    return { db: wrap(inner), count: () => n, reset: () => (n = 0) };
}

/** Queries issued by one call, after a warm-up call of the same function (the access cache is warm). */
async function queriesOf<T>(c: Counter, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
    await fn();
    c.reset();
    const value = await fn();
    return { value, queries: c.count() };
}

interface Human {
    id: string;
    cookie: string;
    actor: Actor;
}

const PASSWORD = "password-123";
const ORIGIN = "http://localhost:80";
const NO_SPACE = "00000000-0000-0000-0000-000000000000";

let raw: Db;
let c: Counter;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let adminCookie: string;
let editor: Human;
let reader: Human;
let outsider: Human;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

async function login(email: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } });
    const setCookie = res.headers["set-cookie"];
    const header = Array.isArray(setCookie) ? setCookie[0] : (setCookie ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    if (!match) throw new Error(`login failed for ${email}: ${res.statusCode}`);
    return `wrz_session=${match[1]}`;
}

async function makeHuman(name: string): Promise<Human> {
    const id = newId();
    const email = `${uid("show")}@showcase.test`;
    await raw.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [id, email, name, await hashPassword(PASSWORD)]);
    return { id, cookie: await login(email), actor: { type: "user", id, name, email, isAdmin: false } };
}

/** Expects a service call to fail with the given HTTP status. */
async function refused(call: () => Promise<unknown>, status: number): Promise<void> {
    await expect(call()).rejects.toMatchObject({ status });
}

/** A space with an editor (edit) and a reader (read). The admin is the workspace admin. */
async function makeSpace(): Promise<SpaceDto> {
    const sp = await svc.createSpace(admin, { key: uid("SH"), name: uid("Простір") });
    await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: editor.id, level: "edit" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: reader.id, level: "read" });
    return sp;
}

async function makePage(spaceId: string, title: string, contentMd = "Текст сторінки."): Promise<PageDto> {
    return svc.createPage(admin, { spaceId, title, contentMd });
}

beforeAll(async () => {
    raw = await openDb({ pgliteDir: "memory" });
    c = counting(raw);
    svc = createServices(c.db);
    await allowDirectAgentWrites(raw);
    const adminId = newId();
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@showcase.test", isAdmin: true };
    await raw.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        admin.email,
        admin.name,
        await hashPassword(PASSWORD),
    ]);
    app = await buildApp({ db: raw, services: svc });
    adminCookie = await login(admin.email);
    editor = await makeHuman("Alpha editor");
    reader = await makeHuman("Beta reader");
    outsider = await makeHuman("Gamma outsider");
}, 90_000);

afterAll(async () => {
    await flushSearchIndex();
    await app?.close();
    await raw?.close();
});

// ---- write rules --------------------------------------------------------------

describe("space showcase: pins, write rules", () => {
    it("an admin pins pages in the given order, and the reader sees the same order", async () => {
        const sp = await makeSpace();
        const p1 = await makePage(sp.id, "Перша");
        const p2 = await makePage(sp.id, "Друга");
        const pinned = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p2.id, p1.id] });
        expect(pinned.pinnedPageIds).toEqual([p2.id, p1.id]);
        expect((await svc.getSpace(reader.actor, sp.id)).pinnedPageIds).toEqual([p2.id, p1.id]);
        const cleared = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [] });
        expect(cleared.pinnedPageIds).toEqual([]);
    });

    it("a pins-only update keeps the other fields and names the pins in the audit detail", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Одна");
        const renamed = await svc.updateSpace(admin, sp.id, { name: "Нова назва" });
        const updated = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id] });
        expect(updated.name).toBe("Нова назва");
        expect(updated.pinnedPageIds).toEqual([page.id]);
        expect(updated.description).toBe(renamed.description);
        const audit = await raw.query<{ detail: { changed: string[] } }>(
            "SELECT detail FROM audit_log WHERE resource_id = $1 AND action = 'space.update' ORDER BY id DESC LIMIT 1",
            [sp.id],
        );
        expect(audit[0].detail.changed).toEqual(["pinnedPageIds"]);
    });

    it("an editor and a reader cannot change the pins; the pins stay as they were", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Закріплена");
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id] });
        await refused(() => svc.updateSpace(editor.actor, sp.id, { pinnedPageIds: [] }), 403);
        await refused(() => svc.updateSpace(reader.actor, sp.id, { pinnedPageIds: [] }), 403);
        expect((await svc.getSpace(reader.actor, sp.id)).pinnedPageIds).toEqual([page.id]);
    });

    it("the REST PATCH sets the pins for an admin and refuses an editor", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Через REST");
        const ok = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${sp.id}`,
            headers: { cookie: adminCookie, origin: ORIGIN },
            payload: { pinnedPageIds: [page.id] },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().pinnedPageIds).toEqual([page.id]);
        const refusedRest = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${sp.id}`,
            headers: { cookie: editor.cookie, origin: ORIGIN },
            payload: { pinnedPageIds: [] },
        });
        expect(refusedRest.statusCode).toBe(403);
    });
});

// ---- validation -----------------------------------------------------------------

describe("space showcase: pin validation", () => {
    it("refuses a page of another space, a deleted page and a missing id, and keeps the old pins", async () => {
        const sp = await makeSpace();
        const other = await makeSpace();
        const mine = await makePage(sp.id, "Моя");
        const foreign = await makePage(other.id, "Чужа");
        const gone = await makePage(sp.id, "Видалена");
        await svc.deletePage(admin, gone.id);
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [mine.id] });
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [foreign.id] }), 400);
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [gone.id] }), 400);
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [NO_SPACE] }), 400);
        expect((await svc.getSpace(admin, sp.id)).pinnedPageIds).toEqual([mine.id]);
    });

    it("refuses the same page twice", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Двічі");
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id, page.id] }), 400);
    });

    it("accepts six pages and refuses a seventh", async () => {
        const sp = await makeSpace();
        const pages: PageDto[] = [];
        for (let i = 0; i < 7; i++) pages.push(await makePage(sp.id, `Сторінка ${i + 1}`));
        const six = pages.slice(0, 6).map((p) => p.id);
        expect((await svc.updateSpace(admin, sp.id, { pinnedPageIds: six })).pinnedPageIds).toEqual(six);
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: pages.map((p) => p.id) }), 400);
    });

    it("refuses a list that is not an array of page ids", async () => {
        const sp = await makeSpace();
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: "not-a-list" as unknown as string[] }), 400);
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [42] as unknown as string[] }), 400);
        await refused(() => svc.updateSpace(admin, sp.id, { pinnedPageIds: [""] }), 400);
    });
});

// ---- a pinned page that goes away -------------------------------------------------

describe("space showcase: a page that goes away", () => {
    it("a deleted pinned page drops out of the space and of the showcase, without an error", async () => {
        const sp = await makeSpace();
        const p1 = await makePage(sp.id, "Видалиться");
        const p2 = await makePage(sp.id, "Залишиться");
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id, p2.id] });
        await svc.deletePage(admin, p1.id);
        expect((await svc.getSpace(admin, sp.id)).pinnedPageIds).toEqual([p2.id]);
        const cards = await svc.getStartHere(reader.actor, sp.id);
        expect(cards.map((card) => card.id)).toEqual([p2.id]);
    });

    it("a pinned page the reader cannot read is left out of the reader's showcase only", async () => {
        const sp = await makeSpace();
        const shown = await makePage(sp.id, "Видима");
        const hidden = await makePage(sp.id, "Прихована");
        await svc.setGrant(admin, { resourceType: "page", resourceId: hidden.id, principalType: "user", principalId: reader.id, level: "none" });
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [hidden.id, shown.id] });
        expect((await svc.getStartHere(reader.actor, sp.id)).map((card) => card.id)).toEqual([shown.id]);
        expect((await svc.getStartHere(admin, sp.id)).map((card) => card.id)).toEqual([hidden.id, shown.id]);
    });
});

// ---- the showcase cards -------------------------------------------------------------

describe("space showcase: start here", () => {
    it("returns the pins in order with icon, plain excerpt, update time and the author", async () => {
        const sp = await makeSpace();
        const first = await svc.createPage(admin, {
            spaceId: sp.id,
            title: "Старт",
            contentMd: "# Старт\n\nПерший **абзац** з [посиланням](https://example.test).",
            icon: "📘",
        });
        const second = await makePage(sp.id, "Друга");
        const edited = await svc.updatePage(editor.actor, second.id, { baseVersion: second.version, contentMd: "Другий абзац." });
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [edited.id, first.id] });
        const cards = await svc.getStartHere(reader.actor, sp.id);
        expect(cards.map((card) => card.id)).toEqual([edited.id, first.id]);
        const start = cards[1];
        expect(start.icon).toBe("📘");
        expect(start.excerpt).toContain("Перший абзац");
        expect(start.excerpt).not.toMatch(/\*\*|\]\(|#/);
        expect(new Date(start.updatedAt).toISOString()).toBe(start.updatedAt);
        expect(cards[0].updatedBy).toEqual({ type: "user", id: editor.id, name: editor.actor.name });
    });

    it("cuts the excerpt to at most 140 characters with an ellipsis", async () => {
        const sp = await makeSpace();
        const long = await makePage(sp.id, "Довга", "слово ".repeat(400));
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [long.id] });
        const [card] = await svc.getStartHere(reader.actor, sp.id);
        expect([...card.excerpt].length).toBeLessThanOrEqual(140);
        expect(card.excerpt.endsWith("…")).toBe(true);
    });

    it("returns nothing when no page is pinned", async () => {
        const sp = await makeSpace();
        expect(await svc.getStartHere(reader.actor, sp.id)).toEqual([]);
    });

    it("shows a draft only to its owner, not to the reader or to the workspace admin", async () => {
        const sp = await makeSpace();
        const draft = await svc.createPage(admin, { spaceId: sp.id, title: "Чернетка", contentMd: "Ще не готово.", status: "draft" });
        const owned = await svc.updatePage(admin, draft.id, { baseVersion: draft.version, ownerId: editor.id });
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [owned.id] });
        expect((await svc.getStartHere(editor.actor, sp.id)).map((card) => card.id)).toEqual([owned.id]);
        expect(await svc.getStartHere(reader.actor, sp.id)).toEqual([]);
        expect(await svc.getStartHere(admin, sp.id)).toEqual([]);
    });

    it("answers as not found for a space the actor cannot see", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Закрита");
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id] });
        await refused(() => svc.getStartHere(outsider.actor, sp.id), 404);
        await refused(() => svc.getPagesMeta(outsider.actor, sp.id), 404);
        // A workspace admin sees every space in the access map, so a missing id must still be refused by its row.
        await refused(() => svc.getStartHere(admin, NO_SPACE), 404);
        await refused(() => svc.getPagesMeta(admin, NO_SPACE), 404);
    });

    it("the REST route answers with the cards, and 404 for a space the caller cannot see", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Для REST", "Текст для REST.");
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id] });
        const ok = await app.inject({ method: "GET", url: `/api/spaces/${sp.id}/start-here`, headers: { cookie: reader.cookie } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual([expect.objectContaining({ id: page.id, title: "Для REST", excerpt: "Текст для REST." })]);
        const hidden = await app.inject({ method: "GET", url: `/api/spaces/${sp.id}/start-here`, headers: { cookie: outsider.cookie } });
        expect(hidden.statusCode).toBe(404);
    });
});

// ---- owners --------------------------------------------------------------------------

describe("space showcase: owners", () => {
    it("lists enabled users and agents with the admin grant, by name, without email or service fields", async () => {
        const sp = await makeSpace();
        const disabled = await makeHuman("Mid disabled");
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: editor.id, level: "admin" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: disabled.id, level: "admin" });
        const agent = await svc.createAgent(admin, { name: uid("Zeta agent") });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "agent", principalId: agent.id, level: "admin" });
        await svc.updateUser(admin, disabled.id, { disabled: true });
        const owners = (await svc.getSpace(reader.actor, sp.id)).owners ?? [];
        expect(owners.map((o) => o.name)).toEqual(["Alpha editor", agent.name]);
        expect(owners[0]).toEqual({ type: "user", id: editor.id, name: "Alpha editor" });
        expect(owners[1]).toEqual({ type: "agent", id: agent.id, name: agent.name });
        for (const owner of owners) expect(Object.keys(owner).sort()).toEqual(["id", "name", "type"]);
        expect(JSON.stringify(owners)).not.toContain("@");
    });

    it("lists at most five owners", async () => {
        const sp = await makeSpace();
        for (let i = 1; i <= 6; i++) {
            const h = await makeHuman(`Owner ${String(i).padStart(2, "0")}`);
            await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: h.id, level: "admin" });
        }
        const owners = (await svc.getSpace(admin, sp.id)).owners ?? [];
        expect(owners.map((o) => o.name)).toEqual(["Owner 01", "Owner 02", "Owner 03", "Owner 04", "Owner 05"]);
    });

    it("the space list does not carry owners or pins", async () => {
        const sp = await makeSpace();
        const page = await makePage(sp.id, "Для списку");
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [page.id] });
        const listed = (await svc.listSpaces(reader.actor)).find((s) => s.id === sp.id);
        expect(listed).toBeDefined();
        expect(listed).not.toHaveProperty("owners");
        expect(listed).not.toHaveProperty("pinnedPageIds");
    });
});

// ---- structure metadata --------------------------------------------------------------

describe("space showcase: pages-meta", () => {
    it("gives the id, the update time and the author of each readable page, without titles or bodies", async () => {
        const sp = await makeSpace();
        await makePage(sp.id, "Раз", "Один.");
        const two = await makePage(sp.id, "Два", "Два.");
        const edited = await svc.updatePage(editor.actor, two.id, { baseVersion: two.version, contentMd: "Два змінено." });
        const meta = await svc.getPagesMeta(reader.actor, sp.id);
        expect(meta).toHaveLength(2);
        const entry = meta.find((m) => m.id === edited.id);
        expect(entry?.updatedBy).toEqual({ type: "user", id: editor.id, name: editor.actor.name });
        expect(new Date(entry?.updatedAt ?? "").toISOString()).toBe(entry?.updatedAt);
        for (const m of meta) expect(Object.keys(m).sort()).toEqual(["id", "updatedAt", "updatedBy"]);
    });

    it("gives the same pages the reader's tree lists, and leaves out the pages the reader cannot read", async () => {
        const sp = await makeSpace();
        const visible = await makePage(sp.id, "Видима");
        const hidden = await makePage(sp.id, "Прихована");
        const gone = await makePage(sp.id, "Видалена");
        await svc.setGrant(admin, { resourceType: "page", resourceId: hidden.id, principalType: "user", principalId: reader.id, level: "none" });
        await svc.deletePage(admin, gone.id);
        const readerMeta = (await svc.getPagesMeta(reader.actor, sp.id)).map((m) => m.id);
        const tree = (await svc.getTree(reader.actor, sp.id)).map((n) => n.id);
        expect(readerMeta).toEqual([visible.id]);
        expect(readerMeta.sort()).toEqual(tree.sort());
        const adminMeta = (await svc.getPagesMeta(admin, sp.id)).map((m) => m.id);
        expect(adminMeta).toContain(hidden.id);
        expect(adminMeta).not.toContain(gone.id);
    });

    it("caps the reply at 2000 pages", async () => {
        const sp = await makeSpace();
        await raw.query(
            "INSERT INTO pages (id, space_id, title, content_md) SELECT 'bulk-' || g, $1, 'Сторінка ' || g, '' FROM generate_series(1, 2050) AS g",
            [sp.id],
        );
        expect(await svc.getPagesMeta(reader.actor, sp.id)).toHaveLength(2000);
    });

    it("the REST route answers with the metadata, and 404 for a space the caller cannot see", async () => {
        const sp = await makeSpace();
        await makePage(sp.id, "REST метадані");
        const ok = await app.inject({ method: "GET", url: `/api/spaces/${sp.id}/pages-meta`, headers: { cookie: reader.cookie } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toHaveLength(1);
        const hidden = await app.inject({ method: "GET", url: `/api/spaces/${sp.id}/pages-meta`, headers: { cookie: outsider.cookie } });
        expect(hidden.statusCode).toBe(404);
    });
});

// ---- statement count -------------------------------------------------------------------

describe("space showcase: statement count", () => {
    it("start here issues the same number of statements with one pin and with six", async () => {
        const sp = await makeSpace();
        const pages: PageDto[] = [];
        for (let i = 0; i < 6; i++) pages.push(await makePage(sp.id, `Закріплена ${i + 1}`));
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [pages[0].id] });
        const small = await queriesOf(c, () => svc.getStartHere(reader.actor, sp.id));
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: pages.map((p) => p.id) });
        const big = await queriesOf(c, () => svc.getStartHere(reader.actor, sp.id));
        expect(small.value).toHaveLength(1);
        expect(big.value).toHaveLength(6);
        expect(big.queries, `${small.queries} statements with one pin, ${big.queries} with six`).toBe(small.queries);
    });

    it("pages-meta issues the same number of statements with three pages and with sixty", async () => {
        const sp = await makeSpace();
        for (let i = 0; i < 3; i++) await makePage(sp.id, `Мала ${i + 1}`);
        const small = await queriesOf(c, () => svc.getPagesMeta(reader.actor, sp.id));
        for (let i = 0; i < 57; i++) await makePage(sp.id, `Велика ${i + 1}`);
        const big = await queriesOf(c, () => svc.getPagesMeta(reader.actor, sp.id));
        expect(small.value).toHaveLength(3);
        expect(big.value).toHaveLength(60);
        expect(big.queries, `${small.queries} statements with three pages, ${big.queries} with sixty`).toBe(small.queries);
    });
});
