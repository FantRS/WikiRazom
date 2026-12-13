/*
 * Normalizer of pasted HTML: Google Docs, Google Sheets, Microsoft Word and Excel, LibreOffice. The result is plain markup
 * that the editor parses without loss: headings, paragraphs, lists, tables, links and images. Styles, classes, ids, comments,
 * meta data, conditional comments and Office markup are removed; the text is kept as it is.
 *
 * The steps run in this order, and each one relies on the previous: junk out, Word lists and headings recognised, styles
 * turned into marks (strong, em, u, s, sup, sub), unknown wrappers unwrapped, lists and tables rebuilt, links and images
 * checked, attributes stripped, empty inline tags and blank edges removed. Pure apart from DOMParser.
 */
import {
    CONTAINER_TAGS,
    COMMENT_NODE,
    INLINE_TAGS,
    KEPT_TAGS,
    TEXT_NODE,
    hasBlockChild,
    hasVisibleContent,
    isElement,
    isMarkupWhitespace,
    plainText,
    unwrap,
} from "./dom.js";
import { buildLists } from "./lists.js";
import { expandTable } from "./tables.js";
import { classifyImageSource, parseUrl, type PastedImageKind } from "./images.js";

export interface PastedImage {
    element: HTMLImageElement;
    /** The source as it is in the element: the key that the editor keeps for the image block. */
    src: string;
    kind: PastedImageKind;
}

export interface NormalizedClipboard {
    /** Body of the normalized document. Its children are the markup to paste (see serializeNodes). */
    body: HTMLElement;
    /** Images that survived, in document order. Images with no usable address are removed from the body. */
    images: PastedImage[];
    /** Tables of the body, already rectangular, with a header row. */
    tables: HTMLTableElement[];
    /** True when there is neither text nor a picture to paste. */
    empty: boolean;
}

/** Elements dropped together with their content: they carry no text the reader sees. */
const DROPPED_TAGS: ReadonlySet<string> = new Set([
    "STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE", "TITLE", "META", "LINK", "XML", "OBJECT", "EMBED", "IFRAME", "SVG", "MATH",
    "VIDEO", "AUDIO", "CANVAS", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "FORM",
]);

/** Tags whose own formatting is re-created from their style (or their tag) as marks. */
const MARK_OWNERS: ReadonlySet<string> = new Set(["STRONG", "EM", "U", "S", "SUB", "SUP"]);

/** Inline wrappers that are removed when they hold nothing visible. */
const INLINE_WRAPPERS: ReadonlySet<string> = new Set(["STRONG", "EM", "U", "S", "SUB", "SUP", "CODE", "A"]);

/** Containers that hold only list items or rows: markup whitespace between their children is not content. */
const STRUCTURE_TAGS: ReadonlySet<string> = new Set(["UL", "OL", "TABLE", "TBODY", "THEAD", "TFOOT", "TR"]);

/** Word writes the list marker of a paragraph as text: "1.", "а)", or a bullet symbol. */
const ORDERED_MARKER = /^\s*\(?(\d+|[A-Za-zА-Яа-яІіЇїЄєҐґ]{1,4})[.)]/;

/** Normalizes clipboard HTML. The document is parsed here and never touches the page. */
export function normalizeClipboardHtml(html: string): NormalizedClipboard {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const body = doc.body;

    removeJunk(body);
    normalizeWhitespace(body);
    convertWordLists(body);
    convertWordHeadings(body);
    applyInlineMarks(body);
    unwrapUnknown(body);
    buildLists(body);
    for (const table of Array.from(body.getElementsByTagName("table"))) {
        if (body.contains(table)) expandTable(table);
    }
    for (const heading of Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
        // Headings are bold already; a strong tag inside one only repeats it.
        for (const strong of Array.from(heading.getElementsByTagName("strong"))) unwrap(strong);
    }
    cleanLinks(body);
    const images = collectImages(body);
    stripAttributes(body);
    removeEmptyInline(body);
    removeStrayWhitespace(body);
    wrapLooseInline(body);
    trimBlankEdges(body);

    return {
        body,
        images,
        tables: Array.from(body.getElementsByTagName("table")),
        empty: !hasVisibleContent(Array.from(body.childNodes)),
    };
}

/**
 * The address of a link without the Google redirect: https://www.google.com/url?q=TARGET becomes TARGET. Any other address
 * is returned as it is.
 */
export function unwrapGoogleRedirect(href: string): string {
    const url = parseUrl(href.trim());
    if (!url) return href;
    const host = url.hostname.toLowerCase();
    const isGoogle = host === "google.com" || host.endsWith(".google.com");
    if (!isGoogle || url.pathname !== "/url") return href;
    return url.searchParams.get("q") ?? url.searchParams.get("url") ?? href;
}

/** The link if it is one the editor may keep (http, https, mailto); null for anything else, e.g. javascript: or a fragment. */
export function safeHref(value: string): string | null {
    const href = value.trim();
    return /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
}

