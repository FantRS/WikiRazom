import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source-level checks for focus visibility and text contrast (WCAG 2.4.7, 1.4.11 and 1.4.3). The tokens are read from
// styles.css and the contrast is computed from their hex values, so a palette change that drops below the threshold fails here.
const styles = readFileSync(fileURLToPath(new URL("../../web/src/styles.css", import.meta.url)), "utf8");
const themeBridge = readFileSync(fileURLToPath(new URL("../../web/src/settings/ThemeBridge.tsx", import.meta.url)), "utf8");

/** Body of the first block whose header is `header {`, without the outer braces. */
function blockBody(css: string, header: string): string {
    const start = css.indexOf(`${header} {`);
    if (start < 0) throw new Error(`no block ${header}`);
    const open = css.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
    }
    throw new Error(`unclosed block ${header}`);
}

function tokens(body: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) map.set(match[1], match[2].trim());
    return map;
}

function token(map: Map<string, string>, name: string): string {
    const value = map.get(name);
    if (value === undefined) throw new Error(`missing token ${name}`);
    return value;
}

/** WCAG relative luminance of a six-digit hex colour. */
function luminance(hex: string): number {
    const match = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!match) throw new Error(`not a six-digit hex colour: ${hex}`);
    const n = parseInt(match[1], 16);
    const channel = (shift: number): number => {
        const s = ((n >> shift) & 255) / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

function contrast(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

const light = tokens(blockBody(styles, ":root"));
const dark = tokens(blockBody(styles, ':root[data-mantine-color-scheme="dark"]'));
const modes: Array<[string, Map<string, string>]> = [
    ["light", light],
    ["dark", dark],
];

/** Every surface token that text or the focus ring can sit on. */
const SURFACES = ["--app-bg", "--app-sidebar-bg", "--app-surface", "--app-surface-raised", "--app-surface-sunken"];

describe("secondary text contrast", () => {
    it.each(modes)("--app-text-faint keeps WCAG AA 4.5:1 on every surface (%s)", (_mode, map) => {
        const text = token(map, "--app-text-faint");
        for (const surface of SURFACES) {
            expect(contrast(text, token(map, surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
    });

    it.each(modes)("--app-text-muted keeps WCAG AA 4.5:1 on every surface (%s)", (_mode, map) => {
        const text = token(map, "--app-text-muted");
        for (const surface of SURFACES) {
            expect(contrast(text, token(map, surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe("focus ring", () => {
    it.each(modes)("is a solid 2px ring in the accent colour, not a faint halo (%s)", (_mode, map) => {
        expect(token(map, "--app-focus")).toBe("0 0 0 2px var(--app-accent)");
    });

    it.each(modes)("the accent ring keeps WCAG 1.4.11 3:1 on every surface (%s)", (_mode, map) => {
        const accent = token(map, "--app-accent");
        for (const surface of SURFACES) {
            expect(contrast(accent, token(map, surface)), `${accent} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
    });

    it("has a forced-colors fallback that paints a solid system outline, since box-shadow is dropped there", () => {
        const forced = blockBody(styles, "@media (forced-colors: active)");
        expect(forced).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid Highlight\s*!important/);
    });
});

describe("nav count badge", () => {
    it("takes its text colour from --app-on-accent instead of a hard-coded white", () => {
        expect(styles).toMatch(/\.nav-count\s*\{[^}]*color:\s*var\(--app-on-accent\)/);
        expect(styles).not.toMatch(/\.nav-count\s*\{[^}]*color:\s*#fff\b/);
    });

    it.each(modes)("badge text keeps WCAG AA 4.5:1 on the accent fill (%s)", (_mode, map) => {
        expect(contrast(token(map, "--app-on-accent"), token(map, "--app-accent"))).toBeGreaterThanOrEqual(4.5);
    });
});

describe("ThemeBridge accent tokens", () => {
    it("derives the focus ring and badge text from the chosen palette, matching the brand tokens", () => {
        expect(themeBridge).toContain('"--app-focus": (accent) => `0 0 0 2px var(--mantine-color-${accent}-filled)`');
        expect(themeBridge).toContain('"--app-on-accent": (accent) => `var(--mantine-color-${accent}-contrast)`');
    });
});
