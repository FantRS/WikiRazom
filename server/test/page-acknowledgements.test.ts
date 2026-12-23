import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { ACK_STATEMENT_CHARS, importAcknowledgements } from "../src/page-acknowledgements.js";
import { createServices } from "../src/services.js";
import { settingsFor } from "../src/settings/store.js";
import type { Actor, Level } from "../src/types.js";

// Fixture: one space with pages "policy" (acknowledgement turned on in the first test), "plain" (never turned on) and
// "carried" (marks carried over from another wiki). People: reader and member (read; member is in the group "team"),
// editor (edit), outsider (no access), retired (read, disabled). Agent: read, token scoped to the space.

const PASSWORD = "password-123";
const ORIGIN = "http://localhost:80";

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let seq = 0;

interface Human {
    id: string;
    name: string;
    cookie: string;
}

let space: SpaceDto;
let policy: PageDto;
let plain: PageDto;
let carried: PageDto;
let reader: Human;
let member: Human;
let editor: Human;
let outsider: Human;
let retired: Human;
let teamId: string;
let agentToken: string;

const call = (method: string, url: string, auth: { cookie?: string; token?: string }, payload?: unknown) =>
    app.inject({
        method: method as "GET",
        url,
        headers: { ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}), origin: ORIGIN },
        payload: payload as string | undefined,
    });
const state = (page: PageDto, who: Human) => call("GET", `/api/pages/${page.id}/acknowledgement`, { cookie: who.cookie });
const confirm = (page: PageDto, who: Human, body: { version: number } = { version: page.version }) => call("POST", `/api/pages/${page.id}/acknowledgement/confirm`, { cookie: who.cookie }, body);
const setUp = (page: PageDto, who: Human, body: unknown) => call("PUT", `/api/pages/${page.id}/acknowledgement`, { cookie: who.cookie }, body);
const marksOf = (page: PageDto) => db.query("SELECT user_id, page_version, imported FROM page_acknowledgements WHERE page_id = $1 ORDER BY acknowledged_at", [page.id]);

async function login(email: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: PASSWORD } });
    const raw = res.headers["set-cookie"];
    return /wrz_session=([^;]+)/.exec(Array.isArray(raw) ? raw[0] : (raw ?? ""))?.[0] ?? "";
}

async function makeHuman(name: string, level: Level | null): Promise<Human> {
    const id = newId();
    const email = `a${++seq}@ack.test`;
    await db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)", [id, email, name, await hashPassword(PASSWORD)]);
    if (level) await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: id, level });
    return { id, name, cookie: await login(email) };
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'admin@ack.test', 'Адмін', $2, TRUE)", [adminId, await hashPassword(PASSWORD)]);
    admin = { type: "user", id: adminId, name: "Адмін", email: "admin@ack.test", isAdmin: true };
    app = await buildApp({ db, services: svc });

    space = await svc.createSpace(admin, { key: "ACK", name: "Політики" });
    policy = await svc.createPage(admin, { spaceId: space.id, title: "Політика", contentMd: "Правила роботи." });
    plain = await svc.createPage(admin, { spaceId: space.id, title: "Звичайна", contentMd: "Текст." });
    carried = await svc.createPage(admin, { spaceId: space.id, title: "Перенесена", contentMd: "Текст з іншої вікі." });
    reader = await makeHuman("Богдан", "read");
    member = await makeHuman("Алла", "read");
    editor = await makeHuman("Редактор", "edit");
    outsider = await makeHuman("Сторонній", null);
    retired = await makeHuman("Колишній", "read");
    await svc.updateUser(admin, retired.id, { disabled: true });
    teamId = (await svc.createGroup(admin, { name: "Команда" })).id;
    await svc.setGroupMembers(admin, teamId, [{ type: "user", id: member.id }]);

    const agent = await svc.createAgent(admin, { name: "ack-agent" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "agent", principalId: agent.id, level: "read" });
    agentToken = (await svc.createToken(admin, agent.id, { name: "main", maxLevel: "read", spaceIds: [space.id], pageIds: null, tools: null })).token;
    if (!(await agentFromToken(db, agentToken))) throw new Error("токен агента не розпізнано");
}, 120_000);

afterAll(async () => {
    await app?.close();
});

