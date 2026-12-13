/*
 * Paste into the page editor: the handler that BlockEditor registers as the editor's pasteHandler.
 *   - Rich HTML (Google Docs, Google Sheets, Word, Excel, LibreOffice) is normalized, then pasted as blocks.
 *   - Data pictures are uploaded as attachments of the page and inserted; Google-hosted pictures are re-hosted through
 *     the server, and kept as links when that is not possible.
 *   - Plain text that is a table (tab-separated lines) becomes a table.
 *   - A pasted table is offered as a chart (TablePasteOffer); the prompt is TablePasteChartPrompt.
 * Everything else goes to BlockNote's default handler, which the editor's own copies and Markdown rely on.
 */
import type { Block, BlockNoteEditor, BlockNoteEditorOptions } from "@blocknote/core";
import { notifications } from "@mantine/notifications";
import { api } from "../../api";
import { notifyError } from "../../notify";
import type { ChartSpec } from "../chartSpec";
import { serializeNodes } from "./dom";
import { normalizeClipboardHtml, type NormalizedClipboard, type PastedImage } from "./html";
import { parseDataImage } from "./images";
import { matrixToChartSpec, tableMatrix } from "./tables";
import { planPaste } from "./insertion";
import { parseTsv, tsvPasteHtml } from "./tsv";

type AnyEditor = BlockNoteEditor<any, any, any>;

export type EditorPasteHandler = NonNullable<BlockNoteEditorOptions<any, any, any>["pasteHandler"]>;

/** A pasted table that can become a chart: the table block that was inserted and the chart it would become. */
export interface TablePasteOffer {
    id: number;
    blockId: string;
    spec: ChartSpec;
}

export interface PasteHandlerOptions {
    /** Page that receives the pictures. Without it pictures are not uploaded and Google-hosted ones stay links. */
    pageId?: string;
    /** Called once a pasted table can be offered as a chart. */
    onTable: (offer: TablePasteOffer) => void;
}

/** Clipboard types of copies made inside the editor, of VS Code code and of Markdown: BlockNote's default handler owns them. */
const DEFAULT_TYPES: readonly string[] = ["blocknote/html", "vscode-editor-data", "text/markdown"];

const KEPT_LINK_MESSAGE = "Картинку залишено як посилання";

let offerSequence = 0;

export function createPasteHandler(options: PasteHandlerOptions): EditorPasteHandler {
    return ({ event, editor, defaultPasteHandler }) => {
        const data = event.clipboardData;
        if (!data) return defaultPasteHandler();
        const types = Array.from(data.types);
        if (types.some((type) => DEFAULT_TYPES.includes(type))) return defaultPasteHandler();

        if (types.includes("text/html")) {
            const normalized = normalizeSafely(data.getData("text/html"));
            if (normalized && !normalized.empty) {
                void pasteRichContent(editor, normalized, options);
                return true;
            }
        }

        const rows = parseTsv(data.getData("text/plain"));
        if (rows) {
            const before = tableBlockIds(editor);
            insertPasted(editor, tsvPasteHtml(rows));
            offerTable(editor, before, matrixToChartSpec(rows), options);
            return true;
        }

        return defaultPasteHandler();
    };
}

/**
 * Inserts pasted markup where the planner says (see insertion.ts): an empty cursor paragraph is replaced, a leading
 * paragraph joins the text at the cursor, and everything else goes after the cursor block or, for blocks that are not
 * list items, after the list the cursor is in.
 */
function insertPasted(editor: AnyEditor, html: string): void {
    const pasted = editor.tryParseHTMLToBlocks(html);
    if (pasted.length === 0) return;
    const plan = planPaste(editor.document, cursorBlockId(editor), pasted);
    if (plan.kind === "replace") {
        editor.replaceBlocks([plan.target], [...plan.blocks] as Parameters<AnyEditor["replaceBlocks"]>[1]);
        return;
    }
    if (plan.merge && plan.merge.inline.length > 0) {
        editor.insertInlineContent(plan.merge.inline as Parameters<AnyEditor["insertInlineContent"]>[0], { updateSelection: true });
    }
    if (plan.blocks.length === 0) return;
    const blocks = [...plan.blocks] as Parameters<AnyEditor["insertBlocks"]>[0];
    const reference = plan.after === null ? editor.document[editor.document.length - 1] : editor.getBlock(plan.after);
    if (reference) editor.insertBlocks(blocks, reference, "after");
    else editor.replaceBlocks(editor.document, blocks as Parameters<AnyEditor["replaceBlocks"]>[1]);
}

function cursorBlockId(editor: AnyEditor): string | undefined {
    try {
        return editor.getTextCursorPosition().block.id;
    } catch {
        return undefined;
    }
}

function normalizeSafely(html: string): NormalizedClipboard | null {
    if (!html.trim()) return null;
    try {
        return normalizeClipboardHtml(html);
    } catch {
        return null;
    }
}

