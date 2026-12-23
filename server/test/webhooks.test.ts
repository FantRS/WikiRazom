import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createSettingsStore, settingsFor } from "../src/settings/store.js";
import { randomBytes as freshKey } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { WebhookDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Services } from "../src/contract.js";
import type { Actor } from "../src/types.js";
import { isPrivateAddress, postBody } from "../src/outbound.js";
import {
    eventMatches,
    normalizeEvents,
    publicDetail,
    signWebhook,
    verifyWebhookSignature,
    WebhookDispatcher,
} from "../src/webhooks.js";

interface Hit {
    path: string;
    headers: IncomingHttpHeaders;
    body: string;
    json: Record<string, any>;
}

interface Receiver {
    base: string;
    hits: Hit[];
    /** Statuses to answer with, in order, for the next requests to this path. Anything after the script answers 200. */
    script(path: string, statuses: number[]): void;
    close(): Promise<void>;
}

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let adminCookie: string;
let receiver: Receiver;
let dispatcher: WebhookDispatcher;
let errors: unknown[] = [];
let savedAllowPrivate: string | undefined;
let seq = 0;

const ADMIN_EMAIL = "admin@hook.test";
const ADMIN_PASSWORD = "admin-pass-123";

/** Unique alphanumeric suffix: keys, names and emails never collide inside the shared database. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

async function startReceiver(): Promise<Receiver> {
    const hits: Hit[] = [];
    const scripts = new Map<string, number[]>();
    const server: Server = createServer((req, res) => {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk: string) => (body += chunk));
        req.on("end", () => {
            const path = req.url ?? "/";
            hits.push({ path, headers: req.headers, body, json: JSON.parse(body || "{}") });
            const queue = scripts.get(path) ?? [];
            const status = queue.length ? (queue.shift() as number) : 200;
            scripts.set(path, queue);
            res.writeHead(status, { "content-type": "text/plain" });
            res.end("ok");
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return {
        base: `http://127.0.0.1:${port}`,
        hits,
        script(path, statuses) {
            scripts.set(path, [...statuses]);
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

async function login(email: string, password: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    if (!match) throw new Error(`login failed: ${res.statusCode}`);
    return `wrz_session=${match[1]}`;
}

beforeAll(async () => {
    savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    db = await openDb({ pgliteDir: "memory" });
    await createSettingsStore(db, { env: { ...process.env, SETTINGS_ENCRYPTION_KEY: freshKey(32).toString("base64") } });
    svc = createServices(db);
    const id = newId();
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [id, ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    admin = { type: "user", id, name: "Адмін", email: ADMIN_EMAIL, isAdmin: true };
    receiver = await startReceiver();
    app = await buildApp({ db });
    adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    dispatcher = new WebhookDispatcher(db, {
        settleMs: 0,
        retryDelaysMs: [1, 1, 1],
        timeoutMs: 2_000,
        onError: (err) => errors.push(err),
    });
}, 60_000);

afterAll(async () => {
    if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
    else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
    await app?.close();
    await receiver?.close();
    await db?.close();
});

// ---- fixtures ------------------------------------------------------------------

async function space(): Promise<{ id: string; key: string }> {
    return svc.createSpace(admin, { key: uid("WH"), name: uid("Простір") });
}

/** Each webhook gets its own receiver path, so deliveries are attributed without ambiguity. */
async function makeHook(events: string[], spaceIds: string[] | null = null): Promise<{ id: string; secret: string; path: string }> {
    const path = `/hook/${uid("h")}`;
    const created = await svc.createWebhook(admin, { url: `${receiver.base}${path}`, events, spaceIds });
    const row = await db.one("SELECT secret FROM webhooks WHERE id=$1", [created.id]);
    expect(row.secret).toMatch(/^enc1:/);
    expect(row.secret).not.toContain(created.secret);
    return { id: created.id, secret: created.secret, path };
}

const hitsFor = (path: string): Hit[] => receiver.hits.filter((h) => h.path === path);

async function flush(): Promise<void> {
    await dispatcher.tick();
    await dispatcher.idle();
}

async function webhookState(id: string): Promise<WebhookDto> {
    const all = await svc.listWebhooks(admin);
    const found = all.find((w) => w.id === id);
    if (!found) throw new Error("webhook missing");
    return found;
}

// ---- signing and rules -------------------------------------------------------------

