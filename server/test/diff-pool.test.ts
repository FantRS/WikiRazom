/**
 * Line diff and three-way merge on worker threads (TextPool) against the in-process path: the same answers for a corpus of
 * edits, the same refusals for large inputs (422 for a diff, 409 for a merge), and a replaced worker after a timeout.
 *
 * The event-loop budget is in the describe named "perf:" at the end. It is timing-sensitive, so it can be run alone
 * with `-t "perf:"`; the correctness cases above it do not depend on timing (their only clock is the library cap).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { DiffLine } from "../src/contract.js";
import { summarizeChange, summarizeChangeAsync } from "../src/content/sections.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { IN_PROCESS_MAX_CHARS, lineDiffAsync, lineDiffCapped, mergeTextsAsync, mergeTexts, setTextPool } from "../src/text-ops.js";
import { TextPool, type TextPoolOptions } from "../src/workers/text-pool.js";
import { type PayloadFixture, rewritten, seedConflictingProposal, seedRevisionedPage, startPayloadFixture } from "./helpers/payload-fixture.js";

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

/** Lines of Ukrainian text, about `kb` KB; every `editEvery`-th line is changed when editEvery > 0. */
function doc(kb: number, tag: string, editEvery = 0): string {
    const out: string[] = [];
    let size = 0;
    for (let i = 0; size < kb * 1024; i++) {
        const base = `Рядок ${i} ${tag}, lorem ipsum dolor sit amet ${(i * 7919) % 1000}`;
        const line = editEvery > 0 && i % editEvery === 0 ? `${base} (змінено)` : base;
        out.push(line);
        size += line.length + 1;
    }
    return out.join("\n");
}

/** Runs one diff on the pool and returns its lines (null when the library cap was hit). Fails on any other outcome. */
async function linesOnPool(pool: TextPool, before: string, after: string): Promise<DiffLine[] | null> {
    const r = await pool.run({ op: "diff", before, after });
    if (r.kind !== "ok" || r.value.op !== "diff") throw new Error(`worker answered ${r.kind}`);
    return r.value.lines;
}

async function mergeOnPool(pool: TextPool, base: string, proposed: string, current: string): Promise<string | null> {
    const r = await pool.run({ op: "merge", base, proposed, current });
    if (r.kind !== "ok" || r.value.op !== "merge") throw new Error(`worker answered ${r.kind}`);
    return r.value.merged;
}

/** Edits of every kind the diff has to handle. CRLF pairs are kept as they are: the diff does not normalize line endings. */
const diffCorpus: [string, string, string][] = [
    ["insert a line", "один\nдва\nтри\n", "один\nновий\nдва\nтри\n"],
    ["delete a line", "один\nдва\nтри\n", "один\nтри\n"],
    ["replace a line", "один\nдва\nтри\n", "один\nДВА\nтри\n"],
    ["replace a block", "a\nb\nc\nd\ne\n", "a\nX\nY\nZ\ne\n"],
    ["append at the end", "перший\n", "перший\nдругий\n"],
    ["remove everything", "щось\nтам\n", ""],
    ["add to an empty page", "", "щось\nтам\n"],
    ["identical", "same\ntext\n", "same\ntext\n"],
    ["unicode and emoji", "Привіт, світе 🌍\nЇжак — ё\n", "Привіт, світе 🌍!\nЇжак — ё\n"],
    ["composed vs decomposed", "é café\n", "é café\n"],
    ["CRLF against LF", "a\r\nb\r\n", "a\nb\n"],
    ["CRLF inserted", "a\nb\n", "a\r\nb\r\nc\r\n"],
    ["no final newline", "a\nb", "a\nb\nc"],
    ["blank lines", "\n\n\nx\n\n", "x\n\n\n"],
    ["tabs against spaces", "\tк\n  л\n", "    к\nл\n"],
    ["markdown table row", "| a | b |\n|---|---|\n| 1 | 2 |\n", "| a | b |\n|---|---|\n| 1 | 3 |\n| 4 | 5 |\n"],
];

