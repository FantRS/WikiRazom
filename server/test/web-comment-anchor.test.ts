/**
 * The pure rules of inline comment anchors (web/src/components/page/commentAnchor.ts): cleaning and cutting a quote, finding
 * it in a block's text with whitespace collapsed, and grouping the markers. The DOM side (ranges, highlights, the button)
 * needs a browser and is checked on screenshots; here the wiring is checked against the sources.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { blockKey, cleanQuote, clampQuote, findQuoteRange, groupOpenByElement, QUOTE_MAX } from "../../web/src/components/page/commentAnchor.js";

function webSource(path: string): string {
    return readFileSync(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url)), "utf8");
}

/** The text a span of the block covers, to check offsets against the original string. */
const spanText = (text: string, span: { start: number; end: number } | null): string | null => (span ? text.slice(span.start, span.end) : null);

describe("cleaning a quote", () => {
    it("matches the server: line breaks and tabs become spaces, other control characters go, spaces collapse", () => {
        expect(cleanQuote("Перший\u0007 рядок\nдругий\u0000 текст")).toBe("Перший рядок другий текст");
        expect(cleanQuote("  a\t\tb  ")).toBe("a b");
    });

    it("clampQuote cuts to QUOTE_MAX characters, counted as characters, and trims the cut", () => {
        expect(QUOTE_MAX).toBe(300);
        expect(clampQuote("а".repeat(400))).toHaveLength(300);
        expect(Array.from(clampQuote("😀".repeat(400))).length).toBe(300);
        expect(clampQuote("слово " + "б".repeat(296) + " кінець")).toBe(("слово " + "б".repeat(296) + " кінець").slice(0, 300).trim());
        expect(clampQuote("   ")).toBe("");
    });
});

describe("finding a quote in a block's text", () => {
    it("finds the quote and returns offsets into the original text", () => {
        const text = "Перший абзац тексту. Другий абзац.";
        const span = findQuoteRange(text, "Другий абзац");
        expect(spanText(text, span)).toBe("Другий абзац");
    });

    it("treats any run of whitespace as one space, on both sides", () => {
        const text = "Перший\n   абзац\tтексту";
        const span = findQuoteRange(text, "Перший абзац тексту");
        expect(spanText(text, span)).toBe(text);
    });

    it("matches a quote that holds a no-break space, against a text with ordinary spaces", () => {
        const text = "Ціна 100 грн за місяць";
        const span = findQuoteRange(text, "100\u00a0грн");
        expect(spanText(text, span)).toBe("100 грн");
    });

    it("returns the first match, and null when the quote is not there or is empty", () => {
        const text = "абв абв";
        expect(findQuoteRange(text, "абв")).toEqual({ start: 0, end: 3 });
        expect(findQuoteRange(text, "гдє")).toBeNull();
        expect(findQuoteRange(text, "   ")).toBeNull();
    });

    it("finds a quote cleaned by the server (control characters dropped, breaks turned into spaces)", () => {
        const text = "Перший рядок другий текст";
        const span = findQuoteRange(text, "Перший\u0007 рядок\nдругий текст");
        expect(spanText(text, span)).toBe(text);
    });
});

describe("a block key", () => {
    it("is the same for the same text, whatever the whitespace, and fits the server's block id rule", () => {
        const key = blockKey("Знання команди\n  мають бути");
        expect(key).toBe(blockKey("Знання команди мають бути"));
        expect(key).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(key).toMatch(/^b[0-9a-f]{8}$/);
    });

    it("differs for different text", () => {
        expect(blockKey("Перший абзац")).not.toBe(blockKey("Другий абзац"));
    });
});

