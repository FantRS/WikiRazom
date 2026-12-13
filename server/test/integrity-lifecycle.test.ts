/**
 * Lifecycle: what happens to pages, sessions, tokens, groups and spaces after they are deleted, disabled or archived.
 * Each read path must agree about a deleted page, and an account turned off must stay off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, createSession, hashPassword, userFromSession } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { buildDigest } from "../src/digest.js";
import { type Db, newId, openDb } from "../src/db.js";
import { spaceLevel } from "../src/permissions.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@life.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@life.local", isAdmin: true };
}, 60_000);

afterAll(async () => {
    await db?.close();
});

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@life.local`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

describe("a soft-deleted page disappears from every read path", () => {
    it("tree, search, export, stale list, digest, comments, attachments, revisions and proposals all agree", async () => {
        const sp = await svc.createSpace(admin, { key: uid("DEL"), name: "Видалення" });
        const reader = await human();
        // "propose" so the reader can open a proposal on the page (propose includes read).
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: reader.id, level: "propose" });
        const marker = uid("zzdeleted");
        const title = `Видалена ${marker}`;
        const doomed = await svc.createPage(admin, {
            spaceId: sp.id,
            title,
            contentMd: `текст ${marker}`,
            reviewIntervalDays: 1,
        });
        const child = await svc.createPage(admin, { spaceId: sp.id, parentId: doomed.id, title: `Дочка ${marker}`, contentMd: "дочка" });
        const keep = await svc.createPage(admin, { spaceId: sp.id, title: "Залишається", contentMd: "живе" });
        await svc.addComment(admin, doomed.id, "коментар до видаленої");
        const file = await svc.uploadAttachment(admin, doomed.id, {
            fileName: "a.txt",
            mimeType: "text/plain",
            data: new TextEncoder().encode("вкладення"),
        });
        await svc.createProposal(reader, { kind: "edit", pageId: doomed.id, baseVersion: 1, contentMd: "нова версія" });
        // Make the page overdue for review, so it would appear in stale lists and in the digest while it lives.
        await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [doomed.id]);

        const before = await buildDigest(db, new Date());
        expect(before.text).toContain(title);

        await svc.deletePage(admin, doomed.id);

        const treeIds = (await svc.getTree(admin, sp.id)).map((n) => n.id);
        expect(treeIds).not.toContain(doomed.id);
        expect(treeIds).not.toContain(child.id);
        expect(treeIds).toContain(keep.id);

        expect((await svc.search(admin, marker)).map((h) => h.pageId)).toEqual([]);

        const exported = await svc.exportSpace(admin, sp.id);
        expect(exported.some((f) => f.contentMd.includes(marker) || f.path.includes(marker))).toBe(false);

        expect((await svc.listStale(admin, { spaceId: sp.id })).map((p) => p.id)).not.toContain(doomed.id);

        const after = await buildDigest(db, new Date());
        expect(after.text).not.toContain(title);
        expect(after.counts.stale).toBe(before.counts.stale - 1);

        await expect(svc.getPage(admin, doomed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listComments(admin, doomed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listAttachments(admin, doomed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getAttachment(admin, file.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listRevisions(admin, doomed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(reader, doomed.id)).rejects.toMatchObject({ status: 404 });

        // The open proposal on the deleted page is hidden from a plain reader, and cannot be accepted.
        const readerProposals = await svc.listProposals(reader, { spaceId: sp.id });
        expect(readerProposals.filter((p) => p.pageId === doomed.id)).toHaveLength(0);
        const adminProposals = await svc.listProposals(admin, { spaceId: sp.id });
        const gone = adminProposals.find((p) => p.pageId === doomed.id);
        expect(gone).toBeDefined();
        await expect(svc.acceptProposal(admin, gone!.id)).rejects.toMatchObject({ status: 409 });
    }, 60_000);
});

describe("disabled accounts stay disabled", () => {
    it("a session that was valid before a user was disabled does not come back when the user is enabled again", async () => {
        const u = await human();
        const token = await createSession(db, u.id);
        expect(await userFromSession(db, token)).not.toBeNull();

        await svc.updateUser(admin, u.id, { disabled: true });
        expect(await userFromSession(db, token)).toBeNull();

        await svc.updateUser(admin, u.id, { disabled: false });
        expect(await userFromSession(db, token)).toBeNull();
    });

    it("a token revoked while its agent was disabled stays revoked after the agent is enabled", async () => {
        const ag = await svc.createAgent(admin, { name: uid("agent") });
        const { token, info } = await svc.createToken(admin, ag.id, { name: "t", maxLevel: "edit", spaceIds: null, pageIds: null });
        await svc.updateAgent(admin, ag.id, { disabled: true });
        await svc.revokeToken(admin, info.id);
        await svc.updateAgent(admin, ag.id, { disabled: false });
        expect(await agentFromToken(db, token)).toBeNull();
    });

    it("a token that expired while its agent was disabled stays unusable after the agent is enabled", async () => {
        const ag = await svc.createAgent(admin, { name: uid("agent") });
        const { token, info } = await svc.createToken(admin, ag.id, {
            name: "t",
            maxLevel: "read",
            spaceIds: null,
            pageIds: null,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        await svc.updateAgent(admin, ag.id, { disabled: true });
        await db.query("UPDATE agent_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1", [info.id]);
        await svc.updateAgent(admin, ag.id, { disabled: false });
        expect(await agentFromToken(db, token)).toBeNull();
    });

    it("a disabled account cannot be added to a group (the directory already hides it)", async () => {
        const u = await human();
        await svc.updateUser(admin, u.id, { disabled: true });
        const g = await svc.createGroup(admin, { name: uid("Команда") });
        await expect(svc.setGroupMembers(admin, g.id, [{ type: "user", id: u.id }])).rejects.toMatchObject({ status: 400 });
    });
});

describe("archived spaces", () => {
    it("an archived space grants nothing: the engine and the service agree", async () => {
        const sp = await svc.createSpace(admin, { key: uid("ARC"), name: "Архів" });
        const u = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: u.id, level: "edit" });
        await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [sp.id]);

        await expect(svc.getTree(u, sp.id)).rejects.toMatchObject({ status: 404 });
        expect(await spaceLevel(db, u, sp.id)).toBe("none");
    });
});

describe("tree and move invariants", () => {
    it("live siblings never share a position after creates, moves, explicit positions and deletes", async () => {
        const sp = await svc.createSpace(admin, { key: uid("POS"), name: "Позиції" });
        const root = await svc.createPage(admin, { spaceId: sp.id, title: "Корінь", contentMd: "r" });
        const kids: string[] = [];
        for (let i = 0; i < 5; i++) {
            kids.push((await svc.createPage(admin, { spaceId: sp.id, parentId: root.id, title: `Діти ${i}`, contentMd: "k" })).id);
        }
        const other = await svc.createPage(admin, { spaceId: sp.id, title: "Інший", contentMd: "o" });
        await svc.movePage(admin, kids[3], { parentId: null, position: 0 }); // same runtime as an omitted parentId (?? null)
        await svc.movePage(admin, kids[1], { parentId: other.id });
        await svc.movePage(admin, kids[4], { parentId: root.id, position: 1 });
        await svc.deletePage(admin, kids[2]);
        await svc.createPage(admin, { spaceId: sp.id, parentId: root.id, title: "Нова", contentMd: "n" });
        await svc.movePage(admin, other.id, { parentId: root.id, position: 0 });

        const dupes = await db.query<{ n: number }>(
            `SELECT COUNT(*)::int AS n FROM (
               SELECT parent_id, position FROM pages WHERE space_id = $1 AND deleted_at IS NULL
               GROUP BY parent_id, position HAVING COUNT(*) > 1) d`,
            [sp.id],
        );
        expect(dupes[0].n).toBe(0);
    });

    it("moving a page never widens who can read it, including its subtree", async () => {
        const sp = await svc.createSpace(admin, { key: uid("MOV"), name: "Переміщення" });
        const reader = await human();
        const closed = await svc.createPage(admin, { spaceId: sp.id, title: "Закрита", contentMd: "з" });
        const open = await svc.createPage(admin, { spaceId: sp.id, title: "Відкрита", contentMd: "в" });
        await svc.setGrant(admin, { resourceType: "page", resourceId: open.id, principalType: "user", principalId: reader.id, level: "read" });
        const secret = await svc.createPage(admin, { spaceId: sp.id, parentId: closed.id, title: "Секрет", contentMd: "т" });

        await svc.movePage(admin, closed.id, { parentId: open.id });

        await expect(svc.getPage(reader, closed.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(reader, secret.id)).rejects.toMatchObject({ status: 404 });
    });

    it("a reorder under the same parent pins nothing and changes nobody's access", async () => {
        const sp = await svc.createSpace(admin, { key: uid("RO"), name: "Порядок" });
        const parent = await svc.createPage(admin, { spaceId: sp.id, title: "Батько", contentMd: "б" });
        const first = await svc.createPage(admin, { spaceId: sp.id, parentId: parent.id, title: "Перша", contentMd: "п" });
        await svc.createPage(admin, { spaceId: sp.id, parentId: parent.id, title: "Друга", contentMd: "д" });
        const reader = await human();
        await svc.setGrant(admin, { resourceType: "page", resourceId: parent.id, principalType: "user", principalId: reader.id, level: "read" });

        await svc.movePage(admin, first.id, { parentId: parent.id, position: 1 });

        const [move] = await svc.listAudit(admin, { resourceId: first.id, limit: 1 });
        expect(move).toMatchObject({ action: "page.move", detail: { pinned: 0 } });
        expect((await svc.getPage(reader, first.id)).level).toBe("read");
    });

    it("moving a page never widens an agent's token scope, whether the grant is direct or through a group", async () => {
        const sp = await svc.createSpace(admin, { key: uid("TKN"), name: "Токени" });
        const team = await svc.createPage(admin, { spaceId: sp.id, title: "Команда", contentMd: "к" });
        const folder = await svc.createPage(admin, { spaceId: sp.id, parentId: team.id, title: "Тека", contentMd: "т" });
        const finance = await svc.createPage(admin, { spaceId: sp.id, title: "Фінанси", contentMd: "ф" });
        // Each agent's token covers only the subtree of "Команда", while its space grant would let it read the whole space.
        const scoped = async (): Promise<{ id: string; actor: Actor }> => {
            const ag = await svc.createAgent(admin, { name: uid("agent") });
            const { token } = await svc.createToken(admin, ag.id, { name: "team", maxLevel: "edit", spaceIds: null, pageIds: [team.id] });
            const actor = await agentFromToken(db, token);
            if (!actor) throw new Error("token did not resolve");
            return { id: ag.id, actor };
        };
        const direct = await scoped();
        const viaGroup = await scoped();
        const group = await svc.createGroup(admin, { name: uid("Група") });
        await svc.setGroupMembers(admin, group.id, [{ type: "agent", id: viaGroup.id }]);
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "agent", principalId: direct.id, level: "read" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "group", principalId: group.id, level: "read" });
        await expect(svc.getPage(direct.actor, finance.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(viaGroup.actor, finance.id)).rejects.toMatchObject({ status: 404 });

        // Under "Команда" the finance page would inherit the team's subtree: both agents must still be refused.
        await svc.movePage(admin, finance.id, { parentId: folder.id });

        await expect(svc.getPage(direct.actor, finance.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getPage(viaGroup.actor, finance.id)).rejects.toMatchObject({ status: 404 });
    });

    it("a user with admin on a page but only edit on a child cannot delete the subtree, and nothing is removed", async () => {
        const sp = await svc.createSpace(admin, { key: uid("SUB"), name: "Гілка" });
        const editor = await human();
        const top = await svc.createPage(admin, { spaceId: sp.id, title: "Верх", contentMd: "в" });
        const low = await svc.createPage(admin, { spaceId: sp.id, parentId: top.id, title: "Низ", contentMd: "н" });
        await svc.setGrant(admin, { resourceType: "page", resourceId: top.id, principalType: "user", principalId: editor.id, level: "admin" });
        await svc.setGrant(admin, { resourceType: "page", resourceId: low.id, principalType: "user", principalId: editor.id, level: "edit" });

        await expect(svc.deletePage(editor, top.id)).rejects.toMatchObject({ status: 403 });
        const live = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM pages WHERE id = ANY($1) AND deleted_at IS NULL", [[top.id, low.id]]);
        expect(live[0].n).toBe(2);
    });
});

describe("drafts and review reminders", () => {
    it("a draft is never reported as stale, neither by the stale list nor by the digest", async () => {
        const sp = await svc.createSpace(admin, { key: uid("DRF"), name: "Чернетки" });
        const marker = uid("zzdraft");
        const draft = await svc.createPage(admin, { spaceId: sp.id, title: `Чернетка ${marker}`, contentMd: "ч", status: "draft", reviewIntervalDays: 1 });
        await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [draft.id]);
        const stale = await svc.listStale(admin, { spaceId: sp.id });
        expect(stale.map((p) => p.id)).not.toContain(draft.id);
        const digest = await buildDigest(db, new Date());
        expect(digest.text).not.toContain(marker);
    });
});
