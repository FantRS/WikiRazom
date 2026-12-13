/**
 * Comment body length: at most COMMENT_MAX_CHARS characters, counted in code points after trimming. The route (zod) and the
 * service check the same rule, so HTTP and direct callers get the same answer, and a refused comment writes no row.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession, hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const EMAIL = "admin@comment-limit.test";
const ORIGIN = "http://localhost:80";
const MESSAGE = "Коментар — не більше 5000 символів";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let cookie: string;
let pageId: string;

async function countComments(): Promise<number> {
    const rows = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM comments WHERE page_id = $1", [pageId]);
    return rows[0]?.n ?? 0;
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
    const space = await svc.createSpace(admin, { key: "CLIM", name: "Ліміт коментаря" });
    pageId = (await svc.createPage(admin, { spaceId: space.id, title: "Сторінка", contentMd: "Текст." })).id;
}, 120_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

describe("comment body length in the service", () => {
    it("keeps 5000 characters and refuses 5001, with the Ukrainian message", async () => {
        const before = await countComments();
        await expect(svc.addComment(admin, pageId, "а".repeat(5000))).resolves.toMatchObject({ body: "а".repeat(5000) });
        await expect(svc.addComment(admin, pageId, "а".repeat(5001))).rejects.toMatchObject({ status: 400, message: MESSAGE });
        expect(await countComments()).toBe(before + 1);
    });

    it("counts code points: 5000 emoji fit (10000 UTF-16 units), 5001 do not", async () => {
        await expect(svc.addComment(admin, pageId, "😀".repeat(5000))).resolves.toBeDefined();
        await expect(svc.addComment(admin, pageId, "😀".repeat(5001))).rejects.toMatchObject({ status: 400, message: MESSAGE });
    });

    it("counts after trimming: padding around a 5000-character text does not make it too long", async () => {
        await expect(svc.addComment(admin, pageId, `   ${"а".repeat(5000)}   `)).resolves.toBeDefined();
    });
});

describe("POST /api/pages/:id/comments body length", () => {
    const post = (body: string) =>
        app.inject({
            method: "POST",
            url: `/api/pages/${pageId}/comments`,
            headers: { cookie, origin: ORIGIN },
            payload: { body },
        });

    it("answers 201 for 5000 characters and 400 with the message for 5001, writing nothing for the refused one", async () => {
        const before = await countComments();
        const ok = await post("б".repeat(5000));
        expect(ok.statusCode).toBe(201);
        expect(await countComments()).toBe(before + 1);

        const refused = await post("б".repeat(5001));
        expect(refused.statusCode).toBe(400);
        expect(refused.json().error.message).toBe(MESSAGE);
        expect(await countComments()).toBe(before + 1);
    });

    it("counts code points on the route too: 5000 emoji pass, 5001 fail", async () => {
        expect((await post("🙂".repeat(5000))).statusCode).toBe(201);
        expect((await post("🙂".repeat(5001))).statusCode).toBe(400);
    });
});
