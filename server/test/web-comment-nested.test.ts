// @vitest-environment jsdom
/**
 * Comments on nested list items and the reveal of a comment card (web/src/components/page/commentAnchor.ts).
 * BlockNote puts a list item's text in .bn-block-content and its child items in .bn-block-group beside it. A parent's key,
 * text and quote belong to its own content, so a child's edit moves nothing to the parent; a card that only has boxes but is
 * hidden (the rail in focus mode) is not shown, and a reveal scrolls its own list, never the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentAnchor } from "../../web/src/api.js";
import { blockKey, cardShown, groupOpenByElement, indexBlocks, locateQuote, revealCommentCard } from "../../web/src/components/page/commentAnchor.js";

const PARENT = "Батько пункту";
const CHILD = "Дитина пункту";

let article: HTMLElement;

/** One block as BlockNote renders it: the outer wrapper, the block, its content, and the group of its child blocks. */
function listItem(id: string, text: string, children: HTMLElement[] = []): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "bn-block-outer";
    outer.dataset.id = id;
    outer.innerHTML = `<div class="bn-block"><div class="bn-block-content" data-content-type="bulletListItem"><p>${text}</p></div></div>`;
    if (children.length > 0) {
        const group = document.createElement("div");
        group.className = "bn-block-group";
        for (const child of children) group.appendChild(child);
        outer.appendChild(group);
    }
    return outer;
}

/** The blocks of the article by their data-id, in document order. */
const blockIds = (found: { block: HTMLElement } | null) => found?.block.dataset.id;

beforeEach(() => {
    article = document.createElement("div");
    document.body.appendChild(article);
    article.appendChild(listItem("8", PARENT, [listItem("9", CHILD)]));
    article.appendChild(listItem("10", "Окремий абзац"));
});

afterEach(() => article.remove());

describe("nested list items", () => {
    it("keys a parent by its own text, not by the text of the items under it", () => {
        const parent = indexBlocks(article).blocks.find((entry) => entry.block.dataset.id === "8");
        expect(parent?.key).toBe(blockKey(PARENT));
        expect(parent?.text).toBe(PARENT);
    });

    it("finds a quote of a child in the child, although the parent's markup holds that text too", () => {
        expect(blockIds(locateQuote(article, { blockId: null, quote: CHILD }))).toBe("9");
    });

    it("keeps a child's quote on the child after the child is edited, and the parent keeps its own key", () => {
        const anchor: CommentAnchor = { blockId: blockKey(CHILD), quote: "Дитина" };
        const child = article.querySelector<HTMLElement>('[data-id="9"] p')!;
        child.textContent = "Дитина пункту змінено";

        expect(blockIds(locateQuote(article, anchor))).toBe("9");
        expect(indexBlocks(article).blocks.find((entry) => entry.block.dataset.id === "8")?.key).toBe(blockKey(PARENT));
        expect(blockIds(locateQuote(article, { blockId: blockKey(PARENT), quote: PARENT }))).toBe("8");
    });

    it("counts the open comments of a parent and of its child apart", () => {
        const comments = [
            { id: "p", resolved: false, anchor: { blockId: blockKey(PARENT), quote: PARENT } },
            { id: "c", resolved: false, anchor: { blockId: blockKey(CHILD), quote: CHILD } },
        ];
        const groups = groupOpenByElement(comments, (anchor) => locateQuote(article, anchor)?.block ?? null);
        expect([...groups.values()].map((group) => group.firstId)).toEqual(["p", "c"]);
        expect([...groups.keys()].map((block) => block.dataset.id)).toEqual(["8", "9"]);
    });
});

describe("revealing a comment card", () => {
    /** A card in a comments list, with the check of the browser and the scrolling stubbed out. */
    function addCard(shown: boolean): { list: HTMLElement; card: HTMLElement } {
        const scroller = document.createElement("div");
        scroller.className = "comments-scroll";
        const item = document.createElement("article");
        item.className = "comment-card";
        item.dataset.commentId = "c1";
        scroller.appendChild(item);
        document.body.appendChild(scroller);
        Object.defineProperty(item, "checkVisibility", { configurable: true, value: () => shown });
        Object.defineProperty(item, "scrollIntoView", { configurable: true, value: vi.fn() });
        Object.defineProperty(scroller, "scrollTo", { configurable: true, value: vi.fn() });
        return { list: scroller, card: item };
    }

    beforeEach(() => {
        // jsdom has no CSS.escape; the ids used here need no escaping.
        const css = globalThis as { CSS?: { escape?: (value: string) => string } };
        css.CSS ??= {};
        css.CSS.escape ??= (value: string) => value;
        vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        document.querySelectorAll(".comments-scroll").forEach((node) => node.remove());
    });

    it("scrolls the comments list to the card and leaves the page where it is", () => {
        const { list, card } = addCard(true);
        expect(revealCommentCard("c1", true)).toBe(true);
        expect(list.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "auto", top: expect.any(Number) }));
        expect(card.scrollIntoView).not.toHaveBeenCalled();
        expect(window.scrollTo).not.toHaveBeenCalled();
    });

    it("finds no card when the copy on screen is hidden: the caller then opens the drawer", () => {
        const { list } = addCard(false);
        expect(revealCommentCard("c1", false)).toBe(false);
        expect(list.scrollTo).not.toHaveBeenCalled();
    });

    it("picks the copy that is shown, when another copy of the same comment is hidden", () => {
        const hidden = addCard(false);
        const shown = addCard(true);
        expect(revealCommentCard("c1", false)).toBe(true);
        expect(shown.list.scrollTo).toHaveBeenCalledTimes(1);
        expect(hidden.list.scrollTo).not.toHaveBeenCalled();
    });

    it("asks the browser whether a card is shown, and reads a hidden visibility when the browser has no check", () => {
        const { card: item } = addCard(false);
        expect(cardShown(item)).toBe(false);

        const plain = document.createElement("div");
        document.body.appendChild(plain);
        plain.style.visibility = "hidden";
        expect(cardShown(plain)).toBe(false);
        plain.remove();
    });
});
