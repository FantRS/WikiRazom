// Measures WCAG 2.x contrast of the three text levels on the four app surfaces, in light and dark theme.
// Reads the --app-* tokens from web/src/styles.css, so the table always matches the shipped palette.
// Usage: node web/scripts/contrast.mjs   (exit code 1 when a level misses its target)
import { readFileSync } from "node:fs";

const SURFACES = ["bg", "surface", "surface-raised", "surface-sunken"];
const LEVELS = [
    { token: "app-text", label: "text", min: 12 },
    { token: "app-text-muted", label: "muted", min: 5.5 },
    { token: "app-text-faint", label: "faint", min: 4.5 },
];
// Muted and faint must differ by at least this much in contrast ratio, or the two levels read as one.
const MIN_STEP = 0.8;
const THEMES = [
    { name: "light", selector: ":root" },
    { name: "dark", selector: ':root[data-mantine-color-scheme="dark"]' },
];

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Collects `--name: value` declarations from every rule whose selector is exactly `selector`. */
function tokensFor(selector) {
    const out = {};
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (rule[1].trim() !== selector) continue;
        for (const decl of rule[2].matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) out[decl[1]] = decl[2].trim();
    }
    return out;
}

function parseColor(value, tokens) {
    const ref = /^var\(--([\w-]+)\)$/.exec(value);
    if (ref) return resolve(ref[1], tokens);
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    if (hex) {
        const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
        const n = parseInt(digits, 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }
    const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
    if (rgb) {
        const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 };
    }
    throw new Error(`unsupported colour value "${value}"`);
}

function resolve(name, tokens) {
    const raw = tokens[name];
    if (raw === undefined) throw new Error(`token --${name} is not declared in styles.css`);
    return parseColor(raw, tokens);
}

/** Composites a translucent colour over an opaque background (source-over). */
function over(fg, bg) {
    return { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 };
}

function luminance({ r, g, b }) {
    const lin = (c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

const WIDTHS = [10, 10, 9, 17, 19, 17, 12];
const row = (cells) => cells.map((c, i) => String(c).padEnd(WIDTHS[i])).join("").trimEnd();

let failed = false;
for (const theme of THEMES) {
    const tokens = tokensFor(theme.selector);
    const page = resolve("app-bg", tokens);
    const surfaces = SURFACES.map((name) => ({ name, color: over(resolve(`app-${name}`, tokens), page) }));
    const hover = resolve("app-hover", tokens);
    const hoverRatios = surfaces.map(({ color }) => {
        const bg = over(hover, color);
        return contrast(over(resolve("app-text-faint", tokens), bg), bg);
    });
    const minHover = Math.min(...hoverRatios);
    if (minHover < 4.5) failed = true;
    console.log(`${theme.name} faint hover minimum ${minHover.toFixed(2)} / 4.5`);
    const ratio = {};

    console.log(`\n${theme.name} theme`);
    console.log(row(["level", "value", ...SURFACES, "target"]));
    for (const level of LEVELS) {
        const text = resolve(level.token, tokens);
        ratio[level.label] = surfaces.map((s) => contrast(over(text, s.color), s.color));
        const ok = ratio[level.label].every((r) => r >= level.min);
        if (!ok) failed = true;
        const cells = ratio[level.label].map((r) => r.toFixed(2));
        console.log(row([level.label, tokens[level.token], ...cells, `>= ${level.min.toFixed(1)}${ok ? "" : "  FAIL"}`]));
    }

    const step = surfaces.map((_, i) => ratio.muted[i] - ratio.faint[i]);
    const stepOk = step.every((d) => d >= MIN_STEP);
    if (!stepOk) failed = true;
    console.log(row(["muted-faint", "", ...step.map((d) => d.toFixed(2)), `>= ${MIN_STEP.toFixed(2)}${stepOk ? "" : "  FAIL"}`]));
}

console.log(failed ? "\nFAIL: some text level misses its target" : "\nOK: every text level meets its target on every surface");
process.exitCode = failed ? 1 : 0;
