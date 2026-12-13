// Rasterises the brand PNGs in web/public from the mark source (web/public/favicon.svg) through headless Chrome.
// Usage: node web/scripts/make-icons.mjs   (Chrome at the default Windows path, or set CHROME=<path to chrome.exe>)
// No npm packages: Chrome renders the pages and DevTools returns the screenshots, the same way as the screenshot tool.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "..", "public");
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

// Palette mirrors the tokens in styles.css (--app-bg, --app-text, --app-text-muted, --app-accent, --app-border-strong).
const PAPER = "#fbfbfc";
const INK = "#1a1d26";
const MUTED = "#646b7a";
const ACCENT = "#5e5ad6";
const GRID = "#d5d9e1";

const markSource = readFileSync(join(publicDir, "favicon.svg"), "utf8");
// Square variants: the platform masks the corners (iOS, maskable), so the tile must reach the edges.
const squareMark = markSource.replace('rx="118"', 'rx="0"');

/** Inter from the locked @fontsource package, embedded as data URLs so the page needs no network or file access. */
function interFontFaces() {
    const require = createRequire(import.meta.url);
    const filesDir = join(dirname(require.resolve("@fontsource-variable/inter/package.json")), "files");
    const face = (file, range) =>
        `@font-face { font-family: "Inter WikiRazom"; font-weight: 100 900; font-style: normal; font-display: block; ` +
        `src: url(data:font/woff2;base64,${readFileSync(join(filesDir, file)).toString("base64")}) format("woff2"); unicode-range: ${range}; }`;
    return [
        face("inter-cyrillic-wght-normal.woff2", "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"),
        face("inter-latin-wght-normal.woff2", "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"),
    ].join("\n");
}

/** A bare SVG page: the body stays transparent, so the PNG keeps alpha where the mark has rounded corners. */
const iconPage = (svg) =>
    `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}` +
    `svg{display:block;width:100vw;height:100vh}</style></head><body>${svg}</body></html>`;

/** The 1200x630 social card: the mark, the name with its accent dot, and the one-line description. */
function ogCardPage() {
    const tile = markSource.replace(/<\?xml[^>]*>\s*/, "").replace('viewBox="0 0 512 512"', 'viewBox="0 0 512 512" width="160" height="160"');
    return `<!doctype html><html><head><meta charset="utf-8"><style>
${interFontFaces()}
html,body{margin:0;padding:0}
body{width:1200px;height:630px;overflow:hidden;position:relative;background:${PAPER};font-family:"Inter WikiRazom",system-ui,sans-serif;color:${INK}}
.glow{position:absolute;inset:0;background:radial-gradient(760px 480px at 100% 0%,rgba(94,90,214,.18),transparent 65%),radial-gradient(640px 420px at 0% 100%,rgba(139,92,246,.10),transparent 70%)}
.grid{position:absolute;inset:0;background-image:radial-gradient(${GRID} 1.2px,transparent 1.2px);background-size:26px 26px;-webkit-mask-image:radial-gradient(ellipse 70% 70% at 30% 50%,#000 20%,transparent 80%);mask-image:radial-gradient(ellipse 70% 70% at 30% 50%,#000 20%,transparent 80%)}
.content{position:absolute;left:96px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;gap:32px}
.lockup{display:flex;align-items:center;gap:36px}
.mark svg{display:block}
h1{margin:0;font-size:104px;line-height:1;font-weight:700;letter-spacing:-0.03em}
.dot{color:${ACCENT}}
p{margin:0;font-size:38px;line-height:1.3;color:${MUTED};font-weight:450}
</style></head><body>
<div class="glow"></div><div class="grid"></div>
<div class="content"><div class="lockup"><div class="mark">${tile}</div>
<h1>WikiRazom</h1></div>
<p>База знань для людей і AI-агентів</p></div>
</body></html>`;
}

const OUTPUTS = [
    { file: "favicon-32.png", width: 32, height: 32, html: () => iconPage(markSource), transparent: true },
    { file: "apple-touch-icon.png", width: 180, height: 180, html: () => iconPage(squareMark), transparent: false },
    { file: "icon-192.png", width: 192, height: 192, html: () => iconPage(markSource), transparent: true },
    { file: "icon-512.png", width: 512, height: 512, html: () => iconPage(markSource), transparent: true },
    // The mark sits well inside the 80% safe zone (about 60% of the width), so no extra scaling is needed.
    { file: "icon-maskable-512.png", width: 512, height: 512, html: () => iconPage(squareMark), transparent: false },
    { file: "og-card.png", width: 1200, height: 630, html: () => ogCardPage(), transparent: false },
];

const port = 9500 + Math.floor(Math.random() * 300);
const profile = mkdtempSync(join(tmpdir(), "make-icons-"));
const browser = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

let wsUrl;
for (let i = 0; i < 60 && !wsUrl; i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    try {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        wsUrl = targets.find((target) => target.type === "page")?.webSocketDebuggerUrl;
    } catch {
        // Chrome is still starting
    }
}
if (!wsUrl) throw new Error("Chrome did not open a DevTools page");

const ws = new WebSocket(wsUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve));
let seq = 0;
const pending = new Map();
const listeners = new Map();
ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    } else if (msg.method && listeners.has(msg.method)) {
        listeners.get(msg.method)();
        listeners.delete(msg.method);
    }
});
const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
});
const loaded = () => new Promise((resolve) => listeners.set("Page.loadEventFired", resolve));

await send("Page.enable");

try {
    for (const output of OUTPUTS) {
        const { width, height } = output;
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
        await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: output.transparent ? 0 : 1 } });
        const page = loaded();
        await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(output.html(), "utf8").toString("base64")}` });
        await page;
        // Wait for the embedded font to decode before the capture, or the card falls back to a system face.
        await send("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true, returnByValue: true });
        const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } });
        const target = join(publicDir, output.file);
        writeFileSync(target, Buffer.from(shot.result.data, "base64"));
        console.log(`${output.file} ${width}x${height}`);
    }
} finally {
    ws.close();
    browser.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
        rmSync(profile, { recursive: true, force: true });
    } catch {
        // Chrome may still hold a profile file for a moment; the temp folder is harmless
    }
}
