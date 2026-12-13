/**
 * Migrations and upgrades on PGlite. The schema file runs in full on every start, so the questions are:
 * does a second start change nothing, and does a database created by an OLDER schema (git history) come out
 * intact and with the newer features working. Версії схеми збережені у fixtures/schemas разом із тестами.
 */
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";


/** Архіви коду й нові клони працюють без історії старого репозиторію. */
function schemaAt(rev: string): string {
    return readFileSync(new URL(`./fixtures/schemas/${rev.replace("^", "-parent")}.sql`, import.meta.url), "utf8");
}

/** Same statement split as db.ts migrate(). */
const statementsOf = (sql: string): string[] => sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);

/** Creates a PGlite directory holding a database exactly as an older server version left it, then lets `seed` add data. */
async function oldDatabase(dir: string, rev: string, seed: (pg: PGlite) => Promise<void>): Promise<void> {
    const pg = new PGlite(dir, { extensions: { pg_trgm } });
    await pg.waitReady;
    for (const stmt of statementsOf(schemaAt(rev))) await pg.query(stmt);
    await seed(pg);
    await pg.close();
}

let root: string;
let seq = 0;
const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wrz-mig-"));
});

afterAll(() => {
    rmSync(root, { recursive: true, force: true });
});

async function makeAdmin(db: Db): Promise<Actor> {
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        `${uid("adm")}@mig.local`,
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    return { type: "user", id, name: "Адмін", email: "adm@mig.local", isAdmin: true };
}

describe("startup migration on the current schema", () => {
    it("a second start on the same PGlite directory keeps every row and adds no duplicates", async () => {
        const dir = join(root, "reopen");
        let db = await openDb({ pgliteDir: dir });
        const svc: Services = createServices(db);
        const admin = await makeAdmin(db);
        const sp = await svc.createSpace(admin, { key: uid("RO"), name: "Повтор" });
        await svc.createPage(admin, { spaceId: sp.id, title: "Сторінка", contentMd: "текст" });
        await db.close();

        db = await openDb({ pgliteDir: dir });
        await db.close();
        db = await openDb({ pgliteDir: dir });

        const everyone = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM groups WHERE is_everyone");
        expect(everyone[0].n).toBe(1);
        const pages = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM pages");
        expect(pages[0].n).toBe(1);
        const unmatched = await db.query<{ n: number }>(
            "SELECT COUNT(*)::int AS n FROM audit_log a WHERE NOT EXISTS (SELECT 1 FROM webhook_outbox o WHERE o.id = a.id)",
        );
        expect(unmatched[0].n).toBe(0);
        const outbox = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM webhook_outbox");
        const audit = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_log");
        expect(outbox[0].n).toBe(audit[0].n);
        await db.close();
    }, 60_000);
});

describe("upgrade from the first schema (a3e441f)", () => {
    const dir = () => join(root, "from-a3e441f");

    it("keeps users, spaces, pages and revisions, and the new tables and outbox trigger work", async () => {
        const adminId = newId();
        const spaceId = newId();
        const pageId = newId();
        await oldDatabase(dir(), "a3e441f", async (pg) => {
            await pg.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
                adminId,
                "old-admin@wikirazom.local",
                "Старий адмін",
                await hashPassword("admin-pass-123"),
            ]);
            await pg.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'OLD', 'Старий простір')", [spaceId]);
            await pg.query(
                "INSERT INTO pages (id, space_id, title, content_md, version) VALUES ($1, $2, 'Стара сторінка', 'збережений текст', 3)",
                [pageId, spaceId],
            );
            for (let v = 1; v <= 3; v++) {
                await pg.query(
                    "INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id) VALUES ($1, $2, $3, 'Стара сторінка', $4, 'user', $5)",
                    [newId(), pageId, v, `версія ${v}`, adminId],
                );
            }
            await pg.query(
                "INSERT INTO audit_log (actor_type, actor_id, action, resource_type, resource_id, detail) VALUES ('user', $1, 'page.create', 'page', $2, '{}')",
                [adminId, pageId],
            );
        });

        const db = await openDb({ pgliteDir: dir() });
        const svc = createServices(db);
        const admin: Actor = { type: "user", id: adminId, name: "Старий адмін", email: "old-admin@wikirazom.local", isAdmin: true };

        const page = await svc.getPage(admin, pageId);
        expect(page.title).toBe("Стара сторінка");
        expect(page.version).toBe(3);
        expect(page.contentMd).toBe("збережений текст");
        expect((await svc.listRevisions(admin, pageId)).map((r) => r.version)).toEqual([3, 2, 1]);

        // New features on the upgraded database: attachments table, new audit rows, outbox trigger.
        const file = await svc.uploadAttachment(admin, pageId, {
            fileName: "нотатка.txt",
            mimeType: "text/plain",
            data: new TextEncoder().encode("вкладення після оновлення"),
        });
        expect(file.fileName).toBe("нотатка.txt");
        const updated = await svc.updatePage(admin, pageId, { baseVersion: 3, contentMd: "нова версія" });
        expect(updated.version).toBe(4);
        const outbox = await db.query<{ event: { action: string } }>(
            "SELECT event FROM webhook_outbox WHERE id = (SELECT MAX(id) FROM audit_log)",
        );
        expect(outbox).toHaveLength(1);
        expect(outbox[0].event.action).toBe("page.update");
        // The pre-upgrade audit row survives, and the outbox has exactly one row per audit row.
        const oldAudit = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'page.create'");
        expect(oldAudit[0].n).toBe(1);
        await db.close();
    }, 90_000);
});

