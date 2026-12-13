import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// BlockNote's locales barrel must not be imported dynamically: the bundler then keeps all 23 dictionaries in one chunk
// (about 42 KB gzip), and every page view that loads the editor downloads them. The Ukrainian dictionary comes from the
// editor schema module, which exports it as a named export. Static checks: the bundle itself is not built here.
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

describe("BlockNote dictionary in the web client", () => {
    it("found the client sources", () => {
        expect(files.length).toBeGreaterThan(30);
    });

    it("never imports the locales barrel dynamically", () => {
        const dynamic = /import\(\s*["']@blocknote\/core\/locales["']\s*\)/;
        const hits = files.filter((file) => dynamic.test(file.text)).map((file) => file.path);
        expect(hits).toEqual([]);
    });

    it("gives the headless Google import the Ukrainian dictionary from the editor schema module", () => {
        const docs = files.find((file) => file.path === "google/docs.ts")?.text ?? "";
        expect(docs).not.toMatch(/["']@blocknote\/core\/locales["']/);
        expect(docs).toMatch(/import\(\s*["']\.\.\/editor\/schema["']\s*\)/);
        expect(docs).toMatch(/\{\s*editorSchema,\s*uk\s*\}/);
    });

    it("re-exports only the Ukrainian dictionary from the editor schema module", () => {
        const schema = files.find((file) => file.path === "editor/schema.ts")?.text ?? "";
        expect(schema).toMatch(/export\s*\{\s*uk\s*\}\s*from\s*["']@blocknote\/core\/locales["']/);
        expect(schema).not.toMatch(/export\s*\*\s*from\s*["']@blocknote\/core\/locales["']/);
    });
});
