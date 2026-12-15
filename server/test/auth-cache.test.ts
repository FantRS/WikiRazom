/**
 * Authentication caches stay bounded: an entry whose lookup window has passed is swept, a lookup that finds nothing
 * removes its entry, and a revocation drops exactly the entries of the revoked owner. A failing test here is a finding.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    agentFromToken,
    AUTH_RECHECK_MS,
    AUTH_SWEEP_MS,
    authCacheSizes,
    createSession,
    forgetAgent,
    forgetToken,
    forgetUser,
    hashPassword,
    sha256,
    sweepAuthCaches,
    userFromSession,
} from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

const realNow = Date.now;
let offsetMs = 0;
let db: Db;
let svc: Services;
let admin: Actor;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

/** Moves the clock forward without waiting. The caches read Date.now(); database time stays real. */
const advance = (ms: number): void => {
    offsetMs += ms;
};

/** Empties both caches of this database. Sweeping far in the future removes every entry. */
function clearCaches(): void {
    sweepAuthCaches(db, Date.now() + 10 * AUTH_SWEEP_MS);
}

beforeAll(async () => {
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin-cache@test.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin-cache@test.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    vi.restoreAllMocks();
    await db?.close();
});

beforeEach(() => {
    clearCaches();
});

async function makeUser(): Promise<string> {
    const u = await svc.createUser(admin, { email: `${uid("c")}@cache.test`, name: uid("Людина"), password: "password-123" });
    return u.id;
}

async function makeAgent(count: number): Promise<{ agentId: string; tokens: { id: string; token: string }[] }> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const tokens: { id: string; token: string }[] = [];
    for (let i = 0; i < count; i++) {
        const { token, info } = await svc.createToken(admin, ag.id, { name: `t${i}`, maxLevel: "read", spaceIds: null, pageIds: null, tools: null });
        tokens.push({ id: info.id, token });
    }
    return { agentId: ag.id, tokens };
}

it("у режимі MFA не приймає старі парольні сесії навіть з кешу",async()=>{
    const user=await makeUser();
    const plain=await createSession(db,user);
    const mfa=await createSession(db,user,true);
    expect(await userFromSession(db,plain)).toBeTruthy();
    vi.stubEnv("WIKI_REQUIRE_MFA","1");
    try{
        expect(await userFromSession(db,plain)).toBeNull();
        expect(await userFromSession(db,"mfa."+plain)).toBeNull();
        expect(await userFromSession(db,mfa)).toMatchObject({id:user});
    }finally{vi.unstubAllEnvs();}
});

describe("expired entries leave the cache", () => {
    it("an entry past its lookup window is removed by a sweep", async () => {
        const token = await createSession(db, await makeUser());
        await userFromSession(db, token);
        expect(authCacheSizes(db).sessions).toBe(1);
        advance(AUTH_RECHECK_MS + 1);
        sweepAuthCaches(db);
        expect(authCacheSizes(db).sessions).toBe(0);
    });

    it("a lookup that finds nothing removes the stale entry at once", async () => {
        const token = await createSession(db, await makeUser());
        await userFromSession(db, token);
        expect(authCacheSizes(db).sessions).toBe(1);
        await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
        advance(AUTH_RECHECK_MS + 1);
        expect(await userFromSession(db, token)).toBeNull();
        expect(authCacheSizes(db).sessions).toBe(0);
    });

    it("an agent token that was revoked in the database leaves the cache when it is presented again", async () => {
        const ag = await makeAgent(1);
        const [{ id, token }] = ag.tokens;
        expect(await agentFromToken(db, token)).not.toBeNull();
        expect(authCacheSizes(db).tokens).toBe(1);
        await db.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [id]);
        advance(AUTH_RECHECK_MS + 1);
        expect(await agentFromToken(db, token)).toBeNull();
        expect(authCacheSizes(db).tokens).toBe(0);
    });

    it("a write after the sweep interval clears the entries that have expired meanwhile", async () => {
        sweepAuthCaches(db); // sets the next sweep one interval from now
        const first = await createSession(db, await makeUser());
        await userFromSession(db, first);
        expect(authCacheSizes(db).sessions).toBe(1);
        advance(AUTH_SWEEP_MS + 1);
        const second = await createSession(db, await makeUser());
        await userFromSession(db, second);
        expect(authCacheSizes(db).sessions).toBe(1);
    });
});

describe("revocation drops exactly the entries of the revoked owner", () => {
    it("forgetUser removes that user's sessions and nobody else's", async () => {
        const a = await makeUser();
        const b = await makeUser();
        for (const token of [await createSession(db, a), await createSession(db, a), await createSession(db, b)]) {
            await userFromSession(db, token);
        }
        expect(authCacheSizes(db).sessions).toBe(3);
        forgetUser(db, a);
        expect(authCacheSizes(db).sessions).toBe(1);
    });

    it("forgetToken and forgetAgent remove only the named token and that agent's tokens", async () => {
        const x = await makeAgent(2);
        const y = await makeAgent(1);
        for (const { token } of [...x.tokens, ...y.tokens]) await agentFromToken(db, token);
        expect(authCacheSizes(db).tokens).toBe(3);
        forgetToken(db, x.tokens[0].id);
        expect(authCacheSizes(db).tokens).toBe(2);
        forgetAgent(db, x.agentId);
        expect(authCacheSizes(db).tokens).toBe(1);
    });
});
