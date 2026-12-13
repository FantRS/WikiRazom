import { readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source-level checks for which stylesheets the entry bundle carries. The login screen waits for the entry stylesheet, so
// editor.css (the largest app stylesheet, used only by the editor) must load with the editor chunk instead. admin.css and
// styles.css stay in the entry because the login screen styles itself with them.
const SRC = fileURLToPath(new URL("../../web/src/", import.meta.url));
const read = (rel: string): string => readFileSync(resolve(SRC, rel), "utf8");

/** Module specifiers of static imports and re-exports (type-only imports are erased, so they are skipped). */
function staticSpecifiers(source: string): string[] {
    const found: string[] = [];
    const pattern = /^\s*(?:import|export)\s+(?!type\s)(?:[^'"`;]*?\s+from\s+)?["']([^"']+)["']/gm;
    for (const match of source.matchAll(pattern)) found.push(match[1]);
    return found;
}

/** Resolves a relative specifier the way the bundler does for this project (".js" names point at ".ts" sources). */
function resolveRelative(fromDir: string, spec: string): string | null {
    if (!spec.startsWith(".")) return null;
    const base = resolve(fromDir, spec.replace(/\.js$/, ""));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts"), resolve(base, "index.tsx")]) {
        try {
            if (statSync(candidate).isFile()) return candidate;
        } catch {
            // not this candidate
        }
    }
    return null;
}

/** Every web/src file reached from `entry` through static imports only, as paths relative to web/src. */
function staticClosure(entry: string): Set<string> {
    const seen = new Set<string>();
    const visit = (file: string): void => {
        if (seen.has(file)) return;
        seen.add(file);
        if (!/\.tsx?$/.test(file)) return;
        for (const spec of staticSpecifiers(readFileSync(file, "utf8"))) {
            const target = resolveRelative(dirname(file), spec);
            if (target) visit(target);
        }
    };
    visit(entry);
    return new Set([...seen].map((file) => relative(SRC, file).split(sep).join("/")));
}

const entryFiles = staticClosure(resolve(SRC, "main.tsx"));

describe("stylesheets in the entry bundle", () => {
    it("keeps editor.css out of the entry, so the login screen does not wait for it", () => {
        expect(entryFiles.has("styles/editor.css")).toBe(false);
    });

    it("keeps admin.css and styles.css in the entry, since LoginPage styles itself with them", () => {
        expect(entryFiles.has("pages/LoginPage.tsx")).toBe(true);
        expect(entryFiles.has("styles/admin.css")).toBe(true);
        expect(entryFiles.has("styles.css")).toBe(true);
    });
});

describe("editor stylesheet loading", () => {
    it("is imported by the editor chunk ahead of BlockNote's own styles", () => {
        const source = read("components/BlockEditor.tsx");
        const editorAt = source.indexOf('import "../styles/editor.css";');
        const blockNoteAt = source.indexOf('import "@blocknote/react/style.css";');
        expect(editorAt).toBeGreaterThan(-1);
        expect(blockNoteAt).toBeGreaterThan(editorAt);
    });

    it("is also imported by PagePage, which can open straight into edit mode before the editor chunk loads", () => {
        expect(read("pages/PagePage.tsx")).toContain('import "../styles/editor.css";');
    });
});
