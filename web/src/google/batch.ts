/*
 * Batch import of a space selection (folders, Docs and files) as a page tree. Two steps: scanning builds the plan (the tree
 * with counts, nothing is written), and running writes it parents first. Every Google and server call goes through one
 * limiter of IMPORT_CONCURRENCY slots. A failed item is reported and the rest carries on; Cancel stops the items not yet
 * started.
 */
import { api, type PageDto } from "../api";
import { downloadBlob, exportBlob, listChildren } from "./drive";
import { describeGoogleError } from "./errors";
import { clipTitle, convertGoogleDoc, linkLabel, sourceNote, withNote } from "./docs";
import { createLimiter, IMPORT_CONCURRENCY, type Run } from "./limiter";
import { GOOGLE_APPS_PREFIX, IMPORTABLE_FILE_MIMES, MIME } from "./mime";
import { driveFileUrl, driveFolderUrl, docUrl } from "./links";
import type { PickedFile } from "./picker";
import { rehostImages } from "./rehost";

export type PlanKind = "folder" | "doc" | "file" | "skip";

export interface ExportTarget {
    mimeType: string;
    extension: string;
}

export interface PlanNode {
    key: string;
    depth: number;
    id: string;
    name: string;
    mimeType: string;
    kind: PlanKind;
    /** Google-native files are exported to this format before they are attached. */
    exportTo: ExportTarget | null;
    /** Why the item is skipped. */
    reason: string | null;
    children: PlanNode[];
}

export interface PlanCounts {
    folders: number;
    docs: number;
    files: number;
    skipped: number;
}

export type RowStatus = "pending" | "running" | "done" | "warn" | "skipped";

export interface RowState {
    status: RowStatus;
    detail: string | null;
    link: string | null;
}

export interface CreatedPage {
    id: string;
    title: string;
}

export const CANCELLED_DETAIL = "Скасовано";

interface Named {
    id: string;
    name: string;
    mimeType: string;
}

/** What a Drive type becomes: a page (folder, Doc), an attachment (file, exported Google file) or nothing. */
export function classify(mimeType: string): { kind: PlanKind; exportTo: ExportTarget | null; reason: string | null } {
    if (mimeType === MIME.folder) return { kind: "folder", exportTo: null, reason: null };
    if (mimeType === MIME.doc) return { kind: "doc", exportTo: null, reason: null };
    if (mimeType === MIME.sheet) return { kind: "file", exportTo: { mimeType: MIME.xlsx, extension: "xlsx" }, reason: null };
    if (mimeType === MIME.slides) return { kind: "file", exportTo: { mimeType: MIME.pdf, extension: "pdf" }, reason: null };
    if (mimeType.startsWith(GOOGLE_APPS_PREFIX)) return { kind: "skip", exportTo: null, reason: "Цей формат Google не можна імпортувати" };
    if (IMPORTABLE_FILE_MIMES.includes(mimeType)) return { kind: "file", exportTo: null, reason: null };
    return { kind: "skip", exportTo: null, reason: "Тип файлу не підтримується" };
}

interface Budget {
    /** Items that may still be included. */
    left: number;
    /** Every item seen so far, included or not: the scan's progress. */
    seen: number;
    /** Items left out because the limit was reached. */
    overLimit: number;
}

export interface ScanOptions {
    token: string;
    allowFolders: boolean;
    maxItems: number;
    run: Run;
    onFound: (seen: number) => void;
}

export interface ScanResult {
    roots: PlanNode[];
    overLimit: number;
}

function makeNode(file: Named, key: string, depth: number, options: ScanOptions, budget: Budget): PlanNode {
    const info = classify(file.mimeType);
    let kind = info.kind;
    let reason = info.reason;
    if (kind === "folder" && !options.allowFolders) {
        kind = "skip";
        reason = "Імпорт папок вимкнено адміністратором";
    }
    if (kind !== "skip") {
        if (budget.left > 0) {
            budget.left -= 1;
        } else {
            kind = "skip";
            reason = "Перевищено ліміт файлів за один імпорт";
            budget.overLimit += 1;
        }
    }
    budget.seen += 1;
    options.onFound(budget.seen);
    return {
        key,
        depth,
        id: file.id,
        name: file.name || "Без назви",
        mimeType: file.mimeType,
        kind,
        exportTo: kind === "file" ? info.exportTo : null,
        reason,
        children: [],
    };
}

