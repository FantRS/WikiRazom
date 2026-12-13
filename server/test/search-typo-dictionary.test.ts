/**
 * The typo dictionary when a word cannot be stored. A word too large for the btree key is skipped, and the other words of
 * the same write are still counted. A transient error keeps the counts that were not written, for a retry. The buffer
 * has a bound. A page with such a word does not stop the dictionary for the pages written after it (the regression: the
 * dictionary stayed empty until a restart, and the log filled with the same error every second).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { bufferTermCounts, flushSearchIndex, MAX_BUFFERED_TERMS, writeTermCounts } from "../src/search/indexer.js";
import { bumpTerms } from "../src/search/store.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { mulberry32 } from "./helpers/search-haystack.js";

let db: Db;
let svc: Services;
let admin: Actor;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [id, "admin-typo@test.local", "Адмін"]);
    admin = { type: "user", id, name: "Адмін", email: "admin-typo@test.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

/** Random Latin letters. They do not compress inside a btree entry, so the word is over the 2,704-byte key limit. */
function incompressibleWord(length: number, seed: number): string {
    const rnd = mulberry32(seed);
    let w = "";
    for (let i = 0; i < length; i++) w += String.fromCharCode(97 + Math.floor(rnd() * 26));
    return w;
}

/** A Db whose dictionary writes fail with the error `fail` returns for the words of the statement (undefined: no failure). */
function dictionaryFailing(real: Db, fail: (words: string[]) => unknown): Db {
    return {
        ...real,
        query: (sql: string, params?: unknown[]) => {
            if (sql.includes("INSERT INTO search_terms")) {
                const err = fail((params?.[0] ?? []) as string[]);
                if (err !== undefined) return Promise.reject(err);
            }
            return real.query(sql, params);
        },
    };
}

/** Stored dictionary counts of the given words, by word. */
async function storedCounts(words: string[]): Promise<Record<string, number>> {
    const rows = await db.query<{ term: string; freq: number }>("SELECT term, freq FROM search_terms WHERE term = ANY($1::text[])", [words]);
    return Object.fromEntries(rows.map((r) => [r.term, r.freq]));
}

describe("writeTermCounts: a word the index cannot hold", () => {
    it("skips the oversized word and stores the other words of the same write", async () => {
        const huge = incompressibleWord(3300, 42);
        // The premise of the test: the btree refuses this word on its own, with SQLSTATE 54000.
        await expect(bumpTerms(db, new Map([[huge, 1]]))).rejects.toMatchObject({ code: "54000" });

        const out = await writeTermCounts(db, new Map([["зефірний", 2], [huge, 1], ["доступу", 3]]));

        expect(out.dropped).toBe(1);
        expect(out.failed).toBeUndefined();
        expect(await storedCounts(["зефірний", "доступу", huge])).toEqual({ зефірний: 2, доступу: 3 });
    });

    it("a transient error stops the writes and returns the counts not yet written", async () => {
        const huge = incompressibleWord(3300, 7);
        const transient = new Error("connection reset");
        const flaky = dictionaryFailing(db, (words) => {
            if (words.includes(huge)) return Object.assign(new Error("index row size"), { code: "54000" });
            if (words.length === 1 && words[0] === "ржавий") return transient;
            return undefined;
        });

        const out = await writeTermCounts(flaky, new Map([["аварія", 1], [huge, 1], ["ржавий", 1], ["вузол", 1]]));

        expect(out.dropped).toBe(1);
        expect(out.failed?.error).toBe(transient);
        expect(out.failed?.unwritten).toEqual(new Map([["ржавий", 1], ["вузол", 1]]));
        // The word before the failure was written; the two after it were not.
        expect(await storedCounts(["аварія", "ржавий", "вузол"])).toEqual({ аварія: 1 });
    });

    it("an error that is not about the word size keeps every count for the retry", async () => {
        const counts = new Map([["очікування", 2], ["черга", 1]]);
        const down = dictionaryFailing(db, () => new Error("connection lost"));

        const out = await writeTermCounts(down, counts);

        expect(out.dropped).toBe(0);
        expect(out.failed?.unwritten).toEqual(counts);
        expect(await storedCounts(["очікування", "черга"])).toEqual({});
    });
});

describe("bufferTermCounts: the buffer is bounded", () => {
    it("adds counts to buffered words and stops counting new words at MAX_BUFFERED_TERMS", () => {
        const buffer = new Map<string, number>([["абв", 1]]);
        bufferTermCounts(buffer, new Map([["абв", 2], ["где", 1]]));
        expect(buffer).toEqual(new Map([["абв", 3], ["где", 1]]));

        const full = new Map<string, number>();
        for (let i = 0; i < MAX_BUFFERED_TERMS; i++) full.set(`t${i}`, 1);
        bufferTermCounts(full, new Map([["новеслово", 1], ["t5", 2]]));
        expect(full.size).toBe(MAX_BUFFERED_TERMS);
        expect(full.has("новеслово")).toBe(false);
        expect(full.get("t5")).toBe(3);
    });
});

describe("the dictionary keeps learning after a page with an oversized word", () => {
    it("pages written after a page with a word the index cannot hold are still added to the dictionary", async () => {
        const sp: SpaceDto = await svc.createSpace(admin, { key: "TYP", name: "Словник" });
        const huge = incompressibleWord(3300, 99);
        const broken = await svc.createPage(admin, { spaceId: sp.id, title: "Довга сторінка", contentMd: `зразокзбою ${huge} кінець` });
        await flushSearchIndex();

        await svc.createPage(admin, { spaceId: sp.id, title: "Чиста сторінка", contentMd: "паралельнийзапис тексту" });
        await flushSearchIndex();

        expect(await storedCounts(["паралельнийзапис"])).toEqual({ паралельнийзапис: 1 });
        const long = await db.one<{ n: number }>("SELECT count(*)::int AS n FROM search_terms WHERE length(term) > 64");
        expect(long?.n).toBe(0);
        // The oversized word is still searchable through the stems of its page.
        const hits = (await svc.search(admin, "зразокзбою")).map((h) => h.pageId);
        expect(hits).toEqual([broken.id]);
    });
});
