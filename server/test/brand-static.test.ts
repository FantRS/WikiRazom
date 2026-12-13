import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { precompressDir } from "../scripts/precompress.js";

// Brand files at the web root must reach the browser as files, with their own Content-Type and a moderate cache
// lifetime. A missing or misrouted file would come back as index.html, which breaks the icons and the install prompt.
let db: Db;
let app: FastifyInstance;
let webDir: string;

const INDEX_HTML = '<!doctype html><title>WikiRazom</title><div id="root"></div>';
const SVG_MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="118"/></svg>';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
// Over the 1 KB threshold, so the web build's precompress step writes a .br sibling for it.
const MANIFEST = JSON.stringify({
    name: "WikiRazom",
    short_name: "WikiRazom",
    description: `База знань для людей і AI-агентів ${"·".repeat(1200)}`,
    lang: "uk",
    start_url: "/",
    display: "standalone",
    icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }],
});

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    webDir = mkdtempSync(join(tmpdir(), "wrz-brand-web-"));
    mkdirSync(join(webDir, "assets"));
    writeFileSync(join(webDir, "index.html"), INDEX_HTML);
    writeFileSync(join(webDir, "favicon.svg"), SVG_MARK);
    writeFileSync(join(webDir, "favicon-32.png"), PNG_BYTES);
    writeFileSync(join(webDir, "icon-192.png"), PNG_BYTES);
    writeFileSync(join(webDir, "apple-touch-icon.png"), PNG_BYTES);
    writeFileSync(join(webDir, "manifest.webmanifest"), MANIFEST);
    writeFileSync(join(webDir, "assets", "app-1a2b3c4d.js"), "export const app = 1;\n");
    // Same step the web build runs: .br and .gz siblings for @fastify/static's preCompressed option.
    await precompressDir(webDir);
    app = await buildApp({ db, webDist: webDir });
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

describe("brand files at the web root", () => {
    it("serves the favicon as an SVG file, not as index.html", async () => {
        const res = await app.inject({ method: "GET", url: "/favicon.svg" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/^image\/svg\+xml/);
        expect(res.body).toBe(SVG_MARK);
    });

    it.each(["/favicon-32.png", "/icon-192.png", "/apple-touch-icon.png"])("serves %s as a PNG file", async (url) => {
        const res = await app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/^image\/png/);
        expect(res.rawPayload).toEqual(PNG_BYTES);
    });

    it("serves the web manifest with a JSON media type and its own body", async () => {
        const res = await app.inject({ method: "GET", url: "/manifest.webmanifest" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/json/);
        expect(JSON.parse(res.body).short_name).toBe("WikiRazom");
    });

    it("serves the compressed manifest variant to a client that accepts brotli", async () => {
        const res = await app.inject({ method: "GET", url: "/manifest.webmanifest", headers: { "accept-encoding": "br" } });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-encoding"]).toBe("br");
        expect(res.headers["content-type"]).toMatch(/json/);
        expect(JSON.parse(brotliDecompressSync(res.rawPayload).toString("utf8")).lang).toBe("uk");
    });

    it("lets the browser cache brand files for an hour, not for a year", async () => {
        for (const url of ["/favicon.svg", "/icon-192.png", "/manifest.webmanifest"]) {
            const res = await app.inject({ method: "GET", url });
            expect(res.headers["cache-control"], url).toBe("public, max-age=3600");
        }
    });

    it("keeps index.html revalidated on every load", async () => {
        const res = await app.inject({ method: "GET", url: "/" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/text\/html/);
        expect(res.headers["cache-control"]).toBe("no-cache");
        expect(res.body).toBe(INDEX_HTML);
    });

    it("keeps content-hashed bundles cached for a year", async () => {
        const res = await app.inject({ method: "GET", url: "/assets/app-1a2b3c4d.js" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    });

    it("still falls back to index.html for client-side routes", async () => {
        const res = await app.inject({ method: "GET", url: "/p/some-page-id" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/text\/html/);
        expect(res.body).toBe(INDEX_HTML);
    });
});
