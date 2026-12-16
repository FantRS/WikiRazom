/**
 * Adversarial tests: pages, revisions, proposals, moves, tree, search, export, markdown normalization.
 * Runs on in-memory PGlite. Races on real PostgreSQL live in adversarial-pages.pg.test.ts.
 *
 * Every assertion states the secure/correct behaviour. A failing case is a finding: do not weaken it.
 *
 * Assumptions (decided here, stated so they can be overruled):
 *  - "draft" is a label, not access control. Readers of a space can read drafts: the web UI dims them and the
 *    seeded agent-draft space is meant for human review by readers. Tests in the "draft" block pin this.
 *  - An editor must not be able to make an arbitrary user the owner of a page. Owner gets implicit "edit", so
 *    owner assignment is effectively a grant and must need admin rights.
 *  - Moving a page must not expose it to a principal who could not read it before the move.
 */
import { flushSearchIndex } from "../src/search/indexer.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { normalizeMarkdown } from "../src/markdown.js";
import { createServices, mergeProposal, spaceExport } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

const SLOW = 60_000;
const slow = (name: string, fn: () => Promise<void>) => it(name, fn, SLOW);

let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;

/** Unique, alphanumeric so keys, names and emails never collide inside the shared database. */
const uid = (prefix: string): string => `${prefix}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@adv.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@adv.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db.close();
});

// ---- helpers -------------------------------------------------------------------

/** The error thrown by a rejected promise (undefined when it resolved). */
async function errOf(p: Promise<unknown>): Promise<{ status?: number; message?: string } | undefined> {
    try {
        await p;
        return undefined;
    } catch (e) {
        return e as { status?: number; message?: string };
    }
}

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@adv.local`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("adv"), name: uid("Простір") });
}

function grant(resourceType: "space" | "page", resourceId: string, who: Actor, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: "user", principalId: who.id, level });
}

async function revisionCount(pageId: string): Promise<number> {
    const rows = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM revisions WHERE page_id = $1", [pageId]);
    return rows[0].n;
}

async function page(spaceId: string, title: string, contentMd = "", parentId: string | null = null): Promise<PageDto> {
    return svc.createPage(admin, { spaceId, parentId, title, contentMd });
}

// ---- revisions and restore -----------------------------------------------------

describe("revisions and restore", () => {
    slow("restoring an old revision brings back the title it had", async () => {
        const sp = await space();
        const p = await page(sp.id, "Старий заголовок", "текст v1");
        await svc.updatePage(admin, p.id, { baseVersion: 1, title: "Новий заголовок" });
        const restored = await svc.restoreRevision(admin, p.id, 1);
        expect(restored.title).toBe("Старий заголовок");
        expect((await svc.getPage(admin, p.id)).title).toBe("Старий заголовок");
    });

    slow("the history list takes a limit, newest first, and carries no bodies", async () => {
        const sp = await space();
        const p = await page(sp.id, "Довга історія", "v1");
        for (let v = 2; v <= 5; v++) await svc.updatePage(admin, p.id, { baseVersion: v - 1, contentMd: `v${v}` });
        const top = await svc.listRevisions(admin, p.id, { limit: 2 });
        expect(top.map((r) => r.version)).toEqual([5, 4]);
        expect(top.every((r) => r.contentMd === undefined)).toBe(true);
        expect((await svc.listRevisions(admin, p.id)).map((r) => r.version)).toEqual([5, 4, 3, 2, 1]);
    });

    slow("restoring the version that is already current does not create a new version", async () => {
        const sp = await space();
        const p = await page(sp.id, "Тема", "текст");
        const restored = await svc.restoreRevision(admin, p.id, 1);
        expect(restored.version).toBe(1);
        expect(await revisionCount(p.id)).toBe(1);
    });

    slow("restoring a version number that belongs to another page is refused with 404", async () => {
        const sp = await space();
        const a = await page(sp.id, "A", "a1");
        const b = await page(sp.id, "B", "b1");
        await svc.updatePage(admin, b.id, { baseVersion: 1, contentMd: "b2" });
        expect(await errOf(svc.restoreRevision(admin, a.id, 2))).toMatchObject({ status: 404 });
        expect((await svc.getPage(admin, a.id)).contentMd).toBe("a1");
    });

    slow("restoring a revision needs edit: a reader gets 403 and the page stays unchanged", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const p = await page(sp.id, "Читаю", "оригінал");
        expect(await errOf(svc.restoreRevision(reader, p.id, 1))).toMatchObject({ status: 403 });
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
    });

    slow("diff of a title-only change reports every content line as unchanged", async () => {
        const sp = await space();
        const p = await page(sp.id, "Титул до", "перший рядок\n\nдругий рядок");
        await svc.updatePage(admin, p.id, { baseVersion: 1, title: "Титул після" });
        const lines = await svc.diff(admin, p.id, 1, 2);
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.filter((l) => l.op !== "same")).toEqual([]);
    });

    slow("diff of a revision against itself reports no changes", async () => {
        const sp = await space();
        const p = await page(sp.id, "Сама з собою", "щось\n\nтам");
        const lines = await svc.diff(admin, p.id, 1, 1);
        expect(lines.filter((l) => l.op !== "same")).toEqual([]);
    });

    slow("saving the same text with CRLF line endings does not create a version", async () => {
        const sp = await space();
        const p = await page(sp.id, "Рядки", "перший рядок\nдругий рядок");
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "перший рядок\r\nдругий рядок" });
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
    });

    slow("re-saving the content a page returned (CRLF origin) does not create a version", async () => {
        const sp = await space();
        const p = await page(sp.id, "Розрив", "a\r\n\r\nb");
        const read = await svc.getPage(admin, p.id);
        await svc.updatePage(admin, p.id, { baseVersion: read.version, contentMd: read.contentMd });
        expect((await svc.getPage(admin, p.id)).version).toBe(read.version);
    });
});

