// @vitest-environment jsdom
/**
 * Commenting on a selection in the article: the floating button (web/src/components/page/SelectionCommentButton.tsx), the
 * quote read from a selection (commentAnchor.ts), the quote chip of the composer, and the quote that leaves with the reading
 * view (useCommentQuote.ts). Frames are run by hand, so a test decides when the button reads the selection again.
 */
import { MantineProvider } from "@mantine/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickedQuote } from "../../web/src/components/page/commentAnchor.js";
import { blockKey, locateQuote, QUOTE_MAX, readSelection } from "../../web/src/components/page/commentAnchor.js";
import { SelectionCommentButton } from "../../web/src/components/page/SelectionCommentButton.js";
import { CommentComposer } from "../../web/src/components/page/comments/CommentComposer.js";
import { EMPTY_COMMENT_DRAFT } from "../../web/src/components/page/comments/commentDraft.js";
import { useCommentQuote } from "../../web/src/components/page/comments/useCommentQuote.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no matchMedia, ResizeObserver, Range geometry or a frame clock; the components look for them.
if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }) as MediaQueryList;
}
if (!("ResizeObserver" in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}
if (!("fonts" in document)) {
    Object.defineProperty(document, "fonts", { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
}
if (typeof Range.prototype.getBoundingClientRect !== "function") {
    Range.prototype.getBoundingClientRect = () => ({ top: 100, left: 40, width: 80, height: 20, bottom: 120, right: 120, x: 40, y: 100, toJSON: () => ({}) }) as DOMRect;
}

/** Frames wait in a queue until the test runs them. */
let frames: FrameRequestCallback[] = [];
const runFrames = () => {
    const due = frames;
    frames = [];
    for (const callback of due) callback(0);
};

let article: HTMLElement;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

/** A text block as BlockNote renders it. */
function block(id: string, inner: string): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "bn-block-outer";
    outer.dataset.id = id;
    outer.innerHTML = `<div class="bn-block"><div class="bn-block-content" data-content-type="paragraph">${inner}</div></div>`;
    return outer;
}

/** Selects characters of one text node, and tells the page the selection changed, as the browser does. */
function select(node: Node, start: number, end: number) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
}

const FIRST = "Перший абзац тексту, який читають";
const SECOND = "Другий абзац тексту для коментаря";

beforeEach(() => {
    frames = [];
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        frames.push(callback);
        return frames.length;
    };
    window.cancelAnimationFrame = () => {};
    article = document.createElement("div");
    document.body.appendChild(article);
    article.appendChild(block("a", `<p>${FIRST}</p>`));
    article.appendChild(block("b", `<p>${SECOND}</p>`));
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
    vi.restoreAllMocks();
});

const firstText = () => article.querySelector('[data-id="a"] p')!.firstChild!;
const secondText = () => article.querySelector('[data-id="b"] p')!.firstChild!;
const buttonNow = () => document.querySelector<HTMLButtonElement>(".selection-comment-button");

function mountButton(onComment: (quote: PickedQuote) => void) {
    return act(async () => {
        root!.render(createElement(SelectionCommentButton, { article, enabled: true, onComment }));
    });
}

