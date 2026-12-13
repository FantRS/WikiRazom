/**
 * The studio re-checks every open stream against the wiki (studio.ts accessFor, through permissions.ts spaceLevels).
 * The batched check must agree with spaceLevel for every kind of actor, and its cost must not grow with the number of
 * linked spaces: one access-version read serves all of them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { spaceLevel, spaceLevels } from "../src/permissions.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

let db: Db;
let svc: Services;
let admin: Actor;
let user: Actor;
let agent: Actor;
const S = { A: "", B: "", C: "", D: "" };

/** A handle that counts the statements it runs, so a test can compare the cost of two calls. */
function countingDb(inner: Db): { db: Db; count: () => number; reset: () => void } {
    let n = 0;
    const wrapped: Db = {
        query: <T = any>(sql: string, params?: unknown[]) => {
            n++;
            return inner.query<T>(sql, params);
        },
        one: <T = any>(sql: string, params?: unknown[]) => {
            n++;
            return inner.one<T>(sql, params);
        },
        tx: (fn) => inner.tx(fn),
        close: () => inner.close(),
    };
    return {
        db: wrapped,
        count: () => n,
        reset: () => {
            n = 0;
        },
    };
}

async function levelsOf(actor: Actor, ids: string[]): Promise<Record<string, Level | undefined>> {
    const batch = await spaceLevels(db, actor, ids);
    return Object.fromEntries(ids.map((id) => [id, batch.get(id)?.level]));
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);

    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "rv-admin@rv.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "rv-admin@rv.test", isAdmin: true };

    const userId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, FALSE)", [
        userId,
        "rv-user@rv.test",
        "Читач",
        await hashPassword("password-123"),
    ]);
    user = { type: "user", id: userId, name: "Читач", email: "rv-user@rv.test", isAdmin: false };

    S.A = (await svc.createSpace(admin, { key: "ra", name: "Простір A" })).id;
    S.B = (await svc.createSpace(admin, { key: "rb", name: "Простір B" })).id;
    S.C = (await svc.createSpace(admin, { key: "rc", name: "Простір C" })).id;
    S.D = (await svc.createSpace(admin, { key: "rd", name: "Простір D" })).id;

    await svc.setGrant(admin, { resourceType: "space", resourceId: S.A, principalType: "user", principalId: userId, level: "read" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: S.B, principalType: "user", principalId: userId, level: "edit" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: S.C, principalType: "user", principalId: userId, level: "edit" });

    const ag = await svc.createAgent(admin, { name: "Агент перевірки" });
    for (const id of [S.A, S.B, S.C]) {
        await svc.setGrant(admin, { resourceType: "space", resourceId: id, principalType: "agent", principalId: ag.id, level: "edit" });
    }
    // The token may see A and B only, so C is "none" for it whatever the grant says. Its ceiling is "propose", which holds
    // whether or not content.agentsMustPropose (it lowers an edit ceiling to propose) is on.
    const raw = (await svc.createToken(admin, ag.id, { name: "t", maxLevel: "propose", spaceIds: [S.A, S.B] })).token;
    agent = (await agentFromToken(db, raw))!;

    await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [S.C]);
}, 120_000);

afterAll(async () => {
    await db?.close();
});

describe("spaceLevels (batched studio re-check)", () => {
    it.each(["admin", "user", "agent"] as const)("agrees with spaceLevel space by space for a %s actor", async (kind) => {
        const actor = kind === "admin" ? admin : kind === "user" ? user : agent;
        const ids = Object.values(S);
        const batch = await spaceLevels(db, actor, ids);
        for (const id of ids) {
            expect(batch.get(id)?.level, `${kind} on ${id}`).toBe(await spaceLevel(db, actor, id));
            expect(batch.get(id)?.archived).toBe(id === S.C);
        }
    });

    it("gives the expected levels, with an archived space granting nothing (admins included)", async () => {
        const ids = Object.values(S);
        const [a, b, c, d] = ids;
        expect(await levelsOf(user, ids)).toEqual({ [a]: "read", [b]: "edit", [c]: "none", [d]: "none" });
        expect(await levelsOf(admin, ids)).toEqual({ [a]: "admin", [b]: "admin", [c]: "none", [d]: "admin" });
        expect(await levelsOf(agent, ids)).toEqual({ [a]: "propose", [b]: "propose", [c]: "none", [d]: "none" });
    });

    it("runs the same number of statements for one space as for every space", async () => {
        const counted = countingDb(db);
        const ids = Object.values(S);
        await spaceLevels(counted.db, user, ids); // warms the shared access cache once
        counted.reset();
        await spaceLevels(counted.db, user, [S.A]);
        const one = counted.count();
        counted.reset();
        await spaceLevels(counted.db, user, ids);
        expect(counted.count()).toBe(one);
        expect(one).toBeLessThanOrEqual(2);
    });

    it("makes no statement for an empty list", async () => {
        const counted = countingDb(db);
        expect((await spaceLevels(counted.db, user, [])).size).toBe(0);
        expect(counted.count()).toBe(0);
    });
});
