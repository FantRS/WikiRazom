import { describe, expect, it } from "vitest";
import { readTar, writeTar } from "../scripts/tar.js";

describe("tar: ustar writer and reader", () => {
    it("round-trips names, binary data and empty files", () => {
        const entries = [
            { name: "manifest.json", data: Buffer.from('{"a":1}') },
            { name: "empty.txt", data: Buffer.alloc(0) },
            { name: "bin/blob.dat", data: Buffer.from(Array.from({ length: 1500 }, (_, i) => i % 256)) },
            { name: "кирилиця/файл з пробілами.txt", data: Buffer.from("привіт") },
        ];
        const back = readTar(writeTar(entries));
        for (const e of entries) expect(back.get(e.name)?.equals(e.data)).toBe(true);
        expect(back.size).toBe(entries.length);
    });

    it("uses the prefix field for long but valid paths", () => {
        const name = "studio/files/" + "a".repeat(60) + "/" + "b".repeat(60) + "/file.bin";
        const back = readTar(writeTar([{ name, data: Buffer.from("x") }]));
        expect(back.get(name)?.toString()).toBe("x");
    });

    it("detects a corrupted header", () => {
        const buf = writeTar([{ name: "m.json", data: Buffer.from("{}") }]);
        buf[10] ^= 0xff; // damage the name field: checksum no longer matches
        expect(() => readTar(buf)).toThrow(/контрольна сума/);
    });

    it("refuses a truncated archive", () => {
        const buf = writeTar([{ name: "big.bin", data: Buffer.alloc(4000, 7) }]);
        expect(() => readTar(buf.subarray(0, 1024))).toThrow(/обірвано/);
    });
});

/** Minimal ustar header for crafting malformed archives. */
function rawHeader(name: string, opts: { size?: number; type?: string } = {}): Buffer {
    const h = Buffer.alloc(512, 0);
    h.write(name, 0, 100, "utf8");
    h.write("0000644\0", 100, 8, "ascii");
    h.write("0000000\0", 108, 8, "ascii");
    h.write("0000000\0", 116, 8, "ascii");
    h.write((opts.size ?? 0).toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    h.write("00000000000\0", 136, 12, "ascii");
    h.fill(0x20, 148, 156);
    h.write(opts.type ?? "0", 156, 1, "ascii");
    h.write("ustar\0", 257, 6, "ascii");
    h.write("00", 263, 2, "ascii");
    let sum = 0;
    for (const byte of h) sum += byte;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    return h;
}

const END = Buffer.alloc(1024, 0);

describe("tar: strict reading (B-01, B-02, B-03)", () => {
    it("refuses a partial header block at the end (1..511 bytes after the last entry)", () => {
        const good = writeTar([{ name: "a.txt", data: Buffer.from("aaa") }]);
        const withoutEnd = good.subarray(0, good.length - 1024);
        for (const extra of [1, 100, 511]) {
            const tail = Buffer.alloc(extra, 0x41);
            expect(() => readTar(Buffer.concat([withoutEnd, tail])), `tail ${extra}`).toThrow(/обірвано/);
        }
    });

    it("refuses an archive without an end-of-archive marker", () => {
        const good = writeTar([{ name: "a.txt", data: Buffer.from("aaa") }]);
        expect(() => readTar(good.subarray(0, good.length - 1024))).toThrow(/кінець архіву/);
        expect(() => readTar(Buffer.alloc(0))).toThrow(/кінець архіву/);
    });

    it("refuses a duplicate name instead of keeping the last one", () => {
        const buf = Buffer.concat([
            writeTar([{ name: "x.json", data: Buffer.from("1") }]).subarray(0, 1024),
            writeTar([{ name: "x.json", data: Buffer.from("2") }]),
        ]);
        expect(() => readTar(buf)).toThrow(/Повторний запис/);
    });

    it("refuses symbolic links (2), hard links (1), devices (3, 4) and FIFOs (6)", () => {
        for (const type of ["1", "2", "3", "4", "6"]) {
            const buf = Buffer.concat([rawHeader("evil", { type }), END]);
            expect(() => readTar(buf), `typeflag ${type}`).toThrow(/посилання|пристрій/);
        }
    });

    it("refuses pax and GNU extension headers and unknown typeflags", () => {
        for (const type of ["x", "g", "L", "K", "7"]) {
            const buf = Buffer.concat([rawHeader("ext", { type }), END]);
            expect(() => readTar(buf), `typeflag ${type}`).toThrow();
        }
    });

    it("skips directory entries (5) and reads the files around them", () => {
        const buf = Buffer.concat([rawHeader("dir/", { type: "5" }), rawHeader("dir/f.txt", { size: 2 }), Buffer.from("hi" + "\0".repeat(510)), END]);
        const back = readTar(buf);
        expect([...back.keys()]).toEqual(["dir/f.txt"]);
        expect(back.get("dir/f.txt")!.toString()).toBe("hi");
    });
});
