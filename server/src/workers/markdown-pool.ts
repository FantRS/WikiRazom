/**
 * Runs the BlockNote round trip of normalizeMarkdown on worker threads, so a large table cannot stall the event loop.
 * The pool mechanics (sizing, timeouts, queue limit, worker replacement) are in worker-pool.ts.
 */
import { WorkerPool, type PoolResult, type WorkerPoolStats, workerCountFromEnv, workerEntryNear } from "./worker-pool.js";

export type { PoolResult };
export type MarkdownPoolStats = WorkerPoolStats;

export interface MarkdownPoolOptions {
    size: number;
    queueMax: number;
    taskTimeoutMs: number;
    /** Give up on a worker that has not reported ready after this long. */
    startTimeoutMs?: number;
    /** Refuse a task with 503 after it has waited this long in the queue. Undefined: no wait deadline. */
    queueWaitMs?: number;
    /** Overrides the worker entry point (tests). Defaults to markdown-worker next to this file. */
    workerFile?: URL;
    execArgv?: string[];
}

export class MarkdownPool extends WorkerPool<string, string> {
    constructor(opts: MarkdownPoolOptions) {
        const entry = opts.workerFile ? { file: opts.workerFile, execArgv: opts.execArgv ?? [] } : workerEntryNear(import.meta.url, "markdown-worker");
        super({
            name: "markdown-pool",
            size: opts.size,
            queueMax: opts.queueMax,
            taskTimeoutMs: opts.taskTimeoutMs,
            startTimeoutMs: opts.startTimeoutMs,
            queueWaitMs: opts.queueWaitMs,
            workerFile: entry.file,
            execArgv: entry.execArgv,
        });
    }
}

/** Worker threads for Markdown normalization: MARKDOWN_WORKERS, else between 2 and 4, leaving one core for the server. 0 disables the pool. */
export function markdownWorkersFromEnv(env: NodeJS.ProcessEnv = process.env): number {
    return workerCountFromEnv("MARKDOWN_WORKERS", env);
}

/**
 * The pool the server runs with: MARKDOWN_WORKERS workers, queue MARKDOWN_QUEUE_MAX, task timeout MARKDOWN_TASK_TIMEOUT_MS,
 * and a queue-wait deadline MARKDOWN_QUEUE_WAIT_MS (default 10 s, two task timeouts): a save that waits longer behind a
 * backlog gets 503 instead of waiting for every task ahead of it.
 */
export function markdownPoolFromEnv(env: NodeJS.ProcessEnv = process.env): MarkdownPool | undefined {
    const size = markdownWorkersFromEnv(env);
    if (size === 0) return undefined;
    return new MarkdownPool({
        size,
        queueMax: Number(env.MARKDOWN_QUEUE_MAX ?? 200),
        taskTimeoutMs: Number(env.MARKDOWN_TASK_TIMEOUT_MS ?? 5000),
        queueWaitMs: Number(env.MARKDOWN_QUEUE_WAIT_MS ?? 10_000),
    });
}
