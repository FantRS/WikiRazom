/**
 * Event-loop budget for the worker pools: while four large texts are diffed or merged on worker threads, the main thread
 * must not stall for more than 100 ms. Wall-clock based, so it runs in the "perf" project (npm run test:perf), one file at
 * a time. Before the pool, the same four calls held the loop for about 8 s, because jsdiff runs synchronously.
 */
import { afterEach, describe, expect, it } from "vitest";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { lineDiffAsync, mergeTextsAsync, setTextPool } from "../src/text-ops.js";
import { TextPool, type TextPoolOptions } from "../src/workers/text-pool.js";
import { rewritten } from "./helpers/payload-fixture.js";

const pools: TextPool[] = [];

afterEach(async () => {
    setTextPool(undefined);
    while (pools.length) await pools.pop()!.close();
});

function newPool(opts: Partial<TextPoolOptions> = {}): TextPool {
    const pool = new TextPool({ size: 2, queueMax: 50, ...opts });
    pools.push(pool);
    return pool;
}

async function waitReady(pool: TextPool, n: number): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (pool.stats().ready < n) {
        if (Date.now() > deadline) throw new Error("workers did not become ready");
        await new Promise((r) => setTimeout(r, 25));
    }
}

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("perf: event loop budget", () => {
    // Before the pool, four 1 MB diffs (each refused after the 2 s library cap) held the loop for about 8 s in total,
    // because jsdiff runs synchronously. The budget is the loop stall, not the wall time of the calls.
    it("keeps the event loop stall under 100 ms while 4 large diffs run concurrently", { retry: 0, timeout: 120_000 }, async () => {
        const pool = newPool({ size: 4, queueMax: 50 });
        await waitReady(pool, 4);
        setTextPool(pool);
        // The texts are built before the monitor starts: building 1 MB strings is itself work on the main thread.
        const pairs = Array.from({ length: 4 }, (_, i) => [rewritten(`a${i}`), rewritten(`b${i}`)] as const);

        const delay = monitorEventLoopDelay({ resolution: 10 });
        delay.enable();
        await settle(30);
        const results = await Promise.all(pairs.map(([a, b]) => lineDiffAsync(a, b)));
        await settle(100);
        delay.disable();

        expect(results.every((r) => r === null), "each large diff is refused as too large").toBe(true);
        const maxMs = delay.max / 1e6;
        console.log(`[runtime] event loop while 4 x 1 MB diffs on workers: max ${maxMs.toFixed(1)} ms, p99 ${(delay.percentile(99) / 1e6).toFixed(1)} ms`);
        expect(maxMs, `event loop stalled for ${maxMs.toFixed(1)} ms`).toBeLessThan(100);
    });

    it("keeps the event loop stall under 100 ms while 4 large three-way merges run concurrently", { retry: 0, timeout: 120_000 }, async () => {
        const pool = newPool({ size: 4, queueMax: 50 });
        await waitReady(pool, 4);
        setTextPool(pool);
        const triples = Array.from({ length: 4 }, (_, i) => [rewritten(`x${i}`), rewritten(`y${i}`), rewritten(`z${i}`)] as const);

        const delay = monitorEventLoopDelay({ resolution: 10 });
        delay.enable();
        await settle(30);
        const results = await Promise.all(triples.map(([b, p, c]) => mergeTextsAsync(b, p, c)));
        await settle(100);
        delay.disable();

        expect(results.every((r) => r === null), "each large merge is a conflict").toBe(true);
        const maxMs = delay.max / 1e6;
        console.log(`[runtime] event loop while 4 x 1 MB merges on workers: max ${maxMs.toFixed(1)} ms, p99 ${(delay.percentile(99) / 1e6).toFixed(1)} ms`);
        expect(maxMs, `event loop stalled for ${maxMs.toFixed(1)} ms`).toBeLessThan(100);
    });
});
