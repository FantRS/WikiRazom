/**
 * Writes <file>.br (brotli, quality 11) and <file>.gz (gzip, level 9) next to every compressible file of a build output,
 * so @fastify/static can serve them with Content-Encoding and no per-request CPU. Run by the web build (see
 * web/vite.config.ts); also usable on its own: `npx tsx scripts/precompress.ts ../web/dist`.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Text-like types only: images, fonts and archives are already compressed or do not shrink. */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".xml", ".webmanifest", ".map"]);
/** Same threshold as the runtime encoder: smaller files are not worth a second representation. */
const MIN_BYTES = 1024;

export interface PrecompressResult {
    files: number;
    bytesIn: number;
    bytesBrotli: number;
}

export async function precompressDir(dir: string): Promise<PrecompressResult> {
    const result: PrecompressResult = { files: 0, bytesIn: 0, bytesBrotli: 0 };
    for (const file of await listFiles(dir)) {
        const ext = extname(file);
        if (!COMPRESSIBLE.has(ext)) continue;
        const source = await readFile(file);
        if (source.length < MIN_BYTES) continue;
        const br = await brotli(source, {
            params: {
                [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
                [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
            },
        });
        const gz = await gzipAsync(source, { level: 9 });
        await writeFile(`${file}.br`, br);
        await writeFile(`${file}.gz`, gz);
        result.files++;
        result.bytesIn += source.length;
        result.bytesBrotli += br.length;
    }
    return result;
}

async function listFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await listFiles(full)));
        // Skip previous outputs, so a second run does not compress compressed files.
        else if (entry.isFile() && !/\.(br|gz)$/.test(entry.name)) out.push(full);
    }
    return out;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
    const dir = resolve(process.argv[2] ?? fileURLToPath(new URL("../../web/dist", import.meta.url)));
    const start = Date.now();
    const { files, bytesIn, bytesBrotli } = await precompressDir(dir);
    const ratio = bytesIn ? Math.round((bytesBrotli / bytesIn) * 100) : 0;
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`precompress: ${files} файлів, brotli ${ratio}% від оригіналу, ${seconds} с (${dir})`);
}