describe("upgrade from the webhook cursor dispatcher (8cf5383)", () => {
    const dir = () => join(root, "from-8cf5383");

    it("backfills the outbox with audit rows after the old cursor only, and does it once", async () => {
        await oldDatabase(dir(), "8cf5383", async (pg) => {
            for (let id = 1; id <= 5; id++) {
                await pg.query(
                    "INSERT INTO audit_log (id, actor_type, actor_id, action, resource_type, resource_id, detail) VALUES ($1, 'user', NULL, 'page.create', 'page', 'p', '{}')",
                    [id],
                );
            }
            // The old dispatcher had delivered everything up to and including id 3.
            await pg.query("INSERT INTO settings (key, value) VALUES ('webhooks.cursor', $1::jsonb)", [JSON.stringify(3)]);
        });

        let db = await openDb({ pgliteDir: dir() });
        const first = await db.query<{ id: string }>("SELECT id FROM webhook_outbox ORDER BY id");
        expect(first.map((r) => Number(r.id))).toEqual([4, 5]);
        await db.close();

        db = await openDb({ pgliteDir: dir() });
        const second = await db.query<{ id: string }>("SELECT id FROM webhook_outbox ORDER BY id");
        expect(second.map((r) => Number(r.id))).toEqual([4, 5]);
        await db.close();
    }, 90_000);
});

describe("upgrade from before title_explicit (1002222^)", () => {
    const dir = () => join(root, "from-pre-title-explicit");

    it("an open proposal whose author renamed the page keeps that rename when accepted after the upgrade", async () => {
        const adminId = newId();
        const authorId = newId();
        const spaceId = newId();
        const pageId = newId();
        const proposalId = newId();
        await oldDatabase(dir(), "1002222^", async (pg) => {
            await pg.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'rev@mig.local', 'Рецензент', $2, TRUE)", [
                adminId,
                await hashPassword("admin-pass-123"),
            ]);
            await pg.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, 'auth@mig.local', 'Автор', $2)", [
                authorId,
                await hashPassword("author-pass-123"),
            ]);
            await pg.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'REN', 'Перейменування')", [spaceId]);
            await pg.query("INSERT INTO pages (id, space_id, title, content_md, version) VALUES ($1, $2, 'Стара назва', 'текст', 1)", [pageId, spaceId]);
            await pg.query(
                "INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id) VALUES ($1, $2, 1, 'Стара назва', 'текст', 'user', $3)",
                [newId(), pageId, adminId],
            );
            // The author's proposal renames the page and changes nothing else.
            await pg.query(
                `INSERT INTO proposals (id, kind, space_id, page_id, base_version, title, content_md, author_type, author_id)
                 VALUES ($1, 'edit', $2, $3, 1, 'Нова назва', 'текст', 'user', $4)`,
                [proposalId, spaceId, pageId, authorId],
            );
        });

        const db = await openDb({ pgliteDir: dir() });
        const svc = createServices(db);
        const reviewer: Actor = { type: "user", id: adminId, name: "Рецензент", email: "rev@mig.local", isAdmin: true };
        await svc.acceptProposal(reviewer, proposalId);
        const page = await svc.getPage(reviewer, pageId);
        // Before the upgrade this proposal renamed the page: the upgrade must not silently drop that intent.
        expect(page.title).toBe("Нова назва");
        await db.close();
    }, 90_000);
});
