import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * File-based stop channel for Windows. Node cannot receive SIGINT/SIGTERM sent by another process there (process.kill and
 * taskkill terminate unconditionally), so `npm run stop` writes a request file and the running server acts on it with the
 * same graceful shutdown as SIGINT. While it runs, the server keeps server.pid in the same directory.
 */

/** Stop request, created by scripts/stop.ts inside the data directory. */
export const SHUTDOWN_REQUEST_FILE = ".shutdown-request";
/** Pid, port and start time of the running server. Written on start, removed after a graceful exit. */
export const PID_FILE = "server.pid";

export interface ServerPidInfo {
    pid: number;
    port: number;
    startedAt: string;
}

/**
 * Data directory shared by the server and `npm run stop`: the parent of PGLITE_DIR, read the same way index.ts reads it
 * (default ./data/pglite, so ./data). Memory mode has no directory of its own and uses ./data.
 */
export function dataDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
    const pgliteDir = env.PGLITE_DIR ?? "./data/pglite";
    return pgliteDir === "memory" ? "./data" : dirname(pgliteDir);
}

/**
 * Polls `dir` for the stop request. When the file appears it is deleted and onStop runs once; later ticks do nothing.
 * Polling with stat calls instead of fs.watch: it behaves the same on Windows for files created by another process.
 * Returns the function that stops polling.
 */
export function watchShutdownTrigger(dir: string, onStop: () => void, intervalMs = 1000): () => void {
    const file = join(dir, SHUTDOWN_REQUEST_FILE);
    let fired = false;
    const timer = setInterval(() => {
        if (fired || !existsSync(file)) return;
        fired = true;
        clearInterval(timer);
        try {
            rmSync(file, { force: true });
        } catch {
            // Left in place: the next start removes it as stale. The stop must still run, so this does not throw.
        }
        onStop();
    }, intervalMs);
    return () => clearInterval(timer);
}

/**
 * Deletes a stop request left by an earlier run, so that a `npm run stop` issued while no server was up cannot stop the
 * next one. Throws when the file cannot be deleted: a server must not start into a stop it cannot clear.
 */
export function removeStaleShutdownRequest(dir: string): boolean {
    const file = join(dir, SHUTDOWN_REQUEST_FILE);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
}

export function writePidFile(dir: string, info: ServerPidInfo): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, PID_FILE), `${JSON.stringify(info, null, 2)}\n`);
}

/** Removes server.pid. A missing file is fine. */
export function removePidFile(dir: string): void {
    rmSync(join(dir, PID_FILE), { force: true });
}

/** Reads server.pid. Undefined when there is none. Throws when the file exists but is not valid. */
export function readPidFile(dir: string): ServerPidInfo | undefined {
    const file = join(dir, PID_FILE);
    if (!existsSync(file)) return undefined;
    return parsePidInfo(readFileSync(file, "utf8"), file);
}

function parsePidInfo(text: string, file: string): ServerPidInfo {
    const raw: unknown = JSON.parse(text);
    const info = raw as Partial<ServerPidInfo> | null;
    if (!info || !Number.isInteger(info.pid) || (info.pid as number) <= 0 || !Number.isInteger(info.port) || typeof info.startedAt !== "string") {
        throw new Error(`${file} пошкоджено: очікувався JSON з pid, port і startedAt`);
    }
    return { pid: info.pid as number, port: info.port as number, startedAt: info.startedAt };
}

/** A start, backup or restore was refused because a live server uses the PGlite directory. Nothing was changed. */
export class ServerRunningError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ServerRunningError";
    }
}

/**
 * True when this process opens PGlite files in the data directory. DATABASE_URL and PGLITE_DIR=memory share no files, so two
 * processes there cannot corrupt each other. The same rule as openDb() in db.ts.
 */
export function usesPgliteFiles(env: NodeJS.ProcessEnv = process.env): boolean {
    return !env.DATABASE_URL && (env.PGLITE_DIR ?? "./data/pglite") !== "memory";
}

function runningServerError(info: ServerPidInfo, dir: string): ServerRunningError {
    return new ServerRunningError(
        `Сервер уже працює (pid ${info.pid}, порт ${info.port}, запущено ${info.startedAt}). ` +
            `Каталог даних ${resolve(dir)} може використовувати лише один процес WikiRazom. ` +
            "Зупиніть сервер командою npm run stop і повторіть.",
    );
}

function unreadableEntryError(file: string): ServerRunningError {
    return new ServerRunningError(`${file} не читається: можливо, інший запуск щойно його створив. Якщо жоден сервер не працює, видаліть цей файл і повторіть.`);
}

/**
 * Takes server.pid for this process. It is called before the PGlite directory is opened. The file is created exclusively
 * (O_EXCL), so two starts cannot both succeed. An entry of a live server (another process) refuses the start and is left as it
 * is. A stale entry, whose process is gone, is replaced.
 */
export function claimPidFile(dir: string, info: ServerPidInfo): void {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, PID_FILE);
    const content = `${JSON.stringify(info, null, 2)}\n`;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            writeFileSync(file, content, { flag: "wx" });
            return;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
        let raw: string;
        try {
            raw = readFileSync(file, "utf8");
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // removed meanwhile: try the exclusive create again
            throw err;
        }
        let holder: ServerPidInfo;
        try {
            holder = parsePidInfo(raw, file);
        } catch {
            throw unreadableEntryError(file);
        }
        if (holder.pid !== process.pid && isHolderAlive(holder)) throw runningServerError(holder, dir);
        // Stale. It is removed only while it still holds the content judged stale, so an entry a concurrent start wrote survives.
        let current: string | undefined;
        try {
            current = readFileSync(file, "utf8");
        } catch {
            current = undefined;
        }
        if (current === raw) rmSync(file, { force: true });
    }
    throw new ServerRunningError(`Не вдалося зайняти ${file}: інший запуск щойно змінив цей файл. Повторіть запуск.`);
}

/**
 * True while a process with this pid exists. Signal 0 sends nothing and only checks. EPERM means the process exists
 * but belongs to another user.
 */
// Windows може повторно видати старий PID після перезапуску системи.
// За відсутності надійного часу запуску лишаємо блокування чинним.
export function isHolderAlive(info: ServerPidInfo):boolean {
    if(!isProcessAlive(info.pid))return false;
    const stamp=Date.parse(info.startedAt);
    if(process.platform!=="win32" || info.pid===process.pid || !Number.isFinite(stamp) || !Number.isSafeInteger(info.pid) || info.pid<=0)return true;
    try{
        const start=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",
            "$p=Get-Process -Id "+info.pid+" -ErrorAction Stop; if($p.ProcessName -and $p.ProcessName -notin @('node','nodejs','bun','deno')){[DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds()}"],
            {encoding:"utf8",timeout:3000,windowsHide:true,stdio:["ignore","pipe","ignore"]});
        return !(Number(start)>stamp+60000);
    }catch{return true;}
}

export function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
    }
}
