/**
 * Worker stand-in for the queue-deadline test: it reports ready and then never answers a task, so the first task holds its
 * worker for as long as the test runs and anything queued behind it can only leave the queue through the wait deadline.
 * Plain JavaScript, so it starts without the tsx loader.
 */
import { parentPort } from "node:worker_threads";

parentPort.postMessage({ type: "ready" });
parentPort.on("message", () => undefined);