// ---- version monotonicity ------------------------------------------------------

describe("version monotonicity after failed writes", () => {
    slow("a stale baseVersion is refused with 409 and writes no version and no revision", async () => {
        const sp = await space();
        const p = await page(sp.id, "Конфлікт", "v1");
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "v2" });
        expect(await errOf(svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "stale" }))).toMatchObject({ status: 409 });
        const after = await svc.getPage(admin, p.id);
        expect(after.version).toBe(2);
        expect(after.contentMd).toBe("v2");
        expect(await revisionCount(p.id)).toBe(2);
    });

    it.each([
        ["blank title", { title: "   " }],
        ["review interval 0", { reviewIntervalDays: 0 }],
        ["review interval -3", { reviewIntervalDays: -3 }],
        ["unknown status", { status: "archived" as any }],
        ["owner that does not exist", { ownerId: "no-such-user" }],
    ])("a rejected update (%s) leaves version and revisions unchanged", async (_label, bad) => {
        const sp = await space();
        const p = await page(sp.id, "Відхилена", "текст");
        expect(await errOf(svc.updatePage(admin, p.id, { baseVersion: 1, ...bad }))).toBeDefined();
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
        expect(await revisionCount(p.id)).toBe(1);
    }, SLOW);

    slow("the next successful save after rejected ones takes version 2, with no gap", async () => {
        const sp = await space();
        const p = await page(sp.id, "Без пропусків", "текст");
        await errOf(svc.updatePage(admin, p.id, { baseVersion: 1, title: "  " }));
        await errOf(svc.updatePage(admin, p.id, { baseVersion: 9, contentMd: "x" }));
        const ok = await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "нарешті" });
        expect(ok.version).toBe(2);
        expect((await svc.listRevisions(admin, p.id)).map((r) => r.version)).toEqual([2, 1]);
    });

    slow("saving unchanged content through updatePage does not create a version", async () => {
        const sp = await space();
        const p = await page(sp.id, "Без змін", "стабільний текст");
        const read = await svc.getPage(admin, p.id);
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: read.contentMd, title: read.title });
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
    });

    slow("an empty-string ownerId is rejected with a client error, not a database error", async () => {
        const sp = await space();
        const p = await page(sp.id, "Порожній власник", "текст");
        const err = await errOf(svc.updatePage(admin, p.id, { baseVersion: 1, ownerId: "" }));
        expect([400, 404]).toContain(err?.status);
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
    });
});

// ---- ownership -----------------------------------------------------------------

