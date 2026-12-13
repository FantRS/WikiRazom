/**
 * Payload and volume budgets, wall-clock only: a 1 MB page over REST and MCP, 5000 tags, 10 000 comments, audit
 * pagination over 50 000 rows, and the diff and merge of two 1 MB revisions through the production paths (their cap, the
 * event-loop stall they may cause, and the heap they allocate). Correctness of the same workloads (statuses, counts, sizes,
 * the walk without gaps) is in test/payload-volume.test.ts and runs in npm test. This file runs in the "perf" project alone
 * (npm run test:perf).
 */
import v8 from "node:v8";
import vm from "node:vm";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    MB,
    type PayloadFixture,
    agentEditToken,
    asciiPage,
    rewritten,
    seedBulkAudit,
    seedComments,
    seedConflictingProposal,
    seedRevisionedPage,
    startPayloadFixture,
    timed,
} from "./helpers/payload-fixture.js";

// The garbage collector, for a clean heap baseline before the heap is measured.
v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;

const LONG = { timeout: 300_000 };
/**
 * The production line-diff cap (DIFF_TIMEOUT_MS in src/services.ts). The raw library is capped at this in production, so a
 * stalled diff is at most about this long on the event loop; test/diff-caps.test.ts checks that the cap is passed.
 */
const PRODUCTION_DIFF_CAP_MS = 2_000;
/** Allowed overshoot past the cap for the event loop: the loop check and the rest of the request, not a second diff. */
const LOOP_SLACK_MS = 500;

interface Measured {
    ms: number;
    /** Longest event-loop stall while the call ran (ms). */
    loopMaxMs: number;
    /** Ticks the loop monitor recorded. Zero would mean the monitor saw nothing, so the stall figure would mean nothing. */
    samples: number;
    /** Growth of the used heap across the call, before any collection (MB). */
    heapMb: number;
    /** The error the call rejected with, if it did. */
    error?: unknown;
}

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function measure(run: () => Promise<unknown>): Promise<Measured> {
    gc();
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    // The monitor records a stall only as the gap between two of its own ticks. The first tick sets the reference point,
    // so the monitor must tick once before the call, or a block that starts right away is never seen.
    await settle(30);
    const before = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    let error: unknown;
    try {
        await run();
    } catch (err) {
        error = err;
    }
    const ms = performance.now() - t0;
    // A stall that ends with the call is recorded by the next tick, which must come before the monitor is disabled.
    await settle(100);
    delay.disable();
    return { ms, loopMaxMs: delay.max / 1e6, samples: delay.count, heapMb: (process.memoryUsage().heapUsed - before) / 1e6, error };
}

let fx: PayloadFixture;
let bigPageId = "";

beforeAll(async () => {
    fx = await startPayloadFixture();
}, 300_000);

afterAll(async () => {
    await fx?.close();
});

