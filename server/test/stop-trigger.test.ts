import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    PID_FILE,
    SHUTDOWN_REQUEST_FILE,
    dataDirFromEnv,
    readPidFile,
    removeStaleShutdownRequest,
    watchShutdownTrigger,
    writePidFile,
} from "../src/stop-channel.js";

describe("stop trigger file", () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "wrz-stop-"));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it("calls onStop once when the request file appears, and deletes the file", async () => {
        const onStop = vi.fn();
        const stopWatching = watchShutdownTrigger(dir, onStop, 10);
        try {
            const file = join(dir, SHUTDOWN_REQUEST_FILE);
            writeFileSync(file, "2026-10-17T10:00:00Z");
            await vi.waitFor(() => expect(onStop).toHaveBeenCalledTimes(1));
            // Several more ticks pass while the file is gone: onStop must not run again.
            await new Promise((resolve) => setTimeout(resolve, 80));
            expect(onStop).toHaveBeenCalledTimes(1);
            expect(existsSync(file)).toBe(false);
        } finally {
            stopWatching();
        }
    });

    it("does nothing while no request file exists", async () => {
        const onStop = vi.fn();
        const stopWatching = watchShutdownTrigger(dir, onStop, 10);
        try {
            await new Promise((resolve) => setTimeout(resolve, 60));
            expect(onStop).not.toHaveBeenCalled();
        } finally {
            stopWatching();
        }
    });

    it("removes a stale request left by an earlier run, once", () => {
        const file = join(dir, SHUTDOWN_REQUEST_FILE);
        writeFileSync(file, "old");
        expect(removeStaleShutdownRequest(dir)).toBe(true);
        expect(existsSync(file)).toBe(false);
        expect(removeStaleShutdownRequest(dir)).toBe(false);
    });

    it("round-trips server.pid and maps PGLITE_DIR to its parent directory", () => {
        writePidFile(dir, { pid: 4242, port: 3000, startedAt: "2026-10-17T10:00:00.000Z" });
        expect(existsSync(join(dir, PID_FILE))).toBe(true);
        expect(readPidFile(dir)).toEqual({ pid: 4242, port: 3000, startedAt: "2026-10-17T10:00:00.000Z" });

        expect(dataDirFromEnv({ PGLITE_DIR: "./data/dev" })).toBe("./data");
        expect(dataDirFromEnv({})).toBe("./data");
        expect(dataDirFromEnv({ PGLITE_DIR: "memory" })).toBe("./data");
    });
});
