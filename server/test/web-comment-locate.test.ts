// @vitest-environment jsdom
/**
 * Looking a comment's quote up in the rendered article (web/src/components/page/commentAnchor.ts): the block with the
 * anchor's key first, then any other block, and the block index that lets many lookups in one pass read each block once.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommentAnchor } from "../../web/src/api.js";
import { anchorFound, blockKey, indexBlocks, locateQuote } from "../../web/src/components/page/commentAnchor.js";

let article: HTMLElement;

/** The wrapper BlockNote gives every block: .bn-block-outer with a data-id, the text inside. */
function addBlock(id: string, html: string): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "bn-block-outer";
    outer.dataset.id = id;
    outer.innerHTML = `<div data-content-type="paragraph"><p>${html}</p></div>`;
    article.appendChild(outer);
    return outer;
}

const FIRST = "Вікі збирає знання команди в одному місці";
const SECOND = "Агенти пишуть пропозиції, люди їх приймають";
const THIRD = "Ціна: 100 грн за\nмісяць";

beforeEach(() => {
    article = document.createElement("div");
    document.body.appendChild(article);
    addBlock("a", FIRST);
    addBlock("b", SECOND);
    addBlock("c", THIRD);
});

afterEach(() => article.remove());

const anchorOf = (blockText: string, quote: string): CommentAnchor => ({ blockId: blockKey(blockText), quote });

describe("locateQuote", () => {
    it("finds the quote in the block its key names, and the range covers exactly the quote", () => {
        const found = locateQuote(article, anchorOf(SECOND, "пропозиції, люди"));
        expect(found?.block.dataset.id).toBe("b");
        expect(found?.range.toString()).toBe("пропозиції, люди");
    });

    it("finds the quote in another block when the key no longer matches (the text moved)", () => {
        const found = locateQuote(article, { blockId: "bdeadbeef", quote: "знання команди" });
        expect(found?.block.dataset.id).toBe("a");
        expect(found?.range.toString()).toBe("знання команди");
    });

    it("matches across a no-break space and a line break in the page text", () => {
        const found = locateQuote(article, anchorOf(THIRD, "100 грн за місяць"));
        expect(found?.block.dataset.id).toBe("c");
    });

    it("gives null for a quote the article does not hold, and for an empty one", () => {
        expect(locateQuote(article, { blockId: null, quote: "цього тексту нема" })).toBeNull();
        expect(locateQuote(article, { blockId: null, quote: "   " })).toBeNull();
        expect(anchorFound(article, { blockId: null, quote: "цього тексту нема" })).toBe(false);
    });
});

describe("indexBlocks", () => {
    it("gives the same answers as a lookup without an index", () => {
        const index = indexBlocks(article);
        for (const anchor of [anchorOf(FIRST, "одному місці"), anchorOf(SECOND, "Агенти"), { blockId: null, quote: "місяць" }, { blockId: null, quote: "нема" }]) {
            const withIndex = locateQuote(article, anchor, index);
            const without = locateQuote(article, anchor);
            expect(withIndex?.block).toBe(without?.block);
            expect(withIndex?.range.toString()).toBe(without?.range.toString());
        }
    });

    it("reads the text of each block once for many lookups, where separate lookups read it every time", () => {
        let reads = 0;
        // A block is read by the text of its own content element.
        for (const outer of article.querySelectorAll<HTMLElement>(".bn-block-outer")) {
            const content = outer.querySelector<HTMLElement>("[data-content-type]")!;
            const text = content.textContent ?? "";
            Object.defineProperty(content, "textContent", {
                configurable: true,
                get: () => {
                    reads += 1;
                    return text;
                },
            });
        }
        const anchors: CommentAnchor[] = [
            anchorOf(FIRST, "знання"),
            anchorOf(SECOND, "Агенти"),
            anchorOf(THIRD, "Ціна"),
            { blockId: null, quote: "команди" },
            { blockId: null, quote: "приймають" },
        ];

        const index = indexBlocks(article);
        for (const anchor of anchors) expect(anchorFound(article, anchor, index)).toBe(true);
        expect(reads).toBe(3);

        reads = 0;
        for (const anchor of anchors) anchorFound(article, anchor);
        expect(reads).toBe(3 * anchors.length);
    });
});
