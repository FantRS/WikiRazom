import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;

/** Unique, alphanumeric suffix so keys, names and emails never collide inside the shared database. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const who = (a: Actor): { type: "user" | "agent"; id: string } => ({ type: a.type, id: a.id });

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [id, "admin@test.local", "Адмін", await hashPassword("admin-pass-123")],
    );
    admin = { type: "user", id, name: "Адмін", email: "admin@test.local", isAdmin: true };
}, 60_000);

afterAll(async () => {
    await db.close();
});

// ---- fixtures ----------------------------------------------------------------

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@test.local`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

interface AgentCtx {
    actor: Actor;
    id: string;
    tokenId: string;
}

async function makeAgent(opts: { maxLevel?: Level; spaceIds?: string[] | null; pageIds?: string[] | null } = {}): Promise<AgentCtx> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const { token, info } = await svc.createToken(admin, ag.id, {
        name: "main",
        maxLevel: opts.maxLevel ?? "edit",
        spaceIds: opts.spaceIds ?? null,
        pageIds: opts.pageIds ?? null,
    });
    const actor = await agentFromToken(db, token);
    if (!actor) throw new Error("token did not resolve");
    return { actor, id: ag.id, tokenId: info.id };
}

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("SP"), name: uid("Простір") });
}

async function page(spaceId: string, title: string, contentMd = "", parentId: string | null = null) {
    return svc.createPage(admin, { spaceId, parentId, title, contentMd });
}

async function group(members: { type: "user" | "agent"; id: string }[] = []): Promise<string> {
    const g = await svc.createGroup(admin, { name: uid("Група") });
    if (members.length) await svc.setGroupMembers(admin, g.id, members);
    return g.id;
}

function grant(resourceType: "space" | "page", resourceId: string, principal: { type: "user" | "agent" | "group"; id: string }, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: principal.type, principalId: principal.id, level });
}

// ---- permissions ---------------------------------------------------------------

describe("permissions", () => {
    it("denies a new agent everything by default", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Секретний план", "нічого не видно");
        const ag = await makeAgent();

        expect((await svc.listSpaces(ag.actor)).map((s) => s.id)).not.toContain(sp.id);
        await expect(svc.getSpace(ag.actor, sp.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(ag.actor, pg.id)).rejects.toMatchObject({ status: 404 });
        await flushSearchIndex();
        expect(await svc.search(ag.actor, "Секретний")).toEqual([]);
    });

    it("gives read to members of a group granted on a space", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Командна сторінка");
        const member = await human();
        const outsider = await human();
        const bot = await makeAgent();
        const gid = await group([{ type: "user", id: member.id }, { type: "agent", id: bot.id }]);
        await grant("space", sp.id, { type: "group", id: gid }, "read");

        expect((await svc.getPage(member, pg.id)).level).toBe("read");
        expect((await svc.getPage(bot.actor, pg.id)).level).toBe("read");
        await expect(svc.getPage(outsider, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("lets a direct grant beat a group grant on the same node", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Пряме проти групи");
        const u = await human();
        await grant("space", sp.id, { type: "group", id: await group([{ type: "user", id: u.id }]) }, "edit");
        await grant("space", sp.id, who(u), "read");

        expect((await svc.getPage(u, pg.id)).level).toBe("read");
        await expect(svc.updatePage(u, pg.id, { baseVersion: 1, title: "Зміна" })).rejects.toMatchObject({ status: 403 });
    });

    it("hides a whole subtree behind an explicit none, even with space read", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "read");
        const parent = await page(sp.id, "Розділ");
        const child = await page(sp.id, "Підсторінка", "", parent.id);
        const grandchild = await page(sp.id, "Глибше", "", child.id);
        const sibling = await page(sp.id, "Поруч");
        await grant("page", parent.id, who(u), "none");

        await expect(svc.getPage(u, parent.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(u, child.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(u, grandchild.id)).rejects.toMatchObject({ status: 404 });
        expect((await svc.getPage(u, sibling.id)).level).toBe("read");
    });

    it("takes the highest of two group grants on the same node", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Дві групи");
        const u = await human();
        const g1 = await group([{ type: "user", id: u.id }]);
        const g2 = await group([{ type: "user", id: u.id }]);
        await grant("page", pg.id, { type: "group", id: g1 }, "read");
        await grant("page", pg.id, { type: "group", id: g2 }, "edit");

        expect((await svc.getPage(u, pg.id)).level).toBe("edit");
    });

    it("gives the page owner edit even after space access drops to read", async () => {
        const sp = await space();
        const author = await human();
        const other = await human();
        await grant("space", sp.id, who(author), "edit");
        await grant("space", sp.id, who(other), "read");
        const pg = await svc.createPage(author, { spaceId: sp.id, title: "Моя сторінка", contentMd: "a" });
        expect(pg.owner?.id).toBe(author.id);

        await grant("space", sp.id, who(author), "read");
        expect((await svc.getPage(author, pg.id)).level).toBe("edit");
        expect((await svc.updatePage(author, pg.id, { baseVersion: 1, contentMd: "b" })).version).toBe(2);
        await expect(svc.updatePage(other, pg.id, { baseVersion: 2, contentMd: "c" })).rejects.toMatchObject({ status: 403 });
    });

    it("caps an agent at the token maxLevel even when its grant is edit", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Тільки читання");
        const ag = await makeAgent({ maxLevel: "read" });
        await grant("space", sp.id, { type: "agent", id: ag.id }, "edit");

        expect((await svc.getPage(ag.actor, pg.id)).level).toBe("read");
        await expect(svc.updatePage(ag.actor, pg.id, { baseVersion: 1, title: "Ні" })).rejects.toMatchObject({ status: 403 });
    });

    it("limits a page-scoped token to its subtree", async () => {
        const sp = await space();
        const root = await page(sp.id, "Гілка");
        const child = await page(sp.id, "Дитина", "", root.id);
        const other = await page(sp.id, "Інша гілка");
        const ag = await makeAgent({ pageIds: [root.id] });
        await grant("space", sp.id, { type: "agent", id: ag.id }, "edit");

        expect((await svc.getPage(ag.actor, child.id)).level).toBe("edit");
        expect((await svc.getPage(ag.actor, root.id)).level).toBe("edit");
        await expect(svc.getPage(ag.actor, other.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.createPage(ag.actor, { spaceId: sp.id, title: "На верхньому рівні" })).rejects.toMatchObject({ status: 403 });
    });

    it("excludes spaces outside the token spaceIds", async () => {
        const s1 = await space();
        const s2 = await space();
        const p2 = await page(s2.id, "У другому просторі");
        const ag = await makeAgent({ spaceIds: [s1.id] });
        await grant("space", s1.id, { type: "agent", id: ag.id }, "read");
        await grant("space", s2.id, { type: "agent", id: ag.id }, "read");

        const visible = (await svc.listSpaces(ag.actor)).map((s) => s.id);
        expect(visible).toContain(s1.id);
        expect(visible).not.toContain(s2.id);
        await expect(svc.getPage(ag.actor, p2.id)).rejects.toMatchObject({ status: 404 });
    });

    it("returns a tree where unreadable parents are shown as roots", async () => {
        const sp = await space();
        const parent = await page(sp.id, "Закритий батько");
        const child = await page(sp.id, "Відкрита дитина", "", parent.id);
        const u = await human();
        await grant("page", child.id, who(u), "read");

        const tree = await svc.getTree(u, sp.id);
        expect(tree.map((n) => n.id)).toEqual([child.id]);
        expect(tree[0].parentId).toBeNull();
    });

    it("soft-deletes a page together with its subtree", async () => {
        const sp = await space();
        const root = await page(sp.id, "Видаляємо");
        const kid = await page(sp.id, "Дочірня", "", root.id);
        await svc.deletePage(admin, root.id);

        await expect(svc.getPage(admin, root.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(admin, kid.id)).rejects.toMatchObject({ status: 404 });
    });

    it("refuses to move a page into its own subtree", async () => {
        const sp = await space();
        const root = await page(sp.id, "Корінь переносу");
        const kid = await page(sp.id, "Нащадок", "", root.id);
        await expect(svc.movePage(admin, root.id, { parentId: kid.id })).rejects.toMatchObject({ status: 400 });
        await expect(svc.movePage(admin, root.id, { parentId: root.id })).rejects.toMatchObject({ status: 400 });
    });

    it("forbids admin methods for agents and non-admin users", async () => {
        const ag = await makeAgent();
        const u = await human();
        await expect(svc.listUsers(ag.actor)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listAudit(ag.actor)).rejects.toMatchObject({ status: 403 });
        await expect(svc.directory(ag.actor)).rejects.toMatchObject({ status: 403 });
        await expect(svc.createSpace(ag.actor, { key: uid("X"), name: "x" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createSpace(u, { key: uid("Y"), name: "y" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createGroup(u, { name: uid("G") })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createToken(u, ag.id, { name: "t", maxLevel: "read" })).rejects.toMatchObject({ status: 403 });
        expect((await svc.directory(u)).users.length).toBeGreaterThan(0);
    });

    it("does not allow changing the everyone group membership", async () => {
        await expect(svc.setGroupMembers(admin, "everyone", [])).rejects.toMatchObject({ status: 400 });
    });
});

// ---- pages, revisions -----------------------------------------------------------

describe("pages and revisions", () => {
    it("rejects a stale baseVersion and supports diff and restore", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Дока", "рядок 1\n\nрядок 2");

        const v2 = await svc.updatePage(admin, pg.id, { baseVersion: 1, contentMd: "рядок 1\n\nзмінено", message: "правка" });
        expect(v2.version).toBe(2);
        await expect(svc.updatePage(admin, pg.id, { baseVersion: 1, contentMd: "пізно" })).rejects.toMatchObject({ status: 409 });
        const v3 = await svc.updatePage(admin, pg.id, { baseVersion: 2, contentMd: "рядок 1\n\nзмінено\n\nтретій" });
        expect(v3.version).toBe(3);

        const revs = await svc.listRevisions(admin, pg.id);
        expect(revs.map((r) => r.version)).toEqual([3, 2, 1]);
        expect(revs[1].message).toBe("правка");

        const d = await svc.diff(admin, pg.id, 1, 2);
        expect(d.filter((l) => l.op !== "same")).toHaveLength(2);
        expect(d).toEqual(expect.arrayContaining([
            { op: "same", text: "рядок 1" },
            { op: "del", text: "рядок 2" },
            { op: "add", text: "змінено" },
        ]));

        const restored = await svc.restoreRevision(admin, pg.id, 1);
        expect(restored.version).toBe(4);
        expect(restored.contentMd).toBe("рядок 1\n\nрядок 2");
        expect((await svc.listRevisions(admin, pg.id))[0].message).toBe("Відновлено з версії 1");
        expect((await svc.getRevision(admin, pg.id, 2)).contentMd).toBe("рядок 1\n\nзмінено");
    });

    it("moves pages, reports breadcrumbs and exports readable pages with safe paths", async () => {
        const sp = await space();
        const root = await page(sp.id, "Вступ", "привіт");
        const kid = await page(sp.id, "Деталі/назва", "тіло", root.id);
        expect((await svc.getPage(admin, kid.id)).breadcrumbs).toEqual([{ id: root.id, title: "Вступ" }]);

        const moved = await svc.movePage(admin, kid.id, { parentId: null });
        expect(moved.parentId).toBeNull();
        expect(moved.breadcrumbs).toEqual([]);

        await svc.movePage(admin, kid.id, { parentId: root.id });
        const files = await svc.exportSpace(admin, sp.id);
        expect(files.map((f) => f.path)).toEqual(expect.arrayContaining(["Вступ.md", "Вступ/Деталі-назва.md"]));
        expect(files.find((f) => f.path === "Вступ.md")?.contentMd).toBe("# Вступ\n\nпривіт");
    });

    it("tracks staleness and clears it on verify", async () => {
        const sp = await space();
        const reader = await human();
        await grant("space", sp.id, who(reader), "read");
        const pg = await svc.createPage(admin, { spaceId: sp.id, title: "Регламент", contentMd: "v1", reviewIntervalDays: 7 });
        await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [pg.id]);

        expect((await svc.getPage(admin, pg.id)).stale).toBe(true);
        expect((await svc.listStale(admin, { spaceId: sp.id })).map((p) => p.id)).toContain(pg.id);

        await expect(svc.verifyPage(reader, pg.id, { baseVersion: 1 })).rejects.toMatchObject({ status: 403 });
        const verified = await svc.verifyPage(admin, pg.id, { baseVersion: 1 });
        expect(verified.stale).toBe(false);
        expect(verified.verifiedAt).not.toBeNull();
        expect((await svc.listStale(admin, { spaceId: sp.id })).map((p) => p.id)).not.toContain(pg.id);
    });
});

// ---- proposals --------------------------------------------------------------------

describe("proposals", () => {
    it("routes agent edits through review and keeps the agent as revision author", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const pg = await svc.createPage(editor, { spaceId: sp.id, title: "Політика", contentMd: "старий текст" });
        const ag = await makeAgent();
        await grant("page", pg.id, { type: "agent", id: ag.id }, "propose");

        const prop = await svc.createProposal(ag.actor, {
            kind: "edit",
            pageId: pg.id,
            baseVersion: 1,
            title: "Політика",
            contentMd: "новий текст",
            rationale: "оновлення",
        });
        expect(prop.status).toBe("open");
        expect(prop.currentVersion).toBe(1);
        await expect(svc.updatePage(ag.actor, pg.id, { baseVersion: 1, contentMd: "напряму" })).rejects.toMatchObject({ status: 403 });

        const withDiff = await svc.getProposal(editor, prop.id);
        expect(withDiff.diff).toEqual(expect.arrayContaining([
            { op: "del", text: "старий текст" },
            { op: "add", text: "новий текст" },
        ]));

        const accepted = await svc.acceptProposal(editor, prop.id, { note: "ок" });
        expect(accepted.status).toBe("accepted");
        expect(accepted.resultPageId).toBe(pg.id);
        expect((await svc.getPage(editor, pg.id)).contentMd).toBe("новий текст");

        const top = (await svc.listRevisions(editor, pg.id))[0];
        expect(top.author).toEqual({ type: "agent", id: ag.id, name: ag.actor.name });
        expect(top.message).toContain("Прийнято пропозицію");
    });

    it("reports a stale proposal as 409 unless forced", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const pg = await svc.createPage(editor, { spaceId: sp.id, title: "Стейл", contentMd: "база" });
        const ag = await makeAgent();
        await grant("page", pg.id, { type: "agent", id: ag.id }, "propose");

        const stale = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "від агента" });
        await svc.updatePage(editor, pg.id, { baseVersion: 1, contentMd: "людська правка" });

        await expect(svc.acceptProposal(editor, stale.id)).rejects.toMatchObject({ status: 409 });
        expect((await svc.getProposal(editor, stale.id)).status).toBe("open");

        const forced = await svc.acceptProposal(editor, stale.id, { force: true });
        expect(forced.status).toBe("accepted");
        expect((await svc.getPage(editor, pg.id)).contentMd).toBe("від агента");
    });

    it("creates a page when a create proposal is accepted, owned by the reviewer", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const parent = await svc.createPage(editor, { spaceId: sp.id, title: "Батько", contentMd: "" });
        const ag = await makeAgent();
        await grant("page", parent.id, { type: "agent", id: ag.id }, "propose");

        const prop = await svc.createProposal(ag.actor, {
            kind: "create",
            spaceId: sp.id,
            parentId: parent.id,
            title: "Додаток",
            contentMd: "нова сторінка",
        });
        const accepted = await svc.acceptProposal(editor, prop.id);
        expect(accepted.resultPageId).toBeTruthy();

        const created = await svc.getPage(editor, accepted.resultPageId as string);
        expect(created.title).toBe("Додаток");
        expect(created.parentId).toBe(parent.id);
        expect(created.createdBy).toEqual({ type: "agent", id: ag.id, name: ag.actor.name });
        expect(created.owner?.id).toBe(editor.id);
    });

    it("a human who may only propose gets no edit on a page their accepted create proposal made", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const parent = await svc.createPage(editor, { spaceId: sp.id, title: "Батько людини", contentMd: "" });
        const proposer = await human();
        await grant("page", parent.id, who(proposer), "propose");

        const prop = await svc.createProposal(proposer, {
            kind: "create",
            spaceId: sp.id,
            parentId: parent.id,
            title: "Пропозиція людини",
            contentMd: "текст",
        });
        const accepted = await svc.acceptProposal(editor, prop.id);
        const created = await svc.getPage(editor, accepted.resultPageId as string);

        // The proposer is recorded as the creator, but ownership goes to the reviewer: no creator-owner edit for the proposer.
        expect(created.createdBy).toEqual({ type: "user", id: proposer.id, name: proposer.name });
        expect(created.owner?.id).toBe(editor.id);
        await expect(svc.getPage(proposer, created.id)).resolves.toMatchObject({ id: created.id });
        await expect(svc.updatePage(proposer, created.id, { baseVersion: created.version, contentMd: "обхід рецензії" })).rejects.toMatchObject({
            status: 403,
        });
    });

    it("keeps reviews to editors, hides proposals from strangers, and lets authors withdraw", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const pg = await svc.createPage(editor, { spaceId: sp.id, title: "Рев'ю", contentMd: "x" });
        const ag = await makeAgent();
        await grant("page", pg.id, { type: "agent", id: ag.id }, "propose");
        const stranger = await human();

        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "y" });
        await expect(svc.acceptProposal(ag.actor, prop.id)).rejects.toMatchObject({ status: 403 });
        await expect(svc.getProposal(stranger, prop.id)).rejects.toMatchObject({ status: 404 });
        expect((await svc.listProposals(stranger)).map((p) => p.id)).not.toContain(prop.id);
        expect((await svc.listProposals(editor, { pageId: pg.id })).map((p) => p.id)).toContain(prop.id);

        const withdrawn = await svc.withdrawProposal(ag.actor, prop.id);
        expect(withdrawn.status).toBe("withdrawn");
        await expect(svc.rejectProposal(editor, prop.id)).rejects.toMatchObject({ status: 400 });
    });

    it("records agent mutations in the audit log with the token id", async () => {
        const sp = await space();
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const pg = await svc.createPage(editor, { spaceId: sp.id, title: "Аудит", contentMd: "x" });
        const ag = await makeAgent();
        await grant("page", pg.id, { type: "agent", id: ag.id }, "propose");

        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "z" });
        const entries = await svc.listAudit(admin, { actorId: ag.id });
        const hit = entries.find((e) => e.action === "proposal.create" && e.resourceId === prop.id);
        expect(hit?.tokenId).toBe(ag.tokenId);
        expect(hit?.actorName).toBe(ag.actor.name);
    });
});

// ---- search -------------------------------------------------------------------------

await flushSearchIndex();
describe("search", () => {
    it("returns only readable pages and matches Ukrainian text", async () => {
        const visible = await space();
        const hidden = await space();
        const reader = await human();
        await grant("space", visible.id, who(reader), "read");
        const readable = await page(visible.id, "Інструкція з відпустки", "Інструкція для співробітників щодо відпусток.");
        const secret = await page(hidden.id, "Інструкція з безпеки", "Закрита інструкція");

        await flushSearchIndex();
        const hits = await svc.search(reader, "інструкція", { limit: 50 });
        const ids = hits.map((h) => h.pageId);
        expect(ids).toContain(readable.id);
        expect(ids).not.toContain(secret.id);
        const mine = hits.find((h) => h.pageId === readable.id);
        expect(mine?.snippet).toContain("Інструкція");
        expect(mine?.spaceId).toBe(visible.id);

        await flushSearchIndex();
        expect((await svc.search(admin, "інструкція", { limit: 50 })).map((h) => h.pageId)).toContain(secret.id);
        await flushSearchIndex();
        expect(await svc.search(reader, "   ")).toEqual([]);
    });
});

// ---- comments, grants, admin -----------------------------------------------------------

describe("comments and grants", () => {
    it("lets commenters comment and only authors or editors resolve", async () => {
        const sp = await space();
        const commenter = await human();
        const editor = await human();
        await grant("space", sp.id, who(commenter), "comment");
        await grant("space", sp.id, who(editor), "edit");
        const pg = await page(sp.id, "Коментарі", "текст");

        const c = await svc.addComment(commenter, pg.id, "Варто уточнити");
        expect(c.author.id).toBe(commenter.id);
        await expect(svc.resolveComment(editor, c.id, true)).resolves.toMatchObject({ resolved: true });
        await expect(svc.resolveComment(await human(), c.id, false)).rejects.toMatchObject({ status: 404 });
    });

    it("lets a page admin list and remove grants, and reports effective levels", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Гранти");
        const u = await human();
        const g = await grant("page", pg.id, who(u), "comment");
        expect((await svc.listGrants(admin, "page", pg.id)).map((x) => x.id)).toContain(g.id);
        expect(g.principalName).toBeTruthy();
        expect((await svc.effectiveLevel(admin, { principalType: "user", principalId: u.id, resourceType: "page", resourceId: pg.id })).level).toBe("comment");

        await svc.removeGrant(admin, g.id);
        expect((await svc.effectiveLevel(admin, { principalType: "user", principalId: u.id, resourceType: "page", resourceId: pg.id })).level).toBe("none");
    });

    it("issues tokens without storing or logging their plaintext", async () => {
        const ag = await svc.createAgent(admin, { name: uid("audit-agent") });
        const { token, info } = await svc.createToken(admin, ag.id, { name: "log", maxLevel: "read" });
        expect(token.startsWith("wrz_")).toBe(true);
        const entries = await svc.listAudit(admin, { resourceId: info.id });
        expect(entries.map((e) => e.action)).toContain("token.create");
        expect(JSON.stringify(entries)).not.toContain(token);
    });
});

// ---- review fixes: deny semantics (F1), verification reset, no-op saves ----------

describe("deny semantics: the most specific rule wins", () => {
    it("closes a subtree with none, and a more specific grant below re-opens it for that actor", async () => {
        const sp = await space();
        const root = await page(sp.id, "Розділ");
        const closed = await page(sp.id, "Закрита гілка", "", root.id);
        const inner = await page(sp.id, "Внутрішня", "", closed.id);
        const reopened = await page(sp.id, "Знову відкрита", "", inner.id);
        const u = await human();
        await grant("space", sp.id, who(u), "edit");
        await grant("page", closed.id, who(u), "none");
        await grant("page", reopened.id, who(u), "read");

        expect((await svc.getPage(u, root.id)).level).toBe("edit");
        await expect(svc.getPage(u, closed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(u, inner.id)).rejects.toMatchObject({ status: 404 });
        expect((await svc.getPage(u, reopened.id)).level).toBe("read");
        const lvl = await svc.effectiveLevel(admin, { principalType: "user", principalId: u.id, resourceType: "page", resourceId: inner.id });
        expect(lvl.level).toBe("none");
    });

    it("lets a direct grant override a group deny on the same node", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Група заборонена");
        const u = await human();
        await grant("page", pg.id, { type: "group", id: await group([{ type: "user", id: u.id }]) }, "none");
        await grant("page", pg.id, who(u), "read");
        expect((await svc.getPage(u, pg.id)).level).toBe("read");
    });

    it("does not give the owner edit on a page explicitly denied to them", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "edit");
        const pg = await svc.createPage(u, { spaceId: sp.id, title: "Моя сторінка" });
        await grant("page", pg.id, who(u), "none");
        await expect(svc.getPage(u, pg.id)).rejects.toMatchObject({ status: 404 });
    });
});

describe("verification and no-op saves", () => {
    it("clears verification when the text changes but keeps it for metadata-only changes", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Інструкція з перевіркою", "Крок 1");
        await svc.verifyPage(admin, pg.id, { baseVersion: pg.version });
        const tagged = await svc.updatePage(admin, pg.id, { baseVersion: pg.version, tags: ["hr"] });
        expect(tagged.verifiedAt).not.toBeNull();
        const edited = await svc.updatePage(admin, pg.id, { baseVersion: tagged.version, contentMd: "Крок 1\nКрок 2" });
        expect(edited.verifiedAt).toBeNull();
    });

    it("does not create a version when nothing changed", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Без змін", "Текст");
        const same = await svc.updatePage(admin, pg.id, { baseVersion: pg.version, title: "Без змін", contentMd: "Текст" });
        expect(same.version).toBe(pg.version);
        expect(await svc.listRevisions(admin, pg.id)).toHaveLength(1);
    });

    it("rejects a second accept of the same proposal and keeps one result", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Подвійне прийняття", "v1");
        // The proposal is written by someone else: an author cannot accept their own proposal.
        const author = await human();
        await grant("space", sp.id, who(author), "propose");
        const p = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "v2" });
        const results = await Promise.allSettled([svc.acceptProposal(admin, p.id), svc.acceptProposal(admin, p.id, { force: true })]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const after = await svc.getPage(admin, pg.id);
        expect(after.version).toBe(pg.version + 1);
        expect(after.contentMd).toBe("v2");
    });
});

describe("canonical markdown (F2)", () => {
    it("stores content in the editor's canonical form so an open-and-save round trip is a no-op", async () => {
        const { normalizeMarkdown } = await import("../src/markdown.js");
        const agentMd = "# План\n\n- крок один\n- крок два\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nрядок\nпродовження\n\n```bash\nnpm run x \\\n  --flag\n```";
        const once = await normalizeMarkdown(agentMd);
        expect(await normalizeMarkdown(once)).toBe(once);
        expect(once).toContain("\\\n  --flag"); // code indentation kept
        expect(once).toContain("рядок\\\nпродовження"); // hard break without a stray space
        const sp = await space();
        const pg = await page(sp.id, "Канон", agentMd);
        expect(pg.contentMd).toBe(once);
        const resaved = await svc.updatePage(admin, pg.id, { baseVersion: pg.version, contentMd: await normalizeMarkdown(pg.contentMd) });
        expect(resaved.version).toBe(pg.version);
    });
});

describe("stale proposals merge instead of overwriting", () => {
    it("replays a non-overlapping agent change on top of a newer human edit", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Злиття", "перший\n\nдругий\n\nтретій");
        const author = await human();
        await grant("space", sp.id, who(author), "propose");
        const p = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "перший (агент)\n\nдругий\n\nтретій" });
        await svc.updatePage(admin, pg.id, { baseVersion: pg.version, contentMd: "перший\n\nдругий\n\nтретій (людина)" });
        const view = await svc.getProposal(admin, p.id);
        expect(view.mergeable).toBe(true);
        expect(view.diff?.filter((l) => l.op !== "same").map((l) => l.text)).toEqual(["перший", "перший (агент)"]);
        await svc.acceptProposal(admin, p.id);
        expect((await svc.getPage(admin, pg.id)).contentMd).toBe("перший (агент)\n\nдругий\n\nтретій (людина)");
    });

    it("refuses an overlapping stale proposal unless forced", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Конфлікт", "рядок");
        const author = await human();
        await grant("space", sp.id, who(author), "propose");
        const p = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "рядок від агента" });
        await svc.updatePage(admin, pg.id, { baseVersion: pg.version, contentMd: "рядок від людини" });
        expect((await svc.getProposal(admin, p.id)).mergeable).toBe(false);
        await expect(svc.acceptProposal(admin, p.id)).rejects.toMatchObject({ status: 409 });
    });
});

describe("review fixes: titles, tags and self-approval", () => {
    it("an explicit title that the page also changed since the base is a 409 unless forced", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Назва А", "текст");
        const author = await human();
        await grant("space", sp.id, who(author), "propose");
        const p = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "текст", title: "Назва автора" });
        await svc.updatePage(admin, pg.id, { baseVersion: pg.version, title: "Назва адміна" });

        await expect(svc.acceptProposal(admin, p.id)).rejects.toMatchObject({ status: 409 });
        expect((await svc.getPage(admin, pg.id)).title).toBe("Назва адміна");
        expect((await svc.acceptProposal(admin, p.id, { force: true })).status).toBe("accepted");
        expect((await svc.getPage(admin, pg.id)).title).toBe("Назва автора");
    });

    it("an explicit title applies when the page's title did not change since the base", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Назва А2", "текст");
        const author = await human();
        await grant("space", sp.id, who(author), "propose");
        const p = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "текст 2", title: "Назва Б2" });
        await svc.acceptProposal(admin, p.id);
        expect((await svc.getPage(admin, pg.id)).title).toBe("Назва Б2");
    });

    it("a tag longer than 50 characters and a non-string tag are refused with 400", async () => {
        const sp = await space();
        await expect(svc.createPage(admin, { spaceId: sp.id, title: "Довга", contentMd: "x", tags: ["a".repeat(51)] })).rejects.toMatchObject({
            status: 400,
        });
        await expect(svc.createPage(admin, { spaceId: sp.id, title: "Число", contentMd: "x", tags: [7 as unknown as string] })).rejects.toMatchObject({
            status: 400,
        });
    });

    it("an author cannot accept their own proposal, even as an editor", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Самосхвалення", "текст");
        const editor = await human();
        await grant("space", sp.id, who(editor), "edit");
        const p = await svc.createProposal(editor, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "інше" });

        await expect(svc.acceptProposal(editor, p.id, { force: true })).rejects.toMatchObject({ status: 403 });
        expect((await svc.getProposal(admin, p.id)).status).toBe("open");
    });
});

describe("review fixes: proposals never expose current text after access is gone (F3)", () => {
    it("rejects a proposal against a version that does not exist", async () => {
        const sp = await space();
        const pg = await page(sp.id, "База", "відкрито");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("page", pg.id, who(ag.actor), "propose");
        await expect(svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 999, contentMd: "x" })).rejects.toMatchObject({ status: 400 });
    });

    it("never shows content added after the author lost read access", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Закрита", "початок");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("page", pg.id, who(ag.actor), "propose");
        const p = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: pg.version, contentMd: "нова правка" });
        await svc.updatePage(admin, pg.id, { baseVersion: pg.version, contentMd: "ТАЄМНИЦЯ після відкликання" });
        await grant("page", pg.id, who(ag.actor), "none");
        // The author may still see their own proposal record, but the reply must not contain the newer closed text.
        const own = await svc.getProposal(ag.actor, p.id);
        expect(JSON.stringify(own.diff)).not.toContain("ТАЄМНИЦЯ");
        expect(own.mergeable).not.toBe(true);
        const viaAdmin = await svc.getProposal(admin, p.id);
        expect(JSON.stringify(viaAdmin.diff)).not.toContain("ТАЄМНИЦЯ");
    });
});
