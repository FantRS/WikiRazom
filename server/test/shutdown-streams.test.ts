/**
 * Shutdown with open studio streams. A change stream stays open until it is closed, and an agent's long poll can wait for
 * 25 s. The wiki's http server drains every open request before it closes the database, so both must end when the shutdown
 * starts (studio.endStreams, called from index.ts before app.close()).
 */
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import { createStudio, type StudioBridge } from "../src/studio.js";
import type { Actor } from "../src/types.js";

let db: Db;
let svc: Services;
let studio: StudioBridge;
let app: FastifyInstance | undefined;
let base: string;
let dir: string;
let cookie: string;
let projectId: string;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    dir = mkdtempSync(join(tmpdir(), "wrz-shutdown-"));
    studio = await createStudio({ db, isolated: true, dataDir: dir, log: { log: () => undefined, error: console.error } });
    app = await buildApp({ db, services: svc, studio });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        "admin@shutdown.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "admin@shutdown.test", isAdmin: true };
    const space = await svc.createSpace(admin, { key: "sd", name: "Склад" });
    const reader = await svc.createUser(admin, { email: "reader@shutdown.test", name: "Читач", password: "password-123" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: reader.id, level: "read" });
    projectId = (await studio.createProject(space.id, { name: "Схема" }, adminId)).id;

    const res = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "reader@shutdown.test", password: "password-123" }),
    });
    expect(res.status).toBe(200);
    cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
}, 120_000);

afterAll(async () => {
    studio?.endStreams();
    if (app) await app.close();
    await studio?.close();
    await db?.close();
    rmSync(dir, { recursive: true, force: true });
});

describe("shutdown with open studio streams", () => {
    it("ends an open change stream and a long poll, so app.close() returns at once", async () => {
        const stream = await fetch(`${base}/studio/api/stream`, { headers: { cookie } });
        expect(stream.status).toBe(200);
        const body = stream.body!.getReader();
        try {
            // SSE може передати retry та hello у різних фрагментах HTTP.
            const decoder = new TextDecoder();
            let hello = "";
            for (let i = 0; i < 8 && !hello.includes("event: hello"); i++) {
                const chunk = await body.read();
                if (chunk.done) break;
                hello += decoder.decode(chunk.value, { stream: true });
            }
            expect(hello).toContain("event: hello");

            // A sequence number far ahead of the project's changes: the poll waits for its full 25 s unless it is ended.
            const poll = fetch(`${base}/studio/api/projects/${projectId}/changes?since=2147483000&wait=25`, { headers: { cookie } });
            await new Promise((resolve) => setTimeout(resolve, 300));

            const started = Date.now();
            studio.endStreams();
            const outcome = await Promise.race([
                app!.close().then(() => "closed" as const),
                new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
            ]);
            app = undefined;
            expect(outcome).toBe("closed");
            expect(Date.now() - started).toBeLessThan(3_000);

            let ended = false;
            for (let i = 0; i < 20 && !ended; i++) ended = (await body.read()).done;
            expect(ended).toBe(true);
            expect((await poll).status).toBe(200);
        } finally {
            studio.endStreams();
            await body.cancel().catch(() => {});
        }
    }, 30_000);
});