describe("the selection button", () => {
    it("shows over a selection, and comments with the quote of that selection", async () => {
        const onComment = vi.fn();
        await mountButton(onComment);
        select(firstText(), 0, 12);
        await act(async () => runFrames());

        const button = buttonNow();
        expect(button?.textContent).toContain("Коментувати");
        await act(async () => button!.click());
        expect(onComment).toHaveBeenCalledWith({
            anchor: { blockId: blockKey(FIRST), quote: FIRST.slice(0, 12) },
            truncated: false,
        });
        expect(buttonNow()).toBeNull();
    });

    it("follows a new selection after a press that was released outside the button", async () => {
        const onComment = vi.fn();
        await mountButton(onComment);
        select(firstText(), 0, 12);
        await act(async () => runFrames());

        // The press starts on the button and ends on the text: no click follows, so the next selection must still count.
        await act(async () => buttonNow()!.dispatchEvent(new Event("pointerdown", { bubbles: true })));
        await act(async () => {
            document.body.dispatchEvent(new Event("pointerup", { bubbles: true }));
            runFrames();
        });
        select(secondText(), 0, 12);
        await act(async () => runFrames());

        await act(async () => buttonNow()!.click());
        expect(onComment.mock.calls.at(-1)?.[0].anchor.quote).toBe(SECOND.slice(0, 12));
    });

    it("reads the selection once per frame, however many scroll and selection events arrive", async () => {
        await mountButton(vi.fn());
        select(firstText(), 0, 12);
        await act(async () => runFrames());

        const spy = vi.spyOn(document, "getSelection");
        for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("scroll"));
        document.dispatchEvent(new Event("selectionchange"));
        expect(frames).toHaveLength(1);
        await act(async () => runFrames());
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it("keeps its listeners when the page hands it a new callback on each render", async () => {
        await mountButton(vi.fn());
        const add = vi.spyOn(document, "addEventListener");
        await mountButton(vi.fn());
        await mountButton(vi.fn());
        const names = add.mock.calls.map((call) => call[0]);
        expect(names).not.toContain("selectionchange");
        expect(names).not.toContain("pointerdown");
        expect(names).not.toContain("keydown");
    });
});

describe("the quote of a selection", () => {
    it("is the text of the range, so a line break in the markup is not in the quote", async () => {
        article.appendChild(block("c", "<p>Рядок<br>Другий текст</p>"));
        const paragraph = article.querySelector('[data-id="c"] p')!;
        const selection = document.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        selection.removeAllRanges();
        selection.addRange(range);
        // The browser's own string has a line break for the <br>; the quote must not take it.
        vi.spyOn(selection, "toString").mockReturnValue("Рядок\nДругий текст");

        const found = readSelection(article);
        expect(found?.anchor.quote).toBe("РядокДругий текст");
        expect(locateQuote(article, found!.anchor)?.block.dataset.id).toBe("c");
    });

    it("is cut to QUOTE_MAX characters and says so", () => {
        const long = "а".repeat(QUOTE_MAX + 50);
        article.appendChild(block("c", `<p>${long}</p>`));
        const text = article.querySelector('[data-id="c"] p')!.firstChild!;
        select(text, 0, long.length);

        const found = readSelection(article);
        expect(found?.anchor.quote).toHaveLength(QUOTE_MAX);
        expect(found?.truncated).toBe(true);
    });

    it("is not marked as cut when it is exactly QUOTE_MAX characters", () => {
        const exact = "б".repeat(QUOTE_MAX);
        article.appendChild(block("c", `<p>${exact}</p>`));
        select(article.querySelector('[data-id="c"] p')!.firstChild!, 0, exact.length);

        const found = readSelection(article);
        expect(found?.anchor.quote).toHaveLength(QUOTE_MAX);
        expect(found?.truncated).toBe(false);
    });
});

describe("the quote chip of the composer", () => {
    async function chip(quote: PickedQuote) {
        const holder = document.createElement("div");
        document.body.appendChild(holder);
        const shell = createRoot(holder);
        await act(async () => {
            shell.render(
                createElement(
                    MantineProvider,
                    null,
                    createElement(CommentComposer, {
                        draft: EMPTY_COMMENT_DRAFT,
                        onDraftChange: () => {},
                        onSubmit: async () => {},
                        anchor: quote,
                        onRemoveAnchor: () => {},
                    }),
                ),
            );
        });
        return {
            holder,
            unmount: async () => {
                await act(async () => shell.unmount());
                holder.remove();
            },
        };
    }

    it("ends with an ellipsis and says why, when the quote was cut", async () => {
        const shown = await chip({ anchor: { blockId: null, quote: "Текст цитати" }, truncated: true });
        const text = shown.holder.querySelector<HTMLElement>(".comment-composer-quote");
        expect(text?.querySelector("p")?.textContent).toBe("«Текст цитати…»");
        expect(text?.title).toBe("Цитату скорочено до 300 символів");
        await shown.unmount();
    });

    it("shows a quote that was not cut as it is", async () => {
        const shown = await chip({ anchor: { blockId: null, quote: "Текст цитати" }, truncated: false });
        const text = shown.holder.querySelector<HTMLElement>(".comment-composer-quote");
        expect(text?.querySelector("p")?.textContent).toBe("«Текст цитати»");
        expect(text?.title).toBe("");
        await shown.unmount();
    });
});

describe("the quote when the reading view is left", () => {
    it("is cleared when the page leaves the reading view, and does not come back on the next read", async () => {
        let set: ((quote: PickedQuote | null) => void) | null = null;
        let quoteNow: PickedQuote | null = null;
        function Probe({ reading }: { reading: boolean }) {
            const [quote, setQuote] = useCommentQuote(reading);
            set = setQuote;
            quoteNow = quote;
            return null;
        }
        const holder = document.createElement("div");
        document.body.appendChild(holder);
        const shell = createRoot(holder);
        const render = (reading: boolean) => act(async () => shell.render(createElement(Probe, { reading })));

        await render(true);
        await act(async () => set!({ anchor: { blockId: null, quote: "цитата" }, truncated: false }));
        expect(quoteNow).toEqual({ anchor: { blockId: null, quote: "цитата" }, truncated: false });

        await render(false); // "Редагувати"
        expect(quoteNow).toBeNull();

        await render(true); // "Скасувати"
        expect(quoteNow).toBeNull();

        await act(async () => shell.unmount());
        holder.remove();
    });
});
