/**
 * Audit and revisions: every successful mutation writes exactly one audit row (and so exactly one outbox row),
 * a refused one writes none, revision versions stay contiguous, and actors are recorded correctly.
 */
import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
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
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@audit.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@audit.local", isAdmin: true };
}, 60_000);

afterAll(async () => {
    await db?.close();
});

async function counts(): Promise<{ audit: number; outbox: number }> {
    const a = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_log");
    const o = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM webhook_outbox");
    return { audit: a[0].n, outbox: o[0].n };
}

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("h")}@audit.local`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

/** Runs `fn` and returns how many audit and outbox rows it added. */
async function delta(fn: () => Promise<unknown>): Promise<{ audit: number; outbox: number }> {
    const before = await counts();
    await fn();
    const after = await counts();
    return { audit: after.audit - before.audit, outbox: after.outbox - before.outbox };
}

describe("one audit row per successful mutation", () => {
    it("each successful write adds exactly one audit row and one outbox row", async () => {
        const reader = await human();
        const sp = await svc.createSpace(admin, { key: uid("AU"), name: "Аудит" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Сторінка", contentMd: "раз" });
        const other = await svc.createPage(admin, { spaceId: sp.id, title: "Інша", contentMd: "два" });
        const steps: [string, () => Promise<unknown>][] = [
            ["updateSpace", () => svc.updateSpace(admin, sp.id, { description: "опис" })],
            ["updatePage", () => svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "раз-два" })],
            ["movePage", () => svc.movePage(admin, other.id, { parentId: page.id })],
            // The page is at version 2 by now (the updatePage step above): verify the version the reviewer sees.
            ["verifyPage", async () => svc.verifyPage(admin, page.id, { baseVersion: (await svc.getPage(admin, page.id)).version })],
            ["addComment", () => svc.addComment(admin, page.id, "зауваження")],
            ["resolveComment", async () => svc.resolveComment(admin, (await svc.listComments(admin, page.id))[0].id, true)],
            ["setGrant", () => svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: reader.id, level: "read" })],
            ["removeGrant", async () => svc.removeGrant(admin, (await svc.listGrants(admin, "space", sp.id)).find((g) => g.principalId === reader.id)!.id)],
            ["uploadAttachment", () => svc.uploadAttachment(admin, page.id, { fileName: "f.txt", mimeType: "text/plain", data: new TextEncoder().encode("файл") })],
            ["createUser", () => svc.createUser(admin, { email: `${uid("cu")}@audit.local`, name: "Нова", password: "password-123" })],
            ["updateUser", () => svc.updateUser(admin, reader.id, { name: "Перейменована" })],
            ["createGroup", () => svc.createGroup(admin, { name: uid("Група") })],
            ["createAgent", () => svc.createAgent(admin, { name: uid("ag") })],
            ["createSpace", () => svc.createSpace(admin, { key: uid("NS"), name: "Нова" })],
            ["deletePage", () => svc.deletePage(admin, other.id)],
        ];
        for (const [name, step] of steps) {
            const d = await delta(step);
            expect({ step: name, audit: d.audit }).toEqual({ step: name, audit: 1 });
            expect({ step: name, outbox: d.outbox }).toEqual({ step: name, outbox: 1 });
        }
    }, 60_000);

    it("proposal, review, token and webhook writes each add one audit row", async () => {
        const sp = await svc.createSpace(admin, { key: uid("PR"), name: "Пропозиції" });
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Текст", contentMd: "а" });
        const ag = await svc.createAgent(admin, { name: uid("tok") });

        let proposalId = "";
        const created = await delta(async () => {
            proposalId = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "б" })).id;
        });
        expect(created.audit).toBe(1);
        const rejectId = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "в" })).id;
        const withdrawId = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "г" })).id;
        expect((await delta(() => svc.acceptProposal(admin, proposalId))).audit).toBe(1);
        expect((await delta(() => svc.rejectProposal(admin, rejectId))).audit).toBe(1);
        expect((await delta(() => svc.withdrawProposal(author, withdrawId))).audit).toBe(1);
        expect((await delta(() => svc.createToken(admin, ag.id, { name: "t", maxLevel: "read", spaceIds: null, pageIds: null }))).audit).toBe(1);
        const hook = await delta(() => svc.createWebhook(admin, { url: "https://8.8.8.8/hook", events: ["page.*"] }));
        expect(hook).toEqual({ audit: 1, outbox: 1 });
    }, 60_000);

    it("a refused write adds no audit row and no outbox row", async () => {
        const sp = await svc.createSpace(admin, { key: uid("NO"), name: "Відмови" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Одна", contentMd: "строка" });
        const dup = await svc.createUser(admin, { email: `${uid("dup")}@audit.local`, name: "Перший", password: "password-123" });

        const refusals: [string, () => Promise<unknown>][] = [
            ["stale updatePage", () => svc.updatePage(admin, page.id, { baseVersion: 99, contentMd: "x" })],
            ["empty title", () => svc.createPage(admin, { spaceId: sp.id, title: "   ", contentMd: "x" })],
            ["duplicate user", () => svc.createUser(admin, { email: dup.email, name: "Другий", password: "password-123" })],
            ["bad grant level", () => svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: dup.id, level: "root" as never })],
            ["short password", () => svc.createUser(admin, { email: `${uid("sp")}@audit.local`, name: "Коротка", password: "short" })],
        ];
        for (const [name, step] of refusals) {
            const d = await delta(() => step().catch(() => undefined));
            expect({ step: name, audit: d.audit, outbox: d.outbox }).toEqual({ step: name, audit: 0, outbox: 0 });
        }

        // A proposal that conflicts with a later edit is refused: nothing is written. The author is a separate human.
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const pid = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "пропозиція" })).id;
        await svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "правка" });
        const conflict = await delta(() => svc.acceptProposal(admin, pid).catch(() => undefined));
        expect(conflict).toEqual({ audit: 0, outbox: 0 });
        // And once accepted, a second accept is refused without writing anything.
        await svc.acceptProposal(admin, pid, { force: true });
        const twice = await delta(() => svc.acceptProposal(admin, pid).catch(() => undefined));
        expect(twice).toEqual({ audit: 0, outbox: 0 });
    }, 60_000);
});

describe("revision versions and actors", () => {
    it("versions run 1..n with no gap or repeat across edits, restores and accepted proposals", async () => {
        const sp = await svc.createSpace(admin, { key: uid("VER"), name: "Версії" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Історія", contentMd: "v1" });
        let v = page.version;
        v = (await svc.updatePage(admin, page.id, { baseVersion: v, contentMd: "v2" })).version;
        v = (await svc.updatePage(admin, page.id, { baseVersion: v, contentMd: "v3" })).version;
        v = (await svc.restoreRevision(admin, page.id, 1)).version;
        // The author is a separate human; the admin reviews and accepts.
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const pid = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: v, contentMd: "v5-пропозиція" })).id;
        await svc.acceptProposal(admin, pid);
        const rows = await db.query<{ version: number }>("SELECT version FROM revisions WHERE page_id = $1 ORDER BY version", [page.id]);
        const versions = rows.map((r) => r.version);
        expect(versions).toEqual(versions.map((_, i) => i + 1));
        const current = await db.one<{ version: number }>("SELECT version FROM pages WHERE id = $1", [page.id]);
        expect(current?.version).toBe(versions.length);
    }, 60_000);

    it("a restore records the restorer as the revision author and the page's last editor", async () => {
        const sp = await svc.createSpace(admin, { key: uid("RST"), name: "Відновлення" });
        const editor = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: editor.id, level: "edit" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Відновити", contentMd: "старе" });
        await svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "нове" });
        const restored = await svc.restoreRevision(editor, page.id, 1);
        expect(restored.contentMd).toBe("старе");
        const rev = await db.one<{ actor_type: string; actor_id: string }>(
            "SELECT actor_type, actor_id FROM revisions WHERE page_id = $1 AND version = $2",
            [page.id, restored.version],
        );
        expect(rev).toEqual({ actor_type: "user", actor_id: editor.id });
        const p = await db.one<{ updated_by_id: string }>("SELECT updated_by_id FROM pages WHERE id = $1", [page.id]);
        expect(p?.updated_by_id).toBe(editor.id);
        const audit = await db.one<{ actor_id: string; action: string }>(
            "SELECT actor_id, action FROM audit_log WHERE resource_id = $1 ORDER BY id DESC LIMIT 1",
            [page.id],
        );
        expect(audit).toEqual({ actor_id: editor.id, action: "page.restore" });
    });

    it("an accepted proposal is attributed to its author in the revision and to the reviewer in the audit row", async () => {
        const sp = await svc.createSpace(admin, { key: uid("ACC"), name: "Прийняття" });
        const author = await human();
        const reviewer = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: reviewer.id, level: "admin" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Прийняти", contentMd: "а" });
        const pid = (await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "б" })).id;
        const result = await svc.acceptProposal(reviewer, pid);
        const rev = await db.one<{ actor_id: string }>("SELECT actor_id FROM revisions WHERE page_id = $1 AND version = 2", [page.id]);
        expect(rev?.actor_id).toBe(author.id);
        const audit = await db.one<{ actor_id: string; detail: { resultPageId: string } }>(
            "SELECT actor_id, detail FROM audit_log WHERE action = 'proposal.accept' AND resource_id = $1",
            [pid],
        );
        expect(audit?.actor_id).toBe(reviewer.id);
        expect(audit?.detail.resultPageId).toBe(result.resultPageId);
    });

    it("an agent write records the agent and the token that made it, in the page, the revision and the audit row", async () => {
        const sp = await svc.createSpace(admin, { key: uid("AG"), name: "Агенти" });
        const ag = await svc.createAgent(admin, { name: uid("writer") });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "agent", principalId: ag.id, level: "edit" });
        const { token, info } = await svc.createToken(admin, ag.id, { name: "w", maxLevel: "edit", spaceIds: null, pageIds: null });
        const actor = await agentFromToken(db, token);
        const page = await svc.createPage(actor!, { spaceId: sp.id, title: "Агентська", contentMd: "текст" });
        const row = await db.one<{ created_by_type: string; created_by_id: string; updated_by_type: string }>(
            "SELECT created_by_type, created_by_id, updated_by_type FROM pages WHERE id = $1",
            [page.id],
        );
        expect(row).toEqual({ created_by_type: "agent", created_by_id: ag.id, updated_by_type: "agent" });
        const audit = await db.one<{ actor_type: string; token_id: string }>(
            "SELECT actor_type, token_id FROM audit_log WHERE action = 'page.create' AND resource_id = $1",
            [page.id],
        );
        expect(audit).toEqual({ actor_type: "agent", token_id: info.id });
    });

    it("saving unchanged text returns the page and adds no version and no audit row", async () => {
        const sp = await svc.createSpace(admin, { key: uid("NOP"), name: "Без змін" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Тиша", contentMd: "тихо" });
        const d = await delta(() => svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "тихо" }));
        expect(d).toEqual({ audit: 0, outbox: 0 });
        expect((await svc.getPage(admin, page.id)).version).toBe(1);
    });
});
