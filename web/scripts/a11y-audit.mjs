// Accessibility audit (WCAG 2.2 AA subset) over the running web app, through headless Chrome and CDP.
// Usage: node web/scripts/a11y-audit.mjs [--route /x]... [--scheme light|dark]
//   No --route: the default route list below. No --scheme: light and dark both.
// Env: BASE (default http://localhost:5243, the vite dev server), AUTH_BASE (default http://localhost:3000, the API that
// logs in), A11Y_CREDENTIALS (login file with "Логін:" and "Пароль:" lines, read only here, never printed),
// CHROME_PATH (default: the Chrome install on Windows). Exit code 1 when any rule fails.
// The page-side checks live in one function (pageCheck) that is serialized and run inside the page, so the same
// code is used for the DOM rules and for the focus probe.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_ROUTES = [
    "/",
    "/login",
    "/proposals",
    "/stale",
    "/admin",
    "/s/instr",
    "/p/a4cf6896-dfc8-4d48-8a3f-8f95a66df59e",
    "/a11y-probe-404",
];
/** Tab presses per run; the brief asks for the first 40 focus stops. */
const FOCUS_STEPS = 40;

const RULE_LABELS = {
    name: "а. Ім'я інтерактивного елемента",
    "img-alt": "б. Зображення з alt",
    "dup-id": "в. Унікальні id",
    heading: "г. Заголовки: один h1, без пропусків",
    landmark: "д. Ландмарки: main, nav з назвою, header",
    lang: "е. Мова сторінки (lang)",
    target: "є. Ціль кліку не менше 24×24 px",
    contrast: "ж. Контраст тексту AA",
    focus: "з. Видимий фокус при Tab",
};

// ---- arguments

const argv = process.argv.slice(2);
const routes = [];
let schemes = ["light", "dark"];
for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--route") routes.push(argv[++i]);
    else if (argv[i] === "--scheme") schemes = [argv[++i]];
    else throw new Error(`unknown argument ${argv[i]}`);
}
if (routes.length === 0) routes.push(...DEFAULT_ROUTES);

const BASE = process.env.BASE ?? "http://localhost:5243";
const AUTH = process.env.AUTH_BASE ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

// ---- login (same flow as tools/shot.mjs)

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
const profile = mkdtempSync(join(tmpdir(), "a11y-"));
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

async function pressTab() {
    const key = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await sleep(60);
}

/** Waits for the app shell to render its page content; the async data gets a short grace period after that. */
async function waitForContent() {
    for (let i = 0; i < 40; i++) {
        const ready = await evaluate(`document.readyState === "complete" && !!document.querySelector("main, [role=main], header, form, h1")`);
        if (ready) break;
        await sleep(200);
    }
    await sleep(1500);
}

// ---- page side (serialized and evaluated in the page)

/**
 * Runs the DOM rules (mode "audit") or reports the focus indicator of the focused element (mode "focus").
 * Everything it needs is defined inside, because the function is turned into source text and run in the page.
 */
