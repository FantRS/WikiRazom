// Keyboard scenarios for the web app, through headless Chrome and CDP (Input.dispatchKeyEvent).
// Usage: MSYS_NO_PATHCONV=1 node web/scripts/a11y-keyboard.mjs
// Env: BASE (default http://localhost:5243), AUTH_BASE (default http://localhost:3000), A11Y_CREDENTIALS (login file,
// read only here), CHROME_PATH. Each scenario prints its checks; exit code 1 when a check fails.
// Scenarios (docs/accessibility.md, section "Клавіатурні сценарії"):
//   а. Tab from the top of a page stops on «Перейти до вмісту»; Enter moves focus into the main content.
//   б. Ctrl+K opens the palette; typing, arrows and Enter work; Esc returns focus to the element that had it.
//   в. The page tree: the tab stop, arrows, Right/Left, Home/End and Enter on a row.
//   г. The «Ще» menu of a page: Enter or Space opens it, arrows move in it, Esc closes it and returns focus.
//   д. A modal (shortcuts help, «?») closes with Esc and returns focus to the element that opened it.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// SHOTS_DIR: save a PNG at each focused state (real key presses, so :focus-visible shows). SCHEME: light (default) or dark.
const SHOTS_DIR = process.env.SHOTS_DIR ?? null;
const SCHEME = process.env.SCHEME ?? "light";
const BASE = process.env.BASE ?? "http://localhost:5243";
const AUTH = process.env.AUTH_BASE ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const DEMO = "/p/a4cf6896-dfc8-4d48-8a3f-8f95a66df59e";
const SPACE = "/s/instr";

// ---- login (same flow as tools/shot.mjs and a11y-audit.mjs)

// No default: the repository must not carry the path of one person's credentials file.
if (!process.env.A11Y_CREDENTIALS) throw new Error("Задайте змінну A11Y_CREDENTIALS: шлях до файлу з рядками «Логін:» і «Пароль:»");
const creds = readFileSync(process.env.A11Y_CREDENTIALS, "utf8");
const email = /Логін:\s*(\S+)/.exec(creds)[1];
const password = /Пароль:\s*(\S+)/.exec(creds)[1];
const login = await fetch(`${AUTH}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: AUTH },
    body: JSON.stringify({ email, password }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const setCookie = login.headers.get("set-cookie") ?? "";
const cookieName = /^([^=]+)=/.exec(setCookie)[1];
const cookieValue = /=([^;]+)/.exec(setCookie)[1];

// ---- browser

const port = 9400 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), "a11y-keys-"));
const browser = spawn(
    CHROME,
    ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1280,800", "--hide-scrollbars", "about:blank"],
    { stdio: "ignore" },
);
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    } catch {}
}
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r));
let nextId = 0;
const pending = new Map();
ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    }
});
const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
        ws.send(JSON.stringify({ id, method, params }));
    });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(`page script: ${result.exceptionDetails.text}`);
    return result.result.value;
}

const KEY_CODES = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, " ": 32 };
/** One key press. `text` makes Enter and Space act like a real keypress (buttons click on it). */
async function press(key, modifiers = 0) {
    const vk = KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0);
    const code = key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key;
    const base = { key: key === " " ? " " : key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    const text = key === "Enter" ? "\r" : key === " " ? " " : undefined;
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await sleep(150);
}
const CTRL = 2;
const SHIFT = 8;

/** Saves the viewport as <SHOTS_DIR>/<name>_<scheme>.png when SHOTS_DIR is set. */
async function shot(name) {
    if (!SHOTS_DIR) return;
    mkdirSync(SHOTS_DIR, { recursive: true });
    const frame = await send("Page.captureScreenshot", { format: "png" });
    const file = join(SHOTS_DIR, `${name}_${SCHEME}.png`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    console.log(`      снімок: ${file}`);
}

async function open(route) {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: SCHEME }] });
    await send("Network.setCookie", { name: cookieName, value: cookieValue, url: BASE });
    await send("Page.navigate", { url: BASE + route });
    for (let i = 0; i < 40; i++) {
        if (await evaluate(`document.readyState === "complete" && !!document.querySelector("main")`)) break;
        await sleep(200);
    }
    await sleep(1500);
    await evaluate(`(() => { const style = document.createElement("style"); style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}"; document.head.appendChild(style); return true; })()`);
}

/** The focused element: what a screen reader would announce, in short form. */
const active = () =>
    evaluate(`(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        return {
            tag: el.tagName, role: el.getAttribute("role"), id: el.id, text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40),
            label: el.getAttribute("aria-label"), expanded: el.getAttribute("aria-expanded"), level: el.getAttribute("aria-level"),
            treeId: el.dataset.treeId ?? null, mark: el.dataset.a11yMark ?? null, cls: typeof el.className === "string" ? el.className : "",
        };
    })()`);
const markActive = (name) => evaluate(`(() => { if (document.activeElement) document.activeElement.dataset.a11yMark = ${JSON.stringify(name)}; return true; })()`);
const exists = (selector) => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);

