/**
 * Asks the running server to stop gracefully. Needed on Windows, where a signal cannot reach a Node process from another process.
 *   npm run stop                        # the server with the default data directory
 *   npm run stop -- --data <каталог>    # the directory that holds server.pid
 * Exit codes: 0 stopped, 1 not stopped (timeout, or the process died without a graceful exit).
 * Do not kill the server by hand while this waits: a hard kill can corrupt the PGlite WAL.
 */
import { parseArgs } from "node:util";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PID_FILE, SHUTDOWN_REQUEST_FILE, dataDirFromEnv, isHolderAlive, isProcessAlive, readPidFile, removePidFile } from "../src/stop-channel.js";

// The same server/.env as index.ts, because PGLITE_DIR may be set there.
try {
    process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
    // No server/.env: the process environment alone decides.
}

const TIMEOUT_MS = 30_000;
const POLL_MS = 250;
const USAGE = `Використання: npm run stop -- [--data <каталог>]
  За замовчуванням: батьківський каталог PGLITE_DIR, так само як у сервера (зазвичай ./data).`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function removeStopRequest(dir: string): void {
    rmSync(join(dir, SHUTDOWN_REQUEST_FILE), { force: true });
}

async function main(): Promise<number> {
    const { values } = parseArgs({
        options: { data: { type: "string" }, help: { type: "boolean", short: "h" } },
        strict: true,
    });
    if (values.help) {
        console.log(USAGE);
        return 0;
    }
    const dir = values.data ?? (existsSync("data/pg19.enabled") ? "data/pg19" : dataDirFromEnv(process.env));
    const info = readPidFile(dir);
    if (!info) {
        removeStopRequest(dir);
        console.log(`Сервер не запущено: немає ${PID_FILE} у каталозі ${dir}.`);
        return 0;
    }
    if (!isHolderAlive(info)) {
        removePidFile(dir);
        removeStopRequest(dir);
        console.log(`Сервер не запущено: ${PID_FILE} застарілий (pid ${info.pid}). Файл видалено.`);
        return 0;
    }

    writeFileSync(join(dir, SHUTDOWN_REQUEST_FILE), new Date().toISOString());
    console.log(`Запит на зупинку надіслано (pid ${info.pid}, порт ${info.port}). Чекаю до ${TIMEOUT_MS / 1000} с.`);

    // The stop is complete only when the server has removed its pid entry AND the process has exited: then the database is closed.
    const listed = (): boolean => {
        try {
            return readPidFile(dir)?.pid === info.pid;
        } catch {
            return true; // A half-written file: assume the server is still there.
        }
    };
    const started = Date.now();
    let lastReported = 0;
    while (Date.now() - started < TIMEOUT_MS) {
        const stillListed = listed();
        const alive = isProcessAlive(info.pid);
        const elapsed = Math.floor((Date.now() - started) / 1000);
        if (!stillListed && !alive) {
            removeStopRequest(dir);
            console.log(`Сервер зупинено за ${elapsed} с.`);
            return 0;
        }
        if (stillListed && !alive) {
            removePidFile(dir);
            removeStopRequest(dir);
            console.error("Процес сервера завершився без коректної зупинки (server.pid залишився). Перевірте журнал сервера і базу.");
            return 1;
        }
        if (elapsed > lastReported) {
            lastReported = elapsed;
            console.log(`Чекаю зупинку... ${elapsed} с`);
        }
        await sleep(POLL_MS);
    }
    console.warn(
        `Сервер не зупинився за ${TIMEOUT_MS / 1000} с. НЕ завершуйте процес примусово (taskkill /F, закриття вікна): це може пошкодити базу PGlite.\n` +
            "Зачекайте: зупинка може тривати довше, якщо є довгі запити. Якщо сервер не завершується, перегляньте його журнал.",
    );
    return 1;
}

main()
    .then((code) => {
        process.exitCode = code;
    })
    .catch((err: unknown) => {
        console.error("Не вдалося зупинити сервер:", err instanceof Error ? err.message : err);
        process.exitCode = 1;
    });
