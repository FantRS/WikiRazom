import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "./types.js";

const run = promisify(execFile);
let busy=0;

export async function scanFile(data:Uint8Array) {
    if(!process.env.WIKI_SCAN) return;
    if(process.env.WIKI_SCAN!=="defender" || process.platform!=="win32" || busy>=6)
        throw new AppError(503,"scanner_unavailable","Перевірка файлів недоступна. Повторіть пізніше.");
    busy++;
    let dir:string|undefined;
    try {
        dir=await mkdtemp(join(tmpdir(),"wiki-scan-"));
        const path=join(dir,"attachment.bin");
        await writeFile(path,data,{flag:"wx"});
        const bin=join(process.env.ProgramData || "C:\\ProgramData","Microsoft","Windows Defender","Platform","CurrentVersion","MpCmdRun.exe");
        await run(bin,["-Scan","-ScanType","3","-File",path,"-DisableRemediation"],{windowsHide:true,timeout:45000});
    } catch(error) {
        if((error as {code?:number}).code===2)
            throw new AppError(422,"file_rejected","Антивірус відхилив файл. Завантаження скасовано.");
        throw new AppError(503,"scanner_unavailable","Перевірку файлу не завершено. Файл не збережено.");
    } finally {
        busy--;
        if(dir) await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:150});
    }
}