describe("page acknowledgement", () => {
    it("is turned on by an editor with its text and audience; readers see the button, editors the report", async () => {
        const on = await setUp(policy, editor, { statement: "  Ознайомлений\nз правилами  ", audience: [{ type: "user", id: reader.id }, { type: "group", id: teamId }, { type: "user", id: reader.id }] });
        expect(on.statusCode).toBe(200);
        expect(on.json().report).toEqual({
            audience: [
                { type: "user", id: reader.id, name: "Богдан" },
                { type: "group", id: teamId, name: "Команда" },
            ],
            people: [
                { userId: member.id, name: "Алла", asked: true, marks: [] },
                { userId: reader.id, name: "Богдан", asked: true, marks: [] },
            ],
        });
        expect((await state(policy, reader)).json()).toEqual({ enabled: true, statement: "Ознайомлений з правилами", mine: null, report: null });
    });

    it("records a reader's confirmation once, with the version read, and does not ask again after an edit", async () => {
        expect((await call("POST", `/api/pages/${policy.id}/acknowledgement/confirm`, { cookie: reader.cookie }, {})).statusCode).toBe(400);
        const first = await confirm(policy, reader);
        expect(first.json().mine).toMatchObject({ pageVersion: policy.version, imported: false, statement: "" });
        await confirm(policy, reader);
        const edited = await svc.updatePage(admin, policy.id, { baseVersion: policy.version, contentMd: "Нові правила роботи." });
        expect((await state(policy, reader)).json().mine.pageVersion).toBe(policy.version);
        expect((await confirm(policy, reader)).json().mine.pageVersion).toBe(policy.version);
        expect(edited.version).toBeGreaterThan(policy.version);
        expect(await marksOf(policy)).toEqual([{ user_id: reader.id, page_version: policy.version, imported: false }]);
        expect(await db.query("SELECT actor_id FROM audit_log WHERE action = 'page.acknowledge' AND resource_id = $1", [policy.id])).toEqual([{ actor_id: reader.id }]);
    });

    it("records the version the reader had open, not one published while they read", async () => {
        const opened = (await svc.getPage(admin, policy.id)).version;
        await svc.updatePage(admin, policy.id, { baseVersion: opened, contentMd: "Ще новіші правила." });
        expect((await confirm(policy, member, { version: opened + 2 })).statusCode).toBe(400);
        expect((await confirm(policy, member, { version: opened })).json().mine.pageVersion).toBe(opened);
    });

    it("lets only the people who look after the page set it up, and only people confirm", async () => {
        expect((await setUp(policy, reader, { audience: [] })).statusCode).toBe(403);
        expect((await setUp(policy, outsider, { audience: [] })).statusCode).toBe(404);
        expect((await setUp(policy, editor, { audience: [{ type: "user", id: "nobody" }] })).statusCode).toBe(400);
        expect((await setUp(policy, editor, { statement: "x".repeat(2000), audience: [] })).statusCode).toBe(400);
        expect((await call("POST", `/api/pages/${policy.id}/acknowledgement/confirm`, { token: agentToken }, { version: policy.version })).statusCode).toBe(403);
        expect((await confirm(policy, outsider)).statusCode).toBe(404);
        expect((await confirm(plain, reader)).statusCode).toBe(409);
        expect((await state(plain, reader)).json()).toEqual({ enabled: false, statement: "", mine: null, report: null });
    });

    it("gives an agent the state, and the report only to a token that may edit", async () => {
        const res = await call("GET", `/api/pages/${policy.id}/acknowledgement`, { token: agentToken });
        expect(res.json()).toMatchObject({ enabled: true, mine: null, report: null });
    });

    it("keeps the marks when it is turned off, and shows them again when it is back", async () => {
        expect((await call("DELETE", `/api/pages/${policy.id}/acknowledgement`, { cookie: editor.cookie })).statusCode).toBe(204);
        expect((await state(policy, reader)).json()).toMatchObject({ enabled: false, mine: { pageVersion: policy.version } });
        const back = await setUp(policy, editor, { audience: [{ type: "user", id: reader.id }] });
        expect(back.json().report.people).toEqual([
            { userId: member.id, name: "Алла", asked: false, marks: [expect.any(Object)] },
            { userId: reader.id, name: "Богдан", asked: true, marks: [expect.objectContaining({ pageVersion: policy.version })] },
        ]);
    });

    it("asks every active person when the audience is the built-in everyone group", async () => {
        const on = await setUp(plain, editor, { audience: [{ type: "group", id: "everyone" }] });
        const names = (on.json().report.people as { name: string }[]).map((p) => p.name);
        expect(names).toEqual(expect.arrayContaining(["Адмін", "Алла", "Богдан", "Редактор", "Сторонній"]));
        expect(names).not.toContain("Колишній");
        await call("DELETE", `/api/pages/${plain.id}/acknowledgement`, { cookie: editor.cookie });
    });

    it("hides the button and refuses confirmations while the feature is switched off", async () => {
        const settings = settingsFor(db);
        await settings.update(admin, { "content.acknowledgementsEnabled": false });
        try {
            expect((await state(policy, reader)).json()).toEqual({ enabled: false, statement: "", mine: null, report: null });
            expect((await confirm(policy, member)).statusCode).toBe(403);
            expect((await setUp(policy, editor, { audience: [] })).statusCode).toBe(403);
        } finally {
            await settings.update(admin, { "content.acknowledgementsEnabled": true });
        }
    });
});

describe("acknowledgements carried over from another wiki", () => {
    const marks = () => [
        { userId: reader.id, at: "2024-03-01T10:00:00.000Z", statement: "Завірено ревізію 1" },
        { userId: reader.id, at: "2024-05-01T10:00:00.000Z", statement: "Завірено ревізію 2" },
        { userId: editor.id, at: "2024-05-02T10:00:00.000Z", statement: "x".repeat(400) },
    ];

    it("records every mark with its date and text, and a repeat import adds nothing", async () => {
        const input = [{ pageId: carried.id, statement: "Даним підписом завірено", audience: [{ type: "group" as const, id: teamId }], marks: marks() }];
        expect(await importAcknowledgements(db, input, admin.id)).toBe(3);
        expect(await importAcknowledgements(db, input, admin.id)).toBe(0);
        const report = (await state(carried, editor)).json().report;
        expect(report.people.map((p: { name: string; marks: { statement: string; imported: boolean; pageVersion: number | null }[] }) => [p.name, p.marks.map((m) => [m.statement.length, m.imported, m.pageVersion])])).toEqual([
            ["Алла", []],
            ["Богдан", [[18, true, null], [18, true, null]]],
            ["Редактор", [[ACK_STATEMENT_CHARS, true, null]]],
        ]);
        expect(report.people[1].marks[0].at).toBe("2024-05-01T10:00:00.000Z");
    });

    it("counts a carried-over mark as acknowledged: confirming again adds nothing", async () => {
        const res = await confirm(carried, reader);
        expect(res.json().mine).toMatchObject({ imported: true, at: "2024-05-01T10:00:00.000Z" });
        expect((await marksOf(carried)).filter((m) => m.user_id === reader.id)).toHaveLength(2);
    });
});
