import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { absoluteUrl, diagramHref, escapeLinkLabel, studioDiagramId } from "../../web/src/diagrams.js";

const ORIGIN = "https://wiki.example";

// diagrams.ts reads window.location.origin at call time; provide a minimal stand-in for the Node test environment.
beforeAll(() => {
    (globalThis as { window?: unknown }).window = { location: { origin: ORIGIN } };
});
afterAll(() => {
    delete (globalThis as { window?: unknown }).window;
});

describe("studioDiagramId: links to the studio", () => {
    it("reads the diagram id from relative and same-origin studio links", () => {
        expect(studioDiagramId("/studio/#p-abc123")).toBe("abc123");
        expect(studioDiagramId("/studio#p-abc123")).toBe("abc123");
        expect(studioDiagramId(`${ORIGIN}/studio/#p-abc123`)).toBe("abc123");
    });

    it("takes the diagram part of a node deep link (#p-<id>~<node>)", () => {
        expect(studioDiagramId("/studio/#p-abc123~node7")).toBe("abc123");
    });

    it("returns null for other paths, other hashes and non-link values", () => {
        expect(studioDiagramId("/studio/mcp#p-abc123")).toBeNull();
        expect(studioDiagramId("/p/abc123")).toBeNull();
        expect(studioDiagramId("/studio/#x-abc123")).toBeNull();
        expect(studioDiagramId("#p-abc123")).toBeNull();
        expect(studioDiagramId("")).toBeNull();
        expect(studioDiagramId(null)).toBeNull();
        expect(studioDiagramId(undefined)).toBeNull();
    });

    it("returns null for javascript: and data: hrefs", () => {
        expect(studioDiagramId("javascript:alert(1)//studio/#p-abc123")).toBeNull();
        expect(studioDiagramId("data:text/html,/studio/#p-abc123")).toBeNull();
    });

    // Expected: only this wiki's own studio is a studio link. Actual: any origin with a /studio/ path is accepted,
    // so the embed card (which hides the original link, see styles.css .studio-embed-link) points to another host.
    it.each([
        "https://evil.example/studio/#p-abc123",
        "//evil.example/studio/#p-abc123",
        "https://wiki.example.evil.example/studio/#p-abc123",
        "https://wiki.example@evil.example/studio/#p-abc123",
    ])("rejects a studio-looking link to another origin: %s", (href) => {
        expect(studioDiagramId(href)).toBeNull();
    });

    // Expected: null (a malformed link is not a diagram). Actual: decodeURIComponent throws URIError, which aborts the
    // embed scan in BlockEditor.tsx (scan() runs inside requestAnimationFrame), so the other cards on the page are lost.
    it.each(["/studio/#p-%", "/studio/#p-%E0%A4%A", "/studio/#p-abc%ZZ"])(
        "does not throw on malformed percent-encoding: %s",
        (href) => {
            let result: string | null | undefined;
            expect(() => {
                result = studioDiagramId(href);
            }).not.toThrow();
            expect(result ?? null).toBeNull();
        },
    );
});

describe("diagram link helpers", () => {
    it("builds the studio href for a diagram id", () => {
        expect(diagramHref("abc123")).toBe("/studio/#p-abc123");
    });

    it("resolves studio paths to absolute same-origin addresses", () => {
        expect(absoluteUrl("/studio/#p-abc123")).toBe(`${ORIGIN}/studio/#p-abc123`);
    });

    it("escapes brackets and backslashes so a diagram name cannot close the link label", () => {
        const name = String.raw`Q3](https://evil.example) [draft] C:\temp`;
        const label = escapeLinkLabel(name);
        expect(label).toBe(String.raw`Q3\](https://evil.example) \[draft\] C:\\temp`);
        // Every ] left in the label must be escaped.
        expect(/(^|[^\\])\]/.test(label)).toBe(false);
    });

    it("collapses line breaks and runs of whitespace in link labels", () => {
        expect(escapeLinkLabel("  a\n\n b\tc  ")).toBe("a b c");
    });
});
