import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseTarHeader, tarHeader, writeTar } from "../scripts/tar.js";
import { restore } from "../scripts/backup-lib.js";
import { unpack } from "../scripts/backup-stream.js";
import { verifyStudioFile } from "../scripts/backup-studio.js";

describe("Потокове відновлення резервних копій", () => {
    let dir: string;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "wrz-stream-")); });
    afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

    it("перериває відновлення старого архіву, якщо в SQLite є посилання на втрачений файл", async () => {
        const { DatabaseSync } = await import("node:sqlite");
        const sqlite = join(dir, "source.db");
        const db = new DatabaseSync(sqlite);
        try {
            db.exec("CREATE TABLE docs (col TEXT, id TEXT, data TEXT)");
            db.prepare("INSERT INTO docs VALUES (?,?,?)").run("projects/test/files", "f1", '{"size": 42}');
        } finally {
            db.close();
        }
        const path = join(dir, "archive.gz");
        const manifest = {
            format: "wikirazom-backup", version: 2,
            database: { kind: "pglite", format: "pglite-tar.gz" },
            studio: { included: true, files: 0 },
        };
        writeFileSync(path, gzipSync(writeTar([
            { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
            { name: "db/pglite.tar.gz", data: gzipSync(writeTar([])) },
            { name: "studio/studio.db", data: readFileSync(sqlite) },
        ])));
        await expect(restore({ target: { kind: "pglite", dir: join(dir, "db") }, in: path, studioDir: join(dir, "studio") }))
            .rejects.toThrow(/Вкладення Studio відсутнє/);
    });

    it("кодує 8 GiB і більші розміри без виділення відповідного буфера", () => {
        for (const size of [2 ** 33 - 1, 2 ** 33, 10 * 2 ** 30 + 1, 2 ** 40]) {
            const header = tarHeader("db/wikirazom.dump", size);
            expect(header[124] === 0x80).toBe(size >= 2 ** 33);
            expect(parseTarHeader(header).size).toBe(size);
        }
        expect(() => tarHeader("x", Number.MAX_SAFE_INTEGER + 1)).toThrow();
    });

    it("обробляє кілька чанків, порожні файли та вирівнювання", async () => {
        const data = Buffer.alloc(2 ** 20 + 17, 61);
        const path = join(dir, "archive.gz");
        const name = "studio/files/pr1/f1";
        writeFileSync(path, gzipSync(writeTar([
            { name: "empty", data: Buffer.alloc(0) },
            { name: "db/wikirazom.dump", data },
            { name, data: Buffer.from("end") },
        ])));
        const result = await unpack(path, dir);
        expect(readFileSync(result.get("empty")!.path).length).toBe(0);
        expect(readFileSync(result.get("db/wikirazom.dump")!.path).equals(data)).toBe(true);
        expect(result.get(name)?.sha256).toBe(createHash("sha256").update("end").digest("hex"));
    });

    it("відхиляє обірваний великий дамп без запису у цільову БД", async () => {
        const path = join(dir, "truncated.gz");
        writeFileSync(path, gzipSync(tarHeader("db/wikirazom.dump", 2 ** 34)));
        await expect(unpack(path, dir)).rejects.toThrow(/обірвано/);
    });

    it("відхиляє заміну вкладення байтами такої ж довжини", async () => {
        const path = join(dir, "archive.gz");
        const name = "studio/files/p1/f1";
        const manifest = {
            format: "wikirazom-backup", version: 2,
            database: { kind: "pglite", format: "pglite-tar.gz" },
            studio: { included: true, files: 1 },
            studioSha256: { [name]: createHash("sha256").update("abc").digest("hex") },
        };
        writeFileSync(path, gzipSync(writeTar([
            { name, data: Buffer.from("abx") },
            { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
        ])));
        await expect(restore({ target: { kind: "pglite", dir: join(dir, "db") }, in: path, studioDir: join(dir, "studio") }))
            .rejects.toThrow(/контрольна сума вкладення/);
    });

    it("звіряє файли Studio з описами у відновленій базі", () => {
        const check = () => verifyStudioFile(dir, "projects/pr1/files", "f1", 3);
        expect(check).toThrow(/відсутнє/);
        mkdirSync(join(dir, "files", "pr1"), { recursive: true });
        const file = join(dir, "files", "pr1", "f1");
        writeFileSync(file, "a");
        expect(check).toThrow(/розмір/);
        writeFileSync(file, "abc");
        expect(check).not.toThrow();
        expect(() => verifyStudioFile(dir, "projects/../files", "x", 1)).toThrow();
    });
});