describe("signing", () => {
    it("Прив’язує зашифрований ключ до webhook і підтримує попередній формат", async () => {
        const store = settingsFor(db);
        const secret = "whsec_" + freshKey(24).toString("hex");
        const sealed = await store.sealWebhook(db, "a", secret);
        expect(store.openWebhook("a", sealed)).toBe(secret);
        expect(store.openWebhook("a", secret)).toBe(secret);
        expect(() => store.openWebhook("b", sealed)).toThrow();
        expect(() => store.openWebhook("a", sealed.slice(0, -1))).toThrow();
    });

    it("signs timestamp, delivery id and body, and the receiver check accepts exactly that", () => {
        const secret = "whsec_test";
        const body = JSON.stringify({ event: "page.create", id: "d1" });
        const now = Math.floor(Date.now() / 1000);
        const expected = `sha256=${createHmac("sha256", secret).update(`${now}.d1.${body}`).digest("hex")}`;
        expect(signWebhook(secret, now, "d1", body)).toBe(expected);

        const headers = { timestamp: String(now), delivery: "d1", signature: expected };
        expect(verifyWebhookSignature(secret, headers, body)).toBe(true);
        expect(verifyWebhookSignature(secret, headers, body.replace("page", "pages"))).toBe(false);
        expect(verifyWebhookSignature(secret, { ...headers, delivery: "d2" }, body)).toBe(false);
        expect(verifyWebhookSignature("whsec_other", headers, body)).toBe(false);
    });

    it("rejects signatures older than five minutes (replay window)", () => {
        const secret = "whsec_test";
        const body = "{}";
        const old = Math.floor(Date.now() / 1000) - 301;
        const headers = { timestamp: String(old), delivery: "d1", signature: signWebhook(secret, old, "d1", body) };
        expect(verifyWebhookSignature(secret, headers, body)).toBe(false);
    });
});

describe("event rules", () => {
    it("accepts exact names and category wildcards, and rejects everything else", () => {
        expect(normalizeEvents(["page.create", "comment.*", "page.create"])).toEqual(["page.create", "comment.*"]);
        for (const bad of [["page.explode"], ["*"], ["page.*x"], ["webhook.*"], ["page"], []]) {
            expect(() => normalizeEvents(bad)).toThrow();
        }
    });

    it("matches exact names and category wildcards only within their category", () => {
        expect(eventMatches(["page.*"], "page.create")).toBe(true);
        expect(eventMatches(["page.*"], "proposal.create")).toBe(false);
        expect(eventMatches(["page.create"], "page.update")).toBe(false);
        expect(eventMatches(["comment.add"], "comment.add")).toBe(true);
    });

    it("keeps only allowlisted scalar detail fields", () => {
        const detail = publicDetail({ title: "T", spaceId: "s", body: "секрет", token: "tok", changed: ["title"], nested: { a: 1 } });
        expect(detail).toEqual({ title: "T", spaceId: "s", changed: ["title"] });
    });
});

describe("private address refusal", () => {
    it("classifies private, loopback, link-local and mapped addresses", () => {
        for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "[::1]"]) {
            expect(isPrivateAddress(ip), ip).toBe(true);
        }
        for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
            expect(isPrivateAddress(ip), ip).toBe(false);
        }
    });

    it("refuses private targets at creation unless WEBHOOK_ALLOW_PRIVATE=1", async () => {
        const saved = process.env.WEBHOOK_ALLOW_PRIVATE;
        delete process.env.WEBHOOK_ALLOW_PRIVATE;
        try {
            for (const url of ["http://127.0.0.1:9/x", "http://169.254.169.254/latest", "http://[::1]:9/", "http://localhost:9/", "http://10.0.0.5/"]) {
                await expect(svc.createWebhook(admin, { url, events: ["page.create"] }), url).rejects.toMatchObject({ status: 400 });
            }
            await expect(svc.createWebhook(admin, { url: "ftp://example.com/x", events: ["page.create"] })).rejects.toMatchObject({ status: 400 });
            await expect(svc.createWebhook(admin, { url: "https://user:pw@example.com/x", events: ["page.create"] })).rejects.toMatchObject({ status: 400 });
        } finally {
            if (saved === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE; else process.env.WEBHOOK_ALLOW_PRIVATE = saved;
        }
    });

    it("judges transition forms (6to4, SIIT, NAT64, IPv4-compatible) by the IPv4 they embed", () => {
        for (const ip of ["2002:7f00:1::", "2002:0a00:1::1", "::ffff:0:127.0.0.1", "::ffff:0:7f00:1", "::ffff:0:a9fe:a9fe", "::7f00:1", "64:ff9b::c0a8:1", "64:ff9b:1::808:808"]) {
            expect(isPrivateAddress(ip), ip).toBe(true);
        }
        for (const ip of ["2002:0808:0808::", "::ffff:0:808:808", "64:ff9b::808:808"]) {
            expect(isPrivateAddress(ip), ip).toBe(false);
        }
    });

    it("refuses a private target at delivery time, without sending anything", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        const saved = process.env.WEBHOOK_ALLOW_PRIVATE;
        delete process.env.WEBHOOK_ALLOW_PRIVATE;
        try {
            await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор") });
            await flush();
        } finally {
            if (saved === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE; else process.env.WEBHOOK_ALLOW_PRIVATE = saved;
        }
        expect(hitsFor(hook.path)).toHaveLength(0);
        const state = await webhookState(hook.id);
        expect(state.lastStatus).toBeNull();
        expect(state.lastError).toMatch(/внутрішній/);
    });
});

