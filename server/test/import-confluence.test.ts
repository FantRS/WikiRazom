/**
 * Confluence import end to end: a fake Confluence REST server, an in-memory database and the real services layer. The
 * scenario runs in order: first import, a repeat run, an update, an edit in the wiki that turns the next update into a
 * proposal, a move, a page removed in Confluence and one deleted in the wiki. All fixtures are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { ConfluenceClient } from "../src/import/confluence/client.js";
import { type ConfluenceImportOptions, importConfluence, type PagePreview, type PageReport } from "../src/import/confluence/run.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { FakeConfluence } from "./helpers/confluence-fake.js";

let db: Db;
let svc: Services;
let admin: Actor;
let fake: FakeConfluence;
let client: ConfluenceClient;
let baseUrl: string;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [id, "importer@test.local", "Імпорт", await hashPassword("import-pass-123")]);
    admin = { type: "user", id, name: "Імпорт", email: "importer@test.local", isAdmin: true };
    fake = new FakeConfluence();
    fake.users = [{ username: "olena", displayName: "Олена Коваль" }];
    baseUrl = await fake.start();
    client = new ConfluenceClient({ baseUrl, retryDelaysMs: [] });
}, 120_000);

afterAll(async () => {
    await fake?.stop();
    await db?.close();
});

async function runImport(options: Partial<ConfluenceImportOptions> = {}) {
    const reports: PageReport[] = [];
    const previews: PagePreview[] = [];
    const summary = await importConfluence({
        client,
        db,
        services: svc,
        actor: admin,
        select: { spaces: ["DOC"] },
        onPage: (report) => void reports.push(report),
        onPreview: (preview) => void previews.push(preview),
        ...options,
    });
    const byTitle = (title: string): PageReport => {
        const found = reports.find((report) => report.title === title);
        if (!found) throw new Error(`no report for ${title}`);
        return found;
    };
    return { summary, reports, previews, byTitle };
}

const fakePage = (id: string) => fake.pages.find((page) => page.id === id)!;

describe("Confluence import", () => {
    const ids: Record<string, string> = {};
    let spaceId: string;

    beforeAll(() => {
        fake.spaces.push({ key: "DOC", name: "Документація", description: "Інструкції команди", homepageId: "1" });
        fake.pages.push(
            { id: "1", space: "DOC", title: "Головна", labels: ["головна"], storage:
                    '<p>Почніть з <ac:link><ri:page ri:content-title="Інструкція" /></ac:link>, ' +
                    'нотатки: <ac:link><ri:attachment ri:filename="notes.txt"><ri:page ri:content-title="Інструкція" /></ri:attachment></ac:link>.</p>' },
            {
                id: "2",
                space: "DOC",
                title: "Інструкція",
                parentId: "1",
                position: 2,
                storage:
                    '<p>Файл: <ac:link><ri:attachment ri:filename="notes.txt" /></ac:link>, програма: <ac:link><ri:attachment ri:filename="setup.exe" /></ac:link>, ' +
                    'план: <ac:link><ri:attachment ri:filename="plan.txt" /></ac:link>.</p>' +
                    '<p>Питання до <ac:link><ri:user ri:userkey="key-olena" /></ac:link>.</p>',
            },
            { id: "3", space: "DOC", title: "Довідка", parentId: "1", position: 1, storage: "<p>Довідка, версія 1</p>" },
            { id: "4", space: "DOC", title: "Вкладена", parentId: "2", storage: "<p>Вкладена, версія 1</p>" },
        );
        fake.attachments.push(
            { id: "a1", pageId: "2", title: "notes.txt", data: Buffer.from("Нотатки"), mediaType: "text/plain" },
            { id: "a2", pageId: "2", title: "setup.exe", data: Buffer.from("MZ\u0000\u0001binary"), mediaType: "application/x-msdownload" },
            { id: "a3", pageId: "2", title: "plan.txt", data: Buffer.from("План"), mediaType: "text/plain" },
        );
    });

    it("creates the space, the tree, the text, tags and attachments", async () => {
        const { summary, reports, byTitle } = await runImport();
        expect(reports.map((r) => r.action)).toEqual(["created", "created", "created", "created"]);
        for (const report of reports) ids[report.sourceId] = report.targetId!;

        const space = await svc.getSpace(admin, "DOC");
        spaceId = space.id;
        expect(space).toMatchObject({ name: "Документація", description: "Інструкції команди", pinnedPageIds: [ids["1"]] });
        const tree = await svc.getTree(admin, spaceId);
        expect(tree.filter((n) => n.parentId === ids["1"]).map((n) => n.title)).toEqual(["Довідка", "Інструкція"]);
        expect(tree.find((n) => n.title === "Вкладена")?.parentId).toBe(ids["2"]);

        const home = await svc.getPage(admin, ids["1"]);
        expect(home.contentMd).toContain(`(/p/${ids["2"]})`);
        expect(home.tags).toEqual(["головна"]);

        const guide = await svc.getPage(admin, ids["2"]);
        const notes = (await svc.listAttachments(admin, ids["2"])).find((file) => file.fileName === "notes.txt")!;
        expect(guide.contentMd).toContain(`(/api/attachments/${notes.id})`);
        expect(home.contentMd).toContain(`(/api/attachments/${notes.id})`);
        expect(guide.contentMd).toContain(`${baseUrl}/download/attachments/2/setup.exe`);
        expect(guide.contentMd).toContain("Олена Коваль");
        expect(byTitle("Інструкція").attachments).toMatchObject({ imported: 2, refused: [{ fileName: "setup.exe" }] });
        expect(summary.refusedFiles).not.toEqual({});
        expect((await svc.listRevisions(admin, ids["2"]))[0].message).toBe("Імпорт з Confluence");
    });

    it("skips everything on a repeat run without changes", async () => {
        const before = await svc.getPage(admin, ids["2"]);
        const { reports } = await runImport();
        expect(reports.map((r) => r.action)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
        expect((await svc.getPage(admin, ids["2"])).version).toBe(before.version);
        expect(await svc.listAttachments(admin, ids["2"])).toHaveLength(2);
    });

    it("updates a page changed in Confluence", async () => {
        Object.assign(fakePage("4"), { version: 2, storage: "<p>Вкладена, версія 2</p>" });
        const { byTitle } = await runImport();
        expect(byTitle("Вкладена").action).toBe("updated");
        expect((await svc.getPage(admin, ids["4"])).contentMd).toContain("версія 2");
    });

    it("takes a new file version on a page Confluence did not change, keeping the old file while another page links to it", async () => {
        const fileIds = async (name: string) => (await svc.listAttachments(admin, ids["2"])).filter((f) => f.fileName === name).map((f) => f.id);
        const [oldNotes] = await fileIds("notes.txt");
        for (const id of ["a1", "a3"]) Object.assign(fake.attachments.find((a) => a.id === id)!, { version: 2, data: Buffer.from(`Версія 2 ${id}`) });

        const { byTitle } = await runImport();
        expect(byTitle("Інструкція")).toMatchObject({ action: "updated", attachments: { imported: 2 } });
        expect(byTitle("Головна").action).toBe("skipped");
        const notes = await fileIds("notes.txt");
        expect(notes).toHaveLength(2);
        expect(notes).toContain(oldNotes);
        expect(await fileIds("plan.txt")).toHaveLength(1);
        const newNotes = notes.find((id) => id !== oldNotes)!;
        expect((await svc.getPage(admin, ids["2"])).contentMd).toContain(`(/api/attachments/${newNotes})`);
        expect((await svc.getPage(admin, ids["1"])).contentMd).toContain(`(/api/attachments/${oldNotes})`);

        expect((await runImport()).reports.every((r) => r.action === "skipped")).toBe(true);
    });

    it("offers a proposal instead of overwriting a page edited in the wiki", async () => {
        const local = await svc.getPage(admin, ids["3"]);
        await svc.updatePage(admin, ids["3"], { baseVersion: local.version, contentMd: "Довідка, правка у вікі" });
        Object.assign(fakePage("3"), { version: 2, storage: "<p>Довідка, версія 2</p>" });

        const { byTitle } = await runImport();
        expect(byTitle("Довідка").action).toBe("conflict");
        expect((await svc.getPage(admin, ids["3"])).contentMd).toContain("правка у вікі");
        const [proposal] = await svc.listProposals(admin, { pageId: ids["3"], status: "open" });
        expect((await svc.getProposal(admin, proposal.id)).contentMd).toContain("версія 2");

        const again = await runImport();
        expect(again.byTitle("Довідка").action).toBe("skipped");
        expect(await svc.listProposals(admin, { pageId: ids["3"], status: "open" })).toHaveLength(1);
    });

    it("moves a page whose parent changed in Confluence", async () => {
        fakePage("4").parentId = "1";
        const { byTitle } = await runImport();
        expect(byTitle("Вкладена")).toMatchObject({ action: "skipped", moved: true });
        expect((await svc.getPage(admin, ids["4"])).parentId).toBe(ids["1"]);
    });

    it("reports a page removed in Confluence and leaves it in the wiki", async () => {
        fake.pages = fake.pages.filter((page) => page.id !== "4");
        const { byTitle } = await runImport();
        expect(byTitle("Вкладена")).toMatchObject({ action: "removed-at-source", targetId: ids["4"] });
        expect((await svc.getPage(admin, ids["4"])).title).toBe("Вкладена");
    });

    it("keeps a page deleted in the wiki deleted, unless asked to recreate it", async () => {
        await svc.deletePage(admin, ids["3"]);
        expect((await runImport()).byTitle("Довідка").action).toBe("deleted-here");

        const recreated = (await runImport({ recreateDeleted: true })).byTitle("Довідка");
        expect(recreated.action).toBe("created");
        expect(recreated.targetId).not.toBe(ids["3"]);
        expect((await svc.getPage(admin, recreated.targetId!)).contentMd).toContain("версія 2");
    });

    it("gives a recreated page its own copies of the files", async () => {
        await svc.deletePage(admin, ids["2"]);
        const recreated = (await runImport({ recreateDeleted: true })).byTitle("Інструкція");
        const files = await svc.listAttachments(admin, recreated.targetId!);
        expect(files.map((f) => f.fileName).sort()).toEqual(["notes.txt", "plan.txt"]);
        const page = await svc.getPage(admin, recreated.targetId!);
        for (const file of files) expect(page.contentMd).toContain(`(/api/attachments/${file.id})`);
    });

    it("refuses to import the same Confluence under another address", async () => {
        const alias = new ConfluenceClient({ baseUrl: baseUrl.replace("127.0.0.1", "localhost"), retryDelaysMs: [] });
        const { reports } = await runImport({ client: alias });
        expect(reports.length).toBeGreaterThan(0);
        for (const report of reports) expect(report).toMatchObject({ action: "failed", error: expect.stringContaining("тією самою адресою") });
    });
});

describe("Confluence import selection", () => {
    beforeAll(() => {
        fake.spaces.push({ key: "SEL", name: "Вибірка" }, { key: "~dry.run", name: "Особистий" });
        fake.pages.push(
            { id: "s1", space: "SEL", title: "Корінь" },
            { id: "s2", space: "SEL", title: "Розділ", parentId: "s1" },
            { id: "s3", space: "SEL", title: "Стаття", parentId: "s2", storage: "<p>Стаття</p>" },
            { id: "s4", space: "SEL", title: "Інша", position: "none" },
            { id: "s5", space: "SEL", title: "Аркуш", position: "none" },
            { id: "s6", space: "SEL", title: "Ярлик", position: 0 },
            { id: "d1", space: "~dry.run", title: "Чернетка", storage: '<p>Див. <ac:link><ri:page ri:content-title="Друга" /></ac:link></p>' },
            { id: "d2", space: "~dry.run", title: "Друга", parentId: "d1" },
        );
    });

    it("imports listed pages with their ancestors only", async () => {
        const { reports } = await runImport({ select: { pageIds: ["s3", "missing"] } });
        expect(reports.map((r) => [r.title, r.action])).toEqual([["missing", "failed"], ["Корінь", "created"], ["Розділ", "created"], ["Стаття", "created"]]);
        expect((await svc.getTree(admin, (await svc.getSpace(admin, "SEL")).id)).map((n) => n.title).sort()).toEqual(["Корінь", "Розділ", "Стаття"]);
    });

    it("puts manually ordered siblings first, then the rest by title", async () => {
        const { reports } = await runImport({ select: { spaces: ["SEL"] }, dryRun: true });
        expect(reports.filter((r) => ["s1", "s4", "s5", "s6"].includes(r.sourceId)).map((r) => r.title)).toEqual(["Ярлик", "Аркуш", "Інша", "Корінь"]);
    });

    it("writes nothing on a dry run and returns the converted pages", async () => {
        const { reports, previews } = await runImport({ select: { spaces: ["~dry.run"] }, dryRun: true, sourceNote: true });
        expect(reports.map((r) => r.action)).toEqual(["created", "created"]);
        await expect(svc.getSpace(admin, "dryrun")).rejects.toMatchObject({ status: 404 });
        expect(await db.query("SELECT 1 FROM import_sources WHERE source_id IN ('~dry.run', 'd1', 'd2')")).toEqual([]);
        expect(previews.map((p) => p.path)).toEqual([["Чернетка"], ["Чернетка", "Друга"]]);
        expect(previews[0].markdown).toMatch(/^> \[!NOTE\]\n> Імпортовано з Confluence: \[Оригінал\]\(http/);
        expect(previews[0].markdown).toContain("(/p/dry-run:d2)");
    });

    it("fails only the pages of a space whose key belongs to an archived space", async () => {
        fake.spaces.push({ key: "ARC", name: "Архів" });
        fake.pages.push({ id: "r1", space: "ARC", title: "Стара сторінка" });
        const archived = await svc.createSpace(admin, { key: "ARC", name: "Архів" });
        await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [archived.id]);

        const { reports } = await runImport({ select: { spaces: ["ARC", "SEL"] } });
        expect(reports.find((r) => r.sourceId === "r1")).toMatchObject({ action: "failed", error: expect.stringContaining("--target") });
        expect(reports.filter((r) => r.space === "SEL").every((r) => r.action !== "failed")).toBe(true);
    });

    it("puts a new child of a page moved to another space at that space's root", async () => {
        fake.spaces.push({ key: "OLD", name: "Старий" }, { key: "NEW", name: "Новий" });
        fake.pages.push({ id: "o1", space: "OLD", title: "Батько" });
        await runImport({ select: { spaces: ["OLD"] } });
        fakePage("o1").space = "NEW";
        fake.pages.push({ id: "o2", space: "NEW", title: "Дитина", parentId: "o1" });

        const child = (await runImport({ select: { spaces: ["NEW"] } })).byTitle("Дитина");
        expect(child.action).toBe("created");
        const page = await svc.getPage(admin, child.targetId!);
        expect(page).toMatchObject({ spaceKey: "NEW", parentId: null });
    });
});
