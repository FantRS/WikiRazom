/**
 * Runs line diffs and three-way merges (text-ops.ts) on worker threads, with the same library caps as the in-process path.
 * The pool mechanics are in worker-pool.ts; text-ops.ts decides which calls come here.
 */
import { TEXT_TASK_TIMEOUT_MS, type TextAnswer, type TextTask } from "../text-ops.js";
import { WorkerPool, workerCountFromEnv, workerEntryNear } from "./worker-pool.js";

export interface TextPoolOptions {
    size: number;
    queueMax: number;
    taskTimeoutMs?: number;
    startTimeoutMs?: number;
    /** Overrides the worker entry point (tests). Defaults to text-worker next to this file. */
    workerFile?: URL;
    execArgv?: string[];
}

export class TextPool extends WorkerPool<TextTask, TextAnswer> {
    constructor(opts: TextPoolOptions) {
        const entry = opts.workerFile ? { file: opts.workerFile, execArgv: opts.execArgv ?? [] } : workerEntryNear(import.meta.url, "text-worker");
        super({
            name: "text-pool",
            size: opts.size,
            queueMax: opts.queueMax,
            taskTimeoutMs: opts.taskTimeoutMs ?? TEXT_TASK_TIMEOUT_MS,
            startTimeoutMs: opts.startTimeoutMs,
            workerFile: entry.file,
            execArgv: entry.execArgv,
        });
    }
}

/** The pool the server runs with: TEXT_WORKERS (default as for Markdown; 0 disables), queue TEXT_QUEUE_MAX. */
export function textPoolFromEnv(env: NodeJS.ProcessEnv = process.env): TextPool | undefined {
    const size = workerCountFromEnv("TEXT_WORKERS", env);
    if (size === 0) return undefined;
    return new TextPool({ size, queueMax: Number(env.TEXT_QUEUE_MAX ?? 200) });
}