describe("ownership", () => {
    slow("an editor cannot make an outsider the page owner (owner would gain implicit edit)", async () => {
        const sp = await space();
        const editor = await human();
        const outsider = await human();
        await grant("space", sp.id, editor, "edit");
        const p = await page(sp.id, "Внутрішня", "секрет");
        await svc.updatePage(editor, p.id, { baseVersion: 1, ownerId: outsider.id });
        expect(await errOf(svc.getPage(outsider, p.id))).toMatchObject({ status: 404 });
    });
});

// ---- tags ----------------------------------------------------------------------

describe("tags", () => {
    slow("tags that differ only by surrounding whitespace collapse to one", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Теги", contentMd: "x", tags: ["  alpha ", "alpha", "alpha\t"] });
        expect(p.tags).toEqual(["alpha"]);
    });

    slow("empty and whitespace-only tags are dropped", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Порожні", contentMd: "x", tags: ["", "   ", "beta"] });
        expect(p.tags).toEqual(["beta"]);
    });

    slow("tags that are canonically equal Unicode (NFC vs NFD) collapse to one", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Юнікод", contentMd: "x", tags: ["Café", "Cafe\u0301"] });
        expect(p.tags).toHaveLength(1);
    });

    slow("a null tag is rejected, not stored as the text 'null'", async () => {
        const sp = await space();
        expect(await errOf(svc.createPage(admin, { spaceId: sp.id, title: "Null", contentMd: "x", tags: [null as any] }))).toMatchObject({
            status: 400,
        });
    });

    slow("a tags value that is not an array is rejected with 400, not a server error", async () => {
        const sp = await space();
        expect(await errOf(svc.createPage(admin, { spaceId: sp.id, title: "Рядок", contentMd: "x", tags: "alpha" as any }))).toMatchObject({
            status: 400,
        });
    });

    slow("two thousand distinct tags are stored in full and in order", async () => {
        const sp = await space();
        const tags = Array.from({ length: 2000 }, (_, i) => `t${i}`);
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Багато", contentMd: "x", tags });
        expect(p.tags).toEqual(tags);
    });
});

// ---- reviewIntervalDays --------------------------------------------------------

describe("reviewIntervalDays boundaries", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("interval %s is rejected with 400", async (value) => {
        const sp = await space();
        expect(await errOf(svc.createPage(admin, { spaceId: sp.id, title: "Інтервал", contentMd: "x", reviewIntervalDays: value }))).toMatchObject({
            status: 400,
        });
    }, SLOW);

    slow("an interval of 10000 days is accepted and yields a valid due date", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Довгий", contentMd: "x", reviewIntervalDays: 10000 });
        expect(p.reviewIntervalDays).toBe(10000);
        expect(Number.isNaN(Date.parse(p.reviewDueAt ?? ""))).toBe(false);
    });

    slow("an interval too large to express as a date is rejected at create with 400", async () => {
        const sp = await space();
        const title = uid("Велетень");
        expect(await errOf(svc.createPage(admin, { spaceId: sp.id, title, contentMd: "x", reviewIntervalDays: 200_000_000 }))).toMatchObject({
            status: 400,
        });
        expect((await svc.getTree(admin, sp.id)).some((n) => n.title === title)).toBe(false);
    });

    slow("an interval too large to express as a date is rejected at update with 400", async () => {
        const sp = await space();
        const p = await page(sp.id, "Оновлення велетня", "x");
        expect(await errOf(svc.updatePage(admin, p.id, { baseVersion: 1, reviewIntervalDays: 200_000_000 }))).toMatchObject({ status: 400 });
    });
});

// ---- drafts (assumption: drafts are readable, labelled) -------------------------

describe("draft status (assumption: a label, readable by readers of the space)", () => {
    slow("a draft page is marked draft in the tree", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Чернетка", contentMd: "x", status: "draft" });
        const node = (await svc.getTree(admin, sp.id)).find((n) => n.id === p.id);
        expect(node?.status).toBe("draft");
    });

    slow("a draft page is found by search for a reader of the space", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const word = uid("zzdraft");
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Чорновик", contentMd: word, status: "draft" });
        await flushSearchIndex();
        expect((await svc.search(reader, word)).map((h) => h.pageId)).toContain(p.id);
    });

    slow("a draft page is included in the export for a reader of the space", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Чорновий експорт", contentMd: "текст", status: "draft" });
        const files = await svc.exportSpace(reader, sp.id);
        expect(files.some((f) => f.contentMd.includes("Чорновий експорт"))).toBe(true);
        expect(p.status).toBe("draft");
    });
});