/** Three-way merges: base -> proposed is replayed on current. The expected value null is a conflict. */
const mergeCorpus: [name: string, base: string, proposed: string, current: string, expected: string | null][] = [
    ["neighbouring edits merge", "a\nb\nc\nd\ne\nf\ng\nh", "a\nB\nc\nd\ne\nf\ng\nh", "a\nb\nc\nd\ne\nf\nG\nh", "a\nB\nc\nd\ne\nf\nG\nh"],
    ["same line changed on both sides", "a\nb\nc", "a\nX\nc", "a\nY\nc", null],
    ["base equals current", "a\nb", "a\nc", "a\nb", "a\nc"],
    ["proposal changes nothing", "a\nb", "a\nb", "a\nZ", "a\nZ"],
    ["unicode edit merges", "Привіт\nсвіт\nкінець\n", "Привіт!\nсвіт\nкінець\n", "Привіт\nсвіт\nкінець (змінено)\n", "Привіт!\nсвіт\nкінець (змінено)\n"],
    ["fully different texts conflict", "база\n", "пропозиція\n", "поточна\n", null],
];

describe("line diff on worker threads", () => {
    it("gives the same lines as the in-process diff for a corpus of edits", async () => {
        const pool = newPool();
        await waitReady(pool, 2);
        for (const [name, before, after] of diffCorpus) {
            expect(await linesOnPool(pool, before, after), name).toEqual(lineDiffCapped(before, after));
        }
        expect(pool.stats().failures).toBe(0);
    });

    it("gives the same lines for a 25 KB edit that the service sends to the pool", async () => {
        const before = doc(25, "a");
        const after = doc(25, "a", 100);
        expect(before.length).toBeGreaterThanOrEqual(IN_PROCESS_MAX_CHARS);
        const pool = newPool();
        await waitReady(pool, 2);
        setTextPool(pool);
        expect(await lineDiffAsync(before, after)).toEqual(lineDiffCapped(before, after));
    });

    it("computes a small edit in-process: no worker is used below IN_PROCESS_MAX_CHARS", async () => {
        // A one-millisecond task timeout would fail any task that reached a worker, so a clean answer proves the path.
        const pool = newPool({ size: 1, taskTimeoutMs: 1 });
        await waitReady(pool, 1);
        setTextPool(pool);
        expect(await lineDiffAsync("один\nдва\n", "один\nтри\n")).toEqual(lineDiffCapped("один\nдва\n", "один\nтри\n"));
        expect(pool.stats().timeouts).toBe(0);
    });

    it("answers null (too large) for a diff the library gives up on", async () => {
        const pool = newPool({ size: 1, queueMax: 10 });
        await waitReady(pool, 1);
        const big = rewritten("q");
        // Under the timeout of the worker itself the library gives up, and the worker answers null.
        expect(await linesOnPool(pool, big, rewritten("w"))).toBeNull();
    }, 60_000);
});

describe("three-way merge on worker threads", () => {
    it("gives the same answer as the in-process merge for a corpus of edits", async () => {
        const pool = newPool();
        await waitReady(pool, 2);
        for (const [name, base, proposed, current, expected] of mergeCorpus) {
            expect(mergeTexts(base, proposed, current), `${name}: in-process`).toBe(expected);
            expect(await mergeOnPool(pool, base, proposed, current), `${name}: worker`).toBe(expected);
        }
    });

    it("gives the same answer for a 25 KB text that the service sends to the pool", async () => {
        const base = doc(25, "b");
        const proposed = doc(25, "b", 100);
        const current = doc(25, "b", 50);
        const pool = newPool();
        await waitReady(pool, 2);
        setTextPool(pool);
        expect(await mergeTextsAsync(base, proposed, current)).toBe(mergeTexts(base, proposed, current));
    });
});

