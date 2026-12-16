/**
 * Search end to end on PGlite: the query syntax and filters, typo, layout and transliteration, inflection, phrases,
 * exclusions, atoms, permission isolation, deleted pages, every write path that changes the index, and the backfill
 * of rows written before the stem columns existed. The PostgreSQL timing budgets live in search-integration.pg.test.ts.
 */
import { flushSearchIndex } from "../src/search/indexer.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { backfillSearchIndex, rebuildSearchIndex } from "../src/search/store.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { mulberry32 } from "./helpers/search-haystack.js";

let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const DAY_MS = 86_400_000;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [id, "admin-search@test.local", "Адмін"]);
    admin = { type: "user", id, name: "Адмін", email: "admin-search@test.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

// ---- fixtures ----------------------------------------------------------------------------

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@test.local`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

async function space(key?: string): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: key ?? uid("SR"), name: uid("Простір") });
}

async function grantSpace(sp: SpaceDto, actor: Actor): Promise<void> {
    await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: actor.id, level: "read" });
}

/** Ids of the hits for a query, as the given actor sees them. */
async function ids(actor: Actor, q: string, opts: { spaceId?: string; limit?: number; mode?: "all" | "any" } = {}): Promise<string[]> {
    await flushSearchIndex();
    return (await svc.search(actor, q, { limit: 50, ...opts })).map((h) => h.pageId);
}

// ---- query syntax and ranking ----------------------------------------------------------------

describe("query syntax on a shared corpus", () => {
    let reader: Actor;
    let sp: SpaceDto;
    let vacation: string;
    let access: string;
    let zefir: string;
    let fund: string;
    let ticket: string;
    let access2: string;

    beforeAll(async () => {
        reader = await human();
        sp = await space("SYN" + Date.now().toString(36).toUpperCase());
        await grantSpace(sp, reader);
        vacation = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Інструкція з відпустки",
                contentMd: "Заявки на відпустку подаються за два тижні. Тікет CTR-9921 закрито. Контакт: ivan.kashtan@example.org",
                tags: ["hr"],
            })
        ).id;
        access = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Налаштування доступу до сервера",
                contentMd: "Доступ до сервера Каштан видає адміністратор. Версія v3.14.2 підтримує ключі ed25519.",
                tags: ["інфра"],
            })
        ).id;
        zefir = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Протокол Зефір",
                contentMd: "Для входу використовуйте протокол Зефір з двофакторною автентифікацією.",
            })
        ).id;
        fund = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Ферма Гудзик",
                contentMd: "Ферма Гудзик розташована в Чернігові; заявки веде Оксана.",
            })
        ).id;
        ticket = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Журнал змін",
                contentMd: "Звіт про доступ до бухгалтерії. Записи ABC-123 перевірено.",
            })
        ).id;
        access2 = (
            await svc.createPage(admin, {
                spaceId: sp.id,
                title: "Доступ до бухгалтерії",
                contentMd: "Бухгалтерія отримує доступ через окремий запит.",
            })
        ).id;
    }, 120_000);

    it("inflected forms match: автентифікації зефіру finds the Зефір page", async () => {
        expect(await ids(reader, "автентифікації зефіру", { spaceId: sp.id })).toContain(zefir);
    });

    it("a typo is corrected: гудзк ферми finds the farm page and suggests the correct word", async () => {
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "гудзк ферми", { spaceId: sp.id });
        expect(res.hits.map((h) => h.pageId)).toContain(fund);
        expect(res.suggestion).toContain("гудзик");
        expect(res.total).toBeGreaterThanOrEqual(1);
    });

    it("keyboard layout: ljcnegb (доступи typed in Latin) finds the access pages", async () => {
        const got = await ids(reader, "ljcnegb", { spaceId: sp.id });
        expect(got).toContain(access);
        expect(got).toContain(access2);
    });

    it("transliteration: dostup finds pages written in Ukrainian", async () => {
        expect(await ids(reader, "dostup", { spaceId: sp.id })).toContain(access);
    });

    it("a quoted phrase needs its words in order", async () => {
        expect(await ids(reader, '"заявки на відпустку"', { spaceId: sp.id })).toContain(vacation);
        expect(await ids(reader, '"відпустку заявки"', { spaceId: sp.id })).not.toContain(vacation);
    });

    it("exclusion removes pages that contain the excluded word", async () => {
        const got = await ids(reader, "доступ -сервера", { spaceId: sp.id });
        expect(got).toContain(access2);
        expect(got).not.toContain(access);
    });

    it("atoms are verbatim: ticket ids, versions and e-mails", async () => {
        expect(await ids(reader, "CTR-9921", { spaceId: sp.id })).toEqual([vacation]);
        expect(await ids(reader, "v3.14.2", { spaceId: sp.id })).toContain(access);
        expect(await ids(reader, "ivan.kashtan@example.org", { spaceId: sp.id })).toEqual([vacation]);
        expect(await ids(reader, "ABC-123", { spaceId: sp.id })).toContain(ticket);
    });

    it("OR joins two words into one clause", async () => {
        const got = await ids(reader, "Зефір OR Гудзик", { spaceId: sp.id });
        expect(got).toEqual(expect.arrayContaining([zefir, fund]));
    });

    it("mode any ranks natural-language questions by how many words match", async () => {
        const q = "як отримати відпустку і доступ до сервера";
        expect(await ids(reader, q, { spaceId: sp.id })).toEqual([]); // all words must match: "як" and "і" do not
        // Both pages match one word each; the access page matches "сервера" and "доступ", the vacation page one word.
        const any = await ids(reader, q, { spaceId: sp.id, mode: "any" });
        expect(any).toContain(access);
        expect(any).toContain(vacation);
        expect(any.indexOf(access)).toBeLessThan(any.indexOf(vacation));
    });

    it("in:title matches the title only", async () => {
        const got = await ids(reader, "in:title доступу", { spaceId: sp.id });
        expect(got).toEqual(expect.arrayContaining([access, access2]));
        expect(got).not.toContain(ticket); // "доступ" is in its body only
    });

    it("tag: and space: filters narrow the results", async () => {
        expect(await ids(reader, "tag:hr", { spaceId: sp.id })).toEqual([vacation]);
        expect(await ids(reader, `space:${sp.key}`)).toEqual(expect.arrayContaining([vacation, access, zefir]));
    });

    it("author: matches the owner or last editor by name", async () => {
        const got = await ids(reader, "author:адмін", { spaceId: sp.id });
        expect(got).toEqual(expect.arrayContaining([vacation, zefir]));
    });

    it("a query with only exclusions returns nothing (no match-everything)", async () => {
        expect(await ids(reader, "-зефір", { spaceId: sp.id })).toEqual([]);
    });

    it("a filter alone lists the pages that match it", async () => {
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "tag:інфра", { spaceId: sp.id });
        expect(res.hits.map((h) => h.pageId)).toEqual([access]);
        expect(res.total).toBe(1);
    });

    it("hits carry highlights into the snippet, matchedIn, updatedAt and a score", async () => {
        await flushSearchIndex();
        const hit = (await svc.search(reader, "Зефір", { spaceId: sp.id })).find((h) => h.pageId === zefir);
        expect(hit).toBeDefined();
        expect(hit?.matchedIn).toBe("title");
        expect(hit?.highlights.length).toBeGreaterThan(0);
        const [start, end] = hit!.highlights[0];
        expect(hit!.snippet.slice(start, end).toLowerCase()).toContain("зефір");
        expect(Date.parse(hit!.updatedAt)).not.toBeNaN();
        expect(hit!.score).toBeGreaterThan(0);
    });

    it("the limit caps the hits, the total counts every readable match", async () => {
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "доступ", { spaceId: sp.id, limit: 1 });
        expect(res.hits).toHaveLength(1);
        expect(res.total).toBe(3);
        expect(res.tookMs).toBeGreaterThanOrEqual(0);
    });

    it("a 600-character query is cut to 500 characters and still answers", async () => {
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "зефір ".repeat(120), { spaceId: sp.id });
        expect(Array.isArray(res.hits)).toBe(true);
    });

    it("an empty query returns nothing", async () => {
        await flushSearchIndex();
        expect(await svc.search(reader, "   ")).toEqual([]);
    });
});

// ---- permission isolation -------------------------------------------------------------------

describe("permission isolation", () => {
    it("hidden pages are never returned, never counted, and never suggested", async () => {
        const open = await space();
        const hidden = await space();
        const reader = await human();
        await grantSpace(open, reader);
        const visible = await svc.createPage(admin, { spaceId: open.id, title: "Видима", contentMd: "відкритийтекстдоступний" });
        const secret = await svc.createPage(admin, { spaceId: hidden.id, title: "Таємна", contentMd: "секретнийтермін тільки для адміна" });

        // The word exists only on the hidden page: the reader gets no hit, no total and no suggestion for it.
        await flushSearchIndex();
        const exact = await svc.searchDetailed(reader, "секретнийтермін");
        expect(exact.hits).toEqual([]);
        expect(exact.total).toBe(0);
        expect(exact.suggestion).toBeNull();

        await flushSearchIndex();
        const typo = await svc.searchDetailed(reader, "секретнитермін");
        expect(typo.total).toBe(0);
        expect(typo.suggestion).toBeNull();
        expect(typo.hits.map((h) => h.pageId)).not.toContain(secret.id);

        await flushSearchIndex();
        expect((await svc.searchDetailed(reader, "відкритийтекстдоступний")).hits.map((h) => h.pageId)).toEqual([visible.id]);

        // The admin sees the hidden page, so the same typo is corrected for the admin.
        await flushSearchIndex();
        const adminFix = await svc.searchDetailed(admin, "секретнитермін");
        expect(adminFix.suggestion).toBe("секретнийтермін");
        expect(adminFix.hits.map((h) => h.pageId)).toContain(secret.id);

        // A word that is only a stem away from a hidden word: the reader gets nothing for it.
        const hiddenWord = await svc.createPage(admin, { spaceId: hidden.id, title: "Схована", contentMd: "зовсімінший словотаємний" });
        await flushSearchIndex();
        const readerHidden = await svc.searchDetailed(reader, "словотаємнкй");
        expect(readerHidden.hits).toEqual([]);
        expect(readerHidden.total).toBe(0);
        expect(readerHidden.suggestion).toBeNull();

        // "словотаємнкй" has one letter too many for a word only the hidden page has: the admin gets the correction.
        // (The word goes first: as the last word of a query it would be a prefix match, which needs no correction.)
        await flushSearchIndex();
        const adminTypo = await svc.searchDetailed(admin, "словотаємнкй зовсімінший");
        expect(adminTypo.total).toBeGreaterThanOrEqual(1);
        expect(adminTypo.suggestion).toContain("словотаємний");
        expect(hiddenWord.id).toBeTruthy();
    });

    it("mode=any: a correction is never taken from a page the reader cannot read", async () => {
        // "кошторис" is readable, so the query has readable hits in mode=any. The nearest word of "звітнийкодмаякк" exists
        // only on the hidden page: the reader must get neither that word as a suggestion nor any part of it.
        const open = await space();
        const hidden = await space();
        const reader = await human();
        await grantSpace(open, reader);
        await svc.createPage(admin, { spaceId: open.id, title: "Кошторис бюджетний", contentMd: "фінансовий план звітності" });
        await svc.createPage(admin, { spaceId: hidden.id, title: "Схована", contentMd: "звітнийкодмаяк прихований" });
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "кошторис звітнийкодмаякк", { mode: "any" });
        expect(res.total).toBeGreaterThanOrEqual(1);
        expect(res.suggestion).toBeNull();
        expect(JSON.stringify(res)).not.toContain("звітнийкодмаяк");
        // The admin sees the hidden page, so the same query gets the correction there.
        const adminFix = await svc.searchDetailed(admin, "кошторис звітнийкодмаякк", { mode: "any" });
        expect(adminFix.suggestion).toBe("кошторис звітнийкодмаяк");
    });

    it("mode=any: a correction to a word the reader can read is still suggested", async () => {
        const open = await space();
        const reader = await human();
        await grantSpace(open, reader);
        await svc.createPage(admin, { spaceId: open.id, title: "Кошторис бюджетний", contentMd: "фінансовий план звітності" });
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "кошторис плаан", { mode: "any" });
        expect(res.suggestion).toBe("кошторис план");
        expect(res.total).toBeGreaterThanOrEqual(1);
    });

    it("a word that exists only on hidden pages gets the correction it would get if those pages did not exist", async () => {
        // "плаан" is on a hidden page only. For the reader it is an unknown word, so it is corrected to the readable "план".
        const open = await space();
        const hidden = await space();
        const reader = await human();
        await grantSpace(open, reader);
        const visible = await svc.createPage(admin, { spaceId: open.id, title: "Кошторис бюджетний", contentMd: "фінансовий план звітності" });
        const secret = await svc.createPage(admin, { spaceId: hidden.id, title: "Схована", contentMd: "плаан прихований" });
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, "плаан");
        expect(res.suggestion).toBe("план");
        expect(res.hits.map((h) => h.pageId)).toEqual([visible.id]);
        expect(res.hits.map((h) => h.pageId)).not.toContain(secret.id);
        expect(res.total).toBe(1);
        // A word that exists nowhere, with the same readable nearest word, gets the same suggestion: the reader cannot
        // tell from the answer that the hidden page has the word.
        const unknown = await svc.searchDetailed(reader, "планп");
        expect(unknown.suggestion).toBe(res.suggestion);
    });

    it("a word whose only page was deleted is never suggested", async () => {
        const sp = await space();
        const live = await svc.createPage(admin, { spaceId: sp.id, title: "Пробна сторінка", contentMd: "пробнийтекст" });
        const gone = await svc.createPage(admin, { spaceId: sp.id, title: "Тимчасова", contentMd: "видаленийзміст" });
        // Indexed first, then deleted: the dictionary keeps the word of the deleted page.
        await flushSearchIndex();
        await svc.deletePage(admin, gone.id);
        await flushSearchIndex();
        // The deleted page's word is still in the typo dictionary, but no live page has it: it must not be suggested.
        const res = await svc.searchDetailed(admin, "пробнийтекст видаленийзмістт", { mode: "any" });
        expect(res.total).toBeGreaterThanOrEqual(1);
        expect(res.hits.map((h) => h.pageId)).toContain(live.id);
        expect(res.suggestion).toBeNull();
    });

    it("a reader's total never counts unreadable matches, even when they outnumber the readable ones", async () => {
        const open = await space();
        const hidden = await space();
        const reader = await human();
        await grantSpace(open, reader);
        const word = uid("вагомийслів");
        for (let n = 0; n < 30; n++) await svc.createPage(admin, { spaceId: hidden.id, title: `Прихована ${n}`, contentMd: word });
        const one = await svc.createPage(admin, { spaceId: open.id, title: "Видима", contentMd: word });
        await flushSearchIndex();
        const res = await svc.searchDetailed(reader, word, { limit: 5 });
        expect(res.total).toBe(1);
        expect(res.hits.map((h) => h.pageId)).toEqual([one.id]);
    });

    it("a page-level denial inside a readable space hides the page from search", async () => {
        const sp = await space();
        const reader = await human();
        await grantSpace(sp, reader);
        const denied = await svc.createPage(admin, { spaceId: sp.id, title: "Закрита", contentMd: "унікальнийзакритийтекст" });
        await svc.setGrant(admin, { resourceType: "page", resourceId: denied.id, principalType: "user", principalId: reader.id, level: "none" });
        expect(await ids(reader, "унікальнийзакритийтекст")).not.toContain(denied.id);
        expect(await ids(admin, "унікальнийзакритийтекст")).toContain(denied.id);
    });
});

// ---- deleted pages and write paths ------------------------------------------------------------

describe("the index follows every write path", () => {
    let sp: SpaceDto;
    let reader: Actor;
    beforeAll(async () => {
        sp = await space();
        reader = await human();
        await grantSpace(sp, reader);
    });

    it("a created page is found; a deleted page is not", async () => {
        const word = uid("вилученийтекст");
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Тимчасова", contentMd: word });
        expect(await ids(reader, word)).toContain(p.id);
        await svc.deletePage(admin, p.id);
        expect(await ids(reader, word)).not.toContain(p.id);
    });

    it("an update replaces the old words with the new ones", async () => {
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Оновлення", contentMd: "старийтекстабв" });
        expect(await ids(reader, "старийтекстабв")).toContain(p.id);
        await svc.updatePage(admin, p.id, { baseVersion: p.version, contentMd: "новийтекстабв" });
        expect(await ids(reader, "новийтекстабв")).toContain(p.id);
        expect(await ids(reader, "старийтекстабв")).not.toContain(p.id);
    });

    it("a title change is reflected in the title index (in:title)", async () => {
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Стара назва", contentMd: "текст без слова" });
        const updated = await svc.updatePage(admin, p.id, { baseVersion: p.version, title: "Нова назвазаміни" });
        expect(await ids(reader, "in:title назвазаміни")).toContain(p.id);
        await svc.updatePage(admin, p.id, { baseVersion: updated.version, title: "Стара назва" });
        expect(await ids(reader, "in:title назвазаміни")).not.toContain(p.id);
    });

    it("an accepted proposal makes its text searchable", async () => {
        const author = await human();
        await grantSpace(sp, author);
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Пропозиція", contentMd: "базовийтекст" });
        const prop = await svc.createProposal(author, { kind: "edit", pageId: p.id, baseVersion: p.version, title: "Пропозиція", contentMd: "запропонованийтекст" });
        expect(await ids(reader, "запропонованийтекст")).not.toContain(p.id);
        await svc.acceptProposal(admin, prop.id);
        expect(await ids(reader, "запропонованийтекст")).toContain(p.id);
    });

    it("a restored revision is searchable again", async () => {
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Відновлення", contentMd: "версіяперша" });
        await svc.updatePage(admin, p.id, { baseVersion: p.version, contentMd: "версіядруга" });
        expect(await ids(reader, "версіядруга")).toContain(p.id);
        await svc.restoreRevision(admin, p.id, 1);
        expect(await ids(reader, "версіяперша")).toContain(p.id);
        expect(await ids(reader, "версіядруга")).not.toContain(p.id);
    });

    it("attachments: a file name is searchable while attached and not after it is deleted", async () => {
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Файли", contentMd: "опис" });
        const att = await svc.uploadAttachment(admin, p.id, {
            fileName: "кошторис-квітень.txt",
            mimeType: "text/plain",
            data: new TextEncoder().encode("кошторис на квітень"),
        });
        expect(await ids(reader, "кошторис-квітень.txt")).toContain(p.id);
        expect(await ids(reader, "кошторис")).toContain(p.id);
        await svc.deleteAttachment(admin, att.id);
        expect(await ids(reader, "кошторис-квітень.txt")).not.toContain(p.id);
    });

    it("a page accepted into a new space is only found there", async () => {
        const other = await space();
        const p = await svc.createPage(admin, { spaceId: other.id, title: "Чужа", contentMd: "словонеоднозначнийтест" });
        expect(await ids(reader, "словонеоднозначнийтест")).toEqual([]);
        expect(await ids(admin, "словонеоднозначнийтест", { spaceId: other.id })).toEqual([p.id]);
    });
});

describe("draft and stale filters", () => {
    it("is:draft and is:stale select their pages; drafts are found by their readers", async () => {
        const sp = await space();
        const reader = await human();
        await grantSpace(sp, reader);
        const draft = await svc.createPage(admin, { spaceId: sp.id, title: "Чернетка", contentMd: "чорновийтекст", status: "draft" });
        const old = await svc.createPage(admin, { spaceId: sp.id, title: "Застаріла", contentMd: "застарілийтекст", reviewIntervalDays: 30 });
        await db.query("UPDATE pages SET updated_at = now() - interval '90 days' WHERE id = $1", [old.id]);
        expect(await ids(reader, "is:draft", { spaceId: sp.id })).toEqual([draft.id]);
        expect(await ids(reader, "is:stale", { spaceId: sp.id })).toEqual([old.id]);
        expect(await ids(reader, "чорновийтекст", { spaceId: sp.id })).toContain(draft.id);
    });

    it("updated:<DATE and updated:>DATE select by update date", async () => {
        const sp = await space();
        const reader = await human();
        await grantSpace(sp, reader);
        const old = await svc.createPage(admin, { spaceId: sp.id, title: "Давня", contentMd: "давнійтекст" });
        await db.query("UPDATE pages SET updated_at = '2001-06-01T00:00:00Z' WHERE id = $1", [old.id]);
        const fresh = await svc.createPage(admin, { spaceId: sp.id, title: "Свіжа", contentMd: "давнійтекст" });
        expect(await ids(reader, "давнійтекст updated:<2002-01-01", { spaceId: sp.id })).toEqual([old.id]);
        expect(await ids(reader, "давнійтекст updated:>2002-01-01", { spaceId: sp.id })).toEqual([fresh.id]);
    });
});

// ---- backfill ------------------------------------------------------------------------------------

describe("backfill of rows written before the stem columns", () => {
    it("openDb fills the stems of pages that have none, then the search finds them", async () => {
        const dir = mkdtempSync(join(tmpdir(), "wrz-search-bf-"));
        try {
            const first = await openDb({ pgliteDir: dir });
            const adminId = newId();
            await first.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', 'x', TRUE)", [adminId, "bf@test.local"]);
            const spaceId = newId();
            await first.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'OLD', 'Старий')", [spaceId]);
            const pageId = newId();
            await first.query(
                "INSERT INTO pages (id, space_id, title, content_md, tags) VALUES ($1, $2, 'Архівна інструкція', 'Стара сторінка з архівнимсловом.', '[\"архів\"]'::jsonb)",
                [pageId, spaceId],
            );
            // Simulate the old schema: no stem columns, no dictionary.
            await first.query("ALTER TABLE pages DROP COLUMN search_tsv, DROP COLUMN title_tsv");
            await first.query("ALTER TABLE pages DROP COLUMN search_stems, DROP COLUMN title_stems");
            await first.query("DROP TABLE search_terms");
            await first.close();

            const second = await openDb({ pgliteDir: dir });
            try {
                const row = await second.one<{ search_stems: string | null }>("SELECT search_stems FROM pages WHERE id = $1", [pageId]);
                expect(row?.search_stems).not.toBeNull();
                const s = createServices(second);
                const admin2: Actor = { type: "user", id: adminId, name: "Адмін", email: "bf@test.local", isAdmin: true };
                await flushSearchIndex();
                const got = (await s.search(admin2, "архівнимсловом")).map((h) => h.pageId);
                expect(got).toEqual([pageId]);
                expect(await backfillSearchIndex(second)).toBe(0); // idempotent: nothing left to fill
            } finally {
                await second.close();
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);

    it("a page with an unfilled word longer than the btree key limit does not stop the next start", async () => {
        const dir = mkdtempSync(join(tmpdir(), "wrz-search-long-"));
        try {
            const first = await openDb({ pgliteDir: dir });
            const adminId = newId();
            await first.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', 'x', TRUE)", [adminId, "long@test.local"]);
            const spaceId = newId();
            await first.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'LNG', 'Довге')", [spaceId]);
            // Random Latin letters do not compress in a btree entry, so this word is over the 2,704-byte limit.
            const rnd = mulberry32(42);
            let longWord = "";
            for (let i = 0; i < 3300; i++) longWord += String.fromCharCode(97 + Math.floor(rnd() * 26));
            const pageId = newId();
            // A raw row: its stem columns stay NULL until the backfill at the next start.
            await first.query("INSERT INTO pages (id, space_id, title, content_md) VALUES ($1, $2, 'Довга сторінка', $3)", [
                pageId,
                spaceId,
                `зразокпошуку ${longWord} кінець`,
            ]);
            await first.close();

            const second = await openDb({ pgliteDir: dir }); // migrate runs the backfill before this resolves
            try {
                const row = await second.one<{ search_stems: string | null }>("SELECT search_stems FROM pages WHERE id = $1", [pageId]);
                expect(row?.search_stems).not.toBeNull();
                const s = createServices(second);
                const admin2: Actor = { type: "user", id: adminId, name: "Адмін", email: "long@test.local", isAdmin: true };
                await flushSearchIndex();
                const got = (await s.search(admin2, "зразокпошуку")).map((h) => h.pageId);
                expect(got).toEqual([pageId]);
            } finally {
                await second.close();
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);

    it("не повертає слова видаленої сторінки в словник до її відновлення", async () => {
        const sp = await space();
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Archive", contentMd: "archiveduniqueword" });
        await flushSearchIndex();
        const word = () => db.query("SELECT term FROM search_terms WHERE term = 'archiveduniqueword'");
        expect(await word()).toHaveLength(1);
        await db.query("UPDATE pages SET deleted_at = now() WHERE id = $1", [p.id]);
        await rebuildSearchIndex(db);
        expect(await word()).toHaveLength(0);
        await db.query("UPDATE pages SET deleted_at = NULL WHERE id = $1", [p.id]);
        expect(await backfillSearchIndex(db)).toBe(1);
        expect(await word()).toHaveLength(1);
        expect(await backfillSearchIndex(db)).toBe(0);
    });

    it("rebuildSearchIndex repopulates the dictionary and keeps the search working", async () => {
        const sp = await space();
        const reader = await human();
        await grantSpace(sp, reader);
        const p = await svc.createPage(admin, { spaceId: sp.id, title: "Перебудова", contentMd: "перебудованийтекст" });
        await db.query("DELETE FROM search_terms");
        const filled = await rebuildSearchIndex(db);
        expect(filled).toBeGreaterThan(0);
        expect(await ids(reader, "перебудованийтекст")).toContain(p.id);
        await flushSearchIndex();
        const typo = await svc.searchDetailed(reader, "перебудованийтекс");
        expect(typo.hits.map((h) => h.pageId)).toContain(p.id);
    });
});