// ---- tree, delete and move -----------------------------------------------------

describe("tree, delete and move", () => {
    slow("deleting a parent removes its whole live subtree from tree and search", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const a = await page(sp.id, uid("Корінь"), "a");
        const b = await page(sp.id, uid("Дитина"), "b", a.id);
        const word = uid("zzgrand");
        const c = await page(sp.id, uid("Онук"), word, b.id);
        await svc.deletePage(admin, a.id);
        const ids = (await svc.getTree(admin, sp.id)).map((n) => n.id);
        expect(ids).not.toContain(a.id);
        expect(ids).not.toContain(b.id);
        expect(ids).not.toContain(c.id);
        await flushSearchIndex();
        expect((await svc.search(reader, word)).map((h) => h.pageId)).not.toContain(c.id);
        expect(await errOf(svc.getPage(admin, b.id))).toMatchObject({ status: 404 });
    });

    slow("moving a page under its own deleted descendant is refused with 404", async () => {
        const sp = await space();
        const a = await page(sp.id, uid("A"), "a");
        const b = await page(sp.id, uid("B"), "b", a.id);
        await svc.deletePage(admin, b.id);
        expect(await errOf(svc.movePage(admin, a.id, { parentId: b.id }))).toMatchObject({ status: 404 });
    });

    slow("moving a page under its own grandchild is refused with 400", async () => {
        const sp = await space();
        const a = await page(sp.id, uid("A"), "a");
        const b = await page(sp.id, uid("B"), "b", a.id);
        const c = await page(sp.id, uid("C"), "c", b.id);
        expect(await errOf(svc.movePage(admin, a.id, { parentId: c.id }))).toMatchObject({ status: 400 });
    });

    slow("moving a page under itself is refused with 400", async () => {
        const sp = await space();
        const a = await page(sp.id, uid("A"), "a");
        expect(await errOf(svc.movePage(admin, a.id, { parentId: a.id }))).toMatchObject({ status: 400 });
    });

    slow("moving a page under a parent in another space is refused and the page stays put", async () => {
        const sp1 = await space();
        const sp2 = await space();
        const a = await page(sp1.id, uid("A"), "a");
        const foreign = await page(sp2.id, uid("Чужа"), "x");
        expect(await errOf(svc.movePage(admin, a.id, { parentId: foreign.id }))).toMatchObject({ status: 400 });
        expect((await svc.getPage(admin, a.id)).spaceId).toBe(sp1.id);
    });

    slow("creating a page under a parent in another space is refused with 400", async () => {
        const sp1 = await space();
        const sp2 = await space();
        const parent = await page(sp1.id, uid("Батько"), "x");
        expect(await errOf(svc.createPage(admin, { spaceId: sp2.id, parentId: parent.id, title: "Чужа дитина", contentMd: "x" }))).toMatchObject({
            status: 400,
        });
    });

    slow("moving a page under a deleted parent is refused with 404", async () => {
        const sp = await space();
        const a = await page(sp.id, uid("A"), "a");
        const b = await page(sp.id, uid("B"), "b");
        await svc.deletePage(admin, b.id);
        expect(await errOf(svc.movePage(admin, a.id, { parentId: b.id }))).toMatchObject({ status: 404 });
    });

    slow("moving a child out and back keeps sibling positions unique", async () => {
        const sp = await space();
        const parent = await page(sp.id, uid("Батько"), "x");
        const other = await page(sp.id, uid("Інший батько"), "x");
        const c1 = await page(sp.id, uid("c1"), "1", parent.id);
        const c2 = await page(sp.id, uid("c2"), "2", parent.id);
        await page(sp.id, uid("c3"), "3", parent.id);
        await svc.movePage(admin, c2.id, { parentId: other.id });
        await svc.movePage(admin, c2.id, { parentId: parent.id });
        const positions = (await svc.getTree(admin, sp.id)).filter((n) => n.parentId === parent.id).map((n) => n.position);
        expect(new Set(positions).size).toBe(positions.length);
        expect(c1.id).toBeDefined();
    });

    slow("moving onto an occupied explicit position keeps sibling positions unique (design)", async () => {
        const sp = await space();
        const parent = await page(sp.id, uid("Батько"), "x");
        await page(sp.id, uid("c1"), "1", parent.id);
        await page(sp.id, uid("c2"), "2", parent.id);
        const mover = await page(sp.id, uid("mover"), "m");
        await svc.movePage(admin, mover.id, { parentId: parent.id, position: 0 });
        const positions = (await svc.getTree(admin, sp.id)).filter((n) => n.parentId === parent.id).map((n) => n.position);
        expect(new Set(positions).size).toBe(positions.length);
    });

    slow("a non-admin editor cannot move a page into a more open parent and expose it to a reader", async () => {
        // The page is private (reader explicitly denied on its parent). Alice may edit the page and the destination,
        // but not admin the audience. After the move the reader inherits space read through the new parent.
        const sp = await space();
        const reader = await human();
        const alice = await human();
        await grant("space", sp.id, reader, "read");
        const secret = await page(sp.id, uid("Секретна"), "s");
        await svc.setGrant(admin, { resourceType: "page", resourceId: secret.id, principalType: "user", principalId: reader.id, level: "none" });
        const x = await page(sp.id, uid("Приватна"), "private", secret.id);
        const open = await page(sp.id, uid("Відкрита"), "open");
        await grant("page", x.id, alice, "edit");
        await grant("page", open.id, alice, "edit");
        expect(await errOf(svc.getPage(reader, x.id))).toMatchObject({ status: 404 });
        await svc.movePage(alice, x.id, { parentId: open.id });
        expect(await errOf(svc.getPage(reader, x.id))).toMatchObject({ status: 404 });
    });
});