// ---- checks

const results = [];
function check(scenario, name, ok, detail = "") {
    results.push({ scenario, name, ok, detail });
    console.log(`${ok ? "OK  " : "FAIL"} ${scenario} | ${name}${detail ? ` — ${detail}` : ""}`);
}

async function scenarioA() {
    await open(SPACE);
    await press("Tab");
    const first = await active();
    check("а", "перший стоп Tab — «Перейти до вмісту»", first?.cls.includes("skip-link") === true, first ? `${first.tag} «${first.text}»` : "фокуса немає");
    await shot("focus-skip");
    await press("Enter");
    const main = await active();
    check("а", "Enter переносить фокус у main#main-content", main?.tag === "MAIN" && main?.id === "main-content", main ? `${main.tag}#${main.id}` : "фокуса немає");
}

async function scenarioB() {
    await open(SPACE);
    await evaluate(`document.querySelector(".search-trigger").focus()`);
    await markActive("opener");
    await press("k", CTRL);
    await sleep(400);
    const combo = await active();
    check("б", "Ctrl+K відкриває палітру з фокусом у полі пошуку", combo?.role === "combobox", combo ? `${combo.tag} role=${combo.role}` : "фокуса немає");
    await send("Input.insertText", { text: "стор" });
    await sleep(900);
    await press("ArrowDown");
    const activeOption = await evaluate(`document.activeElement?.getAttribute("aria-activedescendant") ?? null`);
    check("б", "стрілка вниз переводить активну пропозицію (aria-activedescendant)", activeOption !== null && activeOption !== "", activeOption ?? "немає");
    await press("Escape");
    await sleep(300);
    const back = await active();
    check("б", "Esc закриває палітру і повертає фокус на елемент, що її відкрив", back?.mark === "opener", back ? `фокус: ${back.tag} ${back.cls.slice(0, 30)}` : "фокуса немає");
}

async function scenarioBEnter() {
    await open(SPACE);
    await evaluate(`document.querySelector(".search-trigger").focus()`);
    await press("k", CTRL);
    await sleep(400);
    await send("Input.insertText", { text: "стор" });
    await sleep(900);
    await press("ArrowDown");
    await press("Enter");
    await sleep(800);
    const palette = await exists('[role="combobox"]');
    check("б", "Enter на пропозиції відкриває її і закриває палітру", !palette, palette ? "палітра лишилася відкритою" : "");
}

