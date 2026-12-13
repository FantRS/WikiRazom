/** Worker entry for TextPool: runs the same line diff and merge the in-process path runs, off the main thread. */
import { parentPort } from "node:worker_threads";
import { lineDiffCapped, mergeResult, type MergeResult, type TextAnswer, type TextTask } from "../text-ops.js";

const port = parentPort;
if (!port) throw new Error("text-worker must run in a worker thread");

/** Clean merges carry their text; a conflict and an unfinished check are both null, told apart by `unknown`. */
function toMergeAnswer(r: MergeResult): TextAnswer {
    if (r.state === "clean") return { op: "merge", merged: r.text };
    return { op: "merge", merged: null, unknown: r.state === "unknown" };
}

port.on("message", (msg: { id: number; req: TextTask }) => {
    try {
        const req = msg.req;
        const value: TextAnswer =
            req.op === "diff"
                ? { op: "diff", lines: lineDiffCapped(req.before, req.after) }
                : toMergeAnswer(mergeResult(req.base, req.proposed, req.current));
        port.postMessage({ id: msg.id, ok: true, value });
    } catch (err) {
        port.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
});

// No warm-up needed: the library loads with the worker, before "ready".
port.postMessage({ type: "ready" });
