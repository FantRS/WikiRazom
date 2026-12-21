/**
 * Integrity under concurrency on a real PostgreSQL server (PGlite serializes everything, so races only show here).
 * Uses the PostgreSQL binaries shipped by embedded-postgres: no Docker needed. Skip with SKIP_PG=1.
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

describe.skipIf(skip)("PostgreSQL integrity under concurrency", () => {
    let pgCtl: (() => void) | undefined;
    let dir: string;
    let port = 0;
    let db: Db;
    let svc: Services;
    let admin: Actor;
    let seq = 0;
    const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

    async function human(): Promise<Actor> {
        const u = await svc.createUser(admin, { email: `${uid("c")}@pgc.local`, name: uid("Людина"), password: "password-123" });
        return { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
    }

    /** Status codes of rejected promises (undefined when the rejection is not an application error). */
    const statusesOf = (results: PromiseSettledResult<unknown>[]): (number | undefined)[] =>
        results.filter((r) => r.status === "rejected").map((r) => (r.reason as { status?: number }).status);

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), "wrz-integ-pg-"));
        port = 56000 + Math.floor(Math.random() * 4000);
        const bin = join(dirname(createRequire(import.meta.url).resolve(`@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`)), "..", "native", "bin");
        const exe = (name: string) => join(bin, process.platform === "win32" ? `${name}.exe` : name);
        const pwFile = join(dir, "pw.txt");
        writeFileSync(pwFile, "wrz");
        execFileSync(exe("initdb"), initdbArgs(join(dir, "data"), "wrz", pwFile), { stdio: "ignore" });
        pgCtl = () => execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"], { stdio: "ignore" });
        execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${port}`, "-l", join(dir, "log.txt"), "-w", "start"], { stdio: "ignore" });
        const { default: pgLib } = await import("pg");
        const c = new pgLib.Client({ connectionString: `postgres://wrz:wrz@127.0.0.1:${port}/postgres` });
        await c.connect();
        await c.query("CREATE DATABASE wrz_integ");
        await c.end();
        db = await openDb({ url: `postgres://wrz:wrz@127.0.0.1:${port}/wrz_integ` });
        svc = createServices(db);
        const id = newId();
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
            id,
            "admin@pgc.local",
            "Адмін",
            await hashPassword("admin-pass-123"),
        ]);
        admin = { type: "user", id, name: "Адмін", email: "admin@pgc.local", isAdmin: true };
    }, 180_000);

    afterAll(async () => {
        await db?.close();
        pgCtl?.();
        rmSync(dir, { recursive: true, force: true });
    }, 60_000);

    it("parallel sign-ups with one e-mail create exactly one account; the rest are 409, not database errors", async () => {
        const email = `${uid("same")}@pgc.local`;
        const results = await Promise.allSettled(
            Array.from({ length: 12 }, (_, n) => svc.createUser(admin, { email, name: `Копія ${n}`, password: "password-123" })),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(statusesOf(results).every((s) => s === 409)).toBe(true);
    });

    it("parallel creates with one space key create exactly one space; the rest are 409", async () => {
        const key = uid("K");
        const results = await Promise.allSettled(
            Array.from({ length: 6 }, (_, n) => svc.createSpace(admin, { key, name: `Простір ${n}` })),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(statusesOf(results).every((s) => s === 409)).toBe(true);
    });

    it("parallel creates with one group name or one agent name: one wins, the rest are 409", async () => {
        const name = uid("Група");
        const groups = await Promise.allSettled(Array.from({ length: 5 }, () => svc.createGroup(admin, { name })));
        expect(groups.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(statusesOf(groups).every((s) => s === 409)).toBe(true);

        const agent = uid("агент");
        const agents = await Promise.allSettled(Array.from({ length: 5 }, () => svc.createAgent(admin, { name: agent })));
        expect(agents.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(statusesOf(agents).every((s) => s === 409)).toBe(true);
    });

    it("six parallel saves on the same base version: one wins per round, versions stay contiguous over five rounds", async () => {
        const sp = await svc.createSpace(admin, { key: uid("RND"), name: "Раунди" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Раунди", contentMd: "старт" });
        let version = page.version;
        let wins = 0;
        for (let round = 1; round <= 5; round++) {
            const results = await Promise.allSettled(
                Array.from({ length: 6 }, (_, n) => svc.updatePage(admin, page.id, { baseVersion: version, contentMd: `раунд ${round} правка ${n}` })),
            );
            const fulfilled = results.filter((r) => r.status === "fulfilled").length;
            expect(fulfilled).toBe(1);
            wins += fulfilled;
            version = (await svc.getPage(admin, page.id)).version;
        }
        const revs = await db.query<{ version: number }>("SELECT version FROM revisions WHERE page_id = $1 ORDER BY version", [page.id]);
        expect(revs.map((r) => r.version)).toEqual(revs.map((_, i) => i + 1));
        expect(revs).toHaveLength(wins + 1);
        const audit = await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'page.update' AND resource_id = $1", [page.id]);
        expect(audit?.n).toBe(wins);
    }, 120_000);

    it("writes that race with an accept keep versions contiguous and audit rows equal to successful writes", async () => {
        const sp = await svc.createSpace(admin, { key: uid("MIX"), name: "Суміш" });
        const author = await human();
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: author.id, level: "propose" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Суміш", contentMd: "база" });
        const proposals = [] as string[];
        for (let i = 0; i < 2; i++) {
            proposals.push((await svc.createProposal(author, { kind: "edit", pageId: page.id, baseVersion: 1, contentMd: `пропозиція ${i}` })).id);
        }
        const ops: Promise<unknown>[] = [
            svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "правка A" }),
            svc.updatePage(admin, page.id, { baseVersion: 1, contentMd: "правка B" }),
            svc.acceptProposal(admin, proposals[0]),
            svc.acceptProposal(admin, proposals[1]),
            svc.acceptProposal(admin, proposals[0]),
        ];
        const results = await Promise.allSettled(ops);
        const successes = results.filter((r) => r.status === "fulfilled").length;

        const revs = await db.query<{ version: number }>("SELECT version FROM revisions WHERE page_id = $1 ORDER BY version", [page.id]);
        expect(revs.map((r) => r.version)).toEqual(revs.map((_, i) => i + 1));
        const current = await db.one<{ version: number }>("SELECT version FROM pages WHERE id = $1", [page.id]);
        expect(current?.version).toBe(revs.length);
        expect(revs).toHaveLength(1 + successes);
        // A page edit is audited on the page; an accept is audited on the proposal (resource_type 'proposal').
        const audit = await db.one<{ n: number }>(
            "SELECT COUNT(*)::int AS n FROM audit_log WHERE (resource_id = $1 OR resource_id = ANY($2::text[])) AND action IN ('page.update', 'proposal.accept')",
            [page.id, proposals],
        );
        const acceptedIds = await db.query<{ id: string }>("SELECT id FROM proposals WHERE id = ANY($1) AND status = 'accepted'", [proposals]);
        expect(audit?.n).toBe(successes);
        expect(acceptedIds.length).toBeLessThanOrEqual(2);
    }, 120_000);

    it("every audit row has exactly one outbox row after a burst of concurrent writes", async () => {
        const sp = await svc.createSpace(admin, { key: uid("OBX"), name: "Черга" });
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Черга", contentMd: "т" });
        const results = await Promise.allSettled(Array.from({ length: 20 }, (_, n) => svc.addComment(admin, page.id, `коментар ${n}`)));
        expect(results.every((r) => r.status === "fulfilled")).toBe(true);
        const unmatched = await db.one<{ n: number }>(
            "SELECT COUNT(*)::int AS n FROM audit_log a WHERE NOT EXISTS (SELECT 1 FROM webhook_outbox o WHERE o.id = a.id)",
        );
        expect(unmatched?.n).toBe(0);
        const comments = await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM comments WHERE page_id = $1", [page.id]);
        expect(comments?.n).toBe(20);
    }, 120_000);
});
