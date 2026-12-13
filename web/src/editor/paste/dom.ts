/*
 * DOM helpers shared by the paste normalizers. They work on a parsed document (DOMParser), never on the live editor.
 * The output is written by serializeNodes, which emits only the tags and attributes the normalizers left in the tree.
 * Pure: no React, no Mantine, no globals beyond DOMParser (used by the callers).
 */

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const COMMENT_NODE = 8;

/** Tags that stay in normalized markup. Anything else is unwrapped, or turned into a paragraph when it is a layout box. */
export const KEPT_TAGS: ReadonlySet<string> = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD",
    "BLOCKQUOTE", "PRE", "HR", "BR", "IMG", "A", "STRONG", "EM", "U", "S", "SUB", "SUP", "CODE",
]);

/** Layout boxes without meaning of their own. */
export const CONTAINER_TAGS: ReadonlySet<string> = new Set([
    "DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "NAV", "ASIDE", "CENTER", "FIGURE", "FIGCAPTION", "ADDRESS",
    "DL", "DT", "DD", "CAPTION",
]);

/** Elements that start a new line of text wherever they are. */
export const BLOCK_TAGS: ReadonlySet<string> = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD",
    "BLOCKQUOTE", "PRE", "HR", ...CONTAINER_TAGS,
]);

/** Inline tags that can start a paragraph when they are loose at the top level of the pasted content. */
export const INLINE_TAGS: ReadonlySet<string> = new Set(["A", "STRONG", "EM", "U", "S", "SUB", "SUP", "CODE", "BR", "IMG"]);

const VOID_TAGS: ReadonlySet<string> = new Set(["br", "img", "hr"]);

export function isElement<T extends Node>(node: T | null | undefined): node is T & Element {
    return !!node && node.nodeType === ELEMENT_NODE;
}

/** Whitespace of the markup (spaces, tabs, line breaks). Non-breaking spaces are content, so they are not in this set. */
export function isMarkupWhitespace(text: string): boolean {
    return /^[ \t\r\n\f]*$/.test(text);
}

/** Replaces the element with its children. */
export function unwrap(element: Element): void {
    const parent = element.parentNode;
    if (!parent) return;
    while (element.firstChild) parent.insertBefore(element.firstChild, element);
    element.remove();
}

/** True when the element holds at least one child that starts a line of its own. */
export function hasBlockChild(element: Element): boolean {
    return Array.from(element.children).some((child) => BLOCK_TAGS.has(child.tagName));
}

/** Text of a node, with a line feed for every line break. */
export function plainText(node: Node): string {
    if (node.nodeType === TEXT_NODE) return node.nodeValue ?? "";
    if (!isElement(node)) return "";
    if (node.tagName === "BR") return "\n";
    return Array.from(node.childNodes).map(plainText).join("");
}

/** Whether the nodes show anything: text other than whitespace, an image, a line break or a rule. */
export function hasVisibleContent(nodes: readonly Node[]): boolean {
    return nodes.some((node) => {
        if (node.nodeType === TEXT_NODE) return /[^ \t\r\n\f ]/.test(node.nodeValue ?? "");
        if (!isElement(node)) return false;
        if (node.tagName === "IMG" || node.tagName === "BR" || node.tagName === "HR") return true;
        return hasVisibleContent(Array.from(node.childNodes));
    });
}

/** Drops line breaks and markup whitespace from both ends of a run of nodes. */
export function trimEdges(nodes: Node[]): Node[] {
    const isSpare = (node: Node) =>
        (isElement(node) && node.tagName === "BR") || (node.nodeType === TEXT_NODE && isMarkupWhitespace(node.nodeValue ?? ""));
    let start = 0;
    let end = nodes.length;
    while (start < end && isSpare(nodes[start])) start++;
    while (end > start && isSpare(nodes[end - 1])) end--;
    return nodes.slice(start, end);
}

/**
 * The inline content of a block (a list item, a table cell): the children of the block with its inner blocks joined by
 * line breaks. Nested lists are kept as lines unless skipLists is set; they are handled by the list builder.
 * The returned nodes are still attached to their parents; the caller moves them.
 */
export function contentNodes(container: Element, skipLists = false): Node[] {
    const doc = container.ownerDocument;
    const out: Node[] = [];
    for (const child of Array.from(container.childNodes)) {
        if (isElement(child) && BLOCK_TAGS.has(child.tagName)) {
            if (skipLists && (child.tagName === "UL" || child.tagName === "OL")) continue;
            const inner = contentNodes(child);
            if (inner.length === 0) continue;
            if (out.length > 0) out.push(doc.createElement("br"));
            out.push(...inner);
        } else {
            out.push(child);
        }
    }
    return trimEdges(out);
}

function escapeText(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
    return escapeText(value).replace(/"/g, "&quot;");
}

/**
 * Markup of the children of `parent`. Only element and text nodes are written; comments and unknown nodes are skipped.
 * The result is what the editor parses, so it is kept to plain tags with quoted attributes.
 */
export function serializeNodes(parent: Node): string {
    let out = "";
    for (const node of Array.from(parent.childNodes)) {
        if (node.nodeType === TEXT_NODE) {
            out += escapeText(node.nodeValue ?? "");
            continue;
        }
        if (!isElement(node)) continue;
        const tag = node.tagName.toLowerCase();
        let attributes = "";
        for (const attribute of Array.from(node.attributes)) {
            attributes += ` ${attribute.name}="${escapeAttribute(attribute.value)}"`;
        }
        out += VOID_TAGS.has(tag) ? `<${tag}${attributes}>` : `<${tag}${attributes}>${serializeNodes(node)}</${tag}>`;
    }
    return out;
}
