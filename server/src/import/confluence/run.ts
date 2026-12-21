/**
 * Confluence → WikiRazom import (docs/import-confluence.md): the selection, the target spaces, then passes over the page
 * tree. Every write goes through the services layer as a workspace admin, so validation, permission checks, the upload
 * rules, antivirus and audit apply as for any other change.
 */
import { maxUploadBytes } from "../../attachments.js";
import type { Services, SpaceDto } from "../../contract.js";
import type { Db } from "../../db.js";
import { MAX_PINNED, MAX_TAG_CHARS } from "../../services.js";
import { settingsFor } from "../../settings/store.js";
import { type Actor, AppError, codePointLength, SPACE_DESCRIPTION_MAX_CHARS, SPACE_NAME_MAX_CHARS } from "../../types.js";
import { ImportSources, type SourceKind, type SourceRecord } from "../sources.js";
import type { CfAttachment, CfPage, CfPageSummary, CfUser, ConfluenceClient } from "./client.js";
import { IMPORT_LABELS, type ImportLabels, importLocale } from "./labels.js";
import type { MacroRegistry } from "./macros.js";
import { type ImportWarning, type PageRef, type StorageContext, storageToMarkdown, type UserRef } from "./storage.js";

/** Pages to import: whole spaces, listed page ids and the result of a CQL query, each with its ancestors. */
export interface ImportSelection {
    spaces?: readonly string[];
    pageIds?: readonly string[];
    cql?: string;
}

export interface ConfluenceImportOptions {
    client: ConfluenceClient;
    db: Db;
    services: Services;
    actor: Actor;
    select: ImportSelection;
    targets?: Readonly<Record<string, string>>;
    dryRun?: boolean;
    sourceNote?: boolean;
    recreateDeleted?: boolean;
    labels?: ImportLabels;
    macros?: MacroRegistry;
    prefetch?: number;
    
    onPage?(report: PageReport): void | Promise<void>;
    onPreview?(preview: PagePreview): void | Promise<void>;
}

/**
 * created, updated, skipped (unchanged since the last import), conflict (edited in WikiRazom: a proposal was made), failed,
 * deleted-here (imported before and deleted in WikiRazom: left deleted), removed-at-source (gone from an imported space).
 */
export type PageAction = "created" | "updated" | "skipped" | "conflict" | "failed" | "deleted-here" | "removed-at-source";

export interface RefusedFile {
    fileName: string;
    reason: string;
}

export interface PageReport {
    sourceId: string;
    url: string;
    title: string;
    space: string;
    targetId: string | null;
    action: PageAction;
    /** Moved to follow a new parent in Confluence. */
    moved?: boolean;
    attachments: { imported: number; refused: RefusedFile[] };
    warnings: ImportWarning[];
    error?: string;
}

export interface PagePreview {
    sourceId: string;
    space: string;
    /** Titles from the space root down to the page. */
    path: string[];
    markdown: string;
}

export interface ImportSummary {
    pages: Record<PageAction, number>;
    warnings: Record<string, number>;
    refusedFiles: Record<string, number>;
    unknownUsers: string[];
}

