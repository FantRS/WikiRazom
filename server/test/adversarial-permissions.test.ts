import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, createSession, hashPassword, userFromSession } from "../src/auth.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

// Adversarial permission and identity tests. Each it() asserts the SECURE behaviour.
// Failing tests here are reported bugs or design questions; do not weaken the assertions.

let db: Db;
let svc: Services;
let admin: Actor;
let app: FastifyInstance;
let webDir: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const who = (a: { type: "user" | "agent"; id: string }): { type: "user" | "agent"; id: string } => ({ type: a.type, id: a.id });

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@adv-perm.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@adv-perm.test", isAdmin: true };
    webDir = mkdtempSync(join(tmpdir(), "wrz-adv-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>WikiRazom</title>");
    app = await buildApp({ db, webDist: webDir });
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

// ---- fixtures ----------------------------------------------------------------

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@adv-perm.test`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

interface AgentCtx {
    actor: Actor;
    id: string;
    tokenId: string;
    token: string;
}

async function makeAgent(
    opts: { maxLevel?: Level; spaceIds?: string[] | null; pageIds?: string[] | null; tools?: string[] | null; expiresAt?: string | null } = {},
): Promise<AgentCtx> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const { token, info } = await svc.createToken(admin, ag.id, {
        name: "main",
        maxLevel: opts.maxLevel ?? "edit",
        spaceIds: opts.spaceIds ?? null,
        pageIds: opts.pageIds ?? null,
        tools: opts.tools ?? null,
        expiresAt: opts.expiresAt ?? null,
    });
    const actor = await agentFromToken(db, token);
    if (!actor) throw new Error("token did not resolve");
    return { actor, id: ag.id, tokenId: info.id, token };
}

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("SP"), name: uid("Простір") });
}

async function page(spaceId: string, title: string, contentMd = "", parentId: string | null = null, reviewIntervalDays?: number) {
    return svc.createPage(admin, { spaceId, parentId, title, contentMd, reviewIntervalDays: reviewIntervalDays ?? null });
}

async function group(members: { type: "user" | "agent"; id: string }[] = []): Promise<string> {
    const g = await svc.createGroup(admin, { name: uid("Група") });
    if (members.length) await svc.setGroupMembers(admin, g.id, members);
    return g.id;
}

function grant(resourceType: "space" | "page", resourceId: string, principal: { type: "user" | "agent" | "group"; id: string }, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: principal.type, principalId: principal.id, level });
}

/** Asserts that none of the secret strings appear anywhere in the serialized value. */
function expectNoLeak(value: unknown, secrets: string[]): void {
    const s = JSON.stringify(value);
    for (const secret of secrets) expect(s).not.toContain(secret);
}

// ---- A. resolution across depths (page / descendant / space) ----------------------

describe("A. grants at different depths", () => {
    it("deeper direct edit beats an ancestor's explicit none for its own subtree", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "read");
        const parent = await page(sp.id, "Закритий батько");
        const child = await page(sp.id, "Дитина", "", parent.id);
        await grant("page", parent.id, who(u), "none");
        await grant("page", child.id, who(u), "edit");

        expect((await svc.getPage(u, child.id)).level).toBe("edit");
        await expect(svc.getPage(u, parent.id)).rejects.toMatchObject({ status: 404 });
    });

    it("page-level read takes precedence over a space-level edit on that page", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "edit");
        const pg = await page(sp.id, "Тільки читання на сторінці");
        await grant("page", pg.id, who(u), "read");

        expect((await svc.getPage(u, pg.id)).level).toBe("read");
        await expect(svc.updatePage(u, pg.id, { baseVersion: 1, title: "Зміна" })).rejects.toMatchObject({ status: 403 });
    });

    it("a direct none on a page beats a group edit on the same page", async () => {
        const sp = await space();
        const u = await human();
        const pg = await page(sp.id, "Пряма заборона");
        await grant("page", pg.id, { type: "group", id: await group([who(u)]) }, "edit");
        await grant("page", pg.id, who(u), "none");

        await expect(svc.getPage(u, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("a group edit on a child beats a direct none on the space", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "none");
        const child = await page(sp.id, "Дочірня для групи");
        await grant("page", child.id, { type: "group", id: await group([who(u)]) }, "edit");

        expect((await svc.getPage(u, child.id)).level).toBe("edit");
    });

    it("an explicit none from one group is not overridden by a higher grant from another group", async () => {
        // DESIGN QUESTION: permissions.ts says "highest level wins" among group grants on one node,
        // but "none" is documented as an explicit deny. Secure reading: a deny must win.
        const sp = await space();
        const u = await human();
        const pg = await page(sp.id, "Дві групи, одна забороняє");
        await grant("page", pg.id, { type: "group", id: await group([who(u)]) }, "none");
        await grant("page", pg.id, { type: "group", id: await group([who(u)]) }, "edit");

        await expect(svc.getPage(u, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("the page owner keeps no access under an ancestor's explicit none", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, who(author), "edit");
        const parent = await svc.createPage(author, { spaceId: sp.id, title: "Батько автора", contentMd: "x" });
        const child = await svc.createPage(author, { spaceId: sp.id, parentId: parent.id, title: "Дитина автора", contentMd: "y" });
        expect(child.owner?.id).toBe(author.id);

        await grant("page", parent.id, who(author), "none");
        await expect(svc.getPage(author, child.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.updatePage(author, child.id, { baseVersion: 1, contentMd: "z" })).rejects.toMatchObject({ status: 404 });
    });

    it("the page owner keeps no access under an explicit none on the space", async () => {
        const sp = await space();
        const author = await human();
        await grant("space", sp.id, who(author), "edit");
        const pg = await svc.createPage(author, { spaceId: sp.id, title: "Власна сторінка", contentMd: "x" });

        await grant("space", sp.id, who(author), "none");
        await expect(svc.getPage(author, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("removing a user from a group removes the access that group granted", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Групова сторінка");
        const u = await human();
        const gid = await group([who(u)]);
        await grant("page", pg.id, { type: "group", id: gid }, "read");
        expect((await svc.getPage(u, pg.id)).level).toBe("read");

        await svc.setGroupMembers(admin, gid, []);
        await expect(svc.getPage(u, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("moving a page out of a granted subtree removes its inherited access", async () => {
        const sp = await space();
        const u = await human();
        const granted = await page(sp.id, "Видима гілка");
        const inner = await page(sp.id, "Вкладена", "", granted.id);
        await grant("page", granted.id, who(u), "read");
        expect((await svc.getPage(u, inner.id)).level).toBe("read");

        await svc.movePage(admin, inner.id, { parentId: null });
        await expect(svc.getPage(u, inner.id)).rejects.toMatchObject({ status: 404 });
    });
});

// ---- B. agent tokens: scope, cap, tools --------------------------------------------

describe("B. agent token scope and caps", () => {
    it("token spaceIds: a page in another space is unreachable even with grants there", async () => {
        const s1 = await space();
        const s2 = await space();
        const foreign = await page(s2.id, "Чужий простір");
        const ag = await makeAgent({ spaceIds: [s1.id] });
        await grant("space", s2.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        await grant("page", foreign.id, who(ag.actor as { type: "agent"; id: string }), "edit");

        await expect(svc.getPage(ag.actor, foreign.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.updatePage(ag.actor, foreign.id, { baseVersion: 1, title: "Ні" })).rejects.toMatchObject({ status: 404 });
        await expect(svc.createPage(ag.actor, { spaceId: s2.id, title: "Ні" })).rejects.toMatchObject({ status: 404 });
        await expect(svc.createProposal(ag.actor, { kind: "edit", pageId: foreign.id, baseVersion: 1, contentMd: "x" })).rejects.toMatchObject({
            status: 404,
        });
    });

    it("token pageIds: a page moved out of the token subtree becomes unreadable", async () => {
        const sp = await space();
        const root = await page(sp.id, "Корінь токена");
        const moving = await page(sp.id, "Переїжджає", "", root.id);
        const ag = makeAgent({ pageIds: [root.id] });
        const { actor } = await ag;
        await grant("space", sp.id, who(actor as { type: "agent"; id: string }), "edit");
        expect((await svc.getPage(actor, moving.id)).level).toBe("edit");

        await svc.movePage(admin, moving.id, { parentId: null });
        await expect(svc.getPage(actor, moving.id)).rejects.toMatchObject({ status: 404 });
    });

    it("token pageIds: an agent cannot pull a page from outside its subtree under the root", async () => {
        const sp = await space();
        const root = await page(sp.id, "Корінь для переносу");
        const outside = await page(sp.id, "Сторінказзовні");
        const ag = await makeAgent({ pageIds: [root.id] });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");

        await expect(svc.movePage(ag.actor, outside.id, { parentId: root.id })).rejects.toMatchObject({ status: 404 });
    });

    it("token pageIds: an agent cannot move a subtree page to the top level of the space", async () => {
        const sp = await space();
        const root = await page(sp.id, "Корінь піддерева");
        const inner = await page(sp.id, "Всередині", "", root.id);
        const ag = await makeAgent({ pageIds: [root.id] });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");

        await expect(svc.movePage(ag.actor, inner.id, { parentId: null })).rejects.toMatchObject({ status: 403 });
    });

    it("token maxLevel edit caps a page admin grant: deletePage is refused", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Не видаляти");
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("page", pg.id, who(ag.actor as { type: "agent"; id: string }), "admin");

        await expect(svc.deletePage(ag.actor, pg.id)).rejects.toMatchObject({ status: 403 });
        expect((await svc.getPage(admin, pg.id)).id).toBe(pg.id);
    });

    it("token maxLevel edit caps a space admin grant: listGrants and setGrant are refused", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        const victim = await human();
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "admin");

        await expect(svc.listGrants(ag.actor, "space", sp.id)).rejects.toMatchObject({ status: 403 });
        await expect(
            svc.setGrant(ag.actor, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: victim.id, level: "edit" }),
        ).rejects.toMatchObject({ status: 403 });
    });

    it("createToken refuses maxLevel admin", async () => {
        const ag = await svc.createAgent(admin, { name: uid("agent") });
        await expect(svc.createToken(admin, ag.id, { name: "t", maxLevel: "admin" })).rejects.toMatchObject({ status: 400 });
    });

    it("createToken refuses an expiresAt that is already in the past", async () => {
        // DESIGN / LOW: such a token is created but can never authenticate; the admin should be told at creation.
        const ag = await svc.createAgent(admin, { name: uid("agent") });
        await expect(
            svc.createToken(admin, ag.id, { name: "прострочений", maxLevel: "read", expiresAt: new Date(Date.now() - 86_400_000).toISOString() }),
        ).rejects.toMatchObject({ status: 400 });
    });

    it("REST API respects the token tools allowlist (create_page is not in the list)", async () => {
        // The tools allowlist is enforced by MCP (mcp.ts addTool) and Studio, but not by /api/* routes.
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit", tools: ["read_page"] });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");

        const res = await app.inject({
            method: "POST",
            url: "/api/pages",
            headers: { authorization: `Bearer ${ag.token}` },
            payload: { spaceId: sp.id, title: uid("REST"), contentMd: "x" },
        });
        expect(res.statusCode).not.toBe(201);
    });
});

// ---- C. expiry, revocation, disabled principals, identity ------------------------------

describe("C. expiry, revocation, disabled principals", () => {
    it("a token whose expiry passes does not resolve, even when it resolved a moment before", async () => {
        const ag = await makeAgent({ maxLevel: "read", expiresAt: new Date(Date.now() + 1_000).toISOString() });
        expect(await agentFromToken(db, ag.token)).not.toBeNull();
        await new Promise((r) => setTimeout(r, 1_200));
        expect(await agentFromToken(db, ag.token)).toBeNull();
    });

    it("a revoked token does not resolve", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        await svc.revokeToken(admin, ag.tokenId);
        expect(await agentFromToken(db, ag.token)).toBeNull();
    });

    it("an already-resolved agent actor loses access after its token is revoked", async () => {
        // DESIGN / LOW: services trust the Actor they are given. Safe only because http.ts and mcp.ts resolve the token per request.
        const sp = await space();
        const pg = await page(sp.id, "Після відкликання");
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        await svc.revokeToken(admin, ag.tokenId);

        await expect(svc.getPage(ag.actor, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("a disabled agent with a live token does not resolve", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        await svc.updateAgent(admin, ag.id, { disabled: true });
        expect(await agentFromToken(db, ag.token)).toBeNull();
    });

    it("a disabled user with a live session is rejected", async () => {
        const u = await human();
        const session = await createSession(db, u.id);
        expect(await userFromSession(db, session)).not.toBeNull();

        await svc.updateUser(admin, u.id, { disabled: true });
        expect(await userFromSession(db, session)).toBeNull();
    });

    it("changing a user's password revokes that user's existing sessions", async () => {
        // SECURITY: updateUser rewrites password_hash but leaves sessions rows intact.
        const u = await human();
        const session = await createSession(db, u.id);
        await svc.updateUser(admin, u.id, { password: "новий-пароль-456" });
        expect(await userFromSession(db, session)).toBeNull();
    });

    it("an admin cannot demote or disable their own account", async () => {
        await expect(svc.updateUser(admin, admin.id, { isAdmin: false })).rejects.toMatchObject({ status: 400 });
        await expect(svc.updateUser(admin, admin.id, { disabled: true })).rejects.toMatchObject({ status: 400 });
    });

    it("a string without the wrz_ prefix never resolves to an agent", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        expect(await agentFromToken(db, ag.token.slice(4))).toBeNull();
        expect(await agentFromToken(db, undefined)).toBeNull();
    });

    it("listTokens never returns the token secret or its hash", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const list = await svc.listTokens(admin, ag.id);
        expectNoLeak(list, [ag.token]);
        expectNoLeak(list, [ag.token.slice(4, 40)]);
    });

    it("effectiveLevel for an agent reflects the token cap, not only the grant", async () => {
        // DESIGN / LOW: effectiveLevel builds the agent Actor with token: null, so the token maxLevel is ignored.
        const sp = await space();
        const pg = await page(sp.id, "Пояснення рівня");
        const ag = await makeAgent({ maxLevel: "read" });
        await grant("page", pg.id, who(ag.actor as { type: "agent"; id: string }), "edit");

        const eff = await svc.effectiveLevel(admin, { principalType: "agent", principalId: ag.id, resourceType: "page", resourceId: pg.id });
        expect(eff.level).toBe("read");
    });

    it("effectiveLevel is refused to a human without admin on the resource", async () => {
        const sp = await space();
        const u = await human();
        const other = await human();
        await grant("space", sp.id, who(u), "read");
        await expect(
            svc.effectiveLevel(u, { principalType: "user", principalId: other.id, resourceType: "space", resourceId: sp.id }),
        ).rejects.toMatchObject({ status: 403 });
    });
});

// ---- D. everyone group, principals, grant management ---------------------------------

describe("D. everyone group, principals, grant management", () => {
    it("the everyone group grant never applies to agents", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Для всіх людей");
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, { type: "group", id: "everyone" }, "edit");

        expect((await svc.listSpaces(ag.actor)).map((s) => s.id)).not.toContain(sp.id);
        await expect(svc.getPage(ag.actor, pg.id)).rejects.toMatchObject({ status: 404 });
    });

    it("the everyone group grant does apply to humans (control)", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Для всіх людей, контроль");
        const u = await human();
        await grant("space", sp.id, { type: "group", id: "everyone" }, "read");

        expect((await svc.getPage(u, pg.id)).level).toBe("read");
    });

    it("setGroupMembers refuses an agent id entered as a user member", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const gid = await group();
        await expect(svc.setGroupMembers(admin, gid, [{ type: "user", id: ag.id }])).rejects.toMatchObject({ status: 400 });
    });

    it("setGrant refuses an unknown principal", async () => {
        const sp = await space();
        await expect(grant("space", sp.id, { type: "user", id: newId() }, "read")).rejects.toMatchObject({ status: 400 });
        await expect(grant("space", sp.id, { type: "group", id: newId() }, "read")).rejects.toMatchObject({ status: 400 });
    });

    it("setGrant on a non-existent page or space returns 404", async () => {
        const sp = await space();
        const u = await human();
        await expect(grant("page", newId(), who(u), "read")).rejects.toMatchObject({ status: 404 });
        await expect(grant("space", newId(), who(u), "read")).rejects.toMatchObject({ status: 404 });
    });

    it("setGrant with a resource type that does not match the id returns 404", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Тип не збігається");
        const u = await human();
        await expect(grant("page", sp.id, who(u), "read")).rejects.toMatchObject({ status: 404 });
        await expect(grant("space", pg.id, who(u), "read")).rejects.toMatchObject({ status: 404 });
    });

    it("a page admin of a child cannot grant on the parent they cannot read", async () => {
        const sp = await space();
        const parent = await page(sp.id, "Батько без доступу");
        const child = await page(sp.id, "Дитина з адміном", "", parent.id);
        const pageAdmin = await human();
        const target = await human();
        await grant("page", child.id, who(pageAdmin), "admin");

        const err = await svc.setGrant(pageAdmin, {
            resourceType: "page",
            resourceId: parent.id,
            principalType: "user",
            principalId: target.id,
            level: "edit",
        }).catch((e) => e);
        expect(err).toBeDefined();
        expect(err.status).toBeGreaterThanOrEqual(400);
        const rows = await db.query("SELECT 1 FROM grants WHERE resource_id = $1 AND principal_id = $2", [parent.id, target.id]);
        expect(rows).toEqual([]);
    });

    it("a page admin cannot remove a space-level grant", async () => {
        const sp = await space();
        const pageAdmin = await human();
        const target = await human();
        const pg = await page(sp.id, "Для адміна сторінки");
        await grant("page", pg.id, who(pageAdmin), "admin");
        const spaceGrant = await grant("space", sp.id, who(target), "read");

        await expect(svc.removeGrant(pageAdmin, spaceGrant.id)).rejects.toMatchObject({ status: 403 });
        expect((await svc.listGrants(admin, "space", sp.id)).map((g) => g.id)).toContain(spaceGrant.id);
    });

    it("a space admin cannot remove a grant that belongs to another space", async () => {
        const mine = await space();
        const theirs = await space();
        const spaceAdmin = await human();
        await grant("space", mine.id, who(spaceAdmin), "admin");
        const foreignGrant = await grant("space", theirs.id, who(await human()), "read");

        // The foreign space is invisible to this admin, so the answer is 404 (existence is not confirmed).
        await expect(svc.removeGrant(spaceAdmin, foreignGrant.id)).rejects.toMatchObject({ status: 404 });
        const still = await db.query("SELECT 1 FROM grants WHERE id = $1", [foreignGrant.id]);
        expect(still.length).toBe(1);
    });

    it("removing a grant left on a soft-deleted page is possible for a workspace admin", async () => {
        // LOW: deletePage keeps grant rows; afterwards readPage() 404s and the grant can never be cleaned up.
        const sp = await space();
        const pg = await page(sp.id, "Видалена з грантом");
        const u = await human();
        const g = await grant("page", pg.id, who(u), "read");
        await svc.deletePage(admin, pg.id);

        await expect(svc.removeGrant(admin, g.id)).resolves.toBeUndefined();
    });

    it("a non-admin human is refused every admin-only method", async () => {
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "admin");

        await expect(svc.listUsers(u)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listAudit(u)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listAgents(u)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listGroups(u)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listWebhooks(u)).rejects.toMatchObject({ status: 403 });
        await expect(svc.createSpace(u, { key: uid("X"), name: "x" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.updateSpace(u, sp.id, { name: "Ні" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createUser(u, { email: `${uid("e")}@adv-perm.test`, name: "x", password: "password-123" })).rejects.toMatchObject({
            status: 403,
        });
    });

    it("an agent holding a space admin grant is refused every admin-only method", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "admin");

        await expect(svc.listUsers(ag.actor)).rejects.toMatchObject({ status: 403 });
        await expect(svc.listAudit(ag.actor)).rejects.toMatchObject({ status: 403 });
        await expect(svc.createSpace(ag.actor, { key: uid("Z"), name: "z" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.updateSpace(ag.actor, sp.id, { name: "Ні" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createGroup(ag.actor, { name: uid("G") })).rejects.toMatchObject({ status: 403 });
        await expect(svc.createToken(ag.actor, ag.id, { name: "t", maxLevel: "read" })).rejects.toMatchObject({ status: 403 });
        await expect(svc.directory(ag.actor)).rejects.toMatchObject({ status: 403 });
    });
});

// ---- E. owner semantics and agents --------------------------------------------------

describe("E. owner semantics", () => {
    it("a page created by an agent has no owner", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        const pg = await svc.createPage(ag.actor, { spaceId: sp.id, title: "Агентська", contentMd: "x" });

        expect(pg.owner).toBeNull();
    });

    it("ownerId cannot be set to an agent id", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Власник-агент");
        const ag = await makeAgent({ maxLevel: "read" });
        await expect(svc.updatePage(admin, pg.id, { baseVersion: 1, ownerId: ag.id })).rejects.toMatchObject({ status: 404 });
    });

    it("an editor cannot make a read-only user the owner, which would grant that user edit", async () => {
        // DESIGN / MEDIUM: ownerId is set by any editor and the owner gets at least "edit".
        const sp = await space();
        const editor = await human();
        const reader = await human();
        await grant("space", sp.id, who(editor), "edit");
        await grant("space", sp.id, who(reader), "read");
        const pg = await page(sp.id, "Передача власності");

        await svc.updatePage(editor, pg.id, { baseVersion: 1, ownerId: reader.id });
        await expect(svc.updatePage(reader, pg.id, { baseVersion: 2, title: "Ескалація" })).rejects.toMatchObject({ status: 403 });
    });

    it("an agent with edit cannot escalate a read-only user to edit by assigning ownership", async () => {
        // DESIGN / MEDIUM: same root cause, reached through an agent (prompt-injection surface).
        const sp = await space();
        const reader = await human();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        await grant("space", sp.id, who(reader), "read");
        const pg = await svc.createPage(ag.actor, { spaceId: sp.id, title: "Агент передає", contentMd: "x" });

        await svc.updatePage(ag.actor, pg.id, { baseVersion: 1, ownerId: reader.id });
        await expect(svc.updatePage(reader, pg.id, { baseVersion: 2, title: "Ескалація" })).rejects.toMatchObject({ status: 403 });
    });
});

// ---- F. soft-deleted pages ---------------------------------------------------------

describe("F. soft-deleted pages", () => {
    it("deletePage does not silently delete a branch the actor has no admin on", async () => {
        // MEDIUM: deletePage soft-deletes the whole subtree via recursive CTE without checking admin on each node.
        const sp = await space();
        const u = await human();
        await grant("space", sp.id, who(u), "read");
        const parent = await page(sp.id, "Гілка для видалення");
        const child = await page(sp.id, "Закрита дитина", "", parent.id);
        await grant("page", parent.id, who(u), "admin");
        await grant("page", child.id, who(u), "none");

        await expect(svc.deletePage(u, parent.id)).rejects.toMatchObject({ status: 403 });
        expect((await svc.getPage(admin, child.id)).id).toBe(child.id);
    });

    it("a non-author reviewer cannot read an open proposal on a soft-deleted page", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Пропозиція на видаленій");
        const reviewer = await human();
        await grant("space", sp.id, who(reviewer), "edit");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "propose");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "нова" });
        await svc.deletePage(admin, pg.id);

        await expect(svc.getProposal(reviewer, prop.id)).rejects.toMatchObject({ status: 404 });
    });

    it("acceptProposal on a proposal whose page is soft-deleted fails and writes nothing", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Прийняти після видалення", "оригінал");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "propose");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "нова" });
        await svc.deletePage(admin, pg.id);

        await expect(svc.acceptProposal(admin, prop.id)).rejects.toMatchObject({ status: 409 });
        const row = await db.one<{ status: string }>("SELECT status FROM proposals WHERE id = $1", [prop.id]);
        expect(row?.status).toBe("open");
    });

    it("createProposal against a soft-deleted page is refused", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Видалена мішень");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "propose");
        await svc.deletePage(admin, pg.id);

        await expect(svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" })).rejects.toMatchObject({
            status: 404,
        });
    });
});

// ---- G. listings and reads never reveal unreadable items ---------------------------

describe("G. listings do not reveal unreadable items", () => {
    it("listSpaces pageCount counts only pages the actor can read", async () => {
        const sp = await space();
        const u = await human();
        const visible = await page(sp.id, "Видима");
        await page(sp.id, "Прихована 1");
        await page(sp.id, "Прихована 2");
        await grant("page", visible.id, who(u), "read");

        const dto = (await svc.listSpaces(u)).find((s) => s.id === sp.id);
        expect(dto?.pageCount).toBe(1);
    });

    it("listSpaces omits a space where the actor has neither space level nor any readable page", async () => {
        const sp = await space();
        await page(sp.id, "Закрита сторінка секрет");
        const u = await human();
        expect((await svc.listSpaces(u)).map((s) => s.id)).not.toContain(sp.id);
    });

    it("getTree exposes no title or id of an unreadable page", async () => {
        const sp = await space();
        const u = await human();
        const readable = await page(sp.id, "Відкрита назва");
        const hiddenParent = await page(sp.id, "ТАЄМНА_НАЗВА_ГІЛКИ");
        const hiddenChild = await page(sp.id, "ТАЄМНА_ДИТИНА", "", hiddenParent.id);
        await grant("page", readable.id, who(u), "read");

        const tree = await svc.getTree(u, sp.id);
        expectNoLeak(tree, ["ТАЄМНА_НАЗВА_ГІЛКИ", "ТАЄМНА_ДИТИНА", hiddenParent.id, hiddenChild.id]);
    });

    it("search returns no title, snippet or id of an unreadable page", async () => {
        const sp = await space();
        const u = await human();
        const readable = await page(sp.id, "Відкритий документ", "звичайний текст");
        const hidden = await page(sp.id, "Таємний документ", "таємнийзміст зовсім секрет");
        await grant("page", readable.id, who(u), "read");

        await flushSearchIndex();
        const hits = await svc.search(u, "таємнийзміст");
        expect(hits).toEqual([]);
        await flushSearchIndex();
        expectNoLeak(await svc.search(u, "документ"), [hidden.id, "Таємний документ", "таємнийзміст"]);
        await flushSearchIndex();
        const scoped = await svc.search(u, "документ", { spaceId: sp.id });
        expect(scoped.map((h) => h.pageId)).toEqual([readable.id]);
    });

    it("search still returns a readable match when many unreadable pages outrank it", async () => {
        // LOW (correctness under permissions): search filters by access AFTER LIMIT limit*5 in SQL.
        const hiddenSpace = await space();
        const openSpace = await space();
        const u = await human();
        await grant("space", openSpace.id, who(u), "read");
        for (let i = 0; i < 12; i++) await page(hiddenSpace.id, "алфа", "алфа");
        const visible = await page(openSpace.id, "Інше", "довгий текст, у якому алфа згадується один раз");

        await flushSearchIndex();
        const hits = await svc.search(u, "алфа", { limit: 2 });
        expect(hits.map((h) => h.pageId)).toContain(visible.id);
    });

    it("exportSpace paths and content contain no title, content or id of an unreadable ancestor", async () => {
        const sp = await space();
        const u = await human();
        const hiddenParent = await page(sp.id, "СЕКРЕТНИЙ_БАТЬКО", "СЕКРЕТНИЙ_ВМІСТ_БАТЬКА");
        const readableChild = await page(sp.id, "Видима дитина", "відкритий текст", hiddenParent.id);
        await grant("page", readableChild.id, who(u), "read");

        const files = await svc.exportSpace(u, sp.id);
        expect(files.map((f) => f.path).some((p) => p.includes("Видима дитина"))).toBe(true);
        expectNoLeak(files, ["СЕКРЕТНИЙ_БАТЬКО", "СЕКРЕТНИЙ_ВМІСТ_БАТЬКА", hiddenParent.id]);
    });

    it("listStale applies the limit after access filtering, so unreadable overdue pages do not crowd out readable ones", async () => {
        const hiddenSpace = await space();
        const openSpace = await space();
        const u = await human();
        await grant("space", openSpace.id, who(u), "read");
        const overdueIds: string[] = [];
        for (let i = 0; i < 3; i++) overdueIds.push((await page(hiddenSpace.id, `Прострочена ${i}`, "x", null, 1)).id);
        const visible = await page(openSpace.id, "Прострочена видима", "x", null, 1);
        for (const id of [...overdueIds, visible.id]) {
            await db.query("UPDATE pages SET updated_at = now() - interval '30 days' WHERE id = $1", [id]);
        }

        // No spaceId filter: the unreadable overdue pages live in another space and must not take the single slot.
        const stale = await svc.listStale(u, { limit: 1 });
        expect(stale.map((p) => p.id)).toEqual([visible.id]);
        expectNoLeak(await svc.listStale(u, { limit: 50 }), overdueIds);
    });

    it("listProposals does not list a proposal on a page the actor cannot read", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Закрита для пропозицій");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "propose");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x", title: "ПРОПОЗИЦІЯ_СЕКРЕТ" });
        const outsider = await human();

        const list = await svc.listProposals(outsider);
        expect(list.map((p) => p.id)).not.toContain(prop.id);
        expectNoLeak(list, ["ПРОПОЗИЦІЯ_СЕКРЕТ"]);
    });

    it("getProposal on a proposal the actor cannot read returns 404", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Закрита сторінка, пропозиція");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "propose");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" });
        const outsider = await human();

        await expect(svc.getProposal(outsider, prop.id)).rejects.toMatchObject({ status: 404 });
    });

    it("an author who lost read access gets no base-revision text from getProposal", async () => {
        // MEDIUM: canSeeProposal lets the author in unconditionally, and proposalDiff() reads revisions.content_md
        // of the base version, which the author may no longer be allowed to read.
        const sp = await space();
        const pg = await page(sp.id, "Базова версія", "BASE_SECRET_TEXT_XQ7");
        const author = await human();
        await grant("space", sp.id, who(author), "edit");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "PROPOSED_TEXT_ZK3" });
        await grant("space", sp.id, who(author), "none");

        const dto = await svc.getProposal(author, prop.id).catch((e) => e);
        expectNoLeak(dto, ["BASE_SECRET_TEXT_XQ7"]);
    });

    it("an author who lost read access no longer sees the proposal in listProposals", async () => {
        // DESIGN QUESTION: canSeeProposal keeps authors visible to their own proposals after read is revoked.
        const sp = await space();
        const pg = await page(sp.id, "Автор втрачає доступ");
        const author = await human();
        await grant("space", sp.id, who(author), "edit");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" });
        await grant("space", sp.id, who(author), "none");

        expect((await svc.listProposals(author)).map((p) => p.id)).not.toContain(prop.id);
    });

    it("getPage does not expose the id of an unreadable parent", async () => {
        // LOW: PageDto.parentId is the raw parent_id; getTree() already hides it for the same case.
        const sp = await space();
        const parent = await page(sp.id, "Закритий батько id");
        const child = await page(sp.id, "Відкрита дитина id", "", parent.id);
        const u = await human();
        await grant("page", child.id, who(u), "read");

        const dto = await svc.getPage(u, child.id);
        expect(dto.parentId).not.toBe(parent.id);
        expectNoLeak(dto, [parent.id]);
    });

    it("every page-scoped read of an unreadable page returns 404", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Повністю закрита", "секрет");
        await svc.addComment(admin, pg.id, "коментар адміна");
        const u = await human();

        await expect(svc.getPage(u, pg.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listComments(u, pg.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listAttachments(u, pg.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listRevisions(u, pg.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getRevision(u, pg.id, 1)).rejects.toMatchObject({ status: 404 });
        await expect(svc.diff(u, pg.id, 1, 1)).rejects.toMatchObject({ status: 404 });
        await expect(svc.listGrants(u, "page", pg.id)).rejects.toMatchObject({ status: 404 });
        await expect(svc.addComment(u, pg.id, "ззовні")).rejects.toMatchObject({ status: 404 });
    });

    it("an invisible space answers 404, not 403, so its existence is not confirmed", async () => {
        const sp = await space();
        const u = await human();
        await expect(svc.getSpace(u, sp.key)).rejects.toMatchObject({ status: 404 });
        await expect(svc.getSpace(u, sp.id)).rejects.toMatchObject({ status: 404 });
    });

    it("createPage under an unreadable parent returns 404, not 403", async () => {
        const sp = await space();
        const hidden = await page(sp.id, "Закритий батько створення");
        const u = await human();
        await expect(svc.createPage(u, { spaceId: sp.id, parentId: hidden.id, title: "Дитина" })).rejects.toMatchObject({ status: 404 });
    });
});

// ---- H. proposal review ----------------------------------------------------------------

describe("H. proposal review rights", () => {
    it("an agent capped at propose cannot accept a proposal", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Прийняття агентом");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" });

        await expect(svc.acceptProposal(ag.actor, prop.id)).rejects.toMatchObject({ status: 403 });
        expect((await svc.getProposal(admin, prop.id)).status).toBe("open");
    });

    it("an agent capped at propose cannot reject a proposal", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Відхилення агентом");
        const ag = await makeAgent({ maxLevel: "propose" });
        await grant("space", sp.id, who(ag.actor as { type: "agent"; id: string }), "edit");
        const prop = await svc.createProposal(ag.actor, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" });

        await expect(svc.rejectProposal(ag.actor, prop.id)).rejects.toMatchObject({ status: 403 });
    });

    it("only the author can withdraw a proposal", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Відкликання чужої");
        const author = await human();
        const other = await human();
        await grant("space", sp.id, who(author), "propose");
        await grant("space", sp.id, who(other), "edit");
        const prop = await svc.createProposal(author, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "x" });

        await expect(svc.withdrawProposal(other, prop.id)).rejects.toMatchObject({ status: 403 });
    });

    it("createProposal with a baseVersion that does not exist is refused", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Неіснуюча версія");
        const u = await human();
        await grant("space", sp.id, who(u), "propose");
        await expect(svc.createProposal(u, { kind: "edit", pageId: pg.id, baseVersion: 999, contentMd: "x" })).rejects.toMatchObject({
            status: 400,
        });
    });
});