describe("grouping markers", () => {
    // The element a quote is found in, here a plain name, so the grouping is checked without a DOM.
    const where = (quote: string): string | null => (quote.startsWith("у блоці A") ? "A" : quote.startsWith("у блоці B") ? "B" : null);

    it("counts open comments per element and keeps the oldest one to open", () => {
        const groups = groupOpenByElement(
            [
                { id: "c1", resolved: false, anchor: { blockId: "k1", quote: "у блоці A одна" } },
                { id: "c2", resolved: false, anchor: { blockId: "k2", quote: "у блоці B одна" } },
                { id: "c3", resolved: false, anchor: { blockId: "k1", quote: "у блоці A друга" } },
            ],
            (anchor) => where(anchor.quote),
        );
        expect([...groups]).toEqual([
            ["A", { count: 2, firstId: "c1" }],
            ["B", { count: 1, firstId: "c2" }],
        ]);
    });

    it("leaves out resolved comments, comments without an anchor, and quotes that are nowhere in the article", () => {
        const groups = groupOpenByElement(
            [
                { id: "c1", resolved: true, anchor: { blockId: "k1", quote: "у блоці A" } },
                { id: "c2", resolved: false, anchor: null },
                { id: "c3", resolved: false, anchor: { blockId: "k3", quote: "зниклий текст" } },
                { id: "c4", resolved: false },
            ],
            (anchor) => where(anchor.quote),
        );
        expect(groups.size).toBe(0);
    });
});

describe("the reading view mounts the anchor pieces", () => {
    it("PagePage mounts the selection button and the markers in reading mode, and the drawer gets the anchor props", () => {
        const page = webSource("pages/PagePage.tsx");
        expect(page).toMatch(/<SelectionCommentButton article=\{bodyEl\} enabled=\{canComment\} onComment=\{commentOnSelection\} \/>/);
        expect(page).toMatch(/<CommentMarkers article=\{bodyEl\} comments=\{comments\.data\} onReveal=\{revealComment\} \/>/);
        expect(page.match(/onAnchorChange=\{setCommentAnchor\}/g)).toHaveLength(2);
        expect(page.match(/onShowAnchor=\{showAnchorInText\}/g)).toHaveLength(2);
        // The composer quote is cleared when the reading view is left (useCommentQuote).
        expect(page.match(/useCommentQuote\(mode === "view"\)/g)).toHaveLength(1);
    });

    it("the selection button is absent from edit mode: it only mounts inside the reading branch", () => {
        const page = webSource("pages/PagePage.tsx");
        const readingStart = page.indexOf("{isReading && (");
        const editStart = page.indexOf("{page && !isReading && (");
        const button = page.indexOf("<SelectionCommentButton");
        expect(readingStart).toBeGreaterThan(-1);
        expect(button).toBeGreaterThan(readingStart);
        expect(button).toBeLessThan(editStart);
    });

    it("the stylesheet is imported next to the other styles", () => {
        expect(webSource("main.tsx")).toMatch(/import "\.\/styles\/comment-anchors\.css";/);
    });

    it("comment cards carry their id (the reveal finds them) and show the quote and its action", () => {
        const card = webSource("components/page/comments/CommentCard.tsx");
        expect(card).toMatch(/data-comment-id=\{comment\.id\}/);
        expect(card).toMatch(/Показати в тексті/);
        expect(card).toMatch(/Фрагмент змінено або видалено/);
    });

    it("the api sends the anchor only when there is one, so a plain comment keeps its body", () => {
        const api = webSource("api.ts");
        expect(api).toMatch(/anchor \? \{ body, anchor \} : \{ body \}/);
    });
});

describe("styles follow the design system", () => {
    it("the anchor stylesheet uses tokens only, no hex colours", () => {
        const css = webSource("styles/comment-anchors.css");
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it("the new components use no hex colours either", () => {
        for (const path of [
            "components/page/SelectionCommentButton.tsx",
            "components/page/CommentMarkers.tsx",
            "components/page/commentAnchor.ts",
            "components/page/comments/CommentCard.tsx",
            "components/page/comments/CommentComposer.tsx",
        ]) {
            expect(webSource(path), path).not.toMatch(/["'`]#[0-9a-fA-F]{3,8}["'`]/);
        }
    });
});