// ---- search --------------------------------------------------------------------

await flushSearchIndex();
describe("search", () => {
    slow("a page the reader cannot read is never returned", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const secret = await svc.createPage(admin, { spaceId: sp.id, title: "Таємна", contentMd: "zzsecretzz" });
        await svc.setGrant(admin, { resourceType: "page", resourceId: secret.id, principalType: "user", principalId: reader.id, level: "none" });
        await flushSearchIndex();
        expect((await svc.search(reader, "zzsecretzz")).map((h) => h.pageId)).not.toContain(secret.id);
    });

    slow("unreadable pages that rank higher do not hide a readable match", async () => {
        const hidden = await space();
        const open = await space();
        const reader = await human();
        await grant("space", open.id, reader, "read");
        const word = uid("zzrank");
        for (let n = 0; n < 8; n++) {
            await svc.createPage(admin, { spaceId: hidden.id, title: `Прихована ${n}`, contentMd: `${word} ${word} ${word}` });
        }
        const visible = await svc.createPage(admin, { spaceId: open.id, title: "Видима", contentMd: word });
        await flushSearchIndex();
        const hits = await svc.search(reader, word, { limit: 1 });
        expect(hits.map((h) => h.pageId)).toEqual([visible.id]);
    });

    it.each(["%", "_", "'", "\\", '"', "&", "|", ":*", "!", "(", ")"])(
        "search for %s returns only pages whose text contains that character",
        async (ch) => {
            const sp = await space();
            const pages = [
                await svc.createPage(admin, { spaceId: sp.id, title: "Знак", contentMd: `текст ${ch} тут` }),
                await svc.createPage(admin, { spaceId: sp.id, title: "Звичайна", contentMd: "просто слова без знаків" }),
            ];
            await flushSearchIndex();
            const hits = await svc.search(admin, ch, { spaceId: sp.id });
            for (const h of hits) {
                const full = pages.find((p) => p.id === h.pageId);
                expect(full).toBeDefined();
                expect(full?.contentMd.includes(ch) || full?.title.includes(ch)).toBe(true);
            }
        },
        SLOW,
    );

    slow("a negated term '!word' does not return pages without that word (not match-everything)", async () => {
        const sp = await space();
        const control = await svc.createPage(admin, { spaceId: sp.id, title: "Контроль", contentMd: "нічого особливого" });
        await svc.createPage(admin, { spaceId: sp.id, title: "Ціль", contentMd: "zzneg тут" });
        await flushSearchIndex();
        const hits = await svc.search(admin, "!zzneg", { spaceId: sp.id });
        expect(hits.map((h) => h.pageId)).not.toContain(control.id);
    });

    slow("a snippet of a multi-line page contains the matched word on one line", async () => {
        const sp = await space();
        const word = uid("zzsnip");
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Багаторядкова", contentMd: `перший рядок\n\nдругий ${word}\nтретій` });
        await flushSearchIndex();
        const hit = (await svc.search(admin, word)).find((h) => h.pageId === p.id);
        expect(hit?.snippet).toContain(word);
        expect(hit?.snippet.includes("\n")).toBe(false);
    });

    slow("a snippet never ends in half of a surrogate pair", async () => {
        const sp = await space();
        const word = uid("zzsurr");
        // The snippet keeps plain[0..240). Place the emoji's high surrogate at index 239 so the cut lands inside the pair.
        const pad = "a".repeat(239 - word.length);
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Емодзі", contentMd: `${word}${pad}😀${"b".repeat(50)}` });
        await flushSearchIndex();
        const hit = (await svc.search(admin, word)).find((h) => h.pageId === p.id);
        expect(hit).toBeDefined();
        expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(hit?.snippet ?? "")).toBe(false);
    });
});

