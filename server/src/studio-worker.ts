import { parentPort, workerData } from "node:worker_threads";
import { createStudioRuntime, type StudioHost } from "./studio.js";
import { answer, call, receive, type RequestFrame, type RpcRequest } from "./studio-ipc.js";

const port = parentPort;
if (!port) throw Error("Studio потребує окремого потоку");

const host: StudioHost = {
    accessFor: (...args) => call(port, "accessFor", args),
    agent: (...args) => call(port, "agent", args),
    user: (...args) => call(port, "user", args),
    logout: (...args) => call(port, "logout", args),
    revalidate: (...args) => call(port, "revalidate", args),
    needsImport: () => call(port, "needsImport", []),
    link: (...args) => call(port, "link", args),
};

// process.exit у worker завершує лише цей потік. Усі нові запити підуть до нового знімка.
const studio = await createStudioRuntime(workerData, host, () => process.exit(1));
port.on("message", (msg: RpcRequest | { frame: RequestFrame }) => {
    if ("frame" in msg) receive(msg.frame, studio.handle);
    else void answer(msg, studio);
});