function pageCheck(mode) {
    const short = (el) => {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : "";
        const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30);
        return `${tag}${id}${cls}${text ? ` "${text}"` : ""}`;
    };
    const shown = (el) => {
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            if (n.hidden || getComputedStyle(n).display === "none") return false;
        }
        return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    };
    const inert = (el) => !!el.closest('[aria-hidden="true"], [inert]');
    /** Text from the content: text nodes, img alt and svg title; aria-hidden subtrees are skipped. */
    const textOf = (el) => {
        let out = "";
        const walk = (node) => {
            if (node.nodeType === 3) {
                out += node.nodeValue;
                return;
            }
            if (node.nodeType !== 1 || node.getAttribute("aria-hidden") === "true") return;
            if (node.tagName === "IMG") {
                out += ` ${node.getAttribute("alt") ?? ""} `;
                return;
            }
            if (node.tagName === "svg" || node.tagName === "SVG") {
                const title = node.querySelector("title");
                if (title) out += ` ${title.textContent} `;
                return;
            }
            for (const child of node.childNodes) walk(child);
        };
        walk(el);
        return out.replace(/\s+/g, " ").trim();
    };
    /** Name from aria-labelledby, aria-label, native labels, input value, content, then title. */
    const labelOf = (el) => {
        const labelledby = el.getAttribute("aria-labelledby");
        if (labelledby) {
            const text = labelledby
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent ?? "")
                .join(" ")
                .replace(/\s+/g, " ")
                .trim();
            if (text) return text;
        }
        const aria = (el.getAttribute("aria-label") ?? "").trim();
        if (aria) return aria;
        if (el.labels && el.labels.length) {
            const text = [...el.labels].map((label) => textOf(label)).join(" ").trim();
            if (text) return text;
        }
        return "";
    };
    const nameOf = (el) => {
        const explicit = labelOf(el);
        if (explicit) return explicit;
        if (el.tagName === "INPUT" && ["submit", "button", "reset"].includes(el.type) && el.value) return el.value;
        if (el.tagName === "INPUT" && el.type === "image" && el.alt) return el.alt;
        const content = textOf(el);
        if (content) return content;
        return (el.getAttribute("title") ?? "").trim();
    };
    const INTERACTIVE =
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [tabindex]:not([tabindex="-1"])';

    if (mode === "focus") {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return { none: true };
        // Tab leaves the page after the last stop and comes back to the first one: that is the end of the sequence.
        if (el.__a11yVisited) return { seen: true };
        el.__a11yVisited = true;
        const snap = (node) => {
            const c = getComputedStyle(node);
            return [c.outlineStyle, c.outlineWidth, c.outlineColor, c.boxShadow, c.borderTopColor, c.backgroundColor].join("|");
        };
        const focused = snap(el);
        el.blur();
        const plain = snap(el);
        el.focus({ preventScroll: true });
        return { sel: short(el), name: nameOf(el), indicator: focused !== plain };
    }

    const violations = [];
    const add = (rule, el, detail = "") => violations.push({ rule, sel: el ? short(el) : "", detail });
    let unverified = 0;

    // (а) names of interactive elements
    for (const el of document.querySelectorAll(INTERACTIVE)) {
        if (!shown(el) || inert(el)) continue;
        if (!nameOf(el)) add("name", el);
    }

    // (б) images and role=img
    for (const img of document.querySelectorAll("img")) {
        if (inert(img) || ["presentation", "none"].includes(img.getAttribute("role") ?? "")) continue;
        if (!img.hasAttribute("alt") && !labelOf(img)) add("img-alt", img);
    }
    for (const el of document.querySelectorAll('[role="img"]')) {
        if (!inert(el) && !nameOf(el)) add("img-alt", el, "role=img без імені");
    }

    // (в) duplicate ids
    const idCount = new Map();
    for (const el of document.querySelectorAll("[id]")) idCount.set(el.id, (idCount.get(el.id) ?? 0) + 1);
    for (const [id, count] of idCount) if (count > 1) add("dup-id", null, `#${id} ×${count}`);

    // (г) headings: exactly one h1, and no skipped level going down the page
    const heads = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(shown);
    const h1s = heads.filter((h) => h.tagName === "H1");
    if (h1s.length !== 1) add("heading", h1s[0] ?? null, `h1: ${h1s.length}, потрібно 1`);
    let previous = 0;
    for (const head of heads) {
        const level = Number(head.tagName[1]);
        if (level > previous + 1) add("heading", head, `h${previous} → h${level}`);
        previous = level;
    }

    // (д) landmarks
    const mains = document.querySelectorAll('main, [role="main"]');
    if (mains.length !== 1) add("landmark", null, `main: ${mains.length}, потрібно 1`);
    const navs = [...document.querySelectorAll('nav, [role="navigation"]')].filter(shown);
    if (navs.length > 1) for (const nav of navs) if (!labelOf(nav)) add("landmark", nav, "nav без aria-label, навігацій більше однієї");
    // A banner is a header outside the main content (a header inside main is only a section heading).
    const banner = [...document.querySelectorAll('header, [role="banner"]')].some(
        (el) => el.getAttribute("role") === "banner" || !el.closest('main, article, aside, nav, section, [role="main"]'),
    );
    if (!banner) add("landmark", null, "немає banner (header поза main)");

    // (е) language
    if (!document.documentElement.lang) add("lang", null, '<html lang=""> порожній');

    // (є) target size, WCAG 2.5.8 (24 CSS px); inline text links and visually hidden elements are exempt
    for (const el of document.querySelectorAll(INTERACTIVE)) {
        if (!shown(el) || inert(el) || el.disabled) continue;
        if (el.tagName === "A" && getComputedStyle(el).display === "inline") continue;
        const box = el.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        if (box.width < 24 || box.height < 24) add("target", el, `${Math.round(box.width)}×${Math.round(box.height)} px`);
    }

    // (ж) text contrast against the composited background; background images are not measured
    const ctx = document.createElement("canvas").getContext("2d");
    // Returns [r, g, b, a] (0-255, 0-1), or null for a colour this parser does not read (then the element is not measured).
    // Canvas does not read color(srgb ...), which Mantine uses for translucent surfaces, so that form is parsed here.
    const toRgba = (css) => {
        const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\)$/.exec(css.trim());
        if (srgb) {
            const alpha = srgb[4] === undefined ? 1 : srgb[4].endsWith("%") ? parseFloat(srgb[4]) / 100 : Number(srgb[4]);
            return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, alpha];
        }
        ctx.fillStyle = "#010203";
        ctx.fillStyle = css;
        const value = ctx.fillStyle;
        if (value === "#010203") return null;
        if (value.startsWith("#")) return [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16), 1];
        const parts = value.match(/[\d.]+/g).map(Number);
        return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const luminance = ([r, g, b]) => {
        const [R, G, B] = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    const contrast = (a, b) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };
    /** Opaque backdrop under an element: the chain from the root down, each translucent background composited. */
    const backdropOf = (el) => {
        const chain = [];
        for (let n = el; n; n = n.parentElement) chain.unshift(n);
        let backdrop = [255, 255, 255];
        let hasImage = false;
        for (const node of chain) {
            const cs = getComputedStyle(node);
            if (cs.backgroundImage && cs.backgroundImage !== "none") hasImage = true;
            const parsed = toRgba(cs.backgroundColor);
            if (parsed === null) {
                hasImage = true;
                continue;
            }
            const [r, g, b, a] = parsed;
            if (a > 0) backdrop = [r, g, b].map((c, i) => c * a + backdrop[i] * (1 - a));
        }
        return { backdrop, hasImage, chain };
    };
    const textNodes = [...document.body.querySelectorAll("*")].filter(
        (el) => !(el instanceof SVGElement) && el.tagName !== "SCRIPT" && el.tagName !== "STYLE" && [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim()),
    );
    for (const el of textNodes) {
        if (!shown(el) || inert(el) || el.closest("button:disabled, input:disabled, [aria-disabled='true']")) continue;
        const box = el.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        const { backdrop, hasImage, chain } = backdropOf(el);
        if (hasImage) {
            unverified++;
            continue;
        }
        const cs = getComputedStyle(el);
        const opacity = chain.reduce((acc, node) => acc * Number(getComputedStyle(node).opacity), 1);
        const fg = toRgba(cs.color);
        if (fg === null) {
            unverified++;
            continue;
        }
        const [r, g, b, alpha] = fg;
        const effective = alpha * opacity;
        if (effective === 0) continue;
        const foreground = [r, g, b].map((c, i) => c * effective + backdrop[i] * (1 - effective));
        const size = parseFloat(cs.fontSize);
        const weight = Number(cs.fontWeight);
        const large = size >= 24 || (size >= 18.66 && weight >= 700);
        const need = large ? 3 : 4.5;
        const ratio = contrast(foreground, backdrop);
        if (ratio < need) add("contrast", el, `${ratio.toFixed(2)}:1, потрібно ${need}:1`);
    }

    const theme = document.documentElement.getAttribute("data-mantine-color-scheme") ?? "не задано";
    const bodyBackground = getComputedStyle(document.body).backgroundColor;
    return { violations, unverified, theme, bodyBackground, title: document.title, main: mains.length };
}

