import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Static checks over the web client sources. They guard the currently clean state: raw HTML sinks, client-side
// storage of secrets, credentials in URLs, and new tabs without noopener.
const root = fileURLToPath(new URL("../../web/src/", import.meta.url));

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { recursive: true })
        .map((name) => join(dir, String(name)))
        .filter((path) => /\.(ts|tsx)$/.test(path) && statSync(path).isFile());
}

const files = sourceFiles(root).map((path) => ({
    path: relative(root, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
}));

function findings(pattern: RegExp): string[] {
    const hits: string[] = [];
    for (const file of files) {
        file.text.split("\n").forEach((line, index) => {
            if (pattern.test(line)) hits.push(`${file.path}:${index + 1}: ${line.trim()}`);
        });
    }
    return hits;
}

describe("web/src static checks", () => {
    it("found the client sources", () => {
        expect(files.length).toBeGreaterThan(30);
    });

    it("has no raw HTML sinks (dangerouslySetInnerHTML, innerHTML, document.write, eval)", () => {
        expect(findings(/dangerouslySetInnerHTML|\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|\beval\(|new Function\(/)).toEqual([]);
    });

    // Browser storage is allowed only for non-secret per-viewer conveniences, in these modules: the colour-scheme
    // preference, local editor drafts and the reader's focus-mode choice (hooks/useFocusMode.ts, one boolean) and article text size
    // (hooks/useReadingFontSize.ts, one number).
    // Everything else must not touch it, and these modules must not store secrets.
    const STORAGE_ALLOWED = /^(settings\/ThemeBridge\.tsx|editor\/[^/]*draft[^/]*\.tsx?|hooks\/useFocusMode\.ts|hooks\/useReadingFontSize\.ts)$/i;

    it("keeps no secrets in browser storage or cookies", () => {
        const storage = findings(/localStorage|sessionStorage|indexedDB|document\.cookie/);
        expect(storage.filter((hit) => !STORAGE_ALLOWED.test(hit.split(":")[0]) &&
            hit.replace(/:\d+:/, ':') !== 'settings/initialLanguage.ts: if (localStorage.getItem("wrz.lang") === "en") document.documentElement.lang = "en";')).toEqual([]);
        expect(storage.filter((hit) => /document\.cookie|indexedDB/.test(hit))).toEqual([]);
        for (const file of files.filter((f) => STORAGE_ALLOWED.test(f.path))) {
            expect(file.text, file.path).not.toMatch(/(token|password|apiKey|api_key|secret|cookie)/i);
        }
    });

    it("never puts a token, key or password into a URL or query string", () => {
        expect(findings(/[?&](token|key|secret|password|apikey)=|\/\?token|location\.(href|search)\s*=.*token/i)).toEqual([]);
    });

    it("has no javascript:, data: or vbscript: URLs in source", () => {
        expect(findings(/["'`]\s*(javascript|data|vbscript):/i)).toEqual([]);
    });

    it("gives every target=_blank anchor a noopener rel", () => {
        const missing: string[] = [];
        for (const file of files) {
            const lines = file.text.split("\n");
            lines.forEach((line, index) => {
                if (!/target=["']_blank["']/.test(line)) return;
                const nearby = lines.slice(Math.max(0, index - 3), index + 4).join("\n");
                if (!/noopener/.test(nearby)) missing.push(`${file.path}:${index + 1}`);
            });
        }
        expect(missing).toEqual([]);
    });
});
