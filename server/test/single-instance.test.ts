/**
 * One process per PGlite directory. A second server, backup or restore on a directory that a live server uses would corrupt
 * the PGlite files, so each refuses while another live process holds server.pid. A stale entry (its process is gone) does not
 * block. The start-up claim is covered here; the backup and restore refusals run through scripts/backup-lib.ts.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup, restore } from "../scripts/backup-lib.js";
import { writeTar } from "../scripts/tar.js";
import { claimPidFile, PID_FILE, readPidFile, ServerRunningError, usesPgliteFiles, writePidFile } from "../src/stop-channel.js";

/** A live process other than this test process. */
function startOtherProcess(): ChildProcess {
    return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
}

async function stopProcess(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill();
    await exited;
}

const ME = { pid: process.pid, port: 3000, startedAt: "2026-10-20T10:00:00.000Z" };

describe("one server per PGlite directory", () => {
    let root: string;
    let other: ChildProcess | undefined;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "wrz-single-"));
    });

    afterEach(async () => {
        if (other) await stopProcess(other);
        other = undefined;
        rmSync(root, { recursive: true, force: true });
    });

    it("takes server.pid when the directory has none", () => {
        claimPidFile(root, ME);
        expect(readPidFile(root)).toEqual(ME);
    });

    it("refuses to start while another live process holds server.pid, and leaves that entry as it is", () => {
        other = startOtherProcess();
        const holder = { pid: other.pid as number, port: 3000, startedAt: "2026-10-20T09:00:00.000Z" };
        writePidFile(root, holder);
        expect(() => claimPidFile(root, { ...ME, port: 3001 })).toThrow(ServerRunningError);
        expect(() => claimPidFile(root, ME)).toThrow(/уже працює/);
        expect(readPidFile(root)).toEqual(holder);
    });

    it("replaces the entry of a server that is gone (a crash leaves one behind)", async () => {
        other = startOtherProcess();
        const deadPid = other.pid as number;
        await stopProcess(other);
        other = undefined;
        writePidFile(root, { pid: deadPid, port: 3000, startedAt: "2026-10-20T09:00:00.000Z" });
        claimPidFile(root, ME);
        expect(readPidFile(root)).toEqual(ME);
    });

    it("refuses an unreadable entry, because the start that wrote it may still be running", () => {
        writeFileSync(join(root, PID_FILE), "{ не JSON");
        expect(() => claimPidFile(root, ME)).toThrow(ServerRunningError);
        expect(existsSync(join(root, PID_FILE))).toBe(true);
    });

    it("backup and restore of a PGlite directory refuse while a live server holds server.pid, and change nothing", async () => {
        other = startOtherProcess();
        writePidFile(root, { pid: other.pid as number, port: 3000, startedAt: "2026-10-20T09:00:00.000Z" });

        // A directory with PG_VERSION passes the existence check, so the refusal is the thing under test.
        const dir = join(root, "pglite");
        mkdirSync(dir);
        writeFileSync(join(dir, "PG_VERSION"), "17\n");
        const outFile = join(root, "out.tar.gz");
        await expect(backup({ target: { kind: "pglite", dir }, out: outFile })).rejects.toThrow(/працює/);
        expect(existsSync(outFile)).toBe(false);

        const restoreDir = join(root, "restored");
        const archive = join(root, "in.tar.gz");
        writeFileSync(archive, gzipSync(writeTar([{ name: "note.txt", data: Buffer.from("x") }])));
        await expect(restore({ target: { kind: "pglite", dir: restoreDir }, in: archive })).rejects.toThrow(/працює/);
        expect(existsSync(restoreDir)).toBe(false);
    });

    it("applies only to PGlite files: DATABASE_URL and PGLITE_DIR=memory share none", () => {
        expect(usesPgliteFiles({})).toBe(true);
        expect(usesPgliteFiles({ PGLITE_DIR: "./data/pglite" })).toBe(true);
        expect(usesPgliteFiles({ PGLITE_DIR: "memory" })).toBe(false);
        expect(usesPgliteFiles({ DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/db" })).toBe(false);
    });
});
