/** Worker entry for MarkdownPool: runs the same convertMarkdown the in-process path runs, off the main thread. */
import { parentPort } from "node:worker_threads";
import { convertMarkdown, warmMarkdownConverter } from "../markdown.js";

const port = parentPort;
if (!port) throw new Error("markdown-worker must run in a worker thread");

port.on("message", (msg: { id: number; req: string }) => {
    convertMarkdown(msg.req).then(
        (value) => port.postMessage({ id: msg.id, ok: true, value }),
        (err: unknown) => port.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
});

// The converter loads on first use. Warming it before "ready" keeps the first page's load time out of the task timeout.
warmMarkdownConverter().then(
    () => port.postMessage({ type: "ready" }),
    (err: unknown) => {
        throw err;
    },
);
