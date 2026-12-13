/*
 * Google Docs to Markdown. The Drive export gives Markdown; when the export refuses it, the HTML export is converted with
 * BlockNote's own parser on a headless editor, so the result has the same shape as any other page content.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { toMarkdown } from "../editor/markdown";
import { exportText } from "./drive";
import { GoogleError } from "./errors";
import { imageUrlsOf } from "./rehost";

type AnyEditor = BlockNoteEditor<any, any, any>;

/** Titles of pages are stored up to this length. */
const TITLE_MAX = 300;

export interface ConvertedDoc {
    markdown: string;
    /** Google-hosted pictures of the document, to be copied to the page. */
    images: string[];
    /** Which export produced the text. The HTML route keeps less of the formatting. */
    via: "markdown" | "html";
}

/** The title of a page made from a file name. */
export function clipTitle(name: string): string {
    return name.trim().slice(0, TITLE_MAX) || "Без назви";
}

/** A link label that cannot break the Markdown link around it. */
export function linkLabel(text: string): string {
    return text.replace(/[[\]\\\r\n]/g, " ").trim() || "документ";
}

/** The first line of an imported page: where the content comes from. An alert, so it stands out and can be removed. */
export function sourceNote(name: string, url: string): string {
    return `> [!NOTE]\n> Імпортовано з Google Drive: [${linkLabel(name)}](${url})`;
}

/** The body with the note in front of it; an empty body keeps only the note. */
export function withNote(body: string, note: string | null): string {
    if (!note) return body;
    return body.trim() ? `${note}\n\n${body}` : note;
}

function normalize(markdown: string): string {
    return markdown.replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
}

/** Converts a Doc. The Markdown export is tried first; a refused export falls back to the HTML one. */
export async function convertGoogleDoc(token: string, file: { id: string }): Promise<ConvertedDoc> {
    let markdown: string;
    try {
        markdown = await exportText(token, file.id, "text/markdown");
    } catch (error) {
        if (error instanceof GoogleError && error.code === "unsupported") return convertFromHtml(token, file.id);
        throw error;
    }
    const text = normalize(markdown);
    return { markdown: text, images: imageUrlsOf(text), via: "markdown" };
}

async function convertFromHtml(token: string, id: string): Promise<ConvertedDoc> {
    const html = await exportText(token, id, "text/html");
    // Loaded here only: the HTML route is the fallback, so the sanitiser stays out of the start-up bundle.
    const { default: DOMPurify } = await import("dompurify");
    // The export carries its own styles and frames; neither belongs in a page.
    const clean = DOMPurify.sanitize(html, {
        FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "link", "meta", "base"],
    });
    const editor = await headlessEditor();
    const blocks = editor.tryParseHTMLToBlocks(clean);
    const markdown = normalize(toMarkdown(editor, blocks));
    return { markdown, images: imageUrlsOf(markdown), via: "html" };
}

let headless: Promise<AnyEditor> | null = null;

/**
 * A BlockNote editor without a screen: it parses HTML and writes Markdown. Created once, on first use, so the editor code
 * is not loaded by pages that never import a Doc.
 */
function headlessEditor(): Promise<AnyEditor> {
    headless ??= (async () => {
        const [{ BlockNoteEditor: Editor }, { editorSchema, uk }] = await Promise.all([
            import("@blocknote/core"),
            import("../editor/schema"),
        ]);
        return Editor.create({ schema: editorSchema, dictionary: uk }) as unknown as AnyEditor;
    })();
    return headless;
}