function removeJunk(root: Element): void {
    for (const child of Array.from(root.childNodes)) {
        if (child.nodeType === COMMENT_NODE) {
            child.remove();
        } else if (isElement(child)) {
            // Office markup (v:* VML shapes, o:* namespaces) and every tag in DROPPED_TAGS go with their content.
            if (DROPPED_TAGS.has(child.tagName) || child.tagName.startsWith("V:")) child.remove();
            else removeJunk(child);
        }
    }
}

function normalizeWhitespace(root: Element): void {
    for (const node of Array.from(root.childNodes)) {
        if (node.nodeType === TEXT_NODE) {
            node.nodeValue = (node.nodeValue ?? "").replace(/[\t\r\n\f]+/g, " ");
        } else if (isElement(node) && node.tagName !== "PRE") {
            normalizeWhitespace(node);
        }
    }
}

/** Word paragraphs of a list (mso-list: lN levelM) become list items; the marker text decides numbered or bulleted. */
function convertWordLists(body: HTMLElement): void {
    const doc = body.ownerDocument;
    for (const paragraph of Array.from(body.getElementsByTagName("p"))) {
        const level = /mso-list\s*:\s*l\d+\s+level(\d+)/i.exec(paragraph.getAttribute("style") ?? "");
        if (!level) continue;
        const marker = Array.from(paragraph.getElementsByTagName("span")).find((span) =>
            /mso-list\s*:\s*ignore/i.test(span.getAttribute("style") ?? ""),
        );
        const markerText = marker ? plainText(marker) : "";
        marker?.remove();
        const item = doc.createElement("li");
        item.setAttribute("aria-level", level[1]);
        item.setAttribute("data-list-type", ORDERED_MARKER.test(markerText) ? "ol" : "ul");
        item.append(...Array.from(paragraph.childNodes));
        paragraph.replaceWith(item);
    }
}

/** Word headings: a paragraph with the MsoHeadingN class or an outline level becomes h1 to h6. */
function convertWordHeadings(body: HTMLElement): void {
    const doc = body.ownerDocument;
    for (const paragraph of Array.from(body.getElementsByTagName("p"))) {
        const named = /MsoHeading([1-6])\b/i.exec(paragraph.getAttribute("class") ?? "");
        const outline = /mso-outline-level\s*:\s*([1-6])\b/i.exec(paragraph.getAttribute("style") ?? "");
        const digit = named?.[1] ?? outline?.[1];
        if (!digit) continue;
        const heading = doc.createElement(`h${digit}`);
        heading.append(...Array.from(paragraph.childNodes));
        paragraph.replaceWith(heading);
    }
}

function parseStyle(value: string | null): Map<string, string> {
    const styles = new Map<string, string>();
    for (const declaration of (value ?? "").split(";")) {
        const colon = declaration.indexOf(":");
        if (colon < 0) continue;
        const name = declaration.slice(0, colon).trim().toLowerCase();
        if (name) styles.set(name, declaration.slice(colon + 1).trim().toLowerCase());
    }
    return styles;
}

function isBoldWeight(value: string): boolean {
    if (value === "bold" || value === "bolder") return true;
    const weight = Number.parseInt(value, 10);
    return Number.isFinite(weight) && weight >= 600;
}

/**
 * Semantic tags an inline element stands for, from its tag and its style. A tag that an ancestor already provides is left
 * out, so the markup does not nest the same tag twice.
 */
function marksOf(element: Element): string[] {
    const styles = parseStyle(element.getAttribute("style"));
    const tag = element.tagName;
    const weight = styles.get("font-weight");
    const fontStyle = styles.get("font-style");
    const decoration = styles.get("text-decoration") ?? "";
    const verticalAlign = styles.get("vertical-align") ?? "";
    const inLink = element.closest("a") !== null;

    const bold = weight !== undefined ? isBoldWeight(weight) : tag === "B" || tag === "STRONG";
    const italic = fontStyle !== undefined ? /italic|oblique/.test(fontStyle) : tag === "I" || tag === "EM";
    const underline = tag === "U" || (!inLink && /underline/.test(decoration));
    const strike = /line-through/.test(decoration) || tag === "S" || tag === "STRIKE" || tag === "DEL";
    const script = tag === "SUP" || /super/.test(verticalAlign) ? "sup" : tag === "SUB" || /\bsub\b/.test(verticalAlign) ? "sub" : null;

    const marks: string[] = [];
    if (bold) marks.push("strong");
    if (italic) marks.push("em");
    if (underline) marks.push("u");
    if (strike) marks.push("s");
    if (script) marks.push(script);
    return marks.filter((mark) => !element.parentElement?.closest(mark));
}

/** Replaces the element with its children, each wrapped in the marks (outermost first). */
function applyMarks(element: Element, marks: readonly string[]): void {
    const parent = element.parentNode;
    if (!parent) return;
    const doc = element.ownerDocument;
    let nodes: Node[] = Array.from(element.childNodes);
    for (let index = marks.length - 1; index >= 0; index--) {
        const wrapper = doc.createElement(marks[index]);
        wrapper.append(...nodes);
        nodes = [wrapper];
    }
    for (const node of nodes) parent.insertBefore(node, element);
    element.remove();
}

