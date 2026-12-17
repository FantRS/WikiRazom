/**
 * Differential test: the set-based SQL count (spaceCounts, used by listSpaces) must agree with the in-memory engine
 * (spaceAccess, computeLevels) for every actor on random data: random trees with deleted and orphaned pages, random
 * grants on spaces and pages for users, agents and groups (including denies), owners and creators, an archived space,
 * page-scoped and space-scoped agent tokens, and admins.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, createAgentToken, hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { spaceAccess, spaceCounts, readablePagesBatch } from "../src/permissions.js";
import type { Actor, Level } from "../src/types.js";

/** Deterministic PRNG (mulberry32): a failing scenario reproduces from its seed. */
function prng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const LEVEL_CHOICES: Level[] = ["none", "read", "comment", "propose", "edit", "admin"];
const TOKEN_LEVELS: Level[] = ["read", "comment", "propose", "edit"];

let db: Db;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
}, 120_000);

afterAll(async () => {
    await db?.close();
});

interface Scenario {
    spaceIds: string[];
    actors: Actor[];
}

async function build(seed: number): Promise<Scenario> {
    const rnd = prng(seed * 7919 + 17);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
    const chance = (p: number): boolean => rnd() < p;
    const tag = `s${seed}`;

    const humans: { id: string; isAdmin: boolean }[] = [];
    for (let i = 0; i < 4; i++) {
        const id = newId();
        const isAdmin = i === 3 && seed % 2 === 0;
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, $5)", [
            id,
            `${tag}-${i}@sqlcount.test`,
            `Людина ${tag}-${i}`,
            await hashPassword("password-123"),
            isAdmin,
        ]);
        humans.push({ id, isAdmin });
    }

    const agentIds: string[] = [];
    for (let i = 0; i < 2; i++) {
        const id = newId();
        await db.query("INSERT INTO agents (id, name, created_by) VALUES ($1, $2, $3)", [id, `${tag}-agent-${i}`, humans[0]?.id]);
        agentIds.push(id);
    }

    const groupIds: string[] = [];
    for (let i = 0; i < 2; i++) {
        const id = newId();
        await db.query("INSERT INTO groups (id, name, description) VALUES ($1, $2, '')", [id, `${tag}-group-${i}`]);
        groupIds.push(id);
    }
    for (const g of groupIds) {
        for (const h of humans) if (chance(0.5)) await db.query("INSERT INTO group_members (group_id, member_type, member_id) VALUES ($1, 'user', $2)", [g, h.id]);
        for (const a of agentIds) if (chance(0.5)) await db.query("INSERT INTO group_members (group_id, member_type, member_id) VALUES ($1, 'agent', $2)", [g, a]);
    }

    const spaceIds: string[] = [];
    for (let i = 0; i < 3; i++) {
        const id = newId();
        const archived = i === 2 && seed % 3 === 0;
        await db.query("INSERT INTO spaces (id, key, name, archived_at) VALUES ($1, $2, $3, CASE WHEN $4 THEN now() ELSE NULL END)", [
            id,
            `${tag}k${i}`,
            `Простір ${tag}-${i}`,
            archived,
        ]);
        spaceIds.push(id);
    }

    const pageIds: { id: string; space: string }[] = [];
    for (const sp of spaceIds) {
        for (let i = 0; i < 30; i++) {
            const id = newId();
            const parentPool = pageIds.filter((p) => p.space === sp);
            const parent = parentPool.length && chance(0.8) ? pick(parentPool).id : null;
            const owner = chance(0.5) ? pick(humans).id : null;
            const creator = pick(humans).id;
            await db.query(
                `INSERT INTO pages (id, space_id, parent_id, title, content_md, owner_id, deleted_at, created_by_type, created_by_id, updated_by_type, updated_by_id)
                 VALUES ($1, $2, $3, $4, 'x', $5, CASE WHEN $6 THEN now() ELSE NULL END, 'user', $7, 'user', $7)`,
                [id, sp, parent, `Сторінка ${i}`, owner, chance(0.1), creator],
            );
            pageIds.push({ id, space: sp });
        }
    }

    const principals: { type: "user" | "agent" | "group"; id: string }[] = [
        ...humans.map((h) => ({ type: "user" as const, id: h.id })),
        ...agentIds.map((a) => ({ type: "agent" as const, id: a })),
        ...groupIds.map((g) => ({ type: "group" as const, id: g })),
    ];
    for (let i = 0; i < 70; i++) {
        const onSpace = chance(0.3);
        const resource = onSpace ? { type: "space", id: pick(spaceIds) } : { type: "page", id: pick(pageIds).id };
        const principal = pick(principals);
        await db.query(
            `INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
            [newId(), resource.type, resource.id, principal.type, principal.id, pick(LEVEL_CHOICES)],
        );
    }

    const actors: Actor[] = humans.map((h) => ({ type: "user", id: h.id, name: "", email: "", isAdmin: h.isAdmin }));
    for (const agentId of agentIds) {
        for (let t = 0; t < 2; t++) {
            const spaceIdsScope = chance(0.5) ? null : spaceIds.filter(() => chance(0.6));
            const pageIdsScope = chance(0.5) ? null : pageIds.filter(() => chance(0.2)).map((p) => p.id);
            const tok = await createAgentToken(db, {
                agentId,
                name: `t${t}`,
                spaceIds: spaceIdsScope,
                pageIds: pageIdsScope,
                maxLevel: pick(TOKEN_LEVELS),
                tools: null,
                expiresAt: null,
                createdBy: humans[0]?.id ?? "",
            });
            const actor = await agentFromToken(db, tok.token);
            if (actor) actors.push(actor);
        }
    }
    return { spaceIds, actors };
}

describe("spaceCounts (SQL) agrees with spaceAccess (in memory)", () => {
    for (let seed = 1; seed <= 8; seed++) {
        it(`random scenario ${seed}: every actor sees the same root levels and readable counts`, { timeout: 180_000 }, async () => {
            const sc = await build(seed);
            expect(sc.actors.length).toBeGreaterThan(4);
            let recursiveCalls = 0;
            const pooled: Db = { ...db, pooled: true, query<T>(sql: string, args?: unknown[]) {
                if (/WITH RECURSIVE/i.test(sql)) recursiveCalls++;
                return db.query<T>(sql, args);
            } };
            for (const id of sc.spaceIds) await spaceAccess(pooled, sc.actors[0], id);
            for (const actor of sc.actors) {
                const visible = await readablePagesBatch(pooled, actor, sc.spaceIds);
                const counts = await spaceCounts(db, actor, sc.spaceIds);
                recursiveCalls = 0;
                expect(await spaceCounts(pooled, actor, sc.spaceIds)).toEqual(counts);
                expect(recursiveCalls).toBe(0);
                for (const spaceId of sc.spaceIds) {
                    const expected = await spaceAccess(db, actor, spaceId);
                    expect(new Set(visible.get(spaceId) ?? [])).toEqual(
                        new Set([...expected.levels].filter(([,level]) => level !== "none").map(([id]) => id)),
                    );
                    const readable = [...expected.levels.values()].filter((l) => l !== "none").length;
                    const where = `seed ${seed}, ${actor.type} ${actor.id}, space ${spaceId}`;
                    const got = counts.get(spaceId);
                    if (expected.archived) {
                        expect(got, where).toBeUndefined();
                        continue;
                    }
                    if (actor.type === "agent" && actor.token?.spaceIds && !actor.token.spaceIds.includes(spaceId)) {
                        // Outside the token's spaces: the service never lists it, and the in-memory engine gives nothing.
                        expect(got, where).toBeUndefined();
                        expect(expected.level, where).toBe("none");
                        expect(readable, where).toBe(0);
                        continue;
                    }
                    expect(got, where).toBeDefined();
                    expect(got?.level, `${where}: root level`).toBe(expected.level);
                    expect(got?.readable, `${where}: readable pages`).toBe(readable);
                }
            }
        });
    }
});
