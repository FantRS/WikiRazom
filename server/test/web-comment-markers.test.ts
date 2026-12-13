// @vitest-environment jsdom
/**
 * The count bubbles in the margin (web/src/components/page/CommentMarkers.tsx): the Ukrainian plural in their labels, and
 * the class the article takes while it has open anchored comments (the lane for the bubbles below 1200px).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommentAnchor } from "../../web/src/api.js";
import { CommentMarkers } from "../../web/src/components/page/CommentMarkers.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!("ResizeObserver" in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}

const FIRST = "Перший абзац тексту";
const SECOND = "Другий абзац тексту";

let article: HTMLElement;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function block(id: string, text: string): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "bn-block-outer";
    outer.dataset.id = id;
    outer.innerHTML = `<div class="bn-block"><div class="bn-block-content" data-content-type="paragraph"><p>${text}</p></div></div>`;
    return outer;
}

interface MarkedComment {
    id: string;
    resolved: boolean;
    anchor?: CommentAnchor | null;
}

/** Open comments on the first paragraph: `count` of them, with a quote that is in the article. */
function openOnFirst(count: number): MarkedComment[] {
    return Array.from({ length: count }, (_, i) => ({ id: `c${i}`, resolved: false, anchor: { blockId: null, quote: FIRST } }));
}

async function mark(comments: MarkedComment[]) {
    await act(async () => {
        root!.render(createElement(CommentMarkers, { article, comments, onReveal: () => {} }));
    });
}

const bubble = () => container!.querySelector<HTMLButtonElement>(".comment-marker");

beforeEach(() => {
    article = document.createElement("div");
    article.className = "page-body";
    article.appendChild(block("a", FIRST));
    article.appendChild(block("b", SECOND));
    document.body.appendChild(article);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    article.remove();
    root = null;
    container = null;
});

describe("the labels of the count bubbles", () => {
    const cases: Array<[number, string]> = [
        [1, "1 коментар"],
        [2, "2 коментарі"],
        [4, "4 коментарі"],
        [5, "5 коментарів"],
        [11, "11 коментарів"],
        [21, "21 коментар"],
        [22, "22 коментарі"],
    ];

    for (const [count, label] of cases) {
        it(`names ${count} open comments "${label}" in both the label and the title`, async () => {
            await mark(openOnFirst(count));
            expect(bubble()?.getAttribute("aria-label")).toBe(label);
            expect(bubble()?.title).toBe(label);
            expect(bubble()?.textContent).toBe(String(count));
        });
    }
});

describe("the article while it has open anchored comments", () => {
    it("takes the class that reserves the lane for the bubbles", async () => {
        await mark(openOnFirst(1));
        expect(article.classList.contains("has-comment-anchors")).toBe(true);
    });

    it("drops the class when the comments are resolved or have no quote", async () => {
        await mark([{ id: "c1", resolved: true, anchor: { blockId: null, quote: FIRST } }]);
        expect(article.classList.contains("has-comment-anchors")).toBe(false);

        await mark([{ id: "c2", resolved: false, anchor: null }]);
        expect(article.classList.contains("has-comment-anchors")).toBe(false);
    });

    it("drops the class when the bubbles unmount", async () => {
        await mark(openOnFirst(1));
        await act(async () => root!.unmount());
        expect(article.classList.contains("has-comment-anchors")).toBe(false);
        root = createRoot(container!);
    });
});
