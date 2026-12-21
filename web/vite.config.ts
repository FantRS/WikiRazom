import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname,join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { precompressDir } from "../server/scripts/precompress.ts";

const apiTarget = process.env.API_TARGET ?? "http://localhost:3000"; // API_TARGET: a mock proxy for routes the live server lacks

const resolve=createRequire(import.meta.url).resolve;
const localize:Plugin={name:"wrz-localize",enforce:"pre",transform(code,id){
    if(!id.includes("/web/src/") || !/\.tsx?$/.test(id) || !/[а-яіїєґ]/i.test(code) || /\/(editor\/paste)\/|\/(markdown)\.ts$/.test(id))return;
    return createRequire(import.meta.url)("../studio/client/localize.cjs").transform(code,id);
}};
const assets:Record<string,string>={
    "worker.min.js":join(dirname(resolve("tesseract.js/package.json")),"dist/worker.min.js"),
    "core.js":join(dirname(resolve("tesseract.js-core/package.json")),"tesseract-core-lstm.wasm.js"),
    ...Object.fromEntries(["ukr","eng"].map(l=>[l+".traineddata.gz",join(dirname(resolve("@tesseract.js-data/"+l+"/package.json")),"4.0.0_best_int",l+".traineddata.gz")]))
};
const ocr:Plugin={name:"local-ocr",configureServer(server){
    server.middlewares.use("/ocr",(req,res,next)=>{
        const name=req.url?.slice(1)??"";
        if(!Object.hasOwn(assets,name))return next();
        res.setHeader("Content-Type",name.endsWith(".js")?"application/javascript":"application/octet-stream");
        import("node:fs").then(fs=>fs.createReadStream(assets[name]).pipe(res));
    });
},writeBundle(opts){
    const dir=join(opts.dir!,"ocr");
    mkdirSync(dir,{recursive:true});
    for(const [name,from] of Object.entries(assets)) copyFileSync(from,join(dir,name));
}};
/**
 * After the bundle is written, adds .br and .gz siblings that the server serves with Content-Encoding. A build in the
 * "uncompressed" mode (npm run build:uncompressed) skips them: the files are served as they are, for a quick local check.
 */
const precompress = (): Plugin => ({
    name: "wikirazom-precompress",
    apply: (_config, env) => env.command === "build" && env.mode !== "uncompressed",
    async closeBundle() {
        const outDir = fileURLToPath(new URL("./dist", import.meta.url));
        const { files, bytesIn, bytesBrotli } = await precompressDir(outDir);
        const ratio = bytesIn ? Math.round((bytesBrotli / bytesIn) * 100) : 0;
        console.log(`precompress: ${files} файлів, brotli ${ratio}% від оригіналу`);
    },
});

export default defineConfig({
    plugins: [localize, ocr, react(), precompress()],
    resolve: {
        alias: [
            // @git-diff-view/lowlight registers every highlight.js language on import (~340 kB gzipped in the diff chunk).
            // The diff only needs Markdown, so its entry is replaced by a Markdown-only highlighter.
            {
                find: /^@git-diff-view\/lowlight$/,
                replacement: fileURLToPath(new URL("./src/components/diff/diffHighlighter.ts", import.meta.url)),
            },
        ],
    },
    server: {
        port: 5173,
        proxy: {
            "/api": apiTarget,
            "/mcp": apiTarget,
        },
    },
    build: {
        outDir: "dist",
        emptyOutDir: true,
        // Keep CSS readable by browsers from 2022 on: the minifier would otherwise emit media range syntax
        // ("width >= 900px"), which older Chromium/Edge builds drop entirely.
        cssTarget: ["chrome100", "edge100", "firefox100", "safari15"],
    },
});
