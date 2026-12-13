import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source-level checks for the page title focus state. The title input is borderless, so its focus ring (the global
// :focus-visible halo) is the only visible focus cue (WCAG 2.4.7). No rule may suppress that halo for the title.
const globalStyles = readFileSync(fileURLToPath(new URL("../../web/src/styles.css", import.meta.url)), "utf8");
const pageStyles = readFileSync(fileURLToPath(new URL("../../web/src/styles/page.css", import.meta.url)), "utf8");

interface CssRule {
    selector: string;
    body: string;
}

/** Flat style rules of a stylesheet. Comments are removed first; nested blocks (@media) are skipped, their inner rules are kept. */
function cssRules(css: string): CssRule[] {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
        selector: match[1].trim(),
        body: match[2],
    }));
}

describe("page title input focus", () => {
    const sheets: Array<[string, string]> = [
        ["web/src/styles.css", globalStyles],
        ["web/src/styles/page.css", pageStyles],
    ];

    it.each(sheets)("%s never suppresses the focus halo on .page-title-input input", (_name, css) => {
        const focusRules = cssRules(css).filter((rule) => /\.page-title-input\s+input:focus/.test(rule.selector));
        for (const rule of focusRules) {
            expect(rule.body).not.toMatch(/box-shadow\s*:\s*none/);
        }
    });
});

describe("global focus-visible halo", () => {
    it("is still defined, so the borderless title input has a visible focus state", () => {
        const halo = cssRules(globalStyles).find((rule) => rule.selector === ":focus-visible");
        expect(halo).toBeDefined();
        expect(halo?.body).toMatch(/box-shadow\s*:\s*var\(--app-focus\)/);
    });
});