/** Lists the folders of the selection, level by level, and builds the plan. Nothing is written. */
export async function scanSelection(files: PickedFile[], options: ScanOptions): Promise<ScanResult> {
    const budget: Budget = { left: options.maxItems, seen: 0, overLimit: 0 };
    const roots = files.map((file, index) => makeNode(file, String(index), 0, options, budget));
    await expandFolders(roots, options, budget);
    return { roots, overLimit: budget.overLimit };
}

async function expandFolders(nodes: PlanNode[], options: ScanOptions, budget: Budget): Promise<void> {
    await Promise.all(
        nodes
            .filter((node) => node.kind === "folder")
            .map(async (folder) => {
                let files: Named[];
                try {
                    files = await options.run(() => listChildren(options.token, folder.id));
                } catch (error) {
                    folder.kind = "skip";
                    folder.reason = `Не вдалося переглянути папку: ${describeGoogleError(error)}`;
                    return;
                }
                folder.children = files.map((file, index) => makeNode(file, `${folder.key}.${index}`, folder.depth + 1, options, budget));
                await expandFolders(folder.children, options, budget);
            }),
    );
}

export function countPlan(nodes: PlanNode[]): PlanCounts {
    const counts: PlanCounts = { folders: 0, docs: 0, files: 0, skipped: 0 };
    const walk = (list: PlanNode[]) => {
        for (const node of list) {
            if (node.kind === "folder") counts.folders += 1;
            else if (node.kind === "doc") counts.docs += 1;
            else if (node.kind === "file") counts.files += 1;
            else counts.skipped += 1;
            walk(node.children);
        }
    };
    walk(nodes);
    return counts;
}

/** Every node in the order of the tree, the way the progress list shows it. */
export function flattenPlan(nodes: PlanNode[]): PlanNode[] {
    const rows: PlanNode[] = [];
    const walk = (list: PlanNode[]) => {
        for (const node of list) {
            rows.push(node);
            walk(node.children);
        }
    };
    walk(nodes);
    return rows;
}

export class Cancelled extends Error {
    constructor() {
        super("cancelled");
        this.name = "Cancelled";
    }
}

/** One limiter for the whole import; a task that starts after Cancel is refused. */
export function createRunner(isCancelled: () => boolean): Run {
    const limit = createLimiter(IMPORT_CONCURRENCY);
    return <T>(task: () => Promise<T>) =>
        limit(async () => {
            if (isCancelled()) throw new Cancelled();
            return task();
        });
}

export interface RunOptions {
    token: string;
    spaceId: string;
    run: Run;
    isCancelled: () => boolean;
    onRow: (key: string, state: Partial<RowState>) => void;
    onPage: (page: CreatedPage) => void;
    onAttachment: () => void;
}

interface Entry {
    title: string;
    url: string;
}

/** Writes the plan: folders and Docs become pages, files become attachments of their folder's page. */
export async function runPlan(roots: PlanNode[], options: RunOptions): Promise<void> {
    await Promise.all(roots.map((node) => importNode(node, null, options)));
}

function skipSubtree(nodes: PlanNode[], detail: string, options: RunOptions): void {
    for (const node of nodes) {
        options.onRow(node.key, { status: "skipped", detail });
        skipSubtree(node.children, detail, options);
    }
}

async function importNode(node: PlanNode, parentPageId: string | null, options: RunOptions): Promise<Entry | null> {
    if (node.kind === "skip") {
        options.onRow(node.key, { status: "skipped", detail: node.reason });
        return null;
    }
    if (options.isCancelled()) {
        options.onRow(node.key, { status: "skipped", detail: CANCELLED_DETAIL });
        return null;
    }
    options.onRow(node.key, { status: "running", detail: null, link: null });
    try {
        if (node.kind === "folder") return await importFolder(node, parentPageId, options);
        if (node.kind === "doc") return await importDoc(node, parentPageId, options);
        return await importFile(node, parentPageId, options);
    } catch (error) {
        if (error instanceof Cancelled) options.onRow(node.key, { status: "skipped", detail: CANCELLED_DETAIL });
        else options.onRow(node.key, { status: "warn", detail: describeGoogleError(error) });
        return null;
    }
}