const PAGE_CHECK = `(${pageCheck.toString()})`;
const DISABLE_TRANSITIONS = `(() => { const style = document.createElement("style"); style.textContent = "*,*::before,*::after{transition:none!important;animation:none!important}"; document.head.appendChild(style); return true; })()`;

// ---- run

/**
 * Known exceptions. Each one still prints, under its own line, but does not fail the run. Keep this list short, and
 * give the reason where the exception is written.
 */
const EXEMPTIONS = [
    {
        route: "/login",
        rule: "landmark",
        detail: "banner",
        reason: "сторінка входу: брендовий блок стоїть у колонці форми всередині main, окремого банера немає",
    },
];

const found = [];
const exempt = [];
const rowsOut = [];
let unverifiedTotal = 0;

try {
    await send("Network.enable");
    await send("Page.enable");
    for (const route of routes) {
        for (const scheme of schemes) {
            if (route === "/login") await send("Network.clearBrowserCookies");
            else await send("Network.setCookie", { name: cookieName, value: cookieValue, url: BASE });
            await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
            await send("Page.navigate", { url: BASE + route });
            await waitForContent();
            await evaluate(DISABLE_TRANSITIONS);

            const audit = await evaluate(`${PAGE_CHECK}("audit")`);
            unverifiedTotal += audit.unverified;
            const where = `${route} ${scheme}`;
            rowsOut.push(`${where}: тема=${audit.theme}, фон body=${audit.bodyBackground}, заголовок «${audit.title}»`);
            for (const v of audit.violations) {
                const item = { route, scheme, ...v };
                const known = EXEMPTIONS.find((e) => e.route === route && e.rule === v.rule && v.detail.includes(e.detail));
                if (known) exempt.push({ ...item, reason: known.reason });
                else found.push(item);
            }

            let focusStops = 0;
            for (let step = 0; step < FOCUS_STEPS; step++) {
                await pressTab();
                const stop = await evaluate(`${PAGE_CHECK}("focus")`);
                if (stop.seen) break;
                if (stop.none) continue;
                focusStops++;
                if (!stop.indicator) found.push({ route, scheme, rule: "focus", sel: stop.sel, detail: `Tab #${step + 1}, «${stop.name}»` });
            }
            rowsOut.push(`${where}: перевірено фокусних зупинок ${focusStops}`);
        }
    }
} finally {
    ws.close();
    browser.kill();
    // The Chrome profile is large: remove it, retrying while Chrome releases its files.
    await sleep(500);
    try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {}
}

