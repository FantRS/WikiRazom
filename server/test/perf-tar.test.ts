/**
 * Time and memory budgets for the backup tar reader and writer (scripts/tar.ts): a 50 MB single entry and 100 000
 * tiny entries. Each direction has its own budget; memory is checked as heap growth around the call. The results of
 * the same calls are checked in tar-volume.test.ts; inputs come from test/helpers/tar-fixture.ts.
 */
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { readTar, writeTar } from "../scripts/tar.js";
import { MB, noise, TINY_COUNT, tinyEntries } from "./helpers/tar-fixture.js";

const LONG = { timeout: 240_000 };

function heapDelta(fn: () => void): { ms: number; heapMb: number } {
    (globalThis as { gc?: () => void }).gc?.();
    const before = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    fn();
    const ms = performance.now() - t0;
    return { ms, heapMb: (process.memoryUsage().heapUsed - before) / MB };
}

describe("tar: one 50 MB entry", () => {
    const data = noise(50 * MB);
    let archive: Buffer | undefined;

    it("writeTar of 50 MB: under 2 s, heap growth under 400 MB", LONG, () => {
        const { ms, heapMb } = heapDelta(() => {
            archive = writeTar([{ name: "backup/db/wikirazom.dump", data }]);
        });
        expect(ms, `writeTar of 50 MB took ${ms.toFixed(0)} ms`).toBeLessThan(2000);
        expect(heapMb, `writeTar grew the heap by ${heapMb.toFixed(0)} MB for a 50 MB entry`).toBeLessThan(400);
    });

    it("readTar of the 50 MB archive: under 2 s, heap growth under 250 MB", LONG, () => {
        let out = new Map<string, Buffer>();
        const { ms, heapMb } = heapDelta(() => {
            out = readTar(archive!);
        });
        expect(ms, `readTar of a 50 MB archive took ${ms.toFixed(0)} ms`).toBeLessThan(2000);
        // readTar copies each entry once, so growth should be close to one more copy of the data.
        expect(heapMb, `readTar grew the heap by ${heapMb.toFixed(0)} MB for a 50 MB entry`).toBeLessThan(250);
    });
});

describe("tar: 100 000 tiny entries", () => {
    const entries = tinyEntries();
    let archive: Buffer | undefined;

    it("writeTar of 100 000 one-byte entries: under 5 s", LONG, () => {
        const { ms } = heapDelta(() => {
            archive = writeTar(entries);
        });
        expect(ms, `writeTar of ${TINY_COUNT} entries took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
    });

    it("readTar of 100 000 entries: under 5 s", LONG, () => {
        const { ms } = heapDelta(() => {
            readTar(archive!);
        });
        expect(ms, `readTar of ${TINY_COUNT} entries took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
    });

    it("100 000 zero-byte entries (header-only): readTar under 5 s", LONG, () => {
        const empty = Array.from({ length: TINY_COUNT }, (_, i) => ({ name: `e/${i}`, data: Buffer.alloc(0) }));
        const buf = writeTar(empty);
        const { ms } = heapDelta(() => {
            readTar(buf);
        });
        expect(ms, `readTar of ${TINY_COUNT} header-only entries took ${ms.toFixed(0)} ms`).toBeLessThan(5000);
    });
});