async function importFolder(node: PlanNode, parentPageId: string | null, options: RunOptions): Promise<Entry> {
    const title = clipTitle(node.name);
    const note = sourceNote(node.name, driveFolderUrl(node.id));
    let page: PageDto;
    try {
        page = await options.run(() => api.createPage({ spaceId: options.spaceId, parentId: parentPageId, title, contentMd: note }));
    } catch (error) {
        skipSubtree(node.children, "Папку не створено", options);
        throw error;
    }
    options.onPage({ id: page.id, title });
    const url = `/p/${page.id}`;

    const results = await Promise.all(node.children.map((child) => importNode(child, page.id, options)));
    const entries = results.filter((entry): entry is Entry => entry !== null);

    // The folder's page lists what the folder holds: its pages and its files, with links.
    if (entries.length > 0 && !options.isCancelled()) {
        const list = entries.map((entry) => `- [${linkLabel(entry.title)}](${entry.url})`).join("\n");
        try {
            await options.run(() => api.updatePage(page.id, { baseVersion: page.version, contentMd: `${note}\n\n## Вміст\n\n${list}` }));
        } catch (error) {
            options.onRow(node.key, { status: "warn", detail: `Список вмісту не збережено: ${describeGoogleError(error)}`, link: url });
            return { title, url };
        }
    }
    options.onRow(node.key, { status: "done", detail: `Елементів: ${entries.length}`, link: url });
    return { title, url };
}

async function importDoc(node: PlanNode, parentPageId: string | null, options: RunOptions): Promise<Entry> {
    const converted = await options.run(() => convertGoogleDoc(options.token, node));
    const body = withNote(converted.markdown, sourceNote(node.name, docUrl(node.id)));
    const title = clipTitle(node.name);
    const page = await options.run(() => api.createPage({ spaceId: options.spaceId, parentId: parentPageId, title, contentMd: body }));
    options.onPage({ id: page.id, title });
    const url = `/p/${page.id}`;

    const hosted = converted.images.length > 0 ? await rehostImages(page.id, body, converted.images, options.run) : null;
    if (hosted && hosted.markdown !== body) {
        await options.run(() => api.updatePage(page.id, { baseVersion: page.version, contentMd: hosted.markdown }));
    }
    const failed = hosted ? hosted.failed.length : 0;
    if (failed > 0) options.onRow(node.key, { status: "warn", detail: `Зображень не перенесено: ${failed}`, link: url });
    else options.onRow(node.key, { status: "done", detail: "Сторінка", link: url });
    return { title, url };
}

async function importFile(node: PlanNode, parentPageId: string | null, options: RunOptions): Promise<Entry | null> {
    const fileName = node.exportTo ? `${node.name}.${node.exportTo.extension}` : node.name;
    let pageId = parentPageId;
    let standalone = false;
    if (!pageId) {
        // A file picked at the top of the space gets a page of its own to hold it.
        const page = await options.run(() =>
            api.createPage({ spaceId: options.spaceId, parentId: null, title: clipTitle(node.name), contentMd: sourceNote(node.name, driveFileUrl(node.id)) }),
        );
        pageId = page.id;
        standalone = true;
        options.onPage({ id: page.id, title: clipTitle(node.name) });
    }
    const target = pageId;
    const attachment = await options.run(async () => {
        const blob = node.exportTo
            ? await exportBlob(options.token, node.id, node.exportTo.mimeType)
            : await downloadBlob(options.token, node.id);
        return api.uploadAttachment(target, new File([blob], fileName, { type: node.exportTo?.mimeType ?? node.mimeType }));
    });
    options.onAttachment();
    if (standalone) {
        options.onRow(node.key, { status: "done", detail: "Сторінка із вкладенням", link: `/p/${target}` });
        return null;
    }
    options.onRow(node.key, { status: "done", detail: "Вкладення", link: null });
    return { title: node.name, url: attachment.url };
}