async function pasteRichContent(editor: AnyEditor, normalized: NormalizedClipboard, options: PasteHandlerOptions): Promise<void> {
    try {
        await uploadDataImages(normalized.images, options.pageId);
        const before = tableBlockIds(editor);
        insertPasted(editor, serializeNodes(normalized.body));
        const spec = normalized.tables.length === 1 ? matrixToChartSpec(tableMatrix(normalized.tables[0])) : null;
        offerTable(editor, before, spec, options);
        const hosted = normalized.images.filter((image) => image.kind === "googleusercontent");
        if (hosted.length > 0) void rehostImages(editor, options.pageId, hosted);
    } catch (error) {
        notifyError(error, "Не вдалося вставити вміст");
    }
}

/** Data pictures become attachments of the page before the content is pasted; the failed ones are left out. */
async function uploadDataImages(images: PastedImage[], pageId: string | undefined): Promise<void> {
    const pictures = images.filter((image) => image.kind === "data");
    if (pictures.length === 0) return;
    if (!pageId) {
        for (const picture of pictures) picture.element.remove();
        showToast("Зображення з буфера не вставлено: спершу збережіть сторінку", "orange");
        return;
    }
    const results = await Promise.all(pictures.map((picture, index) => uploadDataImage(pageId, picture, index)));
    if (results.includes(false)) showToast("Частину зображень не вдалося вставити", "orange");
}

async function uploadDataImage(pageId: string, picture: PastedImage, index: number): Promise<boolean> {
    const parsed = parseDataImage(picture.src);
    if (!parsed) {
        picture.element.remove();
        return false;
    }
    const extension = parsed.mime.replace("image/", "").replace("jpeg", "jpg");
    const file = new File([parsed.bytes], `pasted-image-${index + 1}.${extension}`, { type: parsed.mime });
    try {
        const attachment = await api.uploadAttachment(pageId, file);
        picture.element.setAttribute("src", attachment.url);
        return true;
    } catch {
        picture.element.remove();
        return false;
    }
}

/**
 * Google-hosted pictures are re-hosted by the server after the content is in the page. Until then, and when the server
 * cannot do it, the block keeps the link. The image blocks are found by their address and updated in place.
 */
async function rehostImages(editor: AnyEditor, pageId: string | undefined, pictures: PastedImage[]): Promise<void> {
    if (!pageId) {
        showKeptLinkToast();
        return;
    }
    const sources = Array.from(new Set(pictures.map((picture) => picture.src)));
    const results = await Promise.all(sources.map(async (source) => ({ source, url: await rehostOne(pageId, source) })));
    let kept = false;
    for (const { source, url } of results) {
        if (url) replaceImageUrl(editor, source, url);
        else kept = true;
    }
    if (kept) showKeptLinkToast();
}

/** One re-hosting request. Any failure (404 or 501 while the endpoint is missing, a refused host, a network error) gives null. */
async function rehostOne(pageId: string, source: string): Promise<string | null> {
    try {
        const response = await fetch(`/api/pages/${encodeURIComponent(pageId)}/attachments/from-url`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: source }),
        });
        if (!response.ok) return null;
        const attachment = (await response.json()) as { url?: unknown };
        return typeof attachment.url === "string" ? attachment.url : null;
    } catch {
        return null;
    }
}

function replaceImageUrl(editor: AnyEditor, from: string, to: string): void {
    for (const block of flatten(editor.document)) {
        if (block.type === "image" && block.props.url === from) editor.updateBlock(block.id, { props: { url: to } });
    }
}

/** Offers the chart of a pasted table, when exactly one table block was inserted and the table has numeric columns. */
function offerTable(editor: AnyEditor, before: ReadonlySet<string>, spec: ChartSpec | null, options: PasteHandlerOptions): void {
    if (!spec) return;
    const inserted = Array.from(tableBlockIds(editor)).filter((id) => !before.has(id));
    if (inserted.length !== 1) return;
    offerSequence += 1;
    options.onTable({ id: offerSequence, blockId: inserted[0], spec });
}

function tableBlockIds(editor: AnyEditor): Set<string> {
    return new Set(flatten(editor.document).filter((block) => block.type === "table").map((block) => block.id));
}

/** Every block of the document, nested ones included, in document order. */
function flatten(blocks: readonly Block<any, any, any>[]): Block<any, any, any>[] {
    const out: Block<any, any, any>[] = [];
    for (const block of blocks) {
        out.push(block);
        out.push(...flatten(block.children));
    }
    return out;
}

function showKeptLinkToast(): void {
    showToast(KEPT_LINK_MESSAGE, "gray");
}

function showToast(message: string, color: string): void {
    notifications.show({
        title: "Вставлення",
        message,
        color,
        radius: "md",
        withBorder: true,
        autoClose: 6000,
        closeButtonProps: { "aria-label": "Закрити повідомлення" },
    });
}
