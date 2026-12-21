/**
 * A small tree over Confluence storage format. Storage is well-formed XHTML, so it is read as XML (nesting exactly as
 * written, CDATA kept as text); HTML named entities such as &nbsp; are resolved as XHTML allows.
 */
import { decodeHTMLStrict } from "entities";
import { SaxesParser } from "saxes";

export interface XmlElement {
    name: string;
    attrs: Readonly<Record<string, string>>;
    children: XmlNode[];
}

/** An element or a text run. */
export type XmlNode = XmlElement | string;

export class StorageParseError extends Error {
    constructor(message: string) {
        super(`Некоректний формат сторінки Confluence: ${message}`);
        this.name = "StorageParseError";
    }
}

/** Parses a storage fragment: several top-level elements and text are allowed. */
export function parseStorage(storage: string): XmlNode[] {
    const parser = new SaxesParser({ fragment: true });
    // Unknown names stay literal text instead of failing the page.
    parser.ENTITIES = new Proxy(parser.ENTITIES, {
        get: (xml, name: string) => xml[name] ?? decodeHTMLStrict(`&${name};`),
    });
    const root: XmlElement = { name: "", attrs: {}, children: [] };
    const open: XmlElement[] = [root];
    const top = (): XmlElement => open[open.length - 1];
    const text = (value: string): void => {
        if (value) top().children.push(value);
    };
    parser.on("opentag", (tag) => {
        const element: XmlElement = { name: tag.name.toLowerCase(), attrs: tag.attributes as Record<string, string>, children: [] };
        top().children.push(element);
        open.push(element);
    });
    parser.on("closetag", () => void open.pop());
    parser.on("text", text);
    parser.on("cdata", text);
    parser.on("error", (err) => {
        throw new StorageParseError(err.message);
    });
    parser.write(storage).close();
    return root.children;
}

export const isElement = (node: XmlNode): node is XmlElement => typeof node !== "string";

export const childElements = (el: XmlElement): XmlElement[] => el.children.filter(isElement);

export const firstChild = (el: XmlElement, ...names: string[]): XmlElement | undefined =>
    childElements(el).find((child) => names.includes(child.name));

/** First descendant (depth first) with one of the names. */
export function findDescendant(nodes: readonly XmlNode[], ...names: string[]): XmlElement | undefined {
    for (const node of nodes) {
        if (!isElement(node)) continue;
        if (names.includes(node.name)) return node;
        const found = findDescendant(node.children, ...names);
        if (found) return found;
    }
    return undefined;
}

/** Raw text of a node and its descendants. */
export const textOf = (node: XmlNode): string => (isElement(node) ? node.children.map(textOf).join("") : node);