/** Records key: the importer and the base URL without a trailing slash, so each Confluence instance has its own. */
export function confluenceSource(baseUrl: string): string {
    const url = new URL(baseUrl);
    return `confluence:${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** A Confluence space key as a WikiRazom one: 1–32 latin letters, digits, "-" or "_" (personal spaces start with "~"). */
export function safeSpaceKey(key: string): string {
    return key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "confluence";
}

export function importConfluence(options: ConfluenceImportOptions): Promise<ImportSummary> {
    return new ConfluenceImport(options).run();
}

/** What happens to a page in passes 2 and 3. */
type Mode = "create" | "update" | "conflict" | "skip" | "deleted-here" | "failed";

interface TargetRow {
    id: string;
    title: string;
    version: number;
    parentId: string | null;
    spaceId: string;
    deleted: boolean;
}

interface Item {
    page: CfPageSummary;
    space: string;
    url: string;
    record?: SourceRecord;
    target?: TargetRow;
    /** The WikiRazom page, once it exists and is not deleted, and the space it lives in. */
    targetId?: string;
    spaceId?: string;
    /** Its version before pass 3 writes the text. */
    baseVersion?: number;
    /** Changed in WikiRazom since the last import: Confluence changes become a proposal. */
    editedHere?: boolean;
    /** Wiki files replaced by a new version, removed once the page text no longer points at them. */
    replaced: string[];
    mode: Mode;
    report: PageReport;
}

const ACTION: Record<Mode, PageAction> = {
    create: "created",
    update: "updated",
    conflict: "conflict",
    skip: "skipped",
    "deleted-here": "deleted-here",
    failed: "failed",
};

const NEEDS_CONTENT: ReadonlySet<Mode> = new Set(["create", "update", "conflict"]);
const DRY_RUN_ID = "dry-run:";
/** Target of a file the wiki refused: tried again only when the file changes or its page is written anyway. */
const REFUSED = "";
const attachmentHref = (id: string): string => `/api/attachments/${id}`;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const clip = (text: string, max: number): string => (codePointLength(text) > max ? Array.from(text).slice(0, max).join("") : text);
const depth = (page: CfPageSummary): number => page.ancestors?.length ?? 0;
/** Manual sibling order; Server reports "none" for pages never reordered, which then sort by title after the ordered ones. */
const position = (page: CfPageSummary): number => {
    const value = Number(page.extensions?.position);
    return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
};

class ConfluenceImport {
    private readonly client: ConfluenceClient;
    private readonly services: Services;
    private readonly actor: Actor;
    private readonly sources: ImportSources;
    private readonly dryRun: boolean;
    private readonly prefetch: number;
    private labels!: ImportLabels;
    private records = new Map<SourceKind, Map<string, SourceRecord>>();
    /** Selected pages by Confluence id, in tree order: parents before children, siblings in Confluence order. */
    private readonly items = new Map<string, Item>();
    private readonly byTitle = new Map<string, Item>();
    private readonly spaces = new Map<string, { id: string; homepageId?: string }>();
    /** Files of each page by Confluence page id: file name → address. */
    private readonly files = new Map<string, Map<string, string>>();
    /** Display names by user reference; undefined for users Confluence does not know. */
    private readonly users = new Map<string, string | undefined>();
    private readonly summary: ImportSummary = {
        pages: { created: 0, updated: 0, skipped: 0, conflict: 0, failed: 0, "deleted-here": 0, "removed-at-source": 0 },
        warnings: {},
        refusedFiles: {},
        unknownUsers: [],
    };

    constructor(private readonly options: ConfluenceImportOptions) {
        this.client = options.client;
        this.services = options.services;
        this.actor = options.actor;
        this.sources = new ImportSources(options.db, confluenceSource(this.client.url("/").href));
        this.dryRun = options.dryRun ?? false;
        this.prefetch = Math.max(1, options.prefetch ?? 4);
    }

    async run(): Promise<ImportSummary> {
        this.labels = this.options.labels ?? (await this.workspaceLabels());
        for (const kind of ["space", "page", "attachment"] as const) this.records.set(kind, await this.sources.all(kind));
        await this.select();
        await this.prepareSpaces();
        const targets = await this.loadTargets();
        await this.structure(targets);
        await this.pinHomePages();
        await this.uploadFiles();
        await this.writeContent();
        await this.reportRemoved(targets);
        this.summary.unknownUsers = [...this.users].filter(([, name]) => name === undefined).map(([key]) => key);
        return this.summary;
    }

    private async workspaceLabels(): Promise<ImportLabels> {
        const settings = settingsFor(this.options.db);
        await settings.ready;
        return IMPORT_LABELS[importLocale(settings.get("general.language"))];
    }

    // ---- selection

    private async select(): Promise<void> {
        const found = new Map<string, CfPageSummary>();
        const add = (page: CfPageSummary): void => {
            if (page.type === "page" && page.status === "current") found.set(page.id, page);
        };
        // A page that cannot be read is reported and the rest goes on; under an unreadable ancestor, children move up.
        const read = async (id: string, title = id): Promise<void> => {
            try {
                add(await this.client.page(id));
            } catch (error) {
                await this.emit({ ...newReport(id, title, ""), action: "failed", error: errorText(error) });
            }
        };
        const { spaces = [], pageIds = [], cql } = this.options.select;
        for (const key of spaces) for await (const page of this.client.spacePages(key)) add(page);
        await Promise.all(pageIds.map((id) => read(id)));
        if (cql) for await (const page of this.client.search(cql)) add(page);
        // Ancestors keep the tree whole; each listing carries the full chain, so one round finds them all.
        const missing = new Map([...found.values()].flatMap((page) => (page.ancestors ?? []).map((a): [string, string] => [a.id, a.title])).filter(([id]) => !found.has(id)));
        await Promise.all([...missing].map(([id, title]) => read(id, title)));

        const ordered = [...found.values()].sort((a, b) => depth(a) - depth(b) || position(a) - position(b) || a.title.localeCompare(b.title));
        const pages = this.records.get("page")!;
        for (const page of ordered) {
            const space = page.space?.key ?? "";
            const url = this.client.webUrl(page._links?.webui);
            const item: Item = { page, space, url, record: pages.get(page.id), replaced: [], mode: "skip", report: newReport(page.id, page.title, space, url) };
            this.items.set(page.id, item);
            this.byTitle.set(titleKey(space, page.title), item);
        }
    }

    // ---- spaces

    private async prepareSpaces(): Promise<void> {
        for (const key of new Set([...this.items.values()].map((item) => item.space))) {
            try {
                await this.prepareSpace(key);
            } catch (error) {
                // A space key taken by an archived space cannot be reused: the pages of this space fail, the others go on.
                const reason = error instanceof AppError && error.status === 409 ? `${errorText(error)}. Оберіть інший ключ простору (--target)` : errorText(error);
                for (const item of this.items.values()) if (item.space === key) this.fail(item, reason);
            }
        }
    }

    private async prepareSpace(key: string): Promise<void> {
        const source = await this.client.space(key);
        const record = this.records.get("space")!.get(key);
        const wanted = this.options.targets?.[key] ?? safeSpaceKey(key);
        let target = record && (await this.existingSpace(record.targetId));
        if (!target) {
            target = await this.existingSpace(wanted);
            if (target) await this.assertSameSource(target.id);
        }
        target ??= await this.createSpace(wanted, source.name, source.description?.plain?.value ?? "");
        if (!this.dryRun) await this.sources.save({ kind: "space", sourceId: key, targetId: target.id, sourceVersion: null, targetVersion: null, sourceUrl: this.client.webUrl(`/display/${encodeURIComponent(key)}`) });
        this.spaces.set(key, { id: target.id, homepageId: source.homepage?.id });
    }

    /** The same Confluence under another address (http/https, an alias, a new domain) would get a second copy of every page. */
    private async assertSameSource(spaceId: string): Promise<void> {
        const other = await this.options.db.one<{ source: string }>(
            `SELECT s.source FROM import_sources s JOIN pages p ON p.id = s.target_id
             WHERE s.kind = 'page' AND p.space_id = $1 AND s.source <> $2 LIMIT 1`,
            [spaceId, this.sources.source],
        );
        if (other) throw new Error(`Простір уже імпортовано з ${other.source.replace(/^confluence:/, "")}: запустіть імпорт з тією самою адресою Confluence`);
    }

    private existingSpace(idOrKey: string): Promise<Pick<SpaceDto, "id"> | undefined> {
        return this.services.getSpace(this.actor, idOrKey).catch((error: unknown) => {
            if (error instanceof AppError && error.status === 404) return undefined;
            throw error;
        });
    }

    private async createSpace(key: string, name: string, description: string): Promise<Pick<SpaceDto, "id">> {
        if (this.dryRun) return { id: `${DRY_RUN_ID}${key}` };
        return this.services.createSpace(this.actor, { key, name: clip(name.trim() || key, SPACE_NAME_MAX_CHARS), description: clip(description, SPACE_DESCRIPTION_MAX_CHARS) });
    }

    /** WikiRazom pages recorded by earlier runs of this source, deleted ones included. */
    private async loadTargets(): Promise<Map<string, TargetRow>> {
        const ids = [...this.records.get("page")!.values()].map((record) => record.targetId);
        const rows = await this.options.db.query<TargetRow>(
            `SELECT id, title, version, parent_id AS "parentId", space_id AS "spaceId", deleted_at IS NOT NULL AS deleted
             FROM pages WHERE id = ANY($1::text[])`,
            [ids],
        );
        return new Map(rows.map((row) => [row.id, row]));
    }

    // ---- pass 1: structure

    private async structure(targets: Map<string, TargetRow>): Promise<void> {
        for (const item of this.items.values()) {
            if (item.mode === "failed") continue;
            try {
                const target = item.record && targets.get(item.record.targetId);
                const spaceId = this.spaces.get(item.space)!.id;
                const parentId = this.parentOf(item, spaceId);
                if (target && !target.deleted) await this.keep(item, target, parentId, spaceId);
                else if (item.record && !this.options.recreateDeleted) item.mode = "deleted-here";
                else await this.create(item, parentId, spaceId);
            } catch (error) {
                this.fail(item, error);
            }
        }
    }

    private async keep(item: Item, target: TargetRow, parentId: string | null, spaceId: string): Promise<void> {
        const record = item.record!;
        item.target = target;
        item.targetId = target.id;
        item.spaceId = target.spaceId;
        item.baseVersion = target.version;
        item.editedHere = target.version !== record.targetVersion;
        item.mode = record.sourceVersion === item.page.version?.number ? "skip" : item.editedHere ? "conflict" : "update";
        // A page edited in WikiRazom keeps its place too: the people who changed it decide where it lives.
        if (target.parentId !== parentId && target.spaceId === spaceId && !item.editedHere) {
            if (!this.dryRun) await this.services.movePage(this.actor, target.id, { parentId });
            item.report.moved = true;
        }
    }

    private async create(item: Item, parentId: string | null, spaceId: string): Promise<void> {
        item.mode = "create";
        item.spaceId = spaceId;
        if (this.dryRun) {
            item.targetId = `${DRY_RUN_ID}${item.page.id}`;
            return;
        }
        const page = await this.services.createPage(this.actor, { spaceId, parentId, title: item.page.title, message: this.labels.revisionMessage });
        item.targetId = page.id;
        item.baseVersion = page.version;
        await this.sources.save({ kind: "page", sourceId: item.page.id, targetId: page.id, sourceVersion: null, targetVersion: page.version, sourceUrl: item.url });
    }

    /** The nearest imported ancestor that exists in this WikiRazom space, or the space root. */
    private parentOf(item: Item, spaceId: string): string | null {
        const ancestors = item.page.ancestors ?? [];
        for (let i = ancestors.length - 1; i >= 0; i--) {
            const parent = this.items.get(ancestors[i].id);
            if (parent?.targetId && parent.spaceId === spaceId) return parent.targetId;
        }
        return null;
    }

    /** A space home page created now is pinned, while the space has room; a later unpin by a person is kept. */
    private async pinHomePages(): Promise<void> {
        if (this.dryRun) return;
        for (const space of this.spaces.values()) {
            const home = space.homepageId ? this.items.get(space.homepageId) : undefined;
            if (home?.mode !== "create" || !home.targetId) continue;
            try {
                const pinned = (await this.services.getSpace(this.actor, space.id)).pinnedPageIds ?? [];
                if (pinned.length >= MAX_PINNED || pinned.includes(home.targetId)) continue;
                await this.services.updateSpace(this.actor, space.id, { pinnedPageIds: [...pinned, home.targetId], expectedPinnedPageIds: pinned });
            } catch (error) {
                // Someone changing the pins at the same moment must not stop the import.
                home.report.warnings.push({ code: "home-not-pinned", detail: errorText(error) });
            }
        }
    }

    // ---- pass 2: attachments

    /** Every live page's files are compared with Confluence: a new file version does not change the page version there. */
    private async uploadFiles(): Promise<void> {
        const stored = await this.storedAttachments();
        for (const item of this.items.values()) {
            if (!item.targetId || !(NEEDS_CONTENT.has(item.mode) || item.mode === "skip")) continue;
            try {
                await this.uploadPageFiles(item, stored);
            } catch (error) {
                this.fail(item, error);
            }
        }
    }

    private async uploadPageFiles(item: Item, stored: ReadonlyMap<string, string>): Promise<void> {
        const files = new Map<string, string>();
        this.files.set(item.page.id, files);
        const records = this.records.get("attachment")!;
        const rewrite = NEEDS_CONTENT.has(item.mode);
        const pending: CfAttachment[] = [];
        for await (const file of this.client.attachments(item.page.id)) {
            const record = records.get(file.id);
            const same = record?.sourceVersion === (file.version?.number ?? null);
            if (record && same && stored.get(record.targetId) === item.targetId) files.set(file.title, attachmentHref(record.targetId));
            else if (record && same && record.targetId === REFUSED && !rewrite) files.set(file.title, this.client.webUrl(file._links?.download));
            else pending.push(file);
        }
        if (!pending.length) return;
        // A new or changed file changes the page, even though Confluence kept the page version.
        if (item.mode === "skip") item.mode = item.editedHere ? "conflict" : "update";
        if (this.dryRun) {
            for (const file of pending) files.set(file.title, this.client.webUrl(file._links?.download));
            return;
        }
        const limit = maxUploadBytes();
        for await (const [file, download] of ahead(pending, this.prefetch, (f) => this.client.download(f, limit))) {
            try {
                if (download.status === "rejected") throw download.reason;
                const uploaded = await this.services.uploadAttachment(this.actor, item.targetId!, { fileName: file.title, mimeType: mediaType(file), data: download.value });
                const previous = records.get(file.id);
                if (previous && stored.get(previous.targetId) === item.targetId) item.replaced.push(previous.targetId);
                await this.sources.save({ kind: "attachment", sourceId: file.id, targetId: uploaded.id, sourceVersion: file.version?.number ?? null, targetVersion: null, sourceUrl: this.client.webUrl(file._links?.download) });
                files.set(file.title, uploaded.url);
                item.report.attachments.imported++;
            } catch (error) {
                // A refused file stays reachable: the page links to the original.
                item.report.attachments.refused.push({ fileName: file.title, reason: errorText(error) });
                files.set(file.title, this.client.webUrl(file._links?.download));
                // A refusal by the wiki (type, size, antivirus) is remembered; a network failure is tried again next run.
                if (error instanceof AppError) await this.sources.save({ kind: "attachment", sourceId: file.id, targetId: REFUSED, sourceVersion: file.version?.number ?? null, targetVersion: null, sourceUrl: this.client.webUrl(file._links?.download) });
            }
        }
    }

    /**
     * Recorded files still in the wiki, with the page that holds them. A file is reused only on that same page, so the
     * files of a deleted page never end up linked from the page recreated in its place.
     */
    private async storedAttachments(): Promise<Map<string, string>> {
        const ids = [...this.records.get("attachment")!.values()].map((record) => record.targetId);
        const rows = await this.options.db.query<{ id: string; pageId: string }>(
            `SELECT id, page_id AS "pageId" FROM attachments WHERE id = ANY($1::text[]) AND deleted_at IS NULL`,
            [ids],
        );
        return new Map(rows.map((row) => [row.id, row.pageId]));
    }

    /** Old versions of replaced files, once no live page links to them: a page that was not rewritten may still do. */
    private async dropReplaced(item: Item): Promise<void> {
        for (const id of item.replaced) {
            try {
                const linked = await this.options.db.one("SELECT 1 FROM pages WHERE deleted_at IS NULL AND position($1 IN content_md) > 0 LIMIT 1", [attachmentHref(id)]);
                if (!linked) await this.services.deleteAttachment(this.actor, id);
            } catch (error) {
                item.report.warnings.push({ code: "file-not-removed", detail: errorText(error) });
            }
        }
    }

    // ---- pass 3: text

    private async writeContent(): Promise<void> {
        const work = [...this.items.values()].filter((item) => NEEDS_CONTENT.has(item.mode));
        const fetched = ahead(work, this.prefetch, (item) => this.client.page(item.page.id))[Symbol.asyncIterator]();
        for (const item of this.items.values()) {
            if (NEEDS_CONTENT.has(item.mode)) {
                const next = await fetched.next();
                const [, page] = next.value as [Item, PromiseSettledResult<CfPage>];
                try {
                    if (page.status === "rejected") throw page.reason;
                    await this.writePage(item, page.value);
                } catch (error) {
                    this.fail(item, error);
                }
            }
            item.report.action = ACTION[item.mode];
            item.report.targetId = item.targetId ?? item.record?.targetId ?? null;
            await this.emit(item.report);
        }
    }

    private async writePage(item: Item, page: CfPage): Promise<void> {
        await this.resolveUsers(page);
        const converted = storageToMarkdown(page.body?.storage?.value ?? "", this.context(item));
        item.report.warnings.push(...converted.warnings);
        const contentMd = this.options.sourceNote ? `${this.sourceNote(item.url)}\n\n${converted.markdown}` : converted.markdown;
        const tags = this.tags(page, item);
        if (this.dryRun) {
            await this.options.onPreview?.({ sourceId: item.page.id, space: item.space, path: [...(page.ancestors ?? []).map((a) => a.title), page.title], markdown: contentMd });
            return;
        }
        const record: SourceRecord = {
            kind: "page",
            sourceId: item.page.id,
            targetId: item.targetId!,
            sourceVersion: page.version?.number ?? null,
            targetVersion: item.record?.targetVersion ?? item.baseVersion ?? null,
            sourceUrl: item.url,
            sourceAuthor: page.history?.createdBy?.displayName ?? "",
            sourceCreatedAt: page.history?.createdDate ?? null,
            sourceUpdatedAt: page.version?.when ?? null,
        };
        if (item.mode === "conflict") {
            await this.services.createProposal(this.actor, { kind: "edit", pageId: item.targetId!, baseVersion: item.baseVersion!, title: page.title, contentMd, rationale: `${this.labels.revisionMessage}: ${item.url}` });
        } else {
            const written = await this.services.updatePage(this.actor, item.targetId!, { baseVersion: item.baseVersion, title: page.title, contentMd, tags, message: this.labels.revisionMessage });
            record.targetVersion = written.version;
        }
        await this.sources.save(record);
        // A page in conflict keeps its text, which may still point at the old files.
        if (item.mode !== "conflict") await this.dropReplaced(item);
    }

    private context(item: Item): StorageContext {
        const lookup = (ref: PageRef): Item | undefined => this.byTitle.get(titleKey(ref.spaceKey ?? item.space, ref.title));
        const own = this.files.get(item.page.id) ?? new Map<string, string>();
        return {
            pageHref: (ref) => {
                const target = lookup(ref)?.targetId;
                return target ? `/p/${target}` : undefined;
            },
            sourcePageHref: (ref) => this.client.webUrl(`/display/${encodeURIComponent(ref.spaceKey ?? item.space)}/${encodeURIComponent(ref.title)}`),
            attachmentHref: (ref) => (ref.page ? this.files.get(lookup(ref.page)?.page.id ?? "") : own)?.get(ref.fileName),
            userName: (ref) => this.users.get(userKey(ref)),
            attachments: [...own].map(([fileName, href]) => ({ fileName, href })),
            sourceUrl: item.url,
            labels: this.labels,
            macros: this.options.macros,
        };
    }

    private sourceNote(url: string): string {
        return `> [!NOTE]\n> ${this.labels.sourceNote}: [${this.labels.original}](${url})`;
    }

    /** Labels as tags; one too long for a tag is reported instead of refusing the whole page. */
    private tags(page: CfPage, item: Item): string[] {
        const names = (page.metadata?.labels?.results ?? []).map((label) => label.name);
        for (const name of names.filter((n) => codePointLength(n) > MAX_TAG_CHARS)) item.report.warnings.push({ code: "label-dropped", detail: name });
        return names.filter((n) => codePointLength(n) <= MAX_TAG_CHARS);
    }

    /** Names of the people the page mentions, asked from Confluence once per person for the whole run. */
    private async resolveUsers(page: CfPage): Promise<void> {
        for (const user of [page.version?.by, page.history?.createdBy]) if (user) this.remember(user);
        const mentioned = [...(page.body?.storage?.value ?? "").matchAll(/<ri:user\b([^>]*)>/g)].map((m) => attrsOf(m[1])).filter((ref) => !this.users.has(userKey(ref)));
        await Promise.all(
            mentioned.map(async (ref) => {
                const user = await this.client.user(ref).catch(() => undefined);
                if (user) this.remember(user);
                if (!this.users.has(userKey(ref))) this.users.set(userKey(ref), undefined);
            }),
        );
    }

    private remember({ displayName, accountId, userKey: key, username }: CfUser): void {
        if (!displayName) return;
        if (accountId) this.users.set(userKey({ accountId }), displayName);
        if (key) this.users.set(userKey({ userKey: key }), displayName);
        if (username) this.users.set(userKey({ username }), displayName);
    }

    // ---- report

    /** Pages recorded from an imported space that Confluence no longer lists. They stay in WikiRazom. */
    private async reportRemoved(targets: Map<string, TargetRow>): Promise<void> {
        if (!this.options.select.spaces?.length) return;
        const spaceIds = new Set(this.options.select.spaces.map((key) => this.spaces.get(key)?.id));
        for (const record of this.records.get("page")!.values()) {
            const target = targets.get(record.targetId);
            if (this.items.has(record.sourceId) || !target || target.deleted || !spaceIds.has(target.spaceId)) continue;
            const space = [...this.spaces].find(([, s]) => s.id === target.spaceId)![0];
            await this.emit({ ...newReport(record.sourceId, target.title, space, record.sourceUrl), targetId: target.id, action: "removed-at-source" });
        }
    }

    private fail(item: Item, error: unknown): void {
        item.mode = "failed";
        item.report.error = errorText(error);
    }

    private async emit(report: PageReport): Promise<void> {
        this.summary.pages[report.action]++;
        for (const warning of report.warnings) this.summary.warnings[warning.code] = (this.summary.warnings[warning.code] ?? 0) + 1;
        for (const file of report.attachments.refused) this.summary.refusedFiles[file.reason] = (this.summary.refusedFiles[file.reason] ?? 0) + 1;
        await this.options.onPage?.(report);
    }
}

const titleKey = (space: string, title: string): string => `${space}\n${title}`;

const newReport = (sourceId: string, title: string, space: string, url = ""): PageReport => ({
    sourceId,
    url,
    title,
    space,
    targetId: null,
    action: "skipped",
    attachments: { imported: 0, refused: [] },
    warnings: [],
});

/** One key per person: Cloud account id, Server user key, or user name, in that order. */
const userKey = (ref: UserRef): string =>
    ref.accountId ? `accountId:${ref.accountId}` : ref.userKey ? `userKey:${ref.userKey}` : `username:${ref.username ?? ""}`;

function attrsOf(source: string): UserRef {
    const attr = (name: string): string | undefined => new RegExp(`\\bri:${name}="([^"]*)"`).exec(source)?.[1];
    return { accountId: attr("account-id"), userKey: attr("userkey"), username: attr("username") };
}

const mediaType = (file: CfAttachment): string => file.metadata?.mediaType ?? file.extensions?.mediaType ?? "application/octet-stream";

/**
 * Results of `load` in the order of `items`, at most `size` loads running ahead of the consumer. A failed load is
 * yielded as a rejected result, so one bad item does not stop the others.
 */
async function* ahead<T, R>(items: readonly T[], size: number, load: (item: T) => Promise<R>): AsyncGenerator<[T, PromiseSettledResult<R>]> {
    const settle = (item: T): Promise<PromiseSettledResult<R>> =>
        load(item).then(
            (value) => ({ status: "fulfilled", value }),
            (reason: unknown) => ({ status: "rejected", reason }),
        );
    const queue: Promise<PromiseSettledResult<R>>[] = [];
    let next = 0;
    for (const item of items) {
        while (next < items.length && queue.length < size) queue.push(settle(items[next++]));
        yield [item, await queue.shift()!];
    }
}