describe("1. a 1 MB page through REST (timing)", () => {
    it("POST /api/pages with 1 000 000 bytes of Markdown: under 5 s", LONG, async () => {
        const { value: res, ms } = await timed(() => fx.call("POST", "/api/pages", { spaceId: fx.spaceId, title: "Великий документ", contentMd: asciiPage(MB, 1) }));
        if (res.statusCode === 201) bigPageId = JSON.parse(res.body).id;
        // A timing only means something for the request that succeeded.
        expect(res.statusCode, `status ${res.statusCode}`).toBe(201);
        expect(ms, `creating a 1 MB page took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
    });

    it("GET of the 1 MB page: under 1 s", LONG, async () => {
        const { value: res, ms } = await timed(() => fx.call("GET", `/api/pages/${bigPageId}`));
        expect(res.statusCode).toBe(200);
        expect(ms, `GET of a 1 MB page took ${ms.toFixed(0)} ms`).toBeLessThan(1000);
    });

    it("a body just over 1 MiB is refused with 413 in under 500 ms, before any normalizing starts", LONG, async () => {
        const { value: res, ms } = await timed(() => fx.call("POST", "/api/pages", { spaceId: fx.spaceId, title: "Завеликий", contentMd: asciiPage(1_100_000, 2) }));
        expect(res.statusCode).toBe(413);
        expect(ms, `413 took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });
});

describe("2. a 1 MB page through MCP (timing)", () => {
    let agentToken = "";
    beforeAll(async () => {
        agentToken = await agentEditToken(fx, "agent-pl-perf");
    });

    it("create_page with 1 000 000 bytes of Markdown: under 5 s", LONG, async () => {
        const client = new Client({ name: "perf", version: "0.0.0" });
        const transport = new StreamableHTTPClientTransport(new URL(`${fx.baseUrl}/mcp`), {
            requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
        });
        await client.connect(transport);
        try {
            const { value: out, ms } = await timed(() =>
                client.callTool({ name: "create_page", arguments: { spaceId: fx.spaceId, title: "MCP великий", contentMd: asciiPage(MB, 3) } }),
            );
            expect(out.isError ?? false, "a tool error would make the timing meaningless").toBe(false);
            expect(ms, `MCP create_page of 1 MB took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
        } finally {
            await client.close();
        }
    });
});

describe("3. tags and comments at volume (timing)", () => {
    it("5000 tags on one page: create and read back under 1 s each", LONG, async () => {
        const tags = Array.from({ length: 5000 }, (_, i) => `тег-${i}`);
        const { value: created, ms: tCreate } = await timed(() => fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Теги", contentMd: "x", tags }));
        expect(tCreate, `createPage with 5000 tags took ${tCreate.toFixed(0)} ms`).toBeLessThan(1000);
        const { value: read, ms: tRead } = await timed(() => fx.svc.getPage(fx.admin, created.id));
        expect(tRead, `getPage with 5000 tags took ${tRead.toFixed(0)} ms`).toBeLessThan(1000);
    });

    it("10 000 comments on one page: first listing under 1.5 s, one REST page of 200 under 2 s", LONG, async () => {
        const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Коментарі", contentMd: "x" });
        await seedComments(fx, page.id);
        const { value: first, ms } = await timed(() => fx.svc.listComments(fx.admin, page.id));
        expect(first.length).toBe(100);
        expect(ms, `listComments of the first page took ${ms.toFixed(0)} ms`).toBeLessThan(1500);
        const { value: res, ms: restMs } = await timed(() => fx.call("GET", `/api/pages/${page.id}/comments?limit=200`));
        expect(res.statusCode).toBe(200);
        expect(restMs, `GET comments (one page of 200) took ${restMs.toFixed(0)} ms`).toBeLessThan(2000);
    });
});

describe("4. audit pagination over 50 000 rows (timing)", () => {
    beforeAll(async () => {
        await seedBulkAudit(fx.db);
    });

    it("walking all 50 000 rows, 500 at a time with the before cursor: under 5 s", LONG, async () => {
        let before: number | undefined;
        let pages = 0;
        let rowsSeen = 0;
        const t0 = performance.now();
        for (;;) {
            const rows = await fx.svc.listAudit(fx.admin, { limit: 500, before });
            if (rows.length === 0) break;
            pages++;
            rowsSeen += rows.length;
            before = rows[rows.length - 1].id;
            if (pages > 200) break;
        }
        const ms = performance.now() - t0;
        expect(rowsSeen).toBeGreaterThanOrEqual(50_000);
        expect(ms, `walking ${pages} audit pages took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
    });

    it("one page of audit rows filtered by resource id, which matches 1 row in 900: under 500 ms", LONG, async () => {
        const { value: rows, ms } = await timed(() => fx.svc.listAudit(fx.admin, { limit: 500, resourceId: "page-7" }));
        expect(rows.length).toBeGreaterThan(0);
        expect(ms, `filtered audit page took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });

    it("the first audit page without a filter: under 100 ms", async () => {
        const { ms } = await timed(() => fx.svc.listAudit(fx.admin, { limit: 500 }));
        expect(ms).toBeLessThan(100);
    });
});

describe("5. diff and merge of two 1 MB revisions through the production paths (timing)", () => {
    it("diff of two fully rewritten 1 MB revisions: 422 within 5 s, heap growth under 400 MB, event loop stalled no longer than the cap", LONG, async () => {
        const page = await seedRevisionedPage(fx, rewritten("старий"), rewritten("новий"));
        const m = await measure(() => fx.svc.diff(fx.admin, page, 1, 2));
        expect((m.error as { status?: number } | undefined)?.status, "the production cap refuses the diff with 422").toBe(422);
        expect(m.ms, `refused diff took ${m.ms.toFixed(0)} ms`).toBeLessThan(5000);
        expect(m.heapMb, `diff grew the heap by ${m.heapMb.toFixed(0)} MB`).toBeLessThan(400);
        process.stderr.write(`[perf] refused diff of 1 MB rewritten: ${m.ms.toFixed(0)} ms, heap +${m.heapMb.toFixed(0)} MB, loop max ${m.loopMaxMs.toFixed(0)} ms, ${m.samples} loop samples\n`);
        expect(m.samples, "the loop monitor recorded ticks").toBeGreaterThan(0);
        expect(m.loopMaxMs, `event loop stalled for ${m.loopMaxMs.toFixed(0)} ms`).toBeLessThan(PRODUCTION_DIFF_CAP_MS + LOOP_SLACK_MS);
    });

    it("accepting a proposal whose change overlaps a newer version: 409 within 5 s, event loop stalled no longer than the cap", LONG, async () => {
        const proposalId = await seedConflictingProposal(fx, rewritten("база"), rewritten("пропозиція"), rewritten("поточна"));
        const m = await measure(() => fx.svc.acceptProposal(fx.admin, proposalId));
        expect((m.error as { status?: number } | undefined)?.status, "a conflicting merge is refused with 409").toBe(409);
        expect(m.ms, `refused accept took ${m.ms.toFixed(0)} ms`).toBeLessThan(5000);
        process.stderr.write(`[perf] refused accept of 1 MB conflict: ${m.ms.toFixed(0)} ms, loop max ${m.loopMaxMs.toFixed(0)} ms, ${m.samples} loop samples\n`);
        expect(m.samples, "the loop monitor recorded ticks").toBeGreaterThan(0);
        expect(m.loopMaxMs, `event loop stalled for ${m.loopMaxMs.toFixed(0)} ms`).toBeLessThan(PRODUCTION_DIFF_CAP_MS + LOOP_SLACK_MS);
    });

    it("control: diff of a 1 MB page with 1% of lines changed: under 500 ms", LONG, async () => {
        const v1 = asciiPage(MB, 9);
        const v2 = v1
            .split("\n")
            .map((line, i) => (i % 100 === 0 ? `changed ${line}` : line))
            .join("\n");
        const page = await seedRevisionedPage(fx, v1, v2);
        const { value, ms } = await timed(() => fx.svc.diff(fx.admin, page, 1, 2));
        expect(value.some((l) => l.op !== "same")).toBe(true);
        expect(ms, `control diff took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });
});
