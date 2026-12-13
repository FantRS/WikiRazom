import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { isPrivateAddress, postBody } from "../src/outbound.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

// Leftover fixes: Teredo targets in webhooks, and accept/reject of proposals on soft-deleted pages.
// Each it() asserts the SECURE behaviour; do not weaken the assertions.

let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const who = (a: { type: "user" | "agent"; id: string }): { type: "user" | "agent"; id: string } => ({ type: a.type, id: a.id });

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@leftovers.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@leftovers.test", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

// ---- fixtures ----------------------------------------------------------------

async function human(): Promise<Actor> {
    const u = await svc.createUser(admin, { email: `${uid("u")}@leftovers.test`, name: uid("Людина"), password: "password-123" });
    return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
}

async function agentActor(maxLevel: Level = "propose"): Promise<Actor> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const { token } = await svc.createToken(admin, ag.id, {
        name: "main",
        maxLevel,
        spaceIds: null,
        pageIds: null,
        tools: null,
        expiresAt: null,
    });
    const actor = await agentFromToken(db, token);
    if (!actor) throw new Error("token did not resolve");
    return actor;
}

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("SP"), name: uid("Простір") });
}

async function page(spaceId: string, title: string, contentMd = "", parentId: string | null = null) {
    return svc.createPage(admin, { spaceId, parentId, title, contentMd, reviewIntervalDays: null });
}

function grant(resourceType: "space" | "page", resourceId: string, principal: { type: "user" | "agent"; id: string }, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: principal.type, principalId: principal.id, level });
}

async function errOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (e) {
        return e;
    }
    throw new Error("expected the call to fail");
}

// ---- 1. Teredo (2001:0000::/32) in webhook targets ------------------------------

describe("Teredo targets are refused for webhooks", () => {
    // RFC 4380 example address: server 65.54.227.120, obfuscated client.
    const teredoExample = "2001:0:4136:e378:8000:63bf:3fff:fdd2";

    it("refuses the whole 2001:0000::/32 prefix, even with a public-looking embedded address", () => {
        expect(isPrivateAddress(teredoExample)).toBe(true);
        expect(isPrivateAddress("2001:0:0:0:0:0:0:1")).toBe(true);
    });

    it("refuses a Teredo address whose obfuscated client IPv4 is private (10.0.0.1)", () => {
        // client 10.0.0.1 XOR 0xffffffff = f5ff:fffe
        expect(isPrivateAddress("2001:0:4136:e378:8000:63bf:f5ff:fffe")).toBe(true);
    });

    it("refuses a Teredo address whose server IPv4 is private (192.168.1.1)", () => {
        expect(isPrivateAddress("2001:0:c0a8:0101:8000:63bf:3fff:fdd2")).toBe(true);
    });

    it("still allows ordinary public IPv6 addresses next to the prefix", () => {
        expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
        expect(isPrivateAddress("2606:4700:4700::1111")).toBe(false);
    });

    it("postBody refuses a literal Teredo target without any connection", async () => {
        const res = await postBody(`http://[${teredoExample}]/hook`, { "content-type": "application/json" }, "{}", {
            allowPrivate: false,
            timeoutMs: 1_000,
        });
        expect(res.ok).toBe(false);
        expect(res.status).toBeNull();
        expect(res.retryable).toBe(false);
    });
});

// ---- 2. Proposals on soft-deleted pages: accept is 409, reject still works -------

describe("proposals whose page was soft-deleted", () => {
    const GONE = "Сторінку видалено: прийняти пропозицію неможливо, лише відхилити";

    it("accepting an EDIT proposal on a soft-deleted page is a 409 with the clear message and writes nothing", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Видалена редагована", "оригінал");
        const ag = await agentActor();
        await grant("space", sp.id, who(ag), "propose");
        const prop = await svc.createProposal(ag, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "нова" });
        await svc.deletePage(admin, pg.id);

        const err = await errOf(svc.acceptProposal(admin, prop.id));
        expect(err).toMatchObject({ status: 409, message: GONE });
        const row = await db.one<{ status: string }>("SELECT status FROM proposals WHERE id = $1", [prop.id]);
        expect(row?.status).toBe("open");
    });

    it("rejecting an EDIT proposal on a soft-deleted page still works", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Видалена для відхилення", "оригінал");
        const ag = await agentActor();
        await grant("space", sp.id, who(ag), "propose");
        const prop = await svc.createProposal(ag, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "нова" });
        await svc.deletePage(admin, pg.id);

        const rejected = await svc.rejectProposal(admin, prop.id, { note: "сторінку видалено" });
        expect(rejected.status).toBe("rejected");
    });

    it("accepting a CREATE proposal whose parent page was soft-deleted is a 409 and creates no page", async () => {
        const sp = await space();
        const parent = await page(sp.id, "Батько, якого видалять");
        const ag = await agentActor();
        await grant("space", sp.id, who(ag), "propose");
        const title = uid("Дитина");
        const prop = await svc.createProposal(ag, { kind: "create", spaceId: sp.id, parentId: parent.id, title, contentMd: "x" });
        await svc.deletePage(admin, parent.id);

        const err = await errOf(svc.acceptProposal(admin, prop.id));
        expect(err).toMatchObject({ status: 409, message: GONE });
        const created = await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM pages WHERE space_id = $1 AND title = $2", [sp.id, title]);
        expect(created?.n).toBe(0);
        const row = await db.one<{ status: string }>("SELECT status FROM proposals WHERE id = $1", [prop.id]);
        expect(row?.status).toBe("open");
    });

    it("rejecting a CREATE proposal whose parent page was soft-deleted still works", async () => {
        const sp = await space();
        const parent = await page(sp.id, "Батько для відхилення");
        const ag = await agentActor();
        await grant("space", sp.id, who(ag), "propose");
        const prop = await svc.createProposal(ag, { kind: "create", spaceId: sp.id, parentId: parent.id, title: "Чернетка", contentMd: "x" });
        await svc.deletePage(admin, parent.id);

        const rejected = await svc.rejectProposal(admin, prop.id, {});
        expect(rejected.status).toBe("rejected");
    });

    it("accepting an EDIT proposal on a live page still succeeds (no regression)", async () => {
        const sp = await space();
        const pg = await page(sp.id, "Жива сторінка", "оригінал");
        const ag = await agentActor();
        await grant("space", sp.id, who(ag), "propose");
        const prop = await svc.createProposal(ag, { kind: "edit", pageId: pg.id, baseVersion: 1, contentMd: "нова" });

        const accepted = await svc.acceptProposal(admin, prop.id);
        expect(accepted.status).toBe("accepted");
        expect((await svc.getPage(admin, pg.id)).version).toBe(2);
    });
});