// ---- delivery ----------------------------------------------------------------------

describe("outbox migration", () => {
    it("backfills audit rows after the old dispatch cursor once, and never re-adds rows that were already handled", async () => {
        const dir = mkdtempSync(join(tmpdir(), "wh-outbox-"));
        try {
            const first = await openDb({ pgliteDir: dir });
            await first.query(
                "INSERT INTO audit_log (id, actor_type, action, resource_type, resource_id, detail) VALUES (1, 'system', 'page.create', 'page', 'p1', '{}'), (2, 'system', 'page.create', 'page', 'p2', '{}')",
            );
            // Make the directory look like one written by the old cursor dispatcher: cursor past row 1, no outbox, no flag.
            await first.query("DELETE FROM webhook_outbox");
            await first.query("DELETE FROM settings WHERE key = 'webhook_outbox.backfilled'");
            await first.query("INSERT INTO settings (key, value) VALUES ('webhooks.cursor', '1'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
            await first.close();

            const second = await openDb({ pgliteDir: dir });
            const backfilled = await second.query<{ id: string }>("SELECT id FROM webhook_outbox ORDER BY id");
            expect(backfilled.map((r) => Number(r.id))).toEqual([2]);
            await second.query("DELETE FROM webhook_outbox WHERE id = 2");
            await second.close();

            const third = await openDb({ pgliteDir: dir });
            expect(await third.query("SELECT id FROM webhook_outbox")).toHaveLength(0);
            await third.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 60_000); // three file-backed PGlite opens; slow under a parallel run
});

describe("delivery", () => {
    it("posts a signed JSON event with the documented headers and no page content", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Тайтл сторінки", contentMd: "СЕКРЕТНИЙ-ТЕКСТ-123" });
        await flush();

        const [hit] = hitsFor(hook.path);
        expect(hit).toBeDefined();
        expect(hit.headers["x-wikirazom-event"]).toBe("page.create");
        expect(hit.headers["x-wikirazom-delivery"]).toBe(hit.json.id);
        expect(hit.headers["user-agent"]).toMatch(/wikirazom-webhook/);

        const ok = verifyWebhookSignature(
            hook.secret,
            { timestamp: String(hit.headers["x-wikirazom-timestamp"]), delivery: String(hit.headers["x-wikirazom-delivery"]), signature: String(hit.headers["x-wikirazom-signature"]) },
            hit.body,
        );
        expect(ok).toBe(true);

        expect(hit.json).toMatchObject({
            event: "page.create",
            spaceId: sp.id,
            resource: { type: "page", id: page.id },
            actor: { type: "user", id: admin.id, name: admin.name },
            detail: { spaceId: sp.id, title: "Тайтл сторінки" },
        });
        expect(typeof hit.json.at).toBe("string");
        expect(hit.body).not.toContain("СЕКРЕТНИЙ-ТЕКСТ-123");
        expect(hit.body).not.toContain("contentMd");
        expect(hit.body).not.toContain(hook.secret);
    });

    it("never leaks comment or proposal bodies, tokens or the secret", async () => {
        const sp = await space();
        const hook = await makeHook(["comment.add", "proposal.create"]);
        const page = await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор"), contentMd: "x" });
        await svc.addComment(admin, page.id, "КОМЕНТАР-СЕКРЕТ");
        await svc.createProposal(admin, { kind: "create", spaceId: sp.id, title: uid("Пропоз"), contentMd: "y", rationale: "ОБҐРУНТУВАННЯ-СЕКРЕТ" });
        await flush();

        const hits = hitsFor(hook.path);
        expect(hits.map((h) => h.json.event).sort()).toEqual(["comment.add", "proposal.create"]);
        for (const h of hits) {
            expect(h.body).not.toContain("КОМЕНТАР-СЕКРЕТ");
            expect(h.body).not.toContain("ОБҐРУНТУВАННЯ-СЕКРЕТ");
            expect(h.body).not.toContain(hook.secret);
            expect(h.body).not.toMatch(/wrz_|Bearer/);
        }
    });

    it("retries on 500 with the same delivery id, then records success", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        receiver.script(hook.path, [500, 200]);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор") });
        await flush();

        const hits = hitsFor(hook.path);
        expect(hits).toHaveLength(2);
        expect(hits[0].headers["x-wikirazom-delivery"]).toBe(hits[1].headers["x-wikirazom-delivery"]);
        const state = await webhookState(hook.id);
        expect(state.lastStatus).toBe(200);
        expect(state.lastError).toBeNull();
        expect(state.lastAt).not.toBeNull();
    });

    it("stops after three retries (four attempts) and records the last failure", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        receiver.script(hook.path, [500, 500, 500, 500, 500]);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор") });
        await flush();

        expect(hitsFor(hook.path)).toHaveLength(4);
        const state = await webhookState(hook.id);
        expect(state.lastStatus).toBe(500);
        expect(state.lastError).toBe("HTTP 500");
    });

    it("does not retry a client error", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        receiver.script(hook.path, [400]);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор") });
        await flush();
        expect(hitsFor(hook.path)).toHaveLength(1);
        expect((await webhookState(hook.id)).lastStatus).toBe(400);
    });

    it("emits only committed audit rows: a rolled-back event is never delivered", async () => {
        const hook = await makeHook(["page.create"]);
        await expect(
            db.tx(async (t) => {
                await t.query(
                    "INSERT INTO audit_log (actor_type, actor_id, action, resource_type, resource_id, detail) VALUES ('user', $1, 'page.create', 'page', $2, '{}')",
                    [admin.id, newId()],
                );
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        await flush();
        expect(hitsFor(hook.path)).toHaveLength(0);
    });

    it("does not deliver events that happened before the webhook existed", async () => {
        const sp = await space();
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Раніше") });
        const hook = await makeHook(["page.create"]);
        await flush();
        expect(hitsFor(hook.path)).toHaveLength(0);
    });

    it("filters by category, by exact name and by space", async () => {
        const spX = await space();
        const spY = await space();
        const all = await makeHook(["page.*"]);
        const commentsX = await makeHook(["comment.add"], [spX.id]);
        const proposals = await makeHook(["proposal.*"]);

        const pX = await svc.createPage(admin, { spaceId: spX.id, title: uid("X") });
        await svc.createPage(admin, { spaceId: spY.id, title: uid("Y") });
        await svc.addComment(admin, pX.id, "у X");
        const pY = await svc.createPage(admin, { spaceId: spY.id, title: uid("Y2") });
        await svc.addComment(admin, pY.id, "у Y");
        await svc.createProposal(admin, { kind: "create", spaceId: spX.id, title: uid("P"), contentMd: "z" });
        await flush();

        expect(hitsFor(all.path).map((h) => h.json.event).filter((e) => e.startsWith("comment"))).toEqual([]);
        expect(hitsFor(all.path).filter((h) => h.json.event === "page.create")).toHaveLength(3);
        expect(hitsFor(all.path).some((h) => h.json.event.startsWith("proposal"))).toBe(false);

        const commentHits = hitsFor(commentsX.path);
        expect(commentHits).toHaveLength(1);
        expect(commentHits[0].json.spaceId).toBe(spX.id);

        expect(hitsFor(proposals.path).map((h) => h.json.event)).toEqual(["proposal.create"]);
    });

    it("does not deliver to a deactivated webhook", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        await svc.updateWebhook(admin, hook.id, { active: false });
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Off") });
        await flush();
        expect(hitsFor(hook.path)).toHaveLength(0);
    });

    it("rotating the secret makes the old signature invalid", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"]);
        const rotated = await svc.updateWebhook(admin, hook.id, { rotateSecret: true });
        expect(rotated.secret).toMatch(/^whsec_/);
        expect(rotated.secret).not.toBe(hook.secret);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Rot") });
        await flush();
        const [hit] = hitsFor(hook.path);
        const headers = {
            timestamp: String(hit.headers["x-wikirazom-timestamp"]),
            delivery: String(hit.headers["x-wikirazom-delivery"]),
            signature: String(hit.headers["x-wikirazom-signature"]),
        };
        expect(verifyWebhookSignature(rotated.secret as string, headers, hit.body)).toBe(true);
        expect(verifyWebhookSignature(hook.secret, headers, hit.body)).toBe(false);
    });
});

