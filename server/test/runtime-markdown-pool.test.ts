import { afterEach, describe, expect, it } from "vitest";
import { normalizeMarkdown, setMarkdownPool } from "../src/markdown.js";
import { AppError } from "../src/types.js";
import { MarkdownPool } from "../src/workers/markdown-pool.js";
import { bigTable } from "./helpers/markdown-fixtures.js";

const corpus: string[] = [
    "# Заголовок\n\nТекст з **жирним** і _курсивом_.\n\n- пункт 1\n- пункт 2\n",
    "| k | v |\n|---|---|\n| a | b |\n",
    "> [!WARNING]\n> Увага!\n> Другий рядок\n\nПісля.",
    "```bash\ndocker run \\\n  -p 80:80 nginx\n```",
    "foo  \nbar",
    "a\r\nb\r\n\r\nc",
    "1. крок\n2. крок\n   - вкладено",
    "<div>важливий текст</div>",
    "Файл лежить у C:\\\nDocs",
    bigTable(1),
];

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

describe("markdown worker pool", () => {
    it("returns the same output as the in-process converter for a corpus", async () => {
        const pool = new MarkdownPool({ size: 2, queueMax: 50, taskTimeoutMs: 60_000 });
        pools.push(pool);
        setMarkdownPool(pool);
        await waitFor(() => pool.stats().ready === 2, 60_000);
        const pooled = await Promise.all(corpus.map((md) => normalizeMarkdown(md)));
        expect(pool.stats().unavailable).toBe(false);

        setMarkdownPool(undefined);
        const inline: string[] = [];
        for (const md of corpus) inline.push(await normalizeMarkdown(md));
        expect(pooled).toEqual(inline);
        // Callout protection survives the worker round trip.
        expect(pooled[2]).toContain("> [!WARNING]");
    }, 120_000);

    it("replaces a worker that exceeds the task timeout and reports the timeout", async () => {
        const pool = new MarkdownPool({ size: 1, queueMax: 10, taskTimeoutMs: 1 });
        pools.push(pool);
        await waitFor(() => pool.stats().ready === 1, 30_000);
        const result = await pool.run(bigTable(3));
        expect(result.kind).toBe("timeout");
        expect(pool.stats().timeouts).toBe(1);

        // Through normalizeMarkdown the page is still stored, in the canonical form.
        setMarkdownPool(pool);
        const out = await normalizeMarkdown("foo  \nbar");
        expect(out).toBe("foo  \nbar");
    }, 60_000);

    it("refuses with 503 when the queue is full", async () => {
        // Workers have not reported ready yet, so tasks stay queued.
        const pool = new MarkdownPool({ size: 1, queueMax: 1, taskTimeoutMs: 60_000 });
        pools.push(pool);
        void pool.run("перше");
        let caught: unknown;
        try {
            pool.run("друге");
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(AppError);
        expect((caught as AppError).status).toBe(503);
        expect((caught as AppError).code).toBe("overloaded");
    });

    it("refuses with 503 a task that waits in the queue past the deadline while the worker stays busy", async () => {
        // The first task never completes, so the second can leave the queue only through its wait deadline.
        const silent = new URL("./helpers/silent-markdown-worker.mjs", import.meta.url);
        const pool = new MarkdownPool({ size: 1, queueMax: 10, taskTimeoutMs: 60_000, queueWaitMs: 50, workerFile: silent, execArgv: [] });
        pools.push(pool);
        await waitFor(() => pool.stats().ready === 1, 30_000);
        void pool.run("перше");
        const refused = await pool.run("друге").then(
            () => undefined,
            (err: unknown) => err,
        );
        expect(refused).toBeInstanceOf(AppError);
        expect((refused as AppError).status).toBe(503);
        expect((refused as AppError).code).toBe("overloaded");
        expect(pool.stats()).toMatchObject({ busy: 1, queued: 0, expired: 1, timeouts: 0 });
    }, 60_000);

    it("serves queued tasks in turn when each one waits less than the deadline", async () => {
        const pool = new MarkdownPool({ size: 1, queueMax: 10, taskTimeoutMs: 60_000, queueWaitMs: 60_000 });
        pools.push(pool);
        const results = await Promise.all([pool.run("# один"), pool.run("# два"), pool.run("# три")]);
        expect(results.map((r) => r.kind)).toEqual(["ok", "ok", "ok"]);
        expect(pool.stats()).toMatchObject({ queued: 0, expired: 0 });
    }, 120_000);

    it("does not refuse tasks queued while the workers start, even past the deadline", async () => {
        // The converter loads before a worker reports ready, which takes far longer than this deadline.
        const pool = new MarkdownPool({ size: 1, queueMax: 10, taskTimeoutMs: 60_000, queueWaitMs: 20 });
        pools.push(pool);
        const result = await pool.run("# старт");
        expect(result.kind).toBe("ok");
        expect(pool.stats().expired).toBe(0);
    }, 120_000);

    it("falls back to in-process conversion when no worker can start", async () => {
        const broken = new URL("./no-such-worker.ts", import.meta.url);
        const pool = new MarkdownPool({ size: 1, queueMax: 10, taskTimeoutMs: 60_000, workerFile: broken, execArgv: [] });
        pools.push(pool);
        await waitFor(() => pool.stats().unavailable, 30_000);
        expect((await pool.run("x")).kind).toBe("unavailable");

        setMarkdownPool(pool);
        expect(await normalizeMarkdown("# Заголовок\n\nТекст")).toBe(await inlineOf("# Заголовок\n\nТекст"));
    }, 60_000);
});

/** Output of the converter with no pool attached, for comparison. */
async function inlineOf(md: string): Promise<string> {
    setMarkdownPool(undefined);
    return normalizeMarkdown(md);
}
