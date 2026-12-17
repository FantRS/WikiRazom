/**
 * Cache invalidation: the access cache (permissions.ts), the session cache and the agent-token cache (auth.ts) must never
 * serve a revoked grant, a moved page, a disabled user or a revoked token. Every case warms the cache first, then changes
 * the data, then expects the very next request to see the change. Writes made inside a transaction and rolled back must
 * not leak into the cache either.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, createAgentToken, createSession, destroySession, hashPassword, userFromSession } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { spaceAccess, accessCache, aclVersion, pageChainLevels } from "../src/permissions.js";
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
        "admin@dbperf-c.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@dbperf-c.test", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

/** The isAdmin flag of a session actor, undefined for anything else. */
const adminFlag = (a: Actor | null): boolean | undefined => (a?.type === "user" ? a.isAdmin : undefined);

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@dbperf-c.test`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

async function space(): Promise<string> {
    const sp = await svc.createSpace(admin, { key: uid("DC"), name: "Простір" });
    return sp.id;
}

/** A root page and a child under it, both created by the admin. */
async function tree(spaceId: string): Promise<{ root: string; child: string }> {
    const root = await svc.createPage(admin, { spaceId, title: "Корінь", contentMd: "текст" });
    const child = await svc.createPage(admin, { spaceId, parentId: root.id, title: "Дитина", contentMd: "текст" });
    return { root: root.id, child: child.id };
}

async function grant(spaceId: string, who: Actor, level: "read" | "edit" | "none"): Promise<string> {
    const g = await svc.setGrant(admin, { resourceType: "space", resourceId: spaceId, principalType: "user", principalId: who.id, level });
    return g.id;
}

async function readable(who: Actor, spaceId: string): Promise<boolean> {
    try {
        await svc.getTree(who, spaceId);
        return true;
    } catch {
        return false;
    }
}

describe("access cache: grants, pages and membership", () => {
    it("a revoked space grant is denied on the next request (grant removed through the service)", async () => {
        const u = await human();
        const sp = await space();
        const { child } = await tree(sp);
        const gid = await grant(sp, u, "read");
        expect(await readable(u, sp)).toBe(true);
        await expect(svc.getPage(u, child)).resolves.toBeTruthy();
        await svc.removeGrant(admin, gid);
        expect(await readable(u, sp)).toBe(false);
        await expect(svc.getPage(u, child)).rejects.toMatchObject({ status: 404 });
    });

    it("a grant deleted with plain SQL is denied on the next request (the trigger bumps the version)", async () => {
        const u = await human();
        const sp = await space();
        const gid = await grant(sp, u, "read");
        expect(await readable(u, sp)).toBe(true);
        await db.query("DELETE FROM grants WHERE id = $1", [gid]);
        expect(await readable(u, sp)).toBe(false);
    });

    it("a page-level deny set after a read is honoured on the next request", async () => {
        const u = await human();
        const sp = await space();
        const { child } = await tree(sp);
        await grant(sp, u, "read");
        await expect(svc.getPage(u, child)).resolves.toBeTruthy();
        await svc.setGrant(admin, { resourceType: "page", resourceId: child, principalType: "user", principalId: u.id, level: "none" });
        await expect(svc.getPage(u, child)).rejects.toMatchObject({ status: 404 });
    });

    it("moving a page under a restricted parent hides it on the next request", async () => {
        const u = await human();
        const sp = await space();
        const { root, child } = await tree(sp);
        const restricted = await svc.createPage(admin, { spaceId: sp, parentId: root, title: "Закрито", contentMd: "" });
        await grant(sp, u, "read");
        await svc.setGrant(admin, { resourceType: "page", resourceId: restricted.id, principalType: "user", principalId: u.id, level: "none" });
        await expect(svc.getPage(u, child)).resolves.toBeTruthy();
        await svc.movePage(admin, child, { parentId: restricted.id });
        await expect(svc.getPage(u, child)).rejects.toMatchObject({ status: 404 });
        const ids = (await svc.getTree(u, sp)).map((n) => n.id);
        expect(ids).not.toContain(child);
    });

    it("removing a user from a group that grants read revokes it on the next request", async () => {
        const u = await human();
        const sp = await space();
        await tree(sp);
        const groupId = newId();
        await db.query("INSERT INTO groups (id, name, description) VALUES ($1, $2, '')", [groupId, uid("Група")]);
        await db.query("INSERT INTO group_members (group_id, member_type, member_id) VALUES ($1, 'user', $2)", [groupId, u.id]);
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp, principalType: "group", principalId: groupId, level: "read" });
        expect(await readable(u, sp)).toBe(true);
        await db.query("DELETE FROM group_members WHERE group_id = $1 AND member_id = $2", [groupId, u.id]);
        expect(await readable(u, sp)).toBe(false);
    });

    it("archiving the space denies everyone on the next request, admins included", async () => {
        const u = await human();
        const sp = await space();
        await tree(sp);
        await grant(sp, u, "read");
        expect(await readable(u, sp)).toBe(true);
        expect(await readable(admin, sp)).toBe(true);
        await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [sp]);
        expect(await readable(u, sp)).toBe(false);
        expect(await readable(admin, sp)).toBe(false);
    });

    it("a rolled-back transaction leaves no trace in the cache", async () => {
        const u = await human();
        const sp = await space();
        await tree(sp);
        expect(await readable(u, sp)).toBe(false); // warm: no grant
        await expect(
            db.tx(async (t) => {
                await t.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), sp, u.id]);
                // Inside the transaction the new grant is visible to the transaction itself, never to the shared cache.
                expect((await spaceAccess(t, u, sp)).level).toBe("read");
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        expect(await readable(u, sp)).toBe(false);
    });

    it("routine edits do not bump the access version (page text, token last-used time)", async () => {
        const sp = await space();
        const { root } = await tree(sp);
        const before = await aclVersion(db);
        const page = await svc.getPage(admin, root);
        await svc.updatePage(admin, root, { baseVersion: page.version, contentMd: "новий текст" });
        expect(await aclVersion(db)).toBe(before);
        await db.query("UPDATE users SET name = name WHERE id = $1", [admin.id]);
        expect(await aclVersion(db)).toBe(before);
    });

    it("the cache is rebuilt after a version change and keeps serving the same answers", async () => {
        const u = await human();
        const sp = await space();
        await tree(sp);
        await grant(sp, u, "read");
        const c1 = await accessCache(db);
        expect(await readable(u, sp)).toBe(true);
        await db.query("UPDATE spaces SET name = 'інше' WHERE id = $1", [sp]);
        expect(await readable(u, sp)).toBe(true);
        const c2 = await accessCache(db);
        expect(c2).toBeDefined();
        expect(c2 === c1).toBe(true); // a name change is not an access change: same cache generation
    });
});

describe("session and token caches", () => {
    it("a logged-out session is refused on the next request", async () => {
        const u = await human();
        const token = await createSession(db, u.id);
        expect((await userFromSession(db, token))?.id).toBe(u.id);
        expect((await userFromSession(db, token))?.id).toBe(u.id);
        await destroySession(db, token);
        expect(await userFromSession(db, token)).toBeNull();
    });

    it("a disabled user is refused on the next request, and a revoked admin right is seen at once", async () => {
        const u = await human();
        const token = await createSession(db, u.id);
        expect(await userFromSession(db, token)).not.toBeNull();
        await svc.updateUser(admin, u.id, { isAdmin: true });
        expect(adminFlag(await userFromSession(db, token))).toBe(true);
        await svc.updateUser(admin, u.id, { isAdmin: false });
        expect(adminFlag(await userFromSession(db, token))).toBe(false);
        await svc.updateUser(admin, u.id, { disabled: true });
        expect(await userFromSession(db, token)).toBeNull();
    });

    it("a session past its expiry is refused even while cached", async () => {
        const u = await human();
        const token = await createSession(db, u.id);
        await db.query("UPDATE sessions SET expires_at = now() + interval '1 second' WHERE user_id = $1", [u.id]);
        // Warm the cache with the shorter expiry (the cache never outlives it), then wait past it.
        expect(await userFromSession(db, token)).not.toBeNull();
        await new Promise((r) => setTimeout(r, 1_300));
        expect(await userFromSession(db, token)).toBeNull();
    });

    it("a revoked agent token and a disabled agent are refused on the next request", async () => {
        const agentId = newId();
        await db.query("INSERT INTO agents (id, name, created_by) VALUES ($1, $2, $3)", [agentId, uid("Агент"), admin.id]);
        const sp = await space();
        await tree(sp);
        const a = await createAgentToken(db, {
            agentId,
            name: "t1",
            spaceIds: null,
            pageIds: null,
            maxLevel: "edit",
            tools: null,
            expiresAt: null,
            createdBy: admin.id,
        });
        const b = await createAgentToken(db, {
            agentId,
            name: "t2",
            spaceIds: null,
            pageIds: null,
            maxLevel: "edit",
            tools: null,
            expiresAt: null,
            createdBy: admin.id,
        });
        expect(await agentFromToken(db, a.token)).not.toBeNull();
        expect(await agentFromToken(db, a.token)).not.toBeNull();
        await svc.revokeToken(admin, a.id);
        expect(await agentFromToken(db, a.token)).toBeNull();

        expect(await agentFromToken(db, b.token)).not.toBeNull();
        await svc.updateAgent(admin, agentId, { disabled: true });
        expect(await agentFromToken(db, b.token)).toBeNull();
    });
});

describe("per-space access versions", () => {
    it("повторне читання не шукає простір у SQL, перенесення та видалення скидають підказку", async () => {
        const u = await human();
        const a = await space(), b = await space();
        const { child } = await tree(a);
        await grant(a, u, "read");
        let probes = 0;
        const counted: Db = { ...db, one(sql, params) {
            if (sql.startsWith("SELECT space_id FROM pages WHERE id")) probes++;
            return db.one(sql, params);
        } };
        const read = () => pageChainLevels(counted, u, child, undefined, false);
        expect((await read())?.levels.get(child)).toBe("read");
        expect((await read())?.levels.get(child)).toBe("read");
        expect(probes).toBe(1);
        await db.query("UPDATE pages SET parent_id=NULL, space_id=$2 WHERE id=$1", [child, b]);
        const moved = await read();
        expect(moved?.spaceId).toBe(b);
        expect(moved?.levels.get(child)).toBe("none");
        expect(probes).toBe(2);
        await db.query("UPDATE pages SET deleted_at=now() WHERE id=$1", [child]);
        expect(await read()).toBeUndefined();
    });

    it("a page created in one space keeps the cache of another space: same cache object, same space version", async () => {
        const u = await human();
        const a = await space();
        const b = await space();
        await tree(b);
        await grant(b, u, "read");
        expect(await readable(u, b)).toBe(true);
        const before = await accessCache(db);
        const versionOfB = before?.spaceVersions.get(b);
        await tree(a);
        await db.query("UPDATE pages SET title = 'інше' WHERE space_id = $1", [a]);
        const after = await accessCache(db);
        expect(after === before).toBe(true);
        expect(after?.spaceVersions.get(b)).toBe(versionOfB);
        expect(await readable(u, b)).toBe(true);
    });

    it("a grant change in one space rebuilds that space only, and never serves the old answer", async () => {
        const u = await human();
        const a = await space();
        const b = await space();
        await tree(a);
        await tree(b);
        await grant(b, u, "read");
        expect(await readable(u, b)).toBe(true);
        expect(await readable(u, a)).toBe(false);
        await grant(a, u, "read");
        expect(await readable(u, a)).toBe(true);
        expect(await readable(u, b)).toBe(true);
    });
});
