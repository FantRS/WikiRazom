/**
 * Adversarial races for pages and proposals on a real PostgreSQL server (PGlite serializes everything, so it
 * cannot show these). Setup copied from postgres.concurrency.test.ts; uses the embedded-postgres binaries, no
 * Docker. Skip with SKIP_PG=1. Race tests repeat several times because a race may not hit on every try; a
 * passing run therefore means "not reproduced", not "impossible".
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { initdbArgs } from "../scripts/pg-initdb.js";

const skip = process.env.SKIP_PG === "1";
const SLOW = 180_000;

describe.skipIf(skip)("PostgreSQL adversarial pages and proposals", () => {
    let pgCtl: (() => void) | undefined;
    let port = 0;
    let dir: string;
    let db: Db;
    let svc: Services;
    let admin: Actor;
    let seq = 0;

    const uid = (prefix: string): string => `${prefix}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

    async function human(): Promise<Actor> {
        const u = await svc.createUser(admin, { email: `${uid("u")}@pg.local`, name: uid("Людина"), password: "password-123" });
        return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
    }

    async function newSpace() {
        return svc.createSpace(admin, { key: uid("pg"), name: uid("Простір") });
    }

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), "wrz-pg-adv-"));
        port = 55000 + Math.floor(Math.random() * 5000);
        const bin = join(dirname(createRequire(import.meta.url).resolve(`@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`)), "..", "native", "bin");
        const exe = (name: string) => join(bin, process.platform === "win32" ? `${name}.exe` : name);
        const pwFile = join(dir, "pw.txt");
        writeFileSync(pwFile, "wrz");
        execFileSync(exe("initdb"), initdbArgs(join(dir, "data"), "wrz", pwFile), { stdio: "ignore" });
        // pg_ctl drops administrator privileges on Windows, which the postgres binary itself refuses to run with.
        pgCtl = () => execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"], { stdio: "ignore" });
        execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${port}`, "-l", join(dir, "log.txt"), "-w", "start"], { stdio: "ignore" });
        const { default: pgLib } = await import("pg");
        const c = new pgLib.Client({ connectionString: `postgres://wrz:wrz@127.0.0.1:${port}/postgres` });
        await c.connect();
        await c.query("CREATE DATABASE wrz");
        await c.end();
        db = await openDb({ url: `postgres://wrz:wrz@127.0.0.1:${port}/wrz` });
        svc = createServices(db);
        const id = newId();
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
            id,
            "admin@pg.local",
            "Адмін",
            await hashPassword("admin-pass-123"),
        ]);
        admin = { type: "user", id, name: "Адмін", email: "admin@pg.local", isAdmin: true };
    }, 180_000);

    afterAll(async () => {
        await db?.close();
        pgCtl?.();
        rmSync(dir, { recursive: true, force: true });
    }, 60_000);

    it("gives concurrent creates under one parent distinct positions", async () => {
        const sp = await newSpace();
        const parent = await svc.createPage(admin, { spaceId: sp.id, title: "Батько", contentMd: "x" });
        await Promise.all(
            Array.from({ length: 8 }, (_, n) => svc.createPage(admin, { spaceId: sp.id, parentId: parent.id, title: `Дочірня ${n}`, contentMd: `${n}` })),
        );
        const rows = await db.query<{ position: number }>(
            "SELECT position FROM pages WHERE parent_id = $1 AND deleted_at IS NULL",
            [parent.id],
        );
        expect(rows).toHaveLength(8);
        expect(new Set(rows.map((r) => r.position)).size).toBe(8);
    }, SLOW);

    it("never leaves a live child under a deleted parent when a create races the parent's delete", async () => {
        const sp = await newSpace();
        for (let round = 0; round < 15; round++) {
            const parent = await svc.createPage(admin, { spaceId: sp.id, title: `Батько ${round}`, contentMd: "x" });
            const [del] = await Promise.allSettled([
                svc.deletePage(admin, parent.id),
                svc.createPage(admin, { spaceId: sp.id, parentId: parent.id, title: `Дитина ${round}`, contentMd: "y" }),
            ]);
            expect(del.status, `round ${round}: delete must succeed`).toBe("fulfilled");
            const orphans = await db.query<{ n: number; parent_deleted: boolean }>(
                `SELECT (SELECT COUNT(*)::int FROM pages WHERE parent_id = $1 AND deleted_at IS NULL) AS n,
                        (SELECT deleted_at IS NOT NULL FROM pages WHERE id = $1) AS parent_deleted`,
                [parent.id],
            );
            expect(orphans[0].parent_deleted, `round ${round}: parent is deleted`).toBe(true);
            expect(orphans[0].n, `round ${round}: live children of a deleted parent`).toBe(0);
        }
    }, SLOW);

    it("never leaves a page under a deleted parent when a move races the destination's delete", async () => {
        const sp = await newSpace();
        for (let round = 0; round < 15; round++) {
            const dest = await svc.createPage(admin, { spaceId: sp.id, title: `Призначення ${round}`, contentMd: "x" });
            const mover = await svc.createPage(admin, { spaceId: sp.id, title: `Переміщувана ${round}`, contentMd: "y" });
            const [del] = await Promise.allSettled([svc.deletePage(admin, dest.id), svc.movePage(admin, mover.id, { parentId: dest.id })]);
            expect(del.status, `round ${round}: delete must succeed`).toBe("fulfilled");
            const orphans = await db.query<{ n: number; parent_deleted: boolean }>(
                `SELECT (SELECT COUNT(*)::int FROM pages WHERE parent_id = $1 AND deleted_at IS NULL) AS n,
                        (SELECT deleted_at IS NOT NULL FROM pages WHERE id = $1) AS parent_deleted`,
                [dest.id],
            );
            expect(orphans[0].parent_deleted, `round ${round}: destination is deleted`).toBe(true);
            expect(orphans[0].n, `round ${round}: live children of a deleted destination`).toBe(0);
        }
    }, SLOW);

    it("records exactly one outcome when accept and reject race on the same proposal", async () => {
        const sp = await newSpace();
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Прийняти або відхилити", contentMd: "v1" });
        const prop = await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "v2" });
        const results = await Promise.allSettled([svc.acceptProposal(admin, prop.id), svc.rejectProposal(admin, prop.id)]);
        const won = results.filter((r) => r.status === "fulfilled");
        expect(won).toHaveLength(1);
        const final = await svc.getProposal(admin, prop.id);
        expect(final.status).toBe((won[0] as PromiseFulfilledResult<{ status: string }>).value.status);
        const after = await svc.getPage(admin, page.id);
        expect(after.version).toBe(final.status === "accepted" ? 2 : 1);
    }, SLOW);

    it("records exactly one outcome when accept and withdraw race on the same proposal", async () => {
        const sp = await newSpace();
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Прийняти або відкликати", contentMd: "v1" });
        const prop = await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "v2" });
        const results = await Promise.allSettled([svc.acceptProposal(admin, prop.id), svc.withdrawProposal(author, prop.id)]);
        const won = results.filter((r) => r.status === "fulfilled");
        expect(won).toHaveLength(1);
        const final = await svc.getProposal(admin, prop.id);
        expect(final.status).toBe((won[0] as PromiseFulfilledResult<{ status: string }>).value.status);
        expect((await svc.getPage(admin, page.id)).version).toBe(final.status === "accepted" ? 2 : 1);
    }, SLOW);

    it("records exactly one outcome when reject and withdraw race on the same proposal", async () => {
        const sp = await newSpace();
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Відхилити або відкликати", contentMd: "v1" });
        const prop = await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "v2" });
        const results = await Promise.allSettled([svc.rejectProposal(admin, prop.id), svc.withdrawProposal(author, prop.id)]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect((await svc.getProposal(admin, prop.id)).status).toMatch(/^(rejected|withdrawn)$/);
    }, SLOW);

    it("creates exactly one page when two accepts of a create proposal race a reject", async () => {
        const sp = await newSpace();
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const prop = await svc.createProposal(author, { kind: "create", spaceId: sp.id, title: "Одна нова", contentMd: "текст" });
        const results = await Promise.allSettled([svc.acceptProposal(admin, prop.id), svc.rejectProposal(admin, prop.id), svc.acceptProposal(admin, prop.id)]);
        const accepted = results.filter((r) => r.status === "fulfilled" && (r.value as { status: string }).status === "accepted");
        const tree = await svc.getTree(admin, sp.id);
        expect(tree.filter((n) => n.title === "Одна нова")).toHaveLength(accepted.length);
        expect(accepted.length).toBeLessThanOrEqual(1);
    }, SLOW);

    it("keeps revisions contiguous and equal to the version when edits and restores run in parallel", async () => {
        const sp = await newSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Паралельно", contentMd: "v1" });
        await Promise.allSettled([
            ...Array.from({ length: 4 }, (_, n) => svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: `правка ${n}` })),
            ...Array.from({ length: 4 }, () => svc.restoreRevision(admin, page.id, 1)),
        ]);
        const final = await svc.getPage(admin, page.id);
        const versions = (await svc.listRevisions(admin, page.id)).map((r) => r.version).sort((x, y) => x - y);
        expect(versions).toEqual(Array.from({ length: final.version }, (_, n) => n + 1));
    }, SLOW);

    it("keeps revisions contiguous when an accept of an edit proposal races a direct edit", async () => {
        const sp = await newSpace();
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Прийняття і правка", contentMd: "Перший.\n\nДругий." });
        const prop = await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: "ПЕРШИЙ.\n\nДругий." });
        await Promise.allSettled([svc.acceptProposal(admin, prop.id, { force: true }), svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "Третій." })]);
        const final = await svc.getPage(admin, page.id);
        const versions = (await svc.listRevisions(admin, page.id)).map((r) => r.version).sort((x, y) => x - y);
        expect(versions).toEqual(Array.from({ length: final.version }, (_, n) => n + 1));
    }, SLOW);
});
