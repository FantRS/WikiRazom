const { parentPort, workerData, threadId } = require("node:worker_threads");
const state = new Int32Array(workerData);

parentPort.on("message", ({ method, reply }) => {
    let result = true;
    if (method === "createProject") {
        Atomics.add(state, 0, 1);
        if (Atomics.wait(state, 1, 0, 5_000) === "timed-out") throw Error("Потік API не відповів");
        result = { id: String(threadId) };
    }
    if (method === "projectInfo") process.exit(1);
    reply.postMessage({ ok: true, result });
    reply.close();
});
