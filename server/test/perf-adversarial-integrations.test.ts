/**
 * Wall-clock budgets for webhook delivery. A permanently failing hook must not hold up a healthy one: one dispatcher tick
 * under 500 ms, and the healthy hook's delivery within 600 ms. A receiver that answers with a 5 MB body must be done
 * within 4 s. The results of the same calls are checked in adversarial-integrations.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { postBody } from "../src/outbound.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { WebhookDispatcher } from "../src/webhooks.js";
import { type Receiver, startReceiver, waitFor } from "./helpers/webhook-receiver.js";

let db: Db;
let svc: Services;
let admin: Actor;
let receiver: Receiver;
let savedAllowPrivate: string | undefined;
const errors: unknown[] = [];
let seq = 0;

const uid = (p: string): string => `${p}${++seq}${Date.now().toString(36)}`;
const hitsFor = (path: string) => receiver.hits.filter((h) => h.path === path);

async function space(): Promise<{ id: string }> {
    return svc.createSpace(admin, { key: uid("AW"), name: uid("Простір") });
}

async function makeHook(events: string[]): Promise<{ id: string; path: string }> {
    const path = `/hook/${uid("h")}`;
    const created = await svc.createWebhook(admin, { url: `${receiver.base}${path}`, events, spaceIds: null });
    return { id: created.id, path };
}

/** Dispatcher with settle 0 and the given retry pauses, as in the adversarial suite. */
const newDispatcher = (retryDelaysMs = [1, 1, 1]) =>
    new WebhookDispatcher(db, { settleMs: 0, retryDelaysMs, timeoutMs: 2_000, onError: (err) => errors.push(err) });

beforeAll(async () => {
    savedAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE;
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', TRUE)", [id, "admin@adv-hook.test", "Адмін"]);
    admin = { type: "user", id, name: "Адмін", email: "admin@adv-hook.test", isAdmin: true };
    receiver = await startReceiver();
}, 60_000);

afterAll(async () => {
    if (savedAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
    else process.env.WEBHOOK_ALLOW_PRIVATE = savedAllowPrivate;
    await receiver?.close();
    await db?.close();
});

describe("webhook delivery timing (adversarial)", () => {
    it("a permanently failing hook does not delay delivery to a healthy hook", async () => {
        const sp = await space();
        const bad = await makeHook(["page.create"]);
        const good = await makeHook(["page.create"]);
        receiver.script(bad.path, [500, 500, 500, 500, 500, 500, 500, 500]);
        const slow = newDispatcher([700, 700, 700]);
        await svc.createPage(admin, { spaceId: sp.id, title: uid("Ізоляція") });
        const started = Date.now();
        await slow.tick();
        const tickMs = Date.now() - started;
        const healthyArrived = await waitFor(() => hitsFor(good.path).length === 1, 600);
        expect(tickMs).toBeLessThan(500);
        expect(healthyArrived).toBe(true);
        await slow.idle();
    });

    it("does not wait for or buffer a receiver that answers with a 5 MB body", async () => {
        const path = `/chatty/${uid("c")}`;
        receiver.script(path, [{ status: 200, bodyBytes: 5 * 1024 * 1024 }]);
        const started = Date.now();
        await postBody(receiver.base + path, { "content-type": "application/json" }, "{}", { allowPrivate: true, timeoutMs: 5_000 });
        expect(Date.now() - started).toBeLessThan(4_000);
    }, 15_000);
});
