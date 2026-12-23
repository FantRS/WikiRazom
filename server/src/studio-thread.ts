import type { ServerResponse } from "node:http";
import { Worker } from "node:worker_threads";
import { workerEntryNear } from "./workers/worker-pool.js";
import { answer, call, forward, refuse, unavailable, type RpcRequest } from "./studio-ipc.js";
import type { StudioBridge, StudioHost, StudioOptions } from "./studio.js";

// У Studio контракт запису синхронний. Весь редактор разом із його знімком живе в окремому потоці.
// Після втрати PG відтворюємо його зі свіжого знімка під advisory lock. Не повторюємо непевні записи.
export async function createStudioThread(
    opts: StudioOptions, host: StudioHost,
    launch = (workerData: Omit<StudioOptions, "log">) => {
        const entry = workerEntryNear(import.meta.url, "studio-worker");
        return new Worker(entry.file, { workerData, execArgv: entry.execArgv });
    },
): Promise<StudioBridge> {
    const { log, ...data } = opts;
    let running: Worker | undefined;
    let starting: Worker | undefined;
    const active = new Set<ServerResponse>();
    let draining = false;
    let closed = false;
    let restart: NodeJS.Timeout | undefined;

    function scheduleRestart() {
        if (draining || closed || restart) return;
        restart = setTimeout(() => {
            restart = undefined;
            void start().catch(scheduleRestart);
        }, 2_000);
        restart.unref();
    }

    async function start(): Promise<void> {
        const worker = launch(data);
        starting = worker;
        worker.on("message", (msg: RpcRequest) => { void answer(msg, host); });
        worker.on("error", () => (log ?? console).error("[studio] Потік редактора зупинився"));
        worker.once("exit", () => {
            if (running !== worker) return;
            running = undefined;
            scheduleRestart();
        });
        try {
            if (!await call<boolean>(worker, "ready", []) || closed || worker.threadId === -1) throw unavailable();
            running = worker;
        } catch (error) {
            await worker.terminate();
            throw error;
        } finally {
            starting = undefined;
        }
    }
    await start();

    return {
        handle(req, res) {
            if (!running || draining) return refuse(res);
            active.add(res);
            res.once("close", () => active.delete(res));
            forward(running, req, res);
        },
        async createProject(...args) {
            if (!running) throw unavailable();
            return call<{ id: string }>(running, "createProject", args);
        },
        async projectInfo(id) {
            if (!running) throw unavailable();
            return call<Awaited<ReturnType<StudioBridge["projectInfo"]>>>(running, "projectInfo", [id]);
        },
        async ready() {
            return running ? call<boolean>(running, "ready", [], 2_000).catch(() => false) : false;
        },
        endStreams() {
            if (draining) return;
            draining = true;
            clearTimeout(restart);
            // app.close() закриває вільні сокети до того, як worker допише відповіді.
            // Закриваємо їх після останнього байта, включно з уже відкритим keep-alive SSE.
            for (const res of active) {
                const socket = res.socket;
                res.shouldKeepAlive = false;
                if (res.writableFinished) socket?.end();
                else res.once("finish", () => socket?.end());
            }
            if (running) void call(running, "endStreams", []).catch(() => {});
        },
        async close() {
            closed = true;
            clearTimeout(restart);
            if (starting) await starting.terminate();
            const worker = running;
            running = undefined;
            if (!worker) return;
            try { await call(worker, "close", [], 5_000); }
            finally { await worker.terminate(); }
        },
    };
}