// ---- admin access and REST -----------------------------------------------------------

describe("admin-only access", () => {
    it("refuses services calls from non-admin humans and from agents", async () => {
        const human: Actor = { type: "user", id: newId(), name: "Людина", email: "h@hook.test", isAdmin: false };
        const agent: Actor = { type: "agent", id: newId(), name: "Агент", token: null };
        await expect(svc.listWebhooks(human)).rejects.toMatchObject({ status: 403 });
        await expect(svc.createWebhook(agent, { url: receiver.base + "/x", events: ["page.create"] })).rejects.toMatchObject({ status: 403 });
        await expect(svc.testWebhook(human, newId())).rejects.toMatchObject({ status: 403 });
    });

    it("answers 401 without a session and 403 for a non-admin or an agent token", async () => {
        const anon = await app.inject({ method: "GET", url: "/api/admin/webhooks" });
        expect(anon.statusCode).toBe(401);

        const email = `${uid("u")}@hook.test`;
        const created = await app.inject({
            method: "POST",
            url: "/api/admin/users",
            headers: { cookie: adminCookie },
            payload: { email, name: "Звичайний", password: "password-123" },
        });
        expect(created.statusCode).toBe(201);
        const userCookie = await login(email, "password-123");
        const asUser = await app.inject({ method: "GET", url: "/api/admin/webhooks", headers: { cookie: userCookie } });
        expect(asUser.statusCode).toBe(403);

        const ag = await svc.createAgent(admin, { name: uid("ag") });
        const { token } = await svc.createToken(admin, ag.id, { name: "t", maxLevel: "edit", spaceIds: null, pageIds: null });
        const asAgent = await app.inject({ method: "GET", url: "/api/admin/webhooks", headers: { authorization: `Bearer ${token}` } });
        expect(asAgent.statusCode).toBe(403);
    });
});

