/**
 * Pinned pages of a space: an update may send expectedPinnedPageIds, the pins the client read. If the stored pins differ
 * (order included) when the row is locked, the save answers 409 and keeps the newer pins. Without the field, a save
 * replaces the pins as before.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const EMAIL = "admin@pins-conflict.test";
const ORIGIN = "http://localhost:80";
const CONFLICT = "Закріплені сторінки вже змінили: оновіть вітрину";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let cookie: string;
let p1: PageDto;
let p2: PageDto;
let p3: PageDto;
let seq = 0;

/** A fresh space with three pages, so that each case starts from an empty pin list. */
async function fresh(): Promise<SpaceDto> {
    const sp = await svc.createSpace(admin, { key: `PC${++seq}${Date.now().toString(36)}`.slice(0, 32), name: "Закріплення" });
    p1 = await svc.createPage(admin, { spaceId: sp.id, title: "Перша", contentMd: "Текст." });
    p2 = await svc.createPage(admin, { spaceId: sp.id, title: "Друга", contentMd: "Текст." });
    p3 = await svc.createPage(admin, { spaceId: sp.id, title: "Третя", contentMd: "Текст." });
    return sp;
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        EMAIL,
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id: adminId, name: "Адмін", email: EMAIL, isAdmin: true };
    app = await buildApp({ db, services: svc });
    cookie = `wrz_session=${await createSession(db, adminId)}`;
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

describe("expectedPinnedPageIds in the service", () => {
    it("saves the pins when the list the client read matches the stored one", async () => {
        const sp = await fresh();
        const saved = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id], expectedPinnedPageIds: [] });
        expect(saved.pinnedPageIds).toEqual([p1.id]);
    });

    it("answers 409 with the message when another save changed the pins, and keeps the newer pins", async () => {
        const sp = await fresh();
        // The first admin read an empty list. The second one pins p2 in the meantime.
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p2.id] });
        await expect(svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id], expectedPinnedPageIds: [] })).rejects.toMatchObject({
            status: 409,
            code: "conflict",
            message: CONFLICT,
        });
        expect((await svc.getSpace(admin, sp.id)).pinnedPageIds).toEqual([p2.id]);
    });

    it("compares the order too: the same pins in another order are a conflict", async () => {
        const sp = await fresh();
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id, p2.id] });
        await expect(svc.updateSpace(admin, sp.id, { pinnedPageIds: [p3.id], expectedPinnedPageIds: [p2.id, p1.id] })).rejects.toMatchObject({
            status: 409,
        });
        const saved = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p3.id], expectedPinnedPageIds: [p1.id, p2.id] });
        expect(saved.pinnedPageIds).toEqual([p3.id]);
    });

    it("without the field, a save replaces the pins as before", async () => {
        const sp = await fresh();
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id] });
        const replaced = await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p3.id] });
        expect(replaced.pinnedPageIds).toEqual([p3.id]);
    });

    it("two saves that start from the same list: one is saved, the other answers 409", async () => {
        const sp = await fresh();
        const results = await Promise.allSettled([
            svc.updateSpace(admin, sp.id, { pinnedPageIds: [p1.id], expectedPinnedPageIds: [] }),
            svc.updateSpace(admin, sp.id, { pinnedPageIds: [p2.id], expectedPinnedPageIds: [] }),
        ]);
        const saved = results.filter((r) => r.status === "fulfilled");
        const refused = results.filter((r) => r.status === "rejected");
        expect(saved).toHaveLength(1);
        expect(refused).toHaveLength(1);
        expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
        const stored = (await svc.getSpace(admin, sp.id)).pinnedPageIds;
        expect(stored).toEqual((saved[0] as PromiseFulfilledResult<SpaceDto>).value.pinnedPageIds);
    });
});

describe("PATCH /api/spaces/:id with expectedPinnedPageIds", () => {
    it("answers 409 with code conflict and the message, and writes nothing", async () => {
        const sp = await fresh();
        await svc.updateSpace(admin, sp.id, { pinnedPageIds: [p2.id] });
        const res = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${sp.id}`,
            headers: { cookie, origin: ORIGIN },
            payload: { pinnedPageIds: [p1.id], expectedPinnedPageIds: [] },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: { code: "conflict", message: CONFLICT } });
        expect((await svc.getSpace(admin, sp.id)).pinnedPageIds).toEqual([p2.id]);
    });

    it("saves with a matching expectedPinnedPageIds", async () => {
        const sp = await fresh();
        const res = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${sp.id}`,
            headers: { cookie, origin: ORIGIN },
            payload: { pinnedPageIds: [p1.id], expectedPinnedPageIds: [] },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().pinnedPageIds).toEqual([p1.id]);
    });
});
