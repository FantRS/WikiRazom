/**
 * Event loop budget for the Markdown worker pool: while 20 pages of 16 KB tables normalize concurrently, the main thread
 * must not stall for more than 50 ms. Wall-clock budget, so it runs in the "perf" project alone (npm run test:perf).
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeMarkdown, setMarkdownPool } from "../src/markdown.js";
import { MarkdownPool } from "../src/workers/markdown-pool.js";
import { bigTable } from "./helpers/markdown-fixtures.js";

const pools: MarkdownPool[] = [];

afterEach(async () => {
    setMarkdownPool(undefined);
    while (pools.length) await pools.pop()!.close();
});

async function waitFor(check: () => boolean, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("condition not met in time");
        await new Promise((r) => setTimeout(r, 25));
    }
}

describe("markdown worker pool event loop", () => {
    it("keeps the event loop free while 20 pages of 16 KB tables normalize concurrently", { timeout: 180_000 }, async () => {
        const pool = new MarkdownPool({ size: 4, queueMax: 200, taskTimeoutMs: 60_000 });
        pools.push(pool);
        setMarkdownPool(pool);
        // Every worker must be loaded before the measurement, or the start-up work of a late worker counts as a stall.
        await waitFor(() => pool.stats().ready === 4, 60_000);
        await Promise.all(Array.from({ length: 4 }, (_, i) => normalizeMarkdown(`# прогрів ${i}`)));
        const pages = Array.from({ length: 20 }, (_, i) => bigTable(i + 10));

        const delay = monitorEventLoopDelay({ resolution: 5 });
        delay.enable();
        const outputs = await Promise.all(pages.map((md) => normalizeMarkdown(md)));
        delay.disable();

        expect(outputs.every((out) => out.includes("Ряд"))).toBe(true);
        expect(pool.stats().timeouts).toBe(0);
        const maxMs = delay.max / 1e6;
        console.log(`[runtime] event loop while 20 x 16 KB normalizing: p99 ${(delay.percentile(99) / 1e6).toFixed(1)} ms, max ${maxMs.toFixed(1)} ms`);
        expect(maxMs, `event loop stalled for ${maxMs.toFixed(1)} ms`).toBeLessThan(50);
    });
});
