/**
 * Shared fixture for the payload and volume tests: an in-memory database, the HTTP app listening on a local port, an admin
 * session cookie, and a space. The correctness file (test/payload-volume.test.ts) and the timing file
 * (test/perf-payloads.test.ts) both start one of these; each test file owns its own instance.
 */
import { performance } from "node:perf_hooks";
import { hashPassword } from "../../src/auth.js";
import { allowDirectAgentWrites } from "./agent-policy.js";
import { type Db, newId, openDb } from "../../src/db.js";
import { buildApp } from "../../src/http.js";
import { createServices } from "../../src/services.js";
import type { Actor } from "../../src/types.js";

export const MB = 1_000_000;
const ADMIN_EMAIL = "admin-payload@test.local";
const ADMIN_PASSWORD = "admin-pass-123";

export async function startPayloadFixture() {
    const db: Db = await openDb({ pgliteDir: "memory" });
    const svc = createServices(db);
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, 'Адмін', $3, TRUE)", [id, ADMIN_EMAIL, await hashPassword(ADMIN_PASSWORD)]);
    const admin: Actor = { type: "user", id, name: "Адмін", email: ADMIN_EMAIL, isAdmin: true };
    const app = await buildApp({ db, services: svc });
    const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
    const m = /wrz_session=([^;]+)/.exec(String(login.headers["set-cookie"] ?? ""));
    const cookie = m ? `wrz_session=${m[1]}` : "";
    const sp = await svc.createSpace(admin, { key: `PL${Date.now().toString(36)}`, name: "Обсяги" });
    const spaceId = sp.id;

    /** A request as the admin session. */
    async function call(method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) {
        const headers: Record<string, string> = { cookie };
        return app.inject({ method, url, headers, payload: payload as string | undefined });
    }

    return {
        db,
        svc,
        app,
        baseUrl,
        cookie,
        admin,
        spaceId,
        call,
        async close(): Promise<void> {
            await app?.close();
            await db?.close();
        },
    };
}

export type PayloadFixture = Awaited<ReturnType<typeof startPayloadFixture>>;

/** An agent with edit access to the fixture space, and its bearer token (for the MCP tests). */
export async function agentEditToken(fx: PayloadFixture, name: string): Promise<string> {
    const ag = await fx.svc.createAgent(fx.admin, { name: `${name}-${Date.now().toString(36)}` });
    const { token } = await fx.svc.createToken(fx.admin, ag.id, { name: "main", maxLevel: "edit", spaceIds: null, pageIds: null });
    // The agent needs an explicit grant on the space to see it at all.
    await fx.svc.setGrant(fx.admin, { resourceType: "space", resourceId: fx.spaceId, principalType: "agent", principalId: ag.id, level: "edit" });
    return token;
}

export async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
    const t0 = performance.now();
    const value = await fn();
    return { value, ms: performance.now() - t0 };
}

export async function insertRows(db: Db, table: string, cols: string[], rows: unknown[][]): Promise<void> {
    const BATCH = 200;
    for (let s = 0; s < rows.length; s += BATCH) {
        const params: unknown[] = [];
        const tuples = rows.slice(s, s + BATCH).map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(", ")})`);
        await db.query(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")}`, params);
    }
}

/** 50 000 audit rows for the pagination walk. The webhook outbox trigger is paused: this only needs the audit rows. */
export async function seedBulkAudit(db: Db): Promise<void> {
    await db.query("ALTER TABLE audit_log DISABLE TRIGGER audit_log_webhook_outbox");
    await db.query(
        `INSERT INTO audit_log (actor_type, actor_id, action, resource_type, resource_id, detail)
         SELECT 'user', 'actor-' || (g % 20), 'bulk.event', 'page', 'page-' || (g % 900), '{}'::jsonb
         FROM generate_series(1, 50000) AS g`,
    );
    await db.query("ALTER TABLE audit_log ENABLE TRIGGER audit_log_webhook_outbox");
}

/** 10 000 comments on one page, in rows written with SQL. */
export async function seedComments(fx: PayloadFixture, pageId: string): Promise<void> {
    const rows: unknown[][] = [];
    for (let i = 0; i < 10_000; i++) rows.push([newId(), pageId, `Коментар номер ${i} із текстом, щоб було трохи більше тексту`, "user", fx.admin.id]);
    await insertRows(fx.db, "comments", ["id", "page_id", "body", "author_type", "author_id"], rows);
}

/** ASCII text of exactly `size` bytes made of short lines (a realistic shape for a long page). */
export function asciiPage(size: number, seed = 1): string {
    const line = `Рядок ${seed} lorem ipsum dolor sit amet, consectetur adipiscing elit.`.replace(/[^\x20-\x7e\n]/g, "x");
    const unit = `${line}\n`;
    return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

/** Two revisions whose lines all differ: every line of v1 is gone in v2. About 1 MB each. */
export function rewritten(prefix: string): string {
    const lines: string[] = [];
    let size = 0;
    for (let i = 0; size < MB; i++) {
        const line = `${prefix} ${i} ${((i * 2654435761) >>> 0).toString(36)} lorem ipsum`;
        lines.push(line);
        size += line.length + 1;
    }
    return lines.join("\n").slice(0, MB);
}

/** A page whose stored history is v1 then v2 (written with SQL, as the bulk fixtures are). Returns the page id. */
export async function seedRevisionedPage(fx: PayloadFixture, v1: string, v2: string): Promise<string> {
    const page = newId();
    await fx.db.query("INSERT INTO pages (id, space_id, title, content_md, version) VALUES ($1, $2, 'Контроль', $3, 2)", [page, fx.spaceId, v2]);
    await fx.db.query("INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id) VALUES ($1, $2, 1, 'Контроль', $3, 'user', $4)", [newId(), page, v1, fx.admin.id]);
    await fx.db.query("INSERT INTO revisions (id, page_id, version, title, content_md, actor_type, actor_id) VALUES ($1, $2, 2, 'Контроль', $3, 'user', $4)", [newId(), page, v2, fx.admin.id]);
    return page;
}

/**
 * Edit proposal from another user against a page whose live version has moved on since the proposal's base. Accepting
 * it replays the proposal's change onto the live text, which for two fully different 1 MB texts is a conflict (409).
 * Returns the proposal id.
 */
export async function seedConflictingProposal(fx: PayloadFixture, base: string, proposed: string, current: string): Promise<string> {
    const editorId = newId();
    await fx.db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'editor-payload@test.local', 'Редактор', 'x', FALSE)", [editorId]);
    const editor: Actor = { type: "user", id: editorId, name: "Редактор", email: "editor-payload@test.local", isAdmin: false };
    await fx.svc.setGrant(fx.admin, { resourceType: "space", resourceId: fx.spaceId, principalType: "user", principalId: editorId, level: "edit" });
    const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Конфлікт", contentMd: base });
    const prop = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: proposed });
    // The live page moves on: its text now differs from the base the proposal was written against.
    await fx.svc.updatePage(fx.admin, page.id, { baseVersion: page.version, contentMd: current });
    return prop.id;
}
