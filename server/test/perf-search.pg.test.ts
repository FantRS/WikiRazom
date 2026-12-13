/**
 * Search latency on PostgreSQL with 3000 pages: p95 under 30 ms for the reader (common word, rare word, phrase, typo)
 * and for the admin. Wall-clock budget, so it runs in the "perf" project alone (npm run test:perf). Correctness of the
 * same corpus is in test/search-integration.pg.test.ts. Uses the embedded-postgres binaries; skip with SKIP_PG=1.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SearchCorpus, startSearchCorpus, timedSearch } from "./helpers/search-pg.js";

const skip = process.env.SKIP_PG === "1";
const P95_BUDGET_MS = 30;

describe.skipIf(skip)("search latency on PostgreSQL with 3000 pages", () => {
    let corpus: SearchCorpus;

    beforeAll(async () => {
        corpus = await startSearchCorpus();
        expect(corpus.backfilled).toBe(3000);
    }, 600_000);

    afterAll(async () => {
        await corpus?.close();
    }, 120_000);

    it("p95 under 30 ms for the reader on 3000 pages (common word, rare word, phrase, typo)", async () => {
        const cases: [string, () => Promise<unknown>][] = [
            ["common word", () => corpus.svc.search(corpus.reader, "навантаження", { limit: 20 })],
            ["rare word", () => corpus.svc.search(corpus.reader, "зефірбурштин", { limit: 20 })],
            ["phrase", () => corpus.svc.search(corpus.reader, '"навантаження зефірбурштин"', { limit: 20 })],
            ["typo", () => corpus.svc.search(corpus.reader, "навантаженя", { limit: 20 })],
        ];
        const report: string[] = [];
        for (const [name, run] of cases) {
            const t = await timedSearch(run);
            report.push(`${name}: p95 ${t.p95.toFixed(1)} ms, queries ${Math.min(...t.queries)}-${Math.max(...t.queries)}`);
            if (process.env.SEARCH_PERF_REPORT) process.stderr.write(`PERF ${report[report.length - 1]}\n`);
            expect(t.p95, report.join("; ")).toBeLessThan(P95_BUDGET_MS);
        }
    }, 300_000);

    it("p95 under 30 ms for the admin on 3000 pages", async () => {
        const t = await timedSearch(() => corpus.svc.search(corpus.admin, "навантаження", { limit: 20 }));
        if (process.env.SEARCH_PERF_REPORT) process.stderr.write(`PERF admin p95 ${t.p95.toFixed(1)} ms, queries ${Math.min(...t.queries)}\n`);
        expect(t.p95, `admin p95 ${t.p95.toFixed(1)} ms`).toBeLessThan(P95_BUDGET_MS);
    }, 300_000);
});