describe("REST surface", () => {
    it("creates (secret once), lists (no secret), updates, tests and deletes", async () => {
        const sp = await space();
        const url = `${receiver.base}/hook/${uid("rest")}`;
        const created = await app.inject({
            method: "POST",
            url: "/api/admin/webhooks",
            headers: { cookie: adminCookie },
            payload: { url, events: ["page.*", "comment.add"], spaceIds: [sp.id] },
        });
        expect(created.statusCode).toBe(201);
        const body = created.json();
        expect(body.secret).toMatch(/^whsec_/);
        const id: string = body.id;

        const listed = (await app.inject({ method: "GET", url: "/api/admin/webhooks", headers: { cookie: adminCookie } })).json() as WebhookDto[];
        const mine = listed.find((w) => w.id === id);
        expect(mine).toMatchObject({ url, events: ["page.*", "comment.add"], spaceIds: [sp.id], active: true });
        expect(Object.keys(mine ?? {})).not.toContain("secret");

        const patched = await app.inject({ method: "PATCH", url: `/api/admin/webhooks/${id}`, headers: { cookie: adminCookie }, payload: { active: false } });
        expect(patched.statusCode).toBe(200);
        expect(patched.json().active).toBe(false);

        const tested = await app.inject({ method: "POST", url: `/api/admin/webhooks/${id}/test`, headers: { cookie: adminCookie } });
        expect(tested.statusCode).toBe(200);
        // A test delivery ignores `active`; the receiver answers 200 by default.
        expect(tested.json()).toEqual({ ok: true, status: 200, error: null });

        const deleted = await app.inject({ method: "DELETE", url: `/api/admin/webhooks/${id}`, headers: { cookie: adminCookie } });
        expect(deleted.statusCode).toBe(204);
        const after = (await app.inject({ method: "GET", url: "/api/admin/webhooks", headers: { cookie: adminCookie } })).json() as WebhookDto[];
        expect(after.some((w) => w.id === id)).toBe(false);
    });

    it("sends a signed webhook.test delivery on demand", async () => {
        const path = `/hook/${uid("t")}`;
        const created = await app.inject({
            method: "POST",
            url: "/api/admin/webhooks",
            headers: { cookie: adminCookie },
            payload: { url: receiver.base + path, events: ["page.create"] },
        });
        const { id, secret } = created.json();
        const res = await app.inject({ method: "POST", url: `/api/admin/webhooks/${id}/test`, headers: { cookie: adminCookie } });
        expect(res.json()).toEqual({ ok: true, status: 200, error: null });
        const [hit] = hitsFor(path);
        expect(hit.json).toMatchObject({ event: "webhook.test", detail: { test: true } });
        expect(
            verifyWebhookSignature(
                secret,
                { timestamp: String(hit.headers["x-wikirazom-timestamp"]), delivery: String(hit.headers["x-wikirazom-delivery"]), signature: String(hit.headers["x-wikirazom-signature"]) },
                hit.body,
            ),
        ).toBe(true);
    });

    it("validates input with 400 and an unknown space or event is refused", async () => {
        const bad = [
            { url: "http://127.0.0.1:1/", events: ["page.explode"] },
            { url: "http://127.0.0.1:1/", events: ["page.create"], spaceIds: ["no-such-space"] },
            { url: "http://127.0.0.1:1/", events: ["page.create"], spaceIds: [] },
            { url: "not a url", events: ["page.create"] },
        ];
        for (const payload of bad) {
            const res = await app.inject({ method: "POST", url: "/api/admin/webhooks", headers: { cookie: adminCookie }, payload });
            expect(res.statusCode, JSON.stringify(payload)).toBe(400);
        }
    });
});

