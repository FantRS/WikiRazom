/**
 * Worker-thread pool for synchronous CPU-bound work: the Markdown round trip (markdown-pool.ts) and line diffs and
 * three-way merges (text-pool.ts). Such work cannot be interrupted on the main thread, so it runs in workers.
 *
 * - Workers start at construction and report "ready" once their module is loaded; tasks wait until then.
 * - A task that runs longer than taskTimeoutMs gets its worker replaced (a CPU-bound task cannot be interrupted any
 *   other way) and the caller gets "timeout".
 * - The queue has a limit: beyond it run() refuses with 503 instead of letting memory and latency grow without bound.
 * - With queueWaitMs set, a task that waits in the queue longer than that is refused with 503 too, so a write behind a
 *   backlog fails fast instead of waiting for every task ahead of it. The clock only runs while some worker is ready:
 *   a cold start (workers still loading) does not refuse the first tasks.
 * - Under tsx the worker is a .ts file, so it starts with the tsx ESM loader. When no worker can start, the pool
 *   reports "unavailable" and the caller computes in-process.
 *
 * Protocol: the pool posts { id, req }; the worker answers { id, ok: true, value } or { id, ok: false, error }, and
 * posts { type: "ready" } once it can take tasks.
 */
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { AppError } from "../types.js";

export type PoolResult<T> =
    | { kind: "ok"; value: T }
    | { kind: "timeout" }
    | { kind: "failed"; error: string }
    | { kind: "unavailable" };

export interface WorkerPoolOptions {
    /** Prefix of the log lines, for example "markdown-pool". */
    name: string;
    size: number;
    queueMax: number;
    taskTimeoutMs: number;
    /** Give up on a worker that has not reported ready after this long. */
    startTimeoutMs?: number;
    /**
     * Refuse a queued task with 503 once it has waited this long while a worker was ready. Undefined: no wait deadline.
     */
    queueWaitMs?: number;
    workerFile: URL;
    execArgv?: string[];
}

export interface WorkerPoolStats {
    size: number;
    ready: number;
    busy: number;
    queued: number;
    timeouts: number;
    failures: number;
    /** Queued tasks refused with 503 after waiting longer than queueWaitMs. */
    expired: number;
    closed: boolean;
    unavailable: boolean;
}

interface Task<Req, Res> {
    id: number;
    req: Req;
    resolve: (r: PoolResult<Res>) => void;
    reject: (err: Error) => void;
    /** The queue-wait deadline while the task is queued; cleared once a worker takes it. */
    waitTimer?: NodeJS.Timeout;
}

interface Slot<Req, Res> {
    index: number;
    worker?: Worker;
    ready: boolean;
    task?: Task<Req, Res>;
    taskTimer?: NodeJS.Timeout;
    startTimer?: NodeJS.Timeout;
    /** Consecutive worker deaths without a successful start. */
    deaths: number;
}

/** Deaths in a row before a slot is given up for good. */
const MAX_DEATHS = 3;

export class WorkerPool<Req, Res> {
    private readonly slots: Slot<Req, Res>[] = [];
    private readonly queue: Task<Req, Res>[] = [];
    private seq = 0;
    private timeouts = 0;
    private failures = 0;
    private expired = 0;
    private closed = false;
    /** True once no worker can run: every run() then answers "unavailable". */
    private unavailable = false;
    private readonly opts: WorkerPoolOptions & { startTimeoutMs: number };

    constructor(opts: WorkerPoolOptions) {
        this.opts = { ...opts, startTimeoutMs: opts.startTimeoutMs ?? 30_000 };
        for (let i = 0; i < opts.size; i++) {
            const slot: Slot<Req, Res> = { index: i, ready: false, deaths: 0 };
            this.slots.push(slot);
            this.spawn(slot);
        }
        if (opts.size === 0) this.markUnavailable();
    }

    /**
     * Runs one task. Throws 503 synchronously when the queue is full. The returned promise rejects with 503 when the task
     * waits in the queue longer than queueWaitMs.
     */
    run(req: Req): Promise<PoolResult<Res>> {
        if (this.closed || this.unavailable) return Promise.resolve({ kind: "unavailable" });
        if (this.queue.length >= this.opts.queueMax) throw new AppError(503, "overloaded", "Сервер перевантажений");
        return new Promise<PoolResult<Res>>((resolve, reject) => {
            const task: Task<Req, Res> = { id: ++this.seq, req, resolve, reject };
            this.queue.push(task);
            if (this.opts.queueWaitMs !== undefined) this.armWaitTimer(task, this.opts.queueWaitMs);
            this.dispatch();
        });
    }

    stats(): WorkerPoolStats {
        return {
            size: this.slots.length,
            ready: this.slots.filter((s) => s.ready && s.worker).length,
            busy: this.slots.filter((s) => s.task).length,
            queued: this.queue.length,
            timeouts: this.timeouts,
            failures: this.failures,
            expired: this.expired,
            closed: this.closed,
            unavailable: this.unavailable,
        };
    }

    /** Stops the workers. Queued and running tasks resolve as "unavailable" and the caller computes in-process. */
    async close(): Promise<void> {
        if (this.closed) return;
        this.closed = true;
        for (const task of this.queue.splice(0)) {
            clearTimeout(task.waitTimer);
            task.resolve({ kind: "unavailable" });
        }
        const exits: Promise<unknown>[] = [];
        for (const slot of this.slots) {
            this.clearTimers(slot);
            slot.task?.resolve({ kind: "unavailable" });
            slot.task = undefined;
            if (slot.worker) exits.push(slot.worker.terminate());
            slot.worker = undefined;
        }
        await Promise.all(exits);
    }