// ---- report

const groups = new Map();
for (const item of found) {
    const key = `${item.route}\t${item.scheme}\t${item.rule}`;
    if (!groups.has(key)) groups.set(key, { ...item, count: 0, examples: [] });
    const group = groups.get(key);
    group.count++;
    if (group.examples.length < 3) group.examples.push(item.sel ? `${item.sel}${item.detail ? ` [${item.detail}]` : ""}` : item.detail);
}

console.log("Аудит доступності (WCAG 2.2 AA, підмножина)");
console.log(`Базова адреса: ${BASE}`);
console.log("");
console.log(["Маршрут", "Тема", "Правило", "Кількість", "Приклади (селектор)"].join(" | "));
console.log("-".repeat(120));
for (const group of groups.values()) {
    console.log([group.route, group.scheme, RULE_LABELS[group.rule] ?? group.rule, String(group.count), group.examples.join("; ")].join(" | "));
}
if (groups.size === 0) console.log("Порушень не знайдено.");
console.log("");
for (const row of rowsOut) console.log(row);
for (const item of exempt) console.log(`Виняток: ${item.route} ${item.scheme}, ${RULE_LABELS[item.rule]}: ${item.reason}`);
console.log("");
console.log(`Разом: порушень ${found.length}, винятків ${exempt.length}. Контраст не перевірено (фон-зображення або градієнт): ${unverifiedTotal}.`);
console.log(found.length === 0 ? "Результат: OK" : "Результат: є порушення рівня «помилка»");
process.exitCode = found.length === 0 ? 0 : 1;
