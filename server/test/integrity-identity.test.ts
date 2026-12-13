/**
 * Identity uniqueness: e-mail, space key, agent and group names. Two spellings that a person would read as the same
 * identity must not become two identities, and a login must match the account created with the same address.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

/** ASCII to full-width forms (U+FF01..U+FF5E): "a@b" becomes "ａ＠ｂ". */
const fullWidth = (s: string): string => [...s].map((c) => (c.charCodeAt(0) >= 0x21 && c.charCodeAt(0) <= 0x7e ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("");

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@ident.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@ident.local", isAdmin: true };
    app = await buildApp({ db });
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

const newUser = (email: string, password = "password-123") => svc.createUser(admin, { email, name: uid("Людина"), password });

describe("e-mail identity", () => {
    it("case and surrounding spaces do not create a second account", async () => {
        const base = uid("case");
        await newUser(`${base}@ident.local`);
        await expect(newUser(`  ${base.toUpperCase()}@IDENT.local \t`)).rejects.toMatchObject({ status: 409 });
    });

    it("the same address in NFC and NFD form is one account, not two", async () => {
        const local = `josé${uid("n")}`; // "é" composed
        await newUser(`${local}@ident.local`);
        const decomposed = `${local.normalize("NFD")}@ident.local`; // "e" + combining acute
        expect(decomposed).not.toBe(`${local}@ident.local`);
        await expect(newUser(decomposed)).rejects.toMatchObject({ status: 409 });
    });

    it("a zero-width space inside the address is refused, not stored as a different address", async () => {
        const base = uid("zw");
        await expect(newUser(`${base}@ident.local​`)).rejects.toMatchObject({ status: 400 });
        await expect(newUser(`${base}​@ident.local`)).rejects.toMatchObject({ status: 400 });
    });

    it("a full-width spelling of an existing local part is refused as a duplicate", async () => {
        const base = uid("fw");
        await newUser(`${base}@ident.local`);
        // Only the local part is widened, so the address still passes the format check and must be caught as a duplicate.
        const err = await newUser(`${fullWidth(base)}@ident.local`).then(
            () => null,
            (e: { status?: number }) => e,
        );
        expect(err?.status === 400 || err?.status === 409).toBe(true);
    });

    it("login with the NFD spelling of an address registered in NFC succeeds", async () => {
        const local = `logé${uid("l")}`;
        const password = "password-123";
        await newUser(`${local}@ident.local`, password);
        const res = await app.inject({
            method: "POST",
            url: "/api/auth/login",
            payload: { email: `${local.normalize("NFD")}@ident.local`, password },
        });
        expect(res.statusCode).toBe(200);
    });
});

describe("space keys", () => {
    it("a key that differs only by letter case is a duplicate", async () => {
        const key = uid("Docs");
        await svc.createSpace(admin, { key, name: "Документи" });
        await expect(svc.createSpace(admin, { key: key.toLowerCase(), name: "Документи 2" })).rejects.toMatchObject({ status: 409 });
    });

    it("surrounding spaces in a key do not make a second space", async () => {
        const key = uid("trim");
        await svc.createSpace(admin, { key, name: "Простір" });
        await expect(svc.createSpace(admin, { key: ` ${key} `, name: "Простір 2" })).rejects.toMatchObject({ status: 409 });
    });

    it("a non-ASCII key is refused", async () => {
        await expect(svc.createSpace(admin, { key: "документи", name: "Простір" })).rejects.toMatchObject({ status: 400 });
    });
});

describe("agent and group names", () => {
    it("an agent name repeated with surrounding spaces is a duplicate", async () => {
        const name = uid("bot");
        await svc.createAgent(admin, { name });
        await expect(svc.createAgent(admin, { name: `  ${name} ` })).rejects.toMatchObject({ status: 409 });
    });

    it("agent names that differ only by letter case are duplicates (design: directory picks by name)", async () => {
        const name = uid("Bot");
        await svc.createAgent(admin, { name });
        await expect(svc.createAgent(admin, { name: name.toLowerCase() })).rejects.toMatchObject({ status: 409 });
    });

    it("a group name in NFD form duplicates the NFC form", async () => {
        const name = `Кавé${uid("g")}`;
        await svc.createGroup(admin, { name });
        await expect(svc.createGroup(admin, { name: name.normalize("NFD") })).rejects.toMatchObject({ status: 409 });
    });

    it("a group name with surrounding spaces duplicates the bare name", async () => {
        const name = uid("Редактори");
        await svc.createGroup(admin, { name });
        await expect(svc.createGroup(admin, { name: `  ${name}\t` })).rejects.toMatchObject({ status: 409 });
    });

    it("the built-in everyone group name cannot be taken", async () => {
        await expect(svc.createGroup(admin, { name: "Всі" })).rejects.toMatchObject({ status: 409 });
    });
});
