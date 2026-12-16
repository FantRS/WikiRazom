import { createConnection } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "./types.js";

const run = promisify(execFile);
let busy=0;

// INSTREAM передає байти без імені файлу. Чистим вважаємо лише повний позитивний результат.
async function clamScan(data: Uint8Array): Promise<boolean> {
    const port = Number(process.env.WIKI_CLAMD_PORT || 3310);
    const host = process.env.WIKI_CLAMD_HOST || "127.0.0.1";
    return new Promise<boolean>((resolve, reject) => {
        const socket = createConnection({host, port});
        const fail = () => {
            socket.destroy();
            reject(new Error("ClamAV unavailable"));
        };
        const timer = setTimeout(fail, 45000);
        let response = "";
        let complete = false;
        socket.on("error", fail);
        socket.once("close", () => {
            clearTimeout(timer);
            if (!complete) reject(new Error("ClamAV incomplete response"));
        });
        socket.once("connect", () => {
            socket.write("zINSTREAM\0");
            if (data.length) {
                const length = Buffer.alloc(4);
                length.writeUInt32BE(data.length);
                socket.write(length);
                socket.write(data);
            }
            socket.write(Buffer.alloc(4));
        });
        socket.on("data", chunk => {
            response += chunk.toString("latin1");
            if (response.length > 4096) return fail();
            if (!response.includes("\0")) return;
            const clean = response === "stream: OK\0";
            if (!clean && !/^stream: [^\0]+ FOUND\0$/.test(response)) return fail();
            complete = true;
            socket.destroy();
            resolve(clean);
        });
    });
}

export async function scanFile(data:Uint8Array) {
    if(!process.env.WIKI_SCAN) return;
    const clam = process.env.WIKI_SCAN === "clamav";
    if((!clam && (process.env.WIKI_SCAN!=="defender" || process.platform!=="win32")) || busy>=6)
        throw new AppError(503,"scanner_unavailable","Перевірка файлів недоступна. Повторіть пізніше.");
    busy++;
    let dir:string|undefined;
    try {
        if (clam) {
            if (!(await clamScan(data))) throw new AppError(422,"file_rejected","Антивірус відхилив файл. Завантаження скасовано.");
            return;
        }
        dir=await mkdtemp(join(tmpdir(),"wiki-scan-"));
        const path=join(dir,"attachment.bin");
        await writeFile(path,data,{flag:"wx"});
        const bin=join(process.env.ProgramData || "C:\\ProgramData","Microsoft","Windows Defender","Platform","CurrentVersion","MpCmdRun.exe");
        await run(bin,["-Scan","-ScanType","3","-File",path,"-DisableRemediation"],{windowsHide:true,timeout:45000});
    } catch(error) {
        if (error instanceof AppError) throw error;
        if((error as {code?:number}).code===2)
            throw new AppError(422,"file_rejected","Антивірус відхилив файл. Завантаження скасовано.");
        throw new AppError(503,"scanner_unavailable","Перевірку файлу не завершено. Файл не збережено.");
    } finally {
        busy--;
        if(dir) await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:150});
    }
}
