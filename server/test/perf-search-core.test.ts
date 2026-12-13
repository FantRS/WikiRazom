/**
 * Wall-clock budgets for search: tokenize + stem over 1 MB of Ukrainian text, and the time of each needle query over a
 * 3000-page haystack. The results of the same calls are checked in search-core.test.ts; both use the corpora in
 * test/helpers/search-haystack.ts.
 */
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { stem, tokenize } from "../src/search/index.js";
import { buildIndex, makeRanker, megabyteUkrainianText, NEEDLE_QUERIES } from "./helpers/search-haystack.js";

describe("performance", () => {
    it("tokenize + stem of 1 MB Ukrainian text takes under 300 ms", () => {
        const text = megabyteUkrainianText();

        // Warm-up so the first measurement is not dominated by JIT compilation.
        for (const t of tokenize(text.slice(0, 50_000))) stem(t);

        const t0 = performance.now();
        for (const t of tokenize(text)) stem(t);
        const ms = performance.now() - t0;
        expect(ms).toBeLessThan(300);
    });
});

describe("needle in a haystack: query time", () => {
    const index = buildIndex();
    const rank = makeRanker(index);

    it("each query in under 50 ms", () => {
        rank(NEEDLE_QUERIES[0].q); // warm-up
        for (const { q } of NEEDLE_QUERIES) {
            const t0 = performance.now();
            rank(q);
            const ms = performance.now() - t0;
            expect(ms, `query "${q}" time`).toBeLessThan(50);
        }
    });
});