describe("worker lifecycle", () => {
    it("replaces a worker that exceeds the task timeout, and the next task runs on the new one", async () => {
        // The stand-in never answers a task named HANG, so the timeout is the only way out. Nothing about the duration is
        // asserted: the timeout firing is the outcome.
        const hang = new URL("./helpers/hang-text-worker.mjs", import.meta.url);
        const pool = newPool({ size: 1, taskTimeoutMs: 200, workerFile: hang, execArgv: [] });
        await waitReady(pool, 1);
        expect((await pool.run({ op: "diff", before: "HANG", after: "x" })).kind).toBe("timeout");
        expect(pool.stats().timeouts).toBe(1);

        // The timed-out worker is terminated and a fresh one starts; it must become ready again and answer.
        await waitReady(pool, 1);
        expect((await pool.run({ op: "diff", before: "a\n", after: "b\n" })).kind).toBe("ok");
    }, 60_000);

    it("close() stops the workers; later tasks answer unavailable", async () => {
        const pool = newPool();
        await waitReady(pool, 2);
        await pool.close();
        expect(pool.stats()).toMatchObject({ closed: true, ready: 0 });
        expect((await pool.run({ op: "diff", before: "a", after: "b" })).kind).toBe("unavailable");
    });

    it("falls back to in-process computation when no worker can start", async () => {
        const broken = new URL("./no-such-text-worker.ts", import.meta.url);
        const pool = newPool({ size: 1, workerFile: broken, execArgv: [] });
        const deadline = Date.now() + 30_000;
        while (!pool.stats().unavailable && Date.now() < deadline) await settle(25);
        expect(pool.stats().unavailable).toBe(true);

        setTextPool(pool);
        const before = doc(25, "c");
        const after = doc(25, "c", 100);
        expect(await lineDiffAsync(before, after)).toEqual(lineDiffCapped(before, after));
    }, 60_000);
});

describe("large inputs keep their outcomes", () => {
    let fx: PayloadFixture;

    beforeAll(async () => {
        fx = await startPayloadFixture();
    }, 60_000);

    afterAll(async () => {
        await flushSearchIndex();
        await fx?.close();
    });

    it("a diff of two fully rewritten 1 MB revisions through the service is refused with 422", async () => {
        const pool = newPool({ size: 2, queueMax: 10 });
        await waitReady(pool, 2);
        setTextPool(pool);
        const page = await seedRevisionedPage(fx, rewritten("v1"), rewritten("v2"));
        await expect(fx.svc.diff(fx.admin, page, 1, 2)).rejects.toMatchObject({ status: 422, code: "diff_too_large" });
    }, 60_000);

    it("accepting a proposal whose merge is too large to compute is refused with 409, and nothing is written", async () => {
        const pool = newPool({ size: 2, queueMax: 10 });
        await waitReady(pool, 2);
        setTextPool(pool);
        const proposalId = await seedConflictingProposal(fx, rewritten("x"), rewritten("y"), rewritten("z"));
        await expect(fx.svc.acceptProposal(fx.admin, proposalId, {})).rejects.toMatchObject({ status: 409 });
        // The refusal happens inside the accept transaction: the proposal stays open for a reviewer to decide.
        const row = await fx.db.one<{ status: string }>("SELECT status FROM proposals WHERE id = $1", [proposalId]);
        expect(row?.status).toBe("open");
    }, 60_000);
});

describe("change summary for MCP edits", () => {
    it("the async summary equals the in-process one, with exact line counts for a small change", async () => {
        const before = "# Розділ\n\nстарий текст\n";
        const after = "# Розділ\n\nновий текст\n";
        const pooledPath = await summarizeChangeAsync(before, after);
        expect(pooledPath).toBe(summarizeChange(before, after));
        expect(pooledPath).toMatch(/рядків \+1 −1/);
    });

    it("gives a cheap estimate instead of the exact count when the diff is refused as too large", async () => {
        const pool = newPool({ size: 2, queueMax: 10 });
        await waitReady(pool, 2);
        setTextPool(pool);
        const summary = await summarizeChangeAsync(rewritten("a"), rewritten("b"));
        expect(summary).toMatch(/змінено \d+ рядків \(точний підсумок недоступний для великих змін\)/);
        expect(summary).not.toContain("рядків +");
    }, 60_000);
});
