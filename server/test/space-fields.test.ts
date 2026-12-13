/**
 * Space name, description and icon: a name is at most 120 characters, a description at most 500, an icon at most 32 with
 * no control characters. Lengths count code points. A new space is checked in full; an update checks only the values it
 * changes, so a value a space already holds (written before the limits) keeps working.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const EMAIL = "admin@space-fields.test";
const ORIGIN = "http://localhost:80";
const NAME_MESSAGE = "Назва простору — не більше 120 символів";
const DESCRIPTION_MESSAGE = "Опис простору — не більше 500 символів";
const ICON_MESSAGE = "Іконка простору — не більше 32 символів, без керівних знаків";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let cookie: string;
let seq = 0;
const key = (): string => `SF${++seq}${Date.now().toString(36)}`.slice(0, 32);

async function spaceRow(id: string): Promise<{ name: string; description: string; icon: string } | undefined> {
    const rows = await db.query<{ name: string; description: string; icon: string }>("SELECT name, description, icon FROM spaces WHERE id = $1", [id]);
    return rows[0];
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

describe("space fields in the service, for a new space", () => {
    it("accepts a 120-character name, a 500-character description and a 32-character icon", async () => {
        const sp = await svc.createSpace(admin, { key: key(), name: "а".repeat(120), description: "б".repeat(500), icon: "i".repeat(32) });
        expect(sp.name).toHaveLength(120);
        expect(sp.description).toHaveLength(500);
    });

    it("refuses a 121-character name with the Ukrainian message, and writes no space", async () => {
        const k = key();
        await expect(svc.createSpace(admin, { key: k, name: "а".repeat(121) })).rejects.toMatchObject({ status: 400, message: NAME_MESSAGE });
        expect(await db.query("SELECT 1 FROM spaces WHERE key = $1", [k])).toHaveLength(0);
    });

    it("counts a name in code points: 120 emoji fit, 121 do not", async () => {
        await expect(svc.createSpace(admin, { key: key(), name: "🙂".repeat(120) })).resolves.toBeDefined();
        await expect(svc.createSpace(admin, { key: key(), name: "🙂".repeat(121) })).rejects.toMatchObject({ status: 400, message: NAME_MESSAGE });
    });

    it("refuses a 501-character description", async () => {
        await expect(svc.createSpace(admin, { key: key(), name: "Опис", description: "б".repeat(501) })).rejects.toMatchObject({
            status: 400,
            message: DESCRIPTION_MESSAGE,
        });
    });

    it("refuses a 33-character icon and an icon with a line break", async () => {
        await expect(svc.createSpace(admin, { key: key(), name: "Іконка", icon: "i".repeat(33) })).rejects.toMatchObject({ status: 400, message: ICON_MESSAGE });
        await expect(svc.createSpace(admin, { key: key(), name: "Іконка", icon: "book\n" })).rejects.toMatchObject({ status: 400, message: ICON_MESSAGE });
    });
});

describe("POST /api/spaces", () => {
    it("answers 400 with the message for a long name, and creates nothing", async () => {
        const k = key();
        const res = await app.inject({
            method: "POST",
            url: "/api/spaces",
            headers: { cookie, origin: ORIGIN },
            payload: { key: k, name: "а".repeat(121) },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toBe(NAME_MESSAGE);
        expect(await db.query("SELECT 1 FROM spaces WHERE key = $1", [k])).toHaveLength(0);
    });
});

describe("PATCH /api/spaces/:id checks what it changes", () => {
    it("refuses a changed name, description or icon that is over its limit, and keeps the stored values", async () => {
        const sp = await svc.createSpace(admin, { key: key(), name: "Стара назва", description: "Опис", icon: "book" });
        const patch = (payload: Record<string, unknown>) =>
            app.inject({ method: "PATCH", url: `/api/spaces/${sp.id}`, headers: { cookie, origin: ORIGIN }, payload });

        const longName = await patch({ name: "а".repeat(121) });
        expect(longName.statusCode).toBe(400);
        expect(longName.json().error.message).toBe(NAME_MESSAGE);

        const longDescription = await patch({ description: "б".repeat(501) });
        expect(longDescription.statusCode).toBe(400);
        expect(longDescription.json().error.message).toBe(DESCRIPTION_MESSAGE);

        const badIcon = await patch({ icon: "i".repeat(33) });
        expect(badIcon.statusCode).toBe(400);
        expect(badIcon.json().error.message).toBe(ICON_MESSAGE);

        expect(await spaceRow(sp.id)).toEqual({ name: "Стара назва", description: "Опис", icon: "book" });
    });

    it("accepts a changed name of exactly 120 characters", async () => {
        const sp = await svc.createSpace(admin, { key: key(), name: "Коротка" });
        const res = await app.inject({ method: "PATCH", url: `/api/spaces/${sp.id}`, headers: { cookie, origin: ORIGIN }, payload: { name: "а".repeat(120) } });
        expect(res.statusCode).toBe(200);
        expect((await spaceRow(sp.id))?.name).toHaveLength(120);
    });

    it("keeps a value the space already holds above the limit, when the update does not change it", async () => {
        // A row written before the limits: a 600-character description. Saving a new name must still work, and the
        // form sends the description back unchanged.
        const id = newId();
        const legacy = "д".repeat(600);
        await db.query("INSERT INTO spaces (id, key, name, description, icon, created_by) VALUES ($1, $2, $3, $4, $5, $6)", [
            id,
            key(),
            "Стара",
            legacy,
            "book",
            admin.id,
        ]);
        const res = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${id}`,
            headers: { cookie, origin: ORIGIN },
            payload: { name: "Нова", description: legacy, icon: "book" },
        });
        expect(res.statusCode).toBe(200);
        expect(await spaceRow(id)).toEqual({ name: "Нова", description: legacy, icon: "book" });

        // Changing that same description to another 501-character text is a new value, and it is refused.
        const changed = await app.inject({
            method: "PATCH",
            url: `/api/spaces/${id}`,
            headers: { cookie, origin: ORIGIN },
            payload: { description: "е".repeat(501) },
        });
        expect(changed.statusCode).toBe(400);
        expect(changed.json().error.message).toBe(DESCRIPTION_MESSAGE);
    });
});