function applyInlineMarks(root: Element): void {
    for (const element of Array.from(root.getElementsByTagName("*"))) {
        if (!root.contains(element)) continue;
        if (CONTAINER_TAGS.has(element.tagName)) continue;
        if (KEPT_TAGS.has(element.tagName) && !MARK_OWNERS.has(element.tagName)) continue;
        applyMarks(element, marksOf(element));
    }
}

/** Unknown tags are unwrapped; layout boxes become paragraphs, or are unwrapped when they hold blocks. */
function unwrapUnknown(root: Element): void {
    for (const element of Array.from(root.getElementsByTagName("*"))) {
        if (!root.contains(element) || KEPT_TAGS.has(element.tagName)) continue;
        if (!CONTAINER_TAGS.has(element.tagName)) {
            unwrap(element);
        } else if (hasBlockChild(element)) {
            unwrap(element);
        } else if (hasVisibleContent(Array.from(element.childNodes)) || element.getElementsByTagName("br").length > 0) {
            const paragraph = element.ownerDocument.createElement("p");
            paragraph.append(...Array.from(element.childNodes));
            element.replaceWith(paragraph);
        } else {
            element.remove();
        }
    }
}

function cleanLinks(root: Element): void {
    for (const link of Array.from(root.getElementsByTagName("a"))) {
        const href = safeHref(unwrapGoogleRedirect(link.getAttribute("href") ?? ""));
        if (href === null) unwrap(link);
        else link.setAttribute("href", href);
    }
}

/** Keeps the images the editor can use; the others (local files, cid references) are removed. */
function collectImages(root: Element): PastedImage[] {
    const images: PastedImage[] = [];
    for (const image of Array.from(root.getElementsByTagName("img"))) {
        const src = image.getAttribute("src") ?? "";
        const kind = classifyImageSource(src);
        if (!kind) {
            image.remove();
            continue;
        }
        images.push({ element: image as HTMLImageElement, src, kind });
    }
    return images;
}

function stripAttributes(root: Element): void {
    for (const element of Array.from(root.getElementsByTagName("*"))) {
        const keep = element.tagName === "A" ? ["href"] : element.tagName === "IMG" ? ["src", "alt"] : [];
        for (const attribute of Array.from(element.attributes)) {
            if (!keep.includes(attribute.name)) element.removeAttribute(attribute.name);
        }
    }
}

/** An inline wrapper without anything visible is unwrapped (its whitespace stays); an empty one is removed. */
function removeEmptyInline(root: Element): void {
    for (const element of Array.from(root.getElementsByTagName("*")).reverse()) {
        if (!INLINE_WRAPPERS.has(element.tagName)) continue;
        if (element.childNodes.length === 0) element.remove();
        else if (!hasVisibleContent(Array.from(element.childNodes)) && element.getElementsByTagName("br").length === 0) unwrap(element);
    }
}

function removeStrayWhitespace(root: Element): void {
    for (const element of Array.from(root.getElementsByTagName("*"))) {
        if (!STRUCTURE_TAGS.has(element.tagName)) continue;
        for (const child of Array.from(element.childNodes)) {
            if (child.nodeType === TEXT_NODE && isMarkupWhitespace(child.nodeValue ?? "")) child.remove();
        }
    }
}

/** Inline content that sits directly in the body becomes a paragraph; whitespace between blocks is dropped. */
function wrapLooseInline(root: Element): void {
    const doc = root.ownerDocument;
    let group: ChildNode[] = [];
    const flush = () => {
        if (group.length === 0) return;
        const hasBreak = group.some((node) => isElement(node) && node.tagName === "BR");
        if (hasVisibleContent(group) || hasBreak) {
            const paragraph = doc.createElement("p");
            root.insertBefore(paragraph, group[0]);
            paragraph.append(...group);
        } else {
            for (const node of group) node.remove();
        }
        group = [];
    };
    for (const child of Array.from(root.childNodes)) {
        if (isElement(child) && !INLINE_TAGS.has(child.tagName)) {
            flush();
        } else if (isElement(child) || child.nodeType === TEXT_NODE) {
            group.push(child);
        }
    }
    flush();
}

/** Paragraphs with no text and no picture at the start or the end of the paste are removed (Docs adds them around pastes). */
function trimBlankEdges(root: Element): void {
    const isBlank = (node: Node | null | undefined): boolean =>
        isElement(node) &&
        node.tagName === "P" &&
        plainText(node).replace(/[\s ]/g, "") === "" &&
        node.getElementsByTagName("img").length === 0;
    const nodes = Array.from(root.childNodes);
    let start = 0;
    while (start < nodes.length && isBlank(nodes[start])) nodes[start++].remove();
    let end = nodes.length - 1;
    while (end >= start && isBlank(nodes[end])) nodes[end--].remove();
}
