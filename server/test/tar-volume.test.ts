/**
 * Results and sizes for the backup tar reader and writer (scripts/tar.ts) on a 50 MB single entry and 100 000 tiny
 * entries. The wall-clock and heap budgets for the same calls are in perf-tar.test.ts; inputs come from
 * test/helpers/tar-fixture.ts.
 */
import { describe, expect, it } from "vitest";
import { readTar, writeTar } from "../scripts/tar.js";
import { MB, noise, TINY_COUNT, tinyEntries } from "./helpers/tar-fixture.js";

const LONG = { timeout: 240_000 };

describe("tar: one 50 MB entry", () => {
    const data = noise(50 * MB);
    let archive: Buffer | undefined;

    it("writeTar of 50 MB: the archive holds the entry and is larger than the data", LONG, () => {
        archive = writeTar([{ name: "backup/db/wikirazom.dump", data }]);
        expect(archive.length).toBeGreaterThan(50 * MB);
    });

    it("readTar of the 50 MB archive: the entry comes back intact", LONG, () => {
        const out = readTar(archive!);
        const got = out.get("backup/db/wikirazom.dump");
        expect(got?.length).toBe(data.length);
        expect(got!.subarray(0, 4096).equals(data.subarray(0, 4096))).toBe(true);
    });
});

describe("tar: 100 000 tiny entries", () => {
    const entries = tinyEntries();
    let archive: Buffer | undefined;

    it("writeTar of 100 000 one-byte entries: the archive is at least 1 KB per entry", LONG, () => {
        archive = writeTar(entries);
        expect(archive.length).toBeGreaterThan(TINY_COUNT * 1024);
    });

    it("readTar of 100 000 entries: every entry comes back", LONG, () => {
        const out = readTar(archive!);
        expect(out.size).toBe(TINY_COUNT);
        expect(out.get("studio/files/f99999.txt")?.toString()).toBe("9");
    });

    it("100 000 zero-byte entries (header-only): readTar returns every entry", LONG, () => {
        const empty = Array.from({ length: TINY_COUNT }, (_, i) => ({ name: `e/${i}`, data: Buffer.alloc(0) }));
        const buf = writeTar(empty);
        expect(readTar(buf).size).toBe(TINY_COUNT);
    });
});
