/**
 * Inline comment anchors in the reading view: the quoted text of a selection, where it sits in the article, and how it is
 * shown again. The pure rules (cleaning a quote, finding it in a block's text, the block key, grouping the markers) need no
 * browser and are tested in server/test/web-comment-anchor.test.ts. The DOM helpers take the article element as an argument.
 */
import type { CommentAnchor } from "../../api";

/** Longest quote a comment keeps. Matches the server limit (ANCHOR_QUOTE_MAX in server/src/services.ts). */
export const QUOTE_MAX = 300;

/** Blocks a reader cannot comment on: code, diagrams, charts, formulas and images. */
const NO_COMMENT_BLOCKS = new Set(["codeBlock", "mermaid", "chart", "math", "image"]);

/** The outer wrapper BlockNote gives every block. */
const BLOCK_SELECTOR = ".bn-block-outer[data-id]";

/** The element with a block's own content: BlockNote's content wrapper, or any element that names its content type. */
const CONTENT_SELECTOR = ".bn-block-content, [data-content-type]";

/** The class that flashes a block when the browser has no CSS Custom Highlight API. */
const BLOCK_FLASH = "comment-anchor-flash";

/** The class that flashes a comment card when a marker in the article points at it. */
const CARD_FLASH = "is-flash";

/** The name of the CSS Custom Highlight that marks a quote in the article (see comment-anchors.css). */
const HIGHLIGHT_NAME = "comment-anchor";

/** Cleans selected text the way the server does: line breaks and tabs become spaces, other control characters go. */
export function cleanQuote(text: string): string {
    return text
        .replace(/[\r\n\t\v\f\p{Zl}\p{Zp}]+/gu, " ")
        .replace(/\p{Cc}/gu, "")
        .replace(/ {2,}/g, " ")
        .trim();
}

/** The selected text as a quote to send: cleaned, then cut to QUOTE_MAX characters (not UTF-16 units). */
export function clampQuote(selectionText: string): string {
    const cleaned = cleanQuote(selectionText);
    const chars = Array.from(cleaned);
    return chars.length > QUOTE_MAX ? cleanQuote(chars.slice(0, QUOTE_MAX).join("")) : cleaned;
}

/** A span of text, as UTF-16 offsets into the string it was found in. */
export interface TextSpan {
    start: number;
    end: number;
}

/** A block's text with every run of whitespace turned into one space, and for each character the span it came from. */
interface CollapsedText {
    text: string;
    starts: number[];
    ends: number[];
}

function collapseWhitespace(blockText: string): CollapsedText {
    let text = "";
    const starts: number[] = [];
    const ends: number[] = [];
    let i = 0;
    while (i < blockText.length) {
        let next = i + 1;
        if (/\s/.test(blockText[i])) {
            while (next < blockText.length && /\s/.test(blockText[next])) next++;
            text += " ";
        } else {
            text += blockText[i];
        }
        starts.push(i);
        ends.push(next);
        i = next;
    }
    return { text, starts, ends };
}

/** The quote as it is searched for: cleaned the way the server stores it, whitespace runs as one space. Empty: nothing to find. */
function needleOf(quote: string): string {
    return cleanQuote(quote).replace(/\s+/gu, " ");
}

function spanOf(collapsed: CollapsedText, needle: string): TextSpan | null {
    if (!needle) return null;
    const at = collapsed.text.indexOf(needle);
    if (at < 0) return null;
    return { start: collapsed.starts[at], end: collapsed.ends[at + needle.length - 1] };
}

/**
 * Where a quote sits in a block's text: the first match. Every run of whitespace counts as one space on both sides, so a
 * quote that the server cleaned still matches the text the browser returns (which may hold no-break spaces). The offsets
 * point into `blockText` itself, not into the collapsed copy.
 */
export function findQuoteRange(blockText: string, quote: string): TextSpan | null {
    const needle = needleOf(quote);
    return needle ? spanOf(collapseWhitespace(blockText), needle) : null;
}

/**
 * A key for a block, from its text. BlockNote gives blocks new ids on every render, so an anchor cannot keep them; the
 * text of a block stays the same across reloads. FNV-1a over the whitespace-normalized text, as "b" and eight hex digits:
 * within the server's block id rule. Two blocks with the same text share a key; the quote search tells them apart.
 */