describe("outbound request", () => {
    it("gives up on a receiver that never answers and reports it as retryable", async () => {
        const server = createServer(() => undefined); // accepts the request and never responds
        const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
        try {
            const res = await postBody(`http://127.0.0.1:${port}/slow`, { "content-type": "application/json" }, "{}", { allowPrivate: true, timeoutMs: 150 });
            expect(res).toMatchObject({ ok: false, status: null, retryable: true });
            expect(res.error).toMatch(/час очікування/);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

describe("dispatcher", () => {
    it("перериває паузу під час зупинки та поновлює доставку з тим самим ID", async () => {
        const sp = await space();
        const hook = await makeHook(["page.create"], [sp.id]);
        receiver.script(hook.path, [503, 200]);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Стор") });
        const worker = new WebhookDispatcher(db, { retryDelaysMs: [60_000] });
        await worker.tick();
        try {
            await vi.waitFor(async () => {
                expect(await db.one("SELECT id FROM webhook_outbox WHERE NOT delivered AND attempts=1 AND pending_hooks ? $1", [hook.id])).toBeTruthy();
            }, { timeout: 3_000 });
        } finally {
            worker.stop();
            await worker.idle();
        }
        expect(hitsFor(hook.path)).toHaveLength(1);
        await db.query("UPDATE webhook_outbox SET next_at=now() WHERE pending_hooks ? $1", [hook.id]);
        const fresh = new WebhookDispatcher(db, { retryDelaysMs: [60_000] });
        await fresh.tick();
        await fresh.idle();
        const hits = hitsFor(hook.path);
        expect(hits).toHaveLength(2);
        expect(hits[0].headers["x-wikirazom-delivery"]).toBe(hits[1].headers["x-wikirazom-delivery"]);
    });

    it("чекає на поточне читання черги та не бере нових подій після stop", async () => {
        let release!: (rows: { id: string }[]) => void;
        const query = vi.fn(() => new Promise<{ id: string }[]>(resolve => { release = resolve; }));
        const worker = new WebhookDispatcher({ query } as unknown as Db);
        const tick = worker.tick();
        worker.stop();
        const done = vi.fn();
        const draining = worker.idle().then(done);
        await Promise.resolve();
        await Promise.resolve();
        expect(done).not.toHaveBeenCalled();
        release([{ id: "1" }]);
        expect(await tick).toBe(0);
        await draining;
        expect(done).toHaveBeenCalledOnce();
        expect(await worker.tick()).toBe(0);
        expect(query).toHaveBeenCalledOnce();
    });

    it("reports no errors while running normal traffic", () => {
        expect(errors).toEqual([]);
    });
});