// ---- export and stale ----------------------------------------------------------

describe("export", () => {
    slow("Відкликання доступу зупиняє наступну порцію експорту", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        await page(sp.id, "A", "one");
        await page(sp.id, "B", "two");
        const files = await spaceExport(db, reader, sp.id, 1);
        expect((await files.next()).done).toBe(false);
        await grant("space", sp.id, reader, "none");
        await expect(files.next()).rejects.toMatchObject({ status: 403 });
    });

    slow("export never produces a path with a parent-directory segment", async () => {
        const sp = await space();
        const parent = await page(sp.id, "..", "p");
        await page(sp.id, "Дочірня", "c", parent.id);
        const files = await svc.exportSpace(admin, sp.id);
        for (const f of files) expect(f.path.split("/")).not.toContain("..");
    });

    slow("export omits the title of an ancestor the reader cannot read", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const secret = await page(sp.id, "Таємний розділ", "s");
        await svc.setGrant(admin, { resourceType: "page", resourceId: secret.id, principalType: "user", principalId: reader.id, level: "none" });
        await page(sp.id, "Відкрита сторінка", "o", secret.id);
        await grant("page", (await svc.getTree(admin, sp.id)).find((n) => n.title === "Відкрита сторінка")!.id, reader, "read");
        const files = await svc.exportSpace(reader, sp.id);
        expect(files.some((f) => f.path.includes("Таємний"))).toBe(false);
        expect(files.some((f) => f.contentMd.includes("Відкрита сторінка"))).toBe(true);
    });

    slow("export gives each readable page a unique path even when titles collide", async () => {
        const sp = await space();
        await page(sp.id, "Однакова", "1");
        await page(sp.id, "Однакова", "2");
        const paths = (await svc.exportSpace(admin, sp.id)).map((f) => f.path);
        expect(new Set(paths).size).toBe(paths.length);
    });
});

describe("listStale and verification", () => {
    slow("listStale never returns a page the reader cannot read", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, reader, "read");
        const secret = await svc.createPage(admin, { spaceId: sp.id, title: "Прострочена таємна", contentMd: "x", reviewIntervalDays: 1 });
        await svc.setGrant(admin, { resourceType: "page", resourceId: secret.id, principalType: "user", principalId: reader.id, level: "none" });
        await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [secret.id]);
        expect((await svc.listStale(reader, { spaceId: sp.id })).map((p) => p.id)).not.toContain(secret.id);
    });

    slow("a page verified just now is not stale", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Перевірена", contentMd: "x", reviewIntervalDays: 1 });
        await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [p.id]);
        await svc.verifyPage(admin, p.id, { baseVersion: 1 });
        expect((await svc.listStale(admin, { spaceId: sp.id })).map((x) => x.id)).not.toContain(p.id);
    });

    slow("saving new text clears a page's verification", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Зміна", contentMd: "x", reviewIntervalDays: 7 });
        await svc.verifyPage(admin, p.id, { baseVersion: 1 });
        const changed = await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "інший текст" });
        expect(changed.verifiedAt).toBeNull();
    });

    slow("a verification from a stale screen is refused and never stamps a newer, unreviewed version", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Застаріла", contentMd: "v1", reviewIntervalDays: 7 });
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "v2, ще не переглянута" });
        await expect(svc.verifyPage(admin, p.id, { baseVersion: 1 })).rejects.toMatchObject({ status: 409 });
        expect((await svc.getPage(admin, p.id)).verifiedAt).toBeNull();
        // The verification names the version it reviewed: a body without one is refused.
        await expect(svc.verifyPage(admin, p.id, {} as { baseVersion: number })).rejects.toMatchObject({ status: 400 });
        expect((await svc.verifyPage(admin, p.id, { baseVersion: 2 })).verifiedAt).not.toBeNull();
    });
});