async function scenarioC() {
    await open(SPACE);
    // The tab stop is the one row with tabindex 0; from it the arrows move through the visible rows.
    const tabStops = await evaluate(`document.querySelectorAll('[role="treeitem"][tabindex="0"]').length`);
    await evaluate(`document.querySelector('[role="treeitem"][tabindex="0"]')?.focus()`);
    const first = await active();
    check("в", "одна точка зупинки Tab у дереві, на рядку дерева", tabStops === 1 && first?.role === "treeitem", `точок: ${tabStops}, фокус: ${first?.role ?? "немає"} рівень ${first?.level ?? "—"}`);
    // Walk down to the first folded row (a page with children), then open it with Right.
    let folded = null;
    for (let i = 0; i < 40 && !folded; i++) {
        const row = await active();
        if (row?.expanded === "false") folded = row;
        else await press("ArrowDown");
    }
    if (!folded) {
        check("в", "є згорнутий рядок з підсторінками", false, "у просторі немає сторінок з дітьми");
        return;
    }
    const before = await active();
    await press("ArrowRight");
    const opened = await active();
    check("в", "Right розгортає згорнутий рядок і лишає фокус на ньому", opened?.expanded === "true" && opened?.treeId === before.treeId, `aria-expanded=${opened?.expanded}`);
    await press("ArrowDown");
    const child = await active();
    check("в", "ArrowDown після розгортання веде в першу підсторінку", child?.level === String(Number(before.level) + 1), `рівень ${child?.level}, батько ${before.level}`);
    await shot("focus-tree");
    await press("ArrowLeft");
    const parent = await active();
    check("в", "Left з підсторінки повертає на батьківський рядок", parent?.treeId === before.treeId, "");
    await press("ArrowLeft");
    const closed = await active();
    check("в", "Left на відкритому рядку згортає його", closed?.expanded === "false", `aria-expanded=${closed?.expanded}`);
    await press("End");
    const last = await active();
    await press("Home");
    const homeRow = await active();
    check("в", "End і Home йдуть до останнього і першого видимого рядка", last?.role === "treeitem" && homeRow?.role === "treeitem" && last?.treeId !== homeRow?.treeId, "");
    await press("Enter");
    await sleep(800);
    const location = await evaluate(`location.pathname`);
    check("в", "Enter на рядку відкриває його сторінку", location.startsWith("/p/"), location);
}

async function scenarioD() {
    await open(DEMO);
    await evaluate(`document.querySelector('button[aria-label="Ще дії сторінки"]')?.focus()`);
    await markActive("more");
    await press("Enter");
    await sleep(300);
    const expanded = await evaluate(`document.querySelector('button[aria-label="Ще дії сторінки"]')?.getAttribute("aria-expanded")`);
    const menu = await exists('[role="menu"]');
    check("г", "Enter на «Ще» відкриває меню з aria-expanded=true", menu && expanded === "true", `menu=${menu} aria-expanded=${expanded}`);
    await press("ArrowDown");
    const item = await active();
    check("г", "стрілка вниз переводить фокус на пункт меню", item?.role === "menuitem", `роль ${item?.role ?? "немає"}`);
    await shot("focus-menu");
    await press("Escape");
    await sleep(300);
    const back = await active();
    check("г", "Esc закриває меню і повертає фокус на «Ще»", back?.mark === "more", back ? `${back.tag} ${back.label ?? ""}` : "фокуса немає");
    await press(" ");
    await sleep(300);
    const openedBySpace = await exists('[role="menu"]');
    check("г", "пробіл теж відкриває меню", openedBySpace, "");
    await press("Escape");
    await sleep(200);
}

async function scenarioE() {
    await open(SPACE);
    await evaluate(`document.querySelector(".search-trigger").focus()`);
    await markActive("opener-help");
    await press("?", SHIFT);
    await sleep(400);
    const dialog = await exists('[role="dialog"]');
    check("д", "«?» відкриває довідку з клавішами", dialog, "");
    await press("Escape");
    await sleep(400);
    const back = await active();
    check("д", "Esc закриває модалку і повертає фокус на елемент, що її відкрив", back?.mark === "opener-help", back ? `${back.tag} ${back.cls.slice(0, 30)}` : "фокуса немає");
}

try {
    await send("Page.enable");
    await send("Network.enable");
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await scenarioA();
    await scenarioB();
    await scenarioBEnter();
    await scenarioC();
    await scenarioD();
    await scenarioE();
} finally {
    ws.close();
    browser.kill();
    await sleep(500);
    try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {}
}

const failed = results.filter((r) => !r.ok);
console.log("");
console.log(`Клавіатурні сценарії: перевірок ${results.length}, не пройдено ${failed.length}.`);
process.exitCode = failed.length === 0 ? 0 : 1;
