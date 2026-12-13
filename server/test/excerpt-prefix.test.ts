/**
 * Excerpts of lists and of the start-here showcase come from the start of a body only (EXCERPT_SOURCE_CHARS characters).
 * For a body of about 200 KB whose start is inside that prefix, the excerpt is the one the whole body gives, and no read
 * carries more than the prefix: the measuring wrapper records the longest body text any query returned.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { EXCERPT_SOURCE_CHARS, excerptOf, recentChanges } from "../src/discovery.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const TITLE = "Великий документ";
const START = `# ${TITLE}\n\nПерший абзац має текст, який побачить людина у списку. Далі йде довге тіло.\n\n`;
const BODY = START + "Ще один рядок тексту для тіла документа. ".repeat(5000);
/** The showcase cuts its excerpts to 140 characters (services.ts START_EXCERPT_CHARS). */
const SHOWCASE_CHARS = 140;

let raw: Db;
let svc: Services;
let admin: Actor;
let space: SpaceDto;
let pageId: string;

/** Wraps a Db and records the longest `content_md` string any read returns. */
function measuring(inner: Db): { db: Db; longest(): number } {
    let max = 0;
    const note = (rows: unknown[]): void => {
        for (const row of rows) {
            const text = (row as { content_md?: unknown } | null | undefined)?.content_md;
            if (typeof text === "string") max = Math.max(max, text.length);
        }
    };
    const wrap = (d: Db): Db => ({
        query: async (sql, params) => {
            const rows = await d.query(sql, params);
            note(rows);
            return rows;
        },
        one: async (sql, params) => {
            const row = await d.one(sql, params);
            if (row) note([row]);
            return row;
        },
        tx: (fn) => d.tx((t) => fn(wrap(t))),
        close: () => d.close(),
        inTx: d.inTx,
    });
    return { db: wrap(inner), longest: () => max };
}

/** The showcase excerpt the whole body gives: the discovery excerpt, cut to 140 characters. */
function showcaseOf(markdown: string, title: string): string {
    const chars = [...excerptOf(markdown, title)];
    if (chars.length <= SHOWCASE_CHARS) return chars.join("");
    return `${chars.slice(0, SHOWCASE_CHARS - 1).join("").trimEnd()}…`;
}

beforeAll(async () => {
    raw = await openDb({ pgliteDir: "memory" });
    svc = createServices(raw);
    const adminId = newId();
    await raw.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@excerpt-prefix.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@excerpt-prefix.test", isAdmin: true };
    space = await svc.createSpace(admin, { key: "EXP", name: "Уривки" });
    pageId = (await svc.createPage(admin, { spaceId: space.id, title: TITLE, contentMd: BODY })).id;
    await svc.updateSpace(admin, space.id, { pinnedPageIds: [pageId] });
}, 120_000);

afterAll(async () => {
    await raw?.close();
});

describe("list excerpts from a long body", () => {
    it("recent changes show the excerpt of the whole body, and read no more than the prefix", async () => {
        expect(BODY.length).toBeGreaterThan(200_000);
        const m = measuring(raw);
        const items = await recentChanges(m.db, admin, {});
        const item = items.find((i) => i.pageId === pageId);
        expect(item?.excerpt).toBe(excerptOf(BODY, TITLE));
        expect(m.longest()).toBeLessThanOrEqual(EXCERPT_SOURCE_CHARS);
    });

    it("the start-here showcase shows the excerpt of the whole body, and reads no more than the prefix", async () => {
        const m = measuring(raw);
        const items = await createServices(m.db).getStartHere(admin, space.id);
        expect(items).toHaveLength(1);
        expect(items[0]?.excerpt).toBe(showcaseOf(BODY, TITLE));
        expect(m.longest()).toBeLessThanOrEqual(EXCERPT_SOURCE_CHARS);
    });
});
