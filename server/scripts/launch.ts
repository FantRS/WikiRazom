import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { isProcessAlive, readPidFile } from "../src/stop-channel.js";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const pg19 = process.env.WIKIRAZOM_LOCAL_SETUP === "postgres-local";
const data = fileURLToPath(new URL(pg19 ? "../data/pg19/" : "../data/", import.meta.url));
const port = 3426;

function running() {
    const info = readPidFile(data);
    return info?.port === port && isProcessAlive(info.pid);
}

async function ready() {
    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
            redirect: "error", signal: AbortSignal.timeout(1500),
        });
        return res.ok && typeof (await res.json() as { available?: unknown }).available === "boolean";
    } catch {
        return false;
    }
}

async function launch() {
    let exited = false;
    if (!running()) {
        if (await ready()) throw new Error("На порту 3426 вже працює інша копія вікі.");
        const child = spawn(process.execPath, ["--import", "tsx", pg19 ? "src/index.ts" : "src/local.ts"], {
            cwd, detached: true, windowsHide: true, stdio: "ignore",
        });
        child.once("error", () => { exited = true; });
        child.once("exit", () => { exited = true; });
        child.unref();
    }
    const deadline = Date.now() + 90_000;
    do {
        if (running() && await ready()) return;
        if (exited && !running()) break;
        await sleep(300);
    } while (Date.now() < deadline);
    throw new Error("Сервер не відповів. Перевірте порт 3426 та запустіть npm run local для діагностики.");
}

launch().catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
});
