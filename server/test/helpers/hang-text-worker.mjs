/**
 * Worker stand-in for the pool timeout tests. A diff whose "before" is HANG is never answered, so the task timeout is the
 * only way out; any other diff is answered at once with no lines. Plain JavaScript, so it starts without the tsx loader.
 */
import { parentPort } from "node:worker_threads";

parentPort.postMessage({ type: "ready" });
parentPort.on("message", (msg) => {
    if (msg.req.before === "HANG") return;
    parentPort.postMessage({ id: msg.id, ok: true, value: { op: "diff", lines: [] } });
});
