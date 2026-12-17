/**
 * Search on a real PostgreSQL server with 3000 pages: constant query counts whatever the number of matches, the window
 * total, and the backfill of raw rows. Wall-clock budgets are in test/perf-search.pg.test.ts. Uses the embedded-postgres
 * binaries; skip with SKIP_PG=1.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { flushSearchIndex } from "../src/search/indexer.js";
import { newId } from "../src/db.js";
import { type SearchCorpus, countQueries, queryCounts, startSearchCorpus } from "./helpers/search-pg.js";

const skip = process.env.SKIP_PG === "1";
const itLong = (name: string, fn: () => Promise<void>): void => it(name, fn, 300_000);

describe.skipIf(skip)("search on PostgreSQL with 3000 pages", () => {
    let corpus: SearchCorpus;

    beforeAll(async () => {
        corpus = await startSearchCorpus();
        expect(corpus.backfilled).toBe(3000);
    }, 600_000);

    afterAll(async () => {
        await corpus?.close();
    }, 120_000);

    itLong("Повторний пошук пропускає читання тексту, нова версія та заборона діють одразу", async () => {
        const {db, svc, reader} = corpus;
        const spaceId = (await db.one("SELECT id FROM spaces WHERE key='PUBPG'")).id;
        const {id} = await svc.createPage(corpus.admin, {spaceId, title:"Тест", contentMd:"перевіркафрагмента старий"});
        await flushSearchIndex();
        const search = () => svc.search(reader, "перевіркафрагмента", {limit: 1, spaceId});
        try {
            // Відокремити прогрів карти прав від вимірювання запитів.
            await svc.search(reader, "навантаження", {limit: 1, spaceId});
            const cold = await countQueries(search);
            expect(cold.value[0].snippet).toContain("старий");
            cold.value[0].highlights.length = 0;
            const hot = await countQueries(search);
            expect(hot.queries).toBeLessThan(cold.queries);
            expect(hot.value[0].highlights.length).toBeGreaterThan(0);
            await db.query("UPDATE pages SET content_md='перевіркафрагмента новий' WHERE id=$1",[id]);
            expect((await search())[0].snippet).toContain("новий");
            await db.query("INSERT INTO grants(id,resource_type,resource_id,principal_type,principal_id,level) VALUES($1,'page',$2,'user',$3,'none')", [newId(),id,reader.id]);
            expect(await search()).toEqual([]);
        } finally {
            await db.query("DELETE FROM grants WHERE resource_type='page' AND resource_id=$1",[id]);
            await db.query("DELETE FROM pages WHERE id=$1",[id]);
        }
    });

    itLong("the backfill filled every raw row and the typo dictionary holds the corpus words", async () => {
        const left = await corpus.db.one<{ n: number }>("SELECT count(*)::int AS n FROM pages WHERE search_stems IS NULL");
        expect(left?.n).toBe(0);
        const terms = await corpus.db.one<{ n: number }>("SELECT count(*)::int AS n FROM search_terms");
        expect(terms?.n).toBeGreaterThan(1000);
    });

    itLong("reader: a common word returns the limit, the total counts readable pages only", async () => {
        const res = await corpus.svc.searchDetailed(corpus.reader, "навантаження", { limit: 20 });
        expect(res.hits).toHaveLength(20);
        expect(res.total).toBe(1000);
        const admin3000 = await corpus.svc.searchDetailed(corpus.admin, "навантаження", { limit: 20 });
        expect(admin3000.total).toBe(3000);
    });

    itLong("reader: 2000 hidden matches are never counted and cost a constant number of queries", async () => {
        const counts = await queryCounts(() => corpus.svc.searchDetailed(corpus.reader, "прихованийтермін", { limit: 20 }), 5);
        const res = await corpus.svc.searchDetailed(corpus.reader, "прихованийтермін", { limit: 20 });
        expect(res.hits).toEqual([]);
        expect(res.total).toBe(0);
        expect(Math.max(...counts), `queries for 2000 hidden matches: ${counts}`).toBeLessThanOrEqual(12);
    });

    itLong("описка не потребує повторного пошуку просторів при повній перевірці прав", async () => {
        const search = () => corpus.svc.searchDetailed(corpus.reader, "навантаженя", { limit: 20 });
        await search();
        const result = await countQueries(search);
        expect(result.value.total).toBe(1000);
        expect(result.value.hits).toHaveLength(20);
        expect(result.queries).toBeLessThanOrEqual(7);
    });

    itLong("query count does not depend on the number of matches", async () => {
        // Only the queries the search call itself issues are counted: indexer and term-flush queries are not.
        // The admin has no access step: a rare word (3 matches) and a common word (3000 matches) cost the same queries.
        const rareAdmin = await queryCounts(() => corpus.svc.search(corpus.admin, "зефірбурштин", { limit: 20 }), 10);
        const commonAdmin = await queryCounts(() => corpus.svc.search(corpus.admin, "навантаження", { limit: 20 }), 10);
        expect(new Set(commonAdmin).size, `admin queries ${commonAdmin}`).toBe(1);
        expect(commonAdmin[0], `rare ${rareAdmin[0]} vs common ${commonAdmin[0]}`).toBe(rareAdmin[0]);
        // The reader pays for each matched space once (its access map), never per match: the common word also matches
        // the hidden space, so it costs one access map more than the rare word.
        const rare = await queryCounts(() => corpus.svc.search(corpus.reader, "зефірбурштин", { limit: 20 }), 10);
        const common = await queryCounts(() => corpus.svc.search(corpus.reader, "навантаження", { limit: 20 }), 10);
        expect(new Set(common).size, `reader queries ${common}`).toBe(1);
        expect(common[0] - rare[0], `reader rare ${rare[0]} vs common ${common[0]}`).toBeLessThanOrEqual(6);
    });
});