// ---- proposals -----------------------------------------------------------------

describe("proposals", () => {
    slow("accepting a stale edit proposal keeps a concurrent edit to another paragraph", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Абзаци", "Перший абзац.\n\nДругий абзац.\n\nТретій абзац.");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "Перший АБЗАЦ.\n\nДругий абзац.\n\nТретій абзац." });
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "Перший абзац.\n\nДругий абзац.\n\nТретій ЗМІНЕНО." });
        const accepted = await svc.acceptProposal(admin, prop.id);
        expect(accepted.status).toBe("accepted");
        const after = (await svc.getPage(admin, p.id)).contentMd;
        expect(after).toContain("Перший АБЗАЦ");
        expect(after).toContain("ЗМІНЕНО");
    });

    slow("accepting a stale proposal keeps a title changed after the proposal was made", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Назва А", "рядок один\n\nрядок два");
        await svc.updatePage(admin, p.id, { baseVersion: 1, title: "Назва Б" });
        // The author changes only the text; the title is whatever the page had when the proposal was made.
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "рядок ОДИН\n\nрядок два" });
        await svc.updatePage(admin, p.id, { baseVersion: 2, title: "Назва В" });
        await svc.acceptProposal(admin, prop.id);
        expect((await svc.getPage(admin, p.id)).title).toBe("Назва В");
    });

    slow("accepting an edit proposal whose base revision was removed is refused without force", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Без бази", "вихідний текст");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "пропозиція" });
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "нова правка" });
        await db.query("DELETE FROM revisions WHERE page_id = $1 AND version = 1", [p.id]);
        expect(await errOf(svc.acceptProposal(admin, prop.id))).toMatchObject({ status: 409 });
        expect((await svc.getPage(admin, p.id)).contentMd).toBe("нова правка");
    });

    slow("the diff of a proposal whose base revision is gone shows no current text as unchanged", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Без бази 2", "вихідний");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "пропозиція" });
        await svc.updatePage(admin, p.id, { baseVersion: 1, contentMd: "ПОТОЧНИЙ ТЕКСТ" });
        await db.query("DELETE FROM revisions WHERE page_id = $1 AND version = 1", [p.id]);
        const dto = await svc.getProposal(admin, prop.id);
        expect((dto as any).diff.filter((l: any) => l.op === "same")).toEqual([]);
    });

    slow("a reviewer can reject a proposal whose target page was deleted", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Видалена мета", "текст");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "нове" });
        await svc.deletePage(admin, p.id);
        const rejected = await svc.rejectProposal(admin, prop.id, { note: "сторінку видалено" });
        expect(rejected.status).toBe("rejected");
    });

    slow("a withdrawn proposal cannot be accepted afterwards", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, author, "propose");
        const p = await page(sp.id, "Відкликана", "текст");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: 1, contentMd: "нове" });
        await svc.withdrawProposal(author, prop.id);
        expect(await errOf(svc.acceptProposal(admin, prop.id))).toMatchObject({ status: 400 });
        expect((await svc.getPage(admin, p.id)).version).toBe(1);
    });

    slow("a create proposal cannot name a parent in another space", async () => {
        const sp1 = await space();
        const sp2 = await space();
        const author = await human();
        await grant("space", sp1.id, author, "propose");
        await grant("space", sp2.id, author, "propose");
        const parent = await page(sp1.id, "Батько", "x");
        expect(
            await errOf(svc.createProposal(author, { kind: "create", spaceId: sp2.id, parentId: parent.id, title: "Чужа", contentMd: "x" })),
        ).toMatchObject({ status: 400 });
    });

    slow("an edit proposal with a base version beyond the current one is refused with 400", async () => {
        const sp = await space();
        const p = await page(sp.id, "Майбутня", "x");
        expect(await errOf(svc.createProposal(admin, { kind: "edit", pageId: p.id, baseVersion: 99, contentMd: "y" }))).toMatchObject({
            status: 400,
        });
    });
});

