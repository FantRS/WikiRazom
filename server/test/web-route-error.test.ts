import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHUNK_RELOAD_WINDOW_MS, isChunkLoadError, reloadedRecently, withReloadStamp } from "../../web/src/chunkErrors.js";

// Route error boundary: a failed lazy chunk must be recognised (so the boundary reloads once for it) and must not be
// confused with a page bug. The reload guard lives in history state, so it is per history entry and never loops.
const now = 1_700_000_000_000;

describe("isChunkLoadError: failed chunk imports", () => {
    it.each([
        "Failed to fetch dynamically imported module: https://wiki.example/assets/HomePage-3f9a.js", // Chromium
        "error loading dynamically imported module: https://wiki.example/assets/HomePage-3f9a.js", // Firefox
        "Importing a module script failed.", // Safari
        "Unable to preload CSS for /assets/RichEditor-1c2d.css", // Vite preload helper
        "Loading chunk 42 failed.", // bundler-style message
        "ChunkLoadError: Loading chunk admin failed",
    ])("recognises: %s", (message) => {
        expect(isChunkLoadError(new TypeError(message))).toBe(true);
        expect(isChunkLoadError(message)).toBe(true);
    });

    it("does not take page errors for chunk errors", () => {
        expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
        expect(isChunkLoadError(new Error("Network request failed"))).toBe(false);
        expect(isChunkLoadError(new Error("Unexpected token '<' in JSON at position 0"))).toBe(false);
    });

    it("handles values that are not errors", () => {
        expect(isChunkLoadError(null)).toBe(false);
        expect(isChunkLoadError(undefined)).toBe(false);
        expect(isChunkLoadError(42)).toBe(false);
    });
});

describe("chunk reload guard: one automatic reload per history entry", () => {
    it("allows the first reload when the entry has not reloaded", () => {
        expect(reloadedRecently(null, now)).toBe(false);
        expect(reloadedRecently(undefined, now)).toBe(false);
        expect(reloadedRecently({ idx: 3, key: "abc", usr: null }, now)).toBe(false);
    });

    it("blocks a second automatic reload inside the window", () => {
        const stamped = withReloadStamp({ idx: 3 }, now);
        expect(reloadedRecently(stamped, now + 5_000)).toBe(true);
        expect(reloadedRecently(stamped, now + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(true);
    });

    it("allows another automatic reload once the window has passed", () => {
        const stamped = withReloadStamp(null, now);
        expect(reloadedRecently(stamped, now + CHUNK_RELOAD_WINDOW_MS)).toBe(false);
        expect(reloadedRecently(stamped, now + CHUNK_RELOAD_WINDOW_MS * 10)).toBe(false);
    });

    it("keeps the router's own history keys when it stamps the entry", () => {
        const stamped = withReloadStamp({ idx: 3, key: "abc", usr: { from: "/p/x" } }, now);
        expect(stamped).toMatchObject({ idx: 3, key: "abc", usr: { from: "/p/x" } });
        expect(reloadedRecently(stamped, now)).toBe(true);
    });

    it("treats a history state that is not an object as empty", () => {
        expect(reloadedRecently("stamp", now)).toBe(false);
        expect(reloadedRecently(["chunkReloadAt"], now)).toBe(false);
        expect(withReloadStamp("text", now)).toEqual({ chunkReloadAt: now });
        expect(withReloadStamp(null, now)).toEqual({ chunkReloadAt: now });
    });
});

// The boundary is a React class and this suite runs in node without a DOM, so the wiring is checked against source.
const layout = readFileSync(fileURLToPath(new URL("../../web/src/components/AppLayout.tsx", import.meta.url)), "utf8");
const boundary = readFileSync(fileURLToPath(new URL("../../web/src/components/RouteErrorBoundary.tsx", import.meta.url)), "utf8");

describe("route error boundary wiring", () => {
    it("wraps PageTransition from outside and resets on every navigation", () => {
        const open = layout.search(/<RouteErrorBoundary\s+resetKey=\{location\.key\}>/);
        const transition = layout.indexOf("<PageTransition");
        const transitionEnd = layout.indexOf("</PageTransition>");
        const boundaryEnd = layout.indexOf("</RouteErrorBoundary>");
        expect(open).toBeGreaterThan(-1);
        expect(open).toBeLessThan(transition);
        expect(boundaryEnd).toBeGreaterThan(transitionEnd);
    });

    it("offers a reload action in the error state and reloads once for chunk errors", () => {
        expect(boundary).toContain("Оновити");
        expect(boundary).toMatch(/window\.location\.reload\(\)/);
        expect(boundary).toMatch(/isChunkLoadError\(error\)/);
    });
});
