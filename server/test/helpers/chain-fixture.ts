/**
 * Fixtures for the 1500-level chain tests. deep-chain.test.ts checks results and deep-chain.test.ts's timing twin
 * (perf-deep-chain.test.ts) times the same calls. Chains are inserted with SQL, parent first, the way createPage would
 * build them.
 */
import { performance } from "node:perf_hooks";
import type { Services } from "../../src/contract.js";
import { type Db, newId, openDb } from "../../src/db.js";
import type { GrantRow, PageNode } from "../../src/permissions.js";
import { createServices } from "../../src/services.js";
import type { Actor, Level } from "../../src/types.js";

export const DEPTH = 1500;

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

let seq = 0;
export const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;

export interface ChainWorld {
    db: Db;
    svc: Services;
    admin: Actor;
    reader: Actor;
    adminId: string;
    readerId: string;
}

/** Opens the in-memory database with one admin and one reader. */
export async function openChainWorld(): Promise<ChainWorld> {
    const db = await openDb({ pgliteDir: "memory" });
    const svc = createServices(db);
    const adminId = newId();
    const readerId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [adminId, "admin-chain@test.local", "Адмін"]);
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', FALSE)", [readerId, "reader-chain@test.local", "Читач"]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "admin-chain@test.local", isAdmin: true };
    const reader: Actor = { type: "user", id: readerId, name: "Читач", email: "reader-chain@test.local", isAdmin: false };
    return { db, svc, admin, reader, adminId, readerId };
}

export async function newSpace(w: ChainWorld): Promise<string> {
    const id = newId();
    await w.db.query("INSERT INTO spaces (id, key, name, created_by) VALUES ($1, $2, 'Ланцюг', $3)", [id, uid("CH"), w.adminId]);
    return id;
}

/** Chain of `levels` pages in one space, parent first. Returns ids root -> leaf. */
export async function chain(db: Db, spaceId: string, levels: number, prefix: string): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < levels; i++) ids.push(newId());
    const rows = ids.map((id, i) => [id, spaceId, i === 0 ? null : ids[i - 1], `${prefix} ${i}`, "x"]);
    await insertRows(db, "pages", ["id", "space_id", "parent_id", "title", "content_md"], rows);
    return ids;
}

/**
 * Input for computeLevels on a chain of `depth` levels: the pages leaf first, an edit grant on the space for the reader,
 * and an explicit "none" grant on the root. The walk up from the leaf meets the depth limit before it reaches the root.
 */
export function denyOnRootCase(reader: Actor, depth: number): { pages: PageNode[]; grants: GrantRow[]; spaceId: string } {
    const levels: string[] = Array.from({ length: depth }, () => newId());
    const pages: PageNode[] = levels.map((id, i) => ({ id, parent_id: i === 0 ? null : levels[i - 1], owner_id: null })).reverse();
    const spaceId = newId();
    const grants = [
        { resource_type: "space" as const, resource_id: spaceId, principal_type: "user" as const, principal_id: reader.id, level: "edit" as Level },
        { resource_type: "page" as const, resource_id: levels[0], principal_type: "user" as const, principal_id: reader.id, level: "none" as Level },
    ];
    return { pages, grants, spaceId };
}
