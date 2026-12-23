import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import type { StudioHost } from "../src/studio.js";
import { createStudioThread } from "../src/studio-thread.js";

it("повільний запис не блокує API, після аварії створюється новий worker без повтору запису", async () => {
    const state = new Int32Array(new SharedArrayBuffer(8));
    const launch = vi.fn(() => new Worker(new URL("./fixtures/studio-blocked.cjs", import.meta.url), {
        workerData: state.buffer,
        execArgv: [],
    }));
    const studio = await createStudioThread({ dataDir: "" }, {} as StudioHost, launch);
    try {
        const write = studio.createProject("space", { name: "Схема" }, null);
        await vi.waitFor(() => expect(Atomics.load(state, 0)).toBe(1));
        // Основний потік може розблокувати worker під час запису.
        Atomics.store(state, 1, 1);
        Atomics.notify(state, 1);
        const project = await write;
        await expect(studio.projectInfo(project.id)).rejects.toMatchObject({ status: 503 });
        await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2), { timeout: 6_000 });
        await vi.waitFor(async () => expect(await studio.ready()).toBe(true));
        expect(Atomics.load(state, 0)).toBe(1);
    } finally {
        await studio.close();
    }
}, 12_000);
