/**
 * Lost updates: two admin writes to one user, agent, space or webhook, started together, must both survive.
 * Each update used to read the row before its transaction and write every column back from that copy, so the
 * later write undid the earlier one: a re-enabled account, an old password, an old signing secret, an old name.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { createSettingsStore, settingsFor } from "../src/settings/store.js";
import { randomBytes } from "node:crypto";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

let db: Db;
let svc: Services;
let admin: Actor;
let savedAllowPrivate: string | undefined;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    // A literal loopback address is a valid webhook target only when private targets are allowed for this suite.
    savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    db = await openDb({ pgliteDir: "memory" });
    await createSettingsStore(db, { env: { ...process.env, SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString("base64") } });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [id, "admin@lost.local", "Адмін"]);
    admin = { type: "user", id, name: "Адмін", email: "admin@lost.local", isAdmin: true };
}, 60_000);

afterAll(async () => {
    if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
    else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
    await db?.close();
});

async function newUser(): Promise<string> {
    const u = await svc.createUser(admin, { email: `${uid("lu")}@lost.local`, name: "Ім'я", password: "password-123" });
    return u.id;
}

describe("concurrent admin updates keep both changes", () => {
    it("a disable and a rename of one user both stick", async () => {
        const id = await newUser();
        await Promise.all([svc.updateUser(admin, id, { disabled: true }), svc.updateUser(admin, id, { name: "Нове ім'я" })]);
        const row = (await svc.listUsers(admin)).find((u) => u.id === id);
        expect(row).toMatchObject({ disabled: true, name: "Нове ім'я" });
    });

    it("a promotion to admin and a rename of one user both stick", async () => {
        const id = await newUser();
        await Promise.all([svc.updateUser(admin, id, { isAdmin: true }), svc.updateUser(admin, id, { name: "Перейменований" })]);
        const row = (await svc.listUsers(admin)).find((u) => u.id === id);
        expect(row).toMatchObject({ isAdmin: true, name: "Перейменований" });
    });

    it("a password reset survives a concurrent rename of the same user", async () => {
        const id = await newUser();
        await Promise.all([svc.updateUser(admin, id, { password: "новий-пароль-456" }), svc.updateUser(admin, id, { name: "Ще раз" })]);
        const stored = await db.one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [id]);
        expect(await verifyPassword("новий-пароль-456", stored?.password_hash ?? "")).toBe(true);
        expect(await verifyPassword("password-123", stored?.password_hash ?? "")).toBe(false);
    });

    it("a disable and a description change of one agent both stick", async () => {
        const ag = await svc.createAgent(admin, { name: uid("lagent") });
        await Promise.all([svc.updateAgent(admin, ag.id, { disabled: true }), svc.updateAgent(admin, ag.id, { description: "опис" })]);
        const row = (await svc.listAgents(admin)).find((x) => x.id === ag.id);
        expect(row).toMatchObject({ disabled: true, description: "опис" });
    });

    it("a name edit and an icon edit of one space both stick", async () => {
        const sp = await svc.createSpace(admin, { key: uid("LS"), name: "Початкова" });
        await Promise.all([svc.updateSpace(admin, sp.id, { name: "Нова назва" }), svc.updateSpace(admin, sp.id, { icon: "book" })]);
        const row = await db.one<{ name: string; icon: string }>("SELECT name, icon FROM spaces WHERE id = $1", [sp.id]);
        expect(row).toMatchObject({ name: "Нова назва", icon: "book" });
    });

    it("a rotated webhook secret survives a concurrent toggle of the same webhook", async () => {
        const hook = await svc.createWebhook(admin, { url: "https://127.0.0.1/hook", events: ["page.update"], spaceIds: null });
        const [rotated] = await Promise.all([
            svc.updateWebhook(admin, hook.id, { rotateSecret: true }),
            svc.updateWebhook(admin, hook.id, { active: false }),
        ]);
        const stored = await db.one<{ secret: string; active: boolean }>("SELECT secret, active FROM webhooks WHERE id = $1", [hook.id]);
        expect(rotated.secret).toBeTruthy();
        expect(stored?.secret).toMatch(/^enc1:/);
        expect(settingsFor(db).openWebhook(hook.id, stored!.secret)).toBe(rotated.secret);
        expect(stored?.active).toBe(false);
    });

    it("a membership save over a group changed since it was loaded is refused, and the other admin's member stays", async () => {
        const group = await svc.createGroup(admin, { name: uid("Склад") });
        const ag = await svc.createAgent(admin, { name: uid("member") });
        // Admin B adds an agent after admin A loaded the group (empty). A then saves an unrelated change from that snapshot.
        await svc.setGroupMembers(admin, group.id, [{ type: "agent", id: ag.id }]);
        await expect(svc.setGroupMembers(admin, group.id, [], [])).rejects.toMatchObject({ status: 409 });
        const after = (await svc.listGroups(admin)).find((g) => g.id === group.id);
        expect(after?.members.map((m) => m.id)).toEqual([ag.id]);

        // A save from the current snapshot goes through.
        const current = [{ type: "agent" as const, id: ag.id }];
        await expect(svc.setGroupMembers(admin, group.id, [], current)).resolves.toMatchObject({ members: [] });
    });
});