export function blockKey(text: string): string {
    const normalized = text.replace(/\s+/gu, " ").trim();
    let hash = 0x811c9dc5;
    for (let i = 0; i < normalized.length; i++) {
        hash ^= normalized.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `b${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** Groups open comments (unresolved, with a block anchor) by the element their quote is found in. */
export interface CommentGroup {
    count: number;
    /** The oldest open comment of the group: a marker opens it. */
    firstId: string;
}

/**
 * Counts the open anchored comments per element, in the order the elements first appear (the list is oldest first).
 * `locate` returns the element a comment's quote is in, or null when it is not in the article.
 */
export function groupOpenByElement<E>(
    comments: readonly { id: string; resolved: boolean; anchor?: CommentAnchor | null }[],
    locate: (anchor: CommentAnchor) => E | null,
): Map<E, CommentGroup> {
    const groups = new Map<E, CommentGroup>();
    for (const comment of comments) {
        if (comment.resolved || !comment.anchor) continue;
        const element = locate(comment.anchor);
        if (element === null) continue;
        const group = groups.get(element);
        if (group) group.count++;
        else groups.set(element, { count: 1, firstId: comment.id });
    }
    return groups;
}

/** The block that holds a DOM node, when that block is inside the article. */
export function blockOf(node: Node, article: HTMLElement): HTMLElement | null {
    const element = node instanceof Element ? node : node.parentElement;
    const block = element?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
    return block && article.contains(block) ? block : null;
}

/**
 * The element that holds a block's own text: BlockNote's .bn-block-content. The child blocks of a list item sit in a group
 * beside it, so their text is not part of the item's. The first match comes before the children in the document; when it
 * belongs to a child, the block has no content element of its own and the block itself stands in.
 */
export function contentOf(block: HTMLElement): HTMLElement {
    const first = block.querySelector<HTMLElement>(CONTENT_SELECTOR);
    return first && first.closest(BLOCK_SELECTOR) === block ? first : block;
}

/** Whether a block takes a comment: text blocks do; code, diagrams, charts, formulas and images do not. */
export function commentable(block: HTMLElement): boolean {
    return !NO_COMMENT_BLOCKS.has(contentOf(block).dataset.contentType ?? "");
}

/** A quote picked for a comment: the anchor the server keeps, and whether the selection was cut to QUOTE_MAX characters. */
export interface PickedQuote {
    anchor: CommentAnchor;
    truncated: boolean;
}

/** A selection read as a picked quote, and the box it occupies on screen. */
export interface SelectedQuote extends PickedQuote {
    rect: DOMRect;
}

/**
 * The current selection as a quote, when it is non-empty and sits inside one commentable block of the article. The quote is
 * the text of the range, not selection.toString(): the browser's string has a line break for each <br>, the block's text
 * has none, and the quote must be found in the block's text.
 */
export function readSelection(article: HTMLElement): SelectedQuote | null {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const block = blockOf(range.startContainer, article);
    if (!block || block !== blockOf(range.endContainer, article) || !commentable(block)) return null;
    const text = range.cloneContents().textContent ?? "";
    const quote = clampQuote(text);
    if (!quote) return null;
    return {
        anchor: { blockId: blockKey(contentOf(block).textContent ?? ""), quote },
        truncated: Array.from(cleanQuote(text)).length > QUOTE_MAX,
        rect: range.getBoundingClientRect(),
    };
}

/** A quote found in the rendered article: its block and the Range that covers the quoted text. */
export interface LocatedQuote {
    block: HTMLElement;
    range: Range;
}

/** A Range over a span of a block's text, walking the text nodes in order. Null when the span is out of the block. */
function rangeOfSpan(block: HTMLElement, span: TextSpan): Range | null {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = 0;
    let started = false;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const length = node.data.length;
        if (!started && span.start < offset + length) {
            range.setStart(node, span.start - offset);
            started = true;
        }
        if (started && span.end <= offset + length) {
            range.setEnd(node, span.end - offset);
            return range;
        }
        offset += length;
    }
    return null;
}

/**
 * One block of the article, its own content, and the text and key of that content, read once. The collapsed copy is made
 * the first time a quote is searched in it.
 */
interface IndexedBlock {
    block: HTMLElement;
    content: HTMLElement;
    text: string;
    key: string;
    collapsed?: CollapsedText;
}

/**
 * The blocks of the article with their text and key, read once. A page with many comments looks up one quote per comment
 * on every layout change, so the callers build this once per pass and give it to locateQuote, instead of every lookup
 * reading and hashing the text of every block again. It describes the article as it was when it was made: build a new one
 * after the article changes.
 */
export interface BlockIndex {
    blocks: IndexedBlock[];
}

export function indexBlocks(article: HTMLElement): BlockIndex {
    const blocks = [...article.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)].map((block) => {
        const content = contentOf(block);
        const text = content.textContent ?? "";
        return { block, content, text, key: blockKey(text) };
    });
    return { blocks };
}

/**
 * Finds an anchor's quote in the rendered article. The block with the anchor's key is tried first, since the quote was
 * made there; then every other block, since the text may have moved. The quote is searched in the block's own content, so
 * the text of a nested list item does not count for its parent. Null when the quote is nowhere in the article: the
 * comment card then says the fragment changed. Pass the `index` of the article when looking up several quotes in a row.
 */
export function locateQuote(article: HTMLElement, anchor: CommentAnchor, index: BlockIndex = indexBlocks(article)): LocatedQuote | null {
    const needle = needleOf(anchor.quote);
    if (!needle) return null;
    const keyed = anchor.blockId ? index.blocks.filter((entry) => entry.key === anchor.blockId) : [];
    for (const entry of [...keyed, ...index.blocks]) {
        entry.collapsed ??= collapseWhitespace(entry.text);
        const span = spanOf(entry.collapsed, needle);
        const range = span ? rangeOfSpan(entry.content, span) : null;
        if (range) return { block: entry.block, range };
    }
    return null;
}

/** Whether the quote of an anchor can still be found in the article. */
export function anchorFound(article: HTMLElement, anchor: CommentAnchor, index?: BlockIndex): boolean {
    return locateQuote(article, anchor, index) !== null;
}

/** The CSS Custom Highlight registry and constructor, when the browser has them. */
function highlightApi(): { registry: Map<string, unknown>; Ctor: new (...ranges: Range[]) => unknown } | null {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const Ctor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    return registry && Ctor ? { registry, Ctor } : null;
}

/** Restarts a one-shot CSS animation on an element. */
function flash(element: HTMLElement, className: string, ms: number): void {
    element.classList.remove(className);
    void element.offsetWidth;
    element.classList.add(className);
    window.setTimeout(() => element.classList.remove(className), ms);
}

let highlightTimer = 0;

/**
 * Scrolls the quote into view and marks it. Where the browser supports CSS Custom Highlights the quoted text itself is
 * highlighted for a few seconds; elsewhere the whole block flashes once.
 */
export function showQuote(located: LocatedQuote, reduceMotion: boolean): void {
    located.block.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
    const api = highlightApi();
    if (!api) {
        flash(located.block, BLOCK_FLASH, 1500);
        return;
    }
    api.registry.set(HIGHLIGHT_NAME, new api.Ctor(located.range));
    window.clearTimeout(highlightTimer);
    highlightTimer = window.setTimeout(() => api.registry.delete(HIGHLIGHT_NAME), 3000);
}

/**
 * Whether the browser shows a card. Boxes alone are not enough: the rail in focus mode is `visibility: hidden` and only
 * closed to zero width, and its cards still have client rects. checkVisibility sees the visibility; without it (jsdom, old
 * browsers) the computed style and the boxes are read.
 */
export function cardShown(card: HTMLElement): boolean {
    if (typeof card.checkVisibility === "function") return card.checkVisibility({ checkVisibilityCSS: true });
    return getComputedStyle(card).visibility === "visible" && card.getClientRects().length > 0;
}

/**
 * Scrolls the comment card into the middle of its own list. Only the list moves: the page keeps its place, so a click on a
 * marker does not carry the article away from the text it marks.
 */
function centerInList(card: HTMLElement, reduceMotion: boolean): void {
    const list = card.closest<HTMLElement>(".comments-scroll");
    if (!list || typeof list.scrollTo !== "function") return;
    const box = list.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    const top = list.scrollTop + (at.top - box.top) - (box.height - at.height) / 2;
    list.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
}

/**
 * Shows a comment card in the panel that is on screen and flashes it. False when no copy of the card is shown: the rail
 * of focus mode hides its cards, and the caller then opens the drawer instead.
 */
export function revealCommentCard(commentId: string, reduceMotion: boolean): boolean {
    const cards = document.querySelectorAll<HTMLElement>(`[data-comment-id="${CSS.escape(commentId)}"]`);
    // The rail and the drawer each render the list; only a shown copy counts.
    const card = [...cards].find(cardShown);
    if (!card) return false;
    centerInList(card, reduceMotion);
    flash(card, CARD_FLASH, 1500);
    return true;
}
