/**
 * Backup and restore of a PGlite directory must refuse while a server is running on it (see backup-lib.ts,
 * assertNoRunningServer). The server's pid file (server.pid) lives in the parent of its PGlite directory.
 * A live pid there blocks; a pid file whose process is gone is a crash leftover and does not block.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { PID_FILE, writePidFile } from "../src/stop-channel.js";
import { backup, restore } from "../scripts/backup-lib.js";

const RUNNING = /Сервер WikiRazom працює/;

/** Creates a real PGlite database at dir (parent created first) and closes it again. */
async function seedPglite(dir: string): Promise<void> {
    mkdirSync(join(dir, ".."), { recursive: true });
    const db = await openDb({ pgliteDir: dir });
    await db.close();
}

/** A pid file that names this (live) process, as the server writes it at startup. */
function livePid(dataDir: string): void {
    writePidFile(dataDir, { pid: process.pid, port: 3000, startedAt: new Date().toISOString() });
}

describe("backup/restore refuse while the server runs on the PGlite directory", () => {
    let root: string;

    beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), "wrz-live-"));
    }, 60_000);

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it("backup refuses a live server's directory, writes nothing, and works after the pid file is gone", async () => {
        const liveDir = join(root, "live");
        const dir = join(liveDir, "pglite");
        await seedPglite(dir);
        livePid(liveDir);

        const out = join(root, "live-1.tar.gz");
        await expect(backup({ target: { kind: "pglite", dir }, out })).rejects.toThrow(RUNNING);
        expect(existsSync(out)).toBe(false);

        rmSync(join(liveDir, PID_FILE));
        const made = await backup({ target: { kind: "pglite", dir }, out });
        expect(made.format).toBe("pglite-tar.gz");
        expect(existsSync(out)).toBe(true);
    }, 180_000);

    it("restore refuses a live server's directory with or without --force, and leaves it untouched", async () => {
        const src = join(root, "src", "pglite");
        await seedPglite(src);
        const archive = join(root, "src-backup.tar.gz");
        await backup({ target: { kind: "pglite", dir: src }, out: archive });

        const liveDir = join(root, "restore-live");
        mkdirSync(liveDir, { recursive: true });
        const occupied = join(liveDir, "pglite");
        mkdirSync(occupied, { recursive: true });
        writeFileSync(join(occupied, "keep.txt"), "не база");
        const fresh = join(liveDir, "fresh");
        livePid(liveDir);

        await expect(restore({ target: { kind: "pglite", dir: occupied }, in: archive })).rejects.toThrow(RUNNING);
        await expect(restore({ target: { kind: "pglite", dir: occupied }, in: archive, force: true })).rejects.toThrow(RUNNING);
        await expect(restore({ target: { kind: "pglite", dir: fresh }, in: archive })).rejects.toThrow(RUNNING);

        expect(readFileSync(join(occupied, "keep.txt"), "utf8")).toBe("не база");
        expect(existsSync(fresh)).toBe(false);
    }, 180_000);

    it("a pid file left by a crashed server (process gone) does not block backup", async () => {
        const staleDir = join(root, "stale");
        const dir = join(staleDir, "pglite");
        await seedPglite(dir);
        // A child process that has already exited: its pid is no longer a live process.
        const exited = spawnSync(process.execPath, ["-e", ""]);
        expect(exited.pid).toBeGreaterThan(0);
        writePidFile(staleDir, { pid: exited.pid!, port: 3000, startedAt: new Date().toISOString() });

        const made = await backup({ target: { kind: "pglite", dir }, out: join(root, "stale.tar.gz") });
        expect(made.format).toBe("pglite-tar.gz");
    }, 180_000);

    it("an unreadable pid file blocks, because the server may be writing it", async () => {
        const brokenDir = join(root, "broken");
        const dir = join(brokenDir, "pglite");
        await seedPglite(dir);
        writeFileSync(join(brokenDir, PID_FILE), "{ не JSON");

        const out = join(root, "broken.tar.gz");
        await expect(backup({ target: { kind: "pglite", dir }, out })).rejects.toThrow(/Не вдалося перевірити, чи працює сервер/);
        expect(existsSync(out)).toBe(false);
    }, 180_000);
});
