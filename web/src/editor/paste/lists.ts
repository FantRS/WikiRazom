/*
 * Lists of pasted content. The level of an item comes from aria-level (Google Docs), from margin-left (Google Docs, one
 * level per 36pt), from the nesting of the markup, or from the level that the Word normalizer wrote. Every run of list
 * items at the top level becomes one tidy list tree: a nested list sits inside the item above it, and a change between
 * numbered and bulleted items starts a new list.
 */
import { TEXT_NODE, contentNodes, hasVisibleContent, isElement, isMarkupWhitespace } from "./dom.js";

/** Indent of one list level in CSS pixels: 36pt, the Google Docs step. */
const LEVEL_PX = 48;

const UNIT_PX: Record<string, number> = { px: 1, pt: 4 / 3, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16 };

interface ListItem {
    level: number;
    ordered: boolean;
    nodes: Node[];
}

interface Frame {
    list: Element;
    ordered: boolean;
    last: Element | null;
}

/** Turns every run of list items of the body into a list tree. The body is changed in place. */
export function buildLists(body: HTMLElement): void {
    let run: Element[] = [];
    const flush = () => {
        if (run.length > 0) replaceRun(body, run);
        run = [];
    };
    for (const child of Array.from(body.childNodes)) {
        if (isElement(child) && (child.tagName === "UL" || child.tagName === "OL" || child.tagName === "LI")) {
            run.push(child);
        } else if (child.nodeType === TEXT_NODE && isMarkupWhitespace(child.nodeValue ?? "")) {
            continue;
        } else {
            flush();
        }
    }
    flush();
}

function replaceRun(body: HTMLElement, nodes: Element[]): void {
    const items: ListItem[] = [];
    for (const node of nodes) collect(node, 1, false, items);
    const roots = buildTree(body.ownerDocument, items);
    const anchor = nodes[0];
    for (const root of roots) body.insertBefore(root, anchor);
    for (const node of nodes) node.remove();
}

function collect(element: Element, depth: number, parentOrdered: boolean, items: ListItem[]): void {
    if (element.tagName === "UL" || element.tagName === "OL") {
        const ordered = element.tagName === "OL";
        for (const child of Array.from(element.children)) {
            if (child.tagName === "UL" || child.tagName === "OL") collect(child, depth, ordered, items);
            else collectItem(child, depth, ordered, items);
        }
        return;
    }
    collectItem(element, depth, parentOrdered, items);
}

function collectItem(element: Element, fallbackDepth: number, parentOrdered: boolean, items: ListItem[]): void {
    const ordered = orderedOf(element, parentOrdered);
    const level = levelOf(element) ?? fallbackDepth;
    const nodes = contentNodes(element, true);
    if (hasVisibleContent(nodes)) items.push({ level, ordered, nodes });
    for (const child of Array.from(element.children)) {
        if (child.tagName === "UL" || child.tagName === "OL") collect(child, level + 1, ordered, items);
    }
}

function orderedOf(element: Element, parentOrdered: boolean): boolean {
    const typed = element.getAttribute("data-list-type");
    if (typed === "ol") return true;
    if (typed === "ul") return false;
    const style = element.getAttribute("style") ?? "";
    const listStyle = /list-style-type\s*:\s*([a-z-]+)/i.exec(style)?.[1]?.toLowerCase();
    if (listStyle) {
        if (/decimal|alpha|roman/.test(listStyle)) return true;
        if (/disc|circle|square|none/.test(listStyle)) return false;
    }
    return parentOrdered;
}

/** Level from aria-level, else from margin-left; null when the element says nothing about its level. */
function levelOf(element: Element): number | null {
    const aria = Number.parseInt(element.getAttribute("aria-level") ?? "", 10);
    if (Number.isFinite(aria) && aria >= 1) return aria;
    const px = marginLeftPx(element.getAttribute("style") ?? "");
    if (px === null) return null;
    return Math.max(1, Math.round(px / LEVEL_PX));
}

function marginLeftPx(style: string): number | null {
    const match = /(?:^|;)\s*margin-left\s*:\s*(-?\d+(?:\.\d+)?)\s*(px|pt|in|cm|mm|em)?/i.exec(style);
    if (!match) return null;
    const unit = (match[2] ?? "px").toLowerCase();
    return Number.parseFloat(match[1]) * (UNIT_PX[unit] ?? 1);
}

/** Builds nested lists from the items in order; returns the top-level lists. */
function buildTree(doc: Document, items: readonly ListItem[]): Element[] {
    const roots: Element[] = [];
    const stack: Frame[] = [];
    for (const item of items) {
        // An item never skips a level: the deepest list it can sit in is the one of the item above.
        const level = Math.min(Math.max(1, item.level), stack.length + 1);
        while (stack.length > level) stack.pop();
        if (stack.length === level && stack[level - 1].ordered !== item.ordered) stack.pop();
        while (stack.length < level) {
            const parent = stack.length > 0 ? stack[stack.length - 1].last : null;
            const list = doc.createElement(item.ordered ? "ol" : "ul");
            if (parent) parent.appendChild(list);
            else roots.push(list);
            stack.push({ list, ordered: item.ordered, last: null });
        }
        const frame = stack[stack.length - 1];
        const li = doc.createElement("li");
        li.append(...item.nodes);
        frame.list.appendChild(li);
        frame.last = li;
    }
    return roots;
}