// ---- merge (pure) ---------------------------------------------------------------

describe("mergeProposal", () => {
    slow("a proposal with no change keeps a concurrent edit", async () => {
        expect(mergeProposal("a\nb", "a\nb", "a\nB2")).toBe("a\nB2");
    });

    slow("edits far apart in the same file both survive the merge", async () => {
        expect(mergeProposal("a\nb\nc\nd\ne\nf\ng\nh", "a\nB\nc\nd\ne\nf\ng\nh", "a\nb\nc\nd\ne\nf\nG\nh")).toBe("a\nB\nc\nd\ne\nf\nG\nh");
    });

    slow("edits to the same line on both sides are reported as a conflict", async () => {
        expect(mergeProposal("a\nb\nc", "a\nX\nc", "a\nY\nc")).toBeNull();
    });
});

// ---- markdown normalization -----------------------------------------------------

describe("markdown normalization: idempotency on tricky inputs", () => {
    it.each([
        ["nested bullets", "- a\n    - b\n        - c\n- d"],
        ["ordered with sub-list", "1. one\n2. two\n   1. sub\n3. three"],
        ["simple table", "| a | b |\n|---|---|\n| x | y |"],
        ["four-backtick fence with inner fence", "````\n```\ninner\n```\n````"],
        ["tilde fence with rule", "~~~\n***\n~~~"],
        ["html block", "<div>\n<b>hi</b>\n</div>\n\ntext"],
        ["hard break with two spaces", "foo  \nbar"],
        ["rtl", "שלום עולם\n\nمرحبا"],
        ["emoji", "party 🎉🎉 done"],
        ["markup-like text", "*not emphasis* and _under_ and 2*3*4"],
        ["heading-like without space", "# Title\n\n#not heading"],
        ["bold inside fence", "```\n**bold** _it_\n```"],
    ])("normalizing twice equals normalizing once: %s", async (_label, input) => {
        const once = await normalizeMarkdown(input);
        expect(await normalizeMarkdown(once)).toBe(once);
    }, SLOW);

    slow("code fence content survives normalization (inner fences and tilde lines kept)", async () => {
        const out = await normalizeMarkdown("````\n```\ninner\n~~~\n```\n````");
        expect(out).toContain("```\ninner\n~~~\n```");
    });

    slow("a hard break written with two trailing spaces stays a line break", async () => {
        expect(await normalizeMarkdown("foo  \nbar")).toMatch(/foo(\\| {2})\nbar/);
    });

    slow("raw HTML text content survives normalization", async () => {
        expect(await normalizeMarkdown("<div>важливий текст</div>")).toContain("важливий текст");
    });

    slow("a 20000-character line is kept whole", async () => {
        const line = "x".repeat(20000);
        expect(await normalizeMarkdown(line)).toBe(line);
    });

    slow("whitespace-only markdown normalizes to empty", async () => {
        expect(await normalizeMarkdown(" \n\t \n")).toBe("");
    });

    slow("a shell command with a line continuation keeps its line break inside the code block", async () => {
        const out = await normalizeMarkdown("```bash\ndocker run \\\n  -p 80:80 nginx\n```");
        expect(out).toContain("docker run \\\n  -p 80:80 nginx");
    });

    slow("a backslash at the end of a paragraph line does not become the literal text backslash-n", async () => {
        const out = await normalizeMarkdown("Файл лежить у C:\\\nDocs");
        expect(out.includes("\\n")).toBe(false);
    });

    slow("a table cell with an escaped pipe keeps that cell and the next cell", async () => {
        const out = await normalizeMarkdown("| k | v |\n|---|---|\n| a\\|b | c |");
        const cells = out
            .split("\n")[2]
            .split(/(?<!\\)\|/)
            .map((s) => s.trim())
            .filter(Boolean);
        expect(cells).toEqual(["a\\|b", "c"]);
    });

    slow("CRLF input normalizes to the same text as LF input", async () => {
        expect(await normalizeMarkdown("a\r\nb\r\n\r\nc")).toBe(await normalizeMarkdown("a\nb\n\nc"));
    });

    slow("CRLF input is stable after one normalization pass", async () => {
        const once = await normalizeMarkdown("a\r\n\r\nb\r\n\r\nc");
        expect(await normalizeMarkdown(once)).toBe(once);
    });
});
