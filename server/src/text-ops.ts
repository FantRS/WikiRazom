/**
 * Line diff and three-way merge of page text: the CPU-heavy part of revisions and proposals.
 *
 * The functions here are pure (no database, no HTTP), because the worker threads in workers/text-worker.ts import this
 * module. The services call the *Async functions. Those run in-process for small texts and on the TextPool worker
 * threads for large ones; both paths make the same library calls with the same caps, so their answers are identical.
 *
 * A line diff or merge the library gives up on (DIFF_TIMEOUT_MS) is reported as null: the diff route answers 422, an
 * accept answers 409 (a conflict the reviewer can resolve or force). A merge that gave up is "unknown", not a conflict:
 * the proposal screen says the check did not finish, so the reviewer is not told the texts overlap.
 */
import { applyPatch, diffLines, structuredPatch } from "diff";
import type { DiffLine } from "./contract.js";
import type { TextPool } from "./workers/text-pool.js";
import type { PoolResult } from "./workers/worker-pool.js";

/** A line diff or merge stops after this many milliseconds and reports "too large". Bounds one in-process call. */
export const DIFF_TIMEOUT_MS = 2_000;

/**
 * Pool task timeout: slightly above the library cap, so a worker that gives up on time answers normally. A task past it
 * is stuck (for example in applyPatch, which the library cap does not cover), and its worker is replaced.
 */
export const TEXT_TASK_TIMEOUT_MS = DIFF_TIMEOUT_MS + 500;

/**
 * Texts below this size are computed in-process. Measured on Windows, Node 25, with a pool of two workers: a diff of a
 * fully rewritten text takes 1.8 ms at 5 KB, 5 ms at 10 KB, 19 ms at 20 KB and 94 ms at 40 KB on the main thread, while
 * a 1%-edited 20 KB text takes 0.3 ms. A worker round trip costs about 0.1 ms for a tiny input and adds about 1 ms of
 * latency to a small edit, with no stall. Above 20 KB the main-thread cost grows fast enough to be worth the hop.
 * Applies to the longer of the two texts for a diff, and to the longest of the three texts for a merge.
 */
export const IN_PROCESS_MAX_CHARS = 20 * 1024;

export type TextTask = { op: "diff"; before: string; after: string } | { op: "merge"; base: string; proposed: string; current: string };

/**
 * `merged` is null for a conflict and for a merge that gave up; `unknown` tells those two apart. Older code reads only
 * `merged`, so the flag is an addition.
 */
export type TextAnswer = { op: "diff"; lines: DiffLine[] | null } | { op: "merge"; merged: string | null; unknown?: boolean };

/** Verdict of a three-way merge: the merged text, a conflict, or no verdict because the library gave up in time. */
export type MergeResult = { state: "clean"; text: string } | { state: "conflict" } | { state: "unknown" };

/** Line diff computed here. Null when the library gave up at the cap. The empty entry after a final "\n" is dropped. */
export function lineDiffCapped(before: string, after: string): DiffLine[] | null {
    const parts = diffLines(before, after, { timeout: DIFF_TIMEOUT_MS });
    if (parts === undefined) return null;
    const out: DiffLine[] = [];
    for (const part of parts) {
        const op: DiffLine["op"] = part.added ? "add" : part.removed ? "del" : "same";
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        for (const text of lines) out.push({ op, text });
    }
    return out;
}

/**
 * Three-way merge computed here: replays the proposal's own change (base -> proposed) on top of the current text.
 * Returns the merged text, or null when the change overlaps edits made since the base, or when it cannot be computed
 * in time. One line of context: edits in neighbouring paragraphs still merge, edits to the same lines conflict.
 */
export function mergeResult(base: string, proposed: string, current: string): MergeResult {
    if (base === current) return { state: "clean", text: proposed };
    const patch = structuredPatch("base", "proposed", base, proposed, undefined, undefined, { context: 1, timeout: DIFF_TIMEOUT_MS });
    if (patch === undefined) return { state: "unknown" };
    const merged = applyPatch(current, patch);
    return merged === false ? { state: "conflict" } : { state: "clean", text: merged };
}

/** The merged text, or null for a conflict and for a merge that gave up (use mergeResult to tell them apart). */
export function mergeTexts(base: string, proposed: string, current: string): string | null {
    const r = mergeResult(base, proposed, current);
    return r.state === "clean" ? r.text : null;
}

/** Routes the large diffs and merges through worker threads. Without a pool (tests, scripts) everything runs in-process. */
let pool: TextPool | undefined;

export function setTextPool(next: TextPool | undefined): void {
    pool = next;
}

export function textPool(): TextPool | undefined {
    return pool;
}

/** Line diff for the services: in-process below IN_PROCESS_MAX_CHARS, otherwise on a worker. Null when too large. */
export async function lineDiffAsync(before: string, after: string): Promise<DiffLine[] | null> {
    const p = pool;
    if (!p || Math.max(before.length, after.length) < IN_PROCESS_MAX_CHARS) return lineDiffCapped(before, after);
    const r = await p.run({ op: "diff", before, after });
    switch (r.kind) {
        case "ok":
            return r.value.op === "diff" ? r.value.lines : null;
        case "unavailable":
            // No worker can run: compute here, as the pool's callers do when it is absent.
            return lineDiffCapped(before, after);
        default:
            reportCapped("Порівняння рядків", r);
            return null;
    }
}

/** Three-way merge for the services: in-process below IN_PROCESS_MAX_CHARS, otherwise on a worker. */
export async function mergeResultAsync(base: string, proposed: string, current: string): Promise<MergeResult> {
    if (base === current) return { state: "clean", text: proposed };
    const p = pool;
    if (!p || Math.max(base.length, proposed.length, current.length) < IN_PROCESS_MAX_CHARS) return mergeResult(base, proposed, current);
    const r = await p.run({ op: "merge", base, proposed, current });
    switch (r.kind) {
        case "ok": {
            if (r.value.op !== "merge") return { state: "unknown" };
            if (r.value.merged !== null) return { state: "clean", text: r.value.merged };
            return r.value.unknown ? { state: "unknown" } : { state: "conflict" };
        }
        case "unavailable":
            return mergeResult(base, proposed, current);
        default:
            reportCapped("Злиття пропозиції", r);
            return { state: "unknown" };
    }
}

/** The merged text, or null for a conflict and for a merge that gave up. */
export async function mergeTextsAsync(base: string, proposed: string, current: string): Promise<string | null> {
    const r = await mergeResultAsync(base, proposed, current);
    return r.state === "clean" ? r.text : null;
}

/** A worker that timed out or failed gives no answer: the caller reports the check as unfinished, and nothing is written. */
function reportCapped(what: string, r: Extract<PoolResult<TextAnswer>, { kind: "timeout" | "failed" }>): void {
    const reason = r.kind === "timeout" ? "перевищено ліміт часу" : `помилка воркера: ${r.error}`;
    console.warn(`[text-pool] ${what}: ${reason}, результату немає`);
}