    private spawn(slot: Slot<Req, Res>): void {
        let worker: Worker;
        try {
            worker = new Worker(this.opts.workerFile, { execArgv: this.opts.execArgv ?? [] });
        } catch (err) {
            this.markDead(slot, err instanceof Error ? err : new Error(String(err)));
            return;
        }
        slot.worker = worker;
        slot.ready = false;
        slot.startTimer = setTimeout(() => {
            if (!slot.ready && slot.worker === worker) this.kill(slot, new Error("worker did not start in time"));
        }, this.opts.startTimeoutMs);
        worker.on("message", (msg: { type?: string; id?: number; ok?: boolean; value?: Res; error?: string }) => {
            if (slot.worker !== worker) return;
            if (msg.type === "ready") {
                clearTimeout(slot.startTimer);
                slot.ready = true;
                slot.deaths = 0;
                this.dispatch();
                return;
            }
            const task = slot.task;
            if (!task || task.id !== msg.id) return;
            this.clearTimers(slot);
            slot.task = undefined;
            if (msg.ok) task.resolve({ kind: "ok", value: msg.value as Res });
            else {
                this.failures++;
                task.resolve({ kind: "failed", error: msg.error ?? "unknown error" });
            }
            this.dispatch();
        });
        worker.on("error", (err: Error) => {
            if (slot.worker === worker) this.kill(slot, err);
        });
        worker.on("exit", () => {
            if (slot.worker === worker) this.kill(slot, new Error("worker exited"));
        });
    }

    private dispatch(): void {
        if (this.closed) return;
        for (const slot of this.slots) {
            if (this.queue.length === 0) break;
            if (!slot.ready || !slot.worker || slot.task) continue;
            const task = this.queue.shift()!;
            clearTimeout(task.waitTimer);
            task.waitTimer = undefined;
            slot.task = task;
            slot.worker.postMessage({ id: task.id, req: task.req });
            slot.taskTimer = setTimeout(() => {
                if (slot.task !== task) return;
                this.timeouts++;
                slot.task = undefined;
                task.resolve({ kind: "timeout" });
                // The task still runs inside the worker: replacing the worker is the only way to stop it.
                this.kill(slot, new Error("task timed out"));
            }, this.opts.taskTimeoutMs);
        }
        if (this.queue.length > 0 && this.slots.every((s) => s.worker === undefined)) this.markUnavailable();
    }

    /** A worker died or stalled: its running task fails and the slot gets a fresh worker, unless it keeps dying. */
    private kill(slot: Slot<Req, Res>, err: Error): void {
        const worker = slot.worker;
        if (!worker) return;
        slot.worker = undefined;
        slot.ready = false;
        this.clearTimers(slot);
        if (slot.task) {
            const task = slot.task;
            slot.task = undefined;
            this.failures++;
            task.resolve({ kind: "failed", error: err.message });
        }
        void worker.terminate().catch(() => undefined);
        if (this.closed) return;
        slot.deaths++;
        if (slot.deaths > MAX_DEATHS) this.markDead(slot, err);
        else this.spawn(slot);
        this.dispatch();
    }

    private markDead(slot: Slot<Req, Res>, err: Error): void {
        console.warn(`[${this.opts.name}] воркер ${slot.index} не працює: ${err.message}`);
        slot.worker = undefined;
        slot.ready = false;
        if (this.slots.every((s) => s.worker === undefined)) this.markUnavailable();
    }

    private markUnavailable(): void {
        if (this.unavailable) return;
        this.unavailable = true;
        console.warn(`[${this.opts.name}] воркери недоступні, обчислення виконується в основному потоці`);
        for (const task of this.queue.splice(0)) {
            clearTimeout(task.waitTimer);
            task.resolve({ kind: "unavailable" });
        }
    }

    /**
     * Starts the queue-wait deadline of a queued task. When it fires while the task is still queued and some worker is
     * ready, the task leaves the queue and its caller gets 503. While no worker is ready (cold start, or a restart in
     * progress) the deadline is re-armed: the pool's own start and death handling decide how long such a wait lasts.
     */
    private armWaitTimer(task: Task<Req, Res>, waitMs: number): void {
        task.waitTimer = setTimeout(() => {
            task.waitTimer = undefined;
            const index = this.queue.indexOf(task);
            if (index < 0) return;
            if (!this.slots.some((s) => s.ready && s.worker)) {
                this.armWaitTimer(task, waitMs);
                return;
            }
            this.queue.splice(index, 1);
            this.expired++;
            task.reject(new AppError(503, "overloaded", "Сервер перевантажений"));
        }, waitMs);
    }

    private clearTimers(slot: Slot<Req, Res>): void {
        clearTimeout(slot.taskTimer);
        clearTimeout(slot.startTimer);
        slot.taskTimer = undefined;
        slot.startTimer = undefined;
    }
}

/**
 * Worker entry named `basename` next to the calling module (metaUrl is that module's import.meta.url). In a source
 * checkout the module is a .ts file, and the worker imports TypeScript modules through their .js specifiers, which
 * needs the tsx loader.
 */
export function workerEntryNear(metaUrl: string, basename: string): { file: URL; execArgv: string[] } {
    const isTs = metaUrl.endsWith(".ts");
    const file = new URL(`./${basename}.${isTs ? "ts" : "js"}`, metaUrl);
    if (!isTs) return { file, execArgv: [] };
    return { file, execArgv: ["--import", import.meta.resolve("tsx/esm")] };
}

/** Worker count from an environment variable: between 2 and 4, leaving one core for the server. 0 disables the pool. */
export function workerCountFromEnv(name: string, env: NodeJS.ProcessEnv = process.env): number {
    const raw = env[name];
    if (raw !== undefined && raw.trim() !== "") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) throw new Error(`Некоректне ${name}: ${raw}`);
        return n;
    }
    return Math.max(2, Math.min(4, availableParallelism() - 1));
}
