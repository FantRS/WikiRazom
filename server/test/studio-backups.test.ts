/**
 * Studio backups (studio/lib/backup.js) as the wiki bridge leaves them. The bridge mirrors wiki users into the studio's
 * user directory without passwords (server/src/studio.ts, mirror()), so every backup carries such records. Two
 * regressions are covered: a backup with mirrored users must still pass the restore check, and a failed off-site upload
 * must be retried on the same day instead of waiting for the next one.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const STUDIO = fileURLToPath(new URL("../../studio/", import.meta.url));
const { Backups, REMOTE_TRIES } = require(STUDIO + "lib/backup.js");
const { Auth } = require(STUDIO + "lib/auth.js");

const quiet = { log() {}, error() {} };
let tmp: string;

beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "wrz-studio-backups-"));
});
afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
});

/** The studio store is not what these checks look at: an empty document is enough for the backup pipeline. */
function fakeStore() {
    const replaced: unknown[] = [];
    return {
        replaced,
        snapshot: () => ({ data: {} }),
        async *dumpJson() {
            yield '{"data":{}}';
        },
        replaceAll(db: unknown) {
            replaced.push(db);
        },
        list: () => [],
        delete() {},
        purgeProject() {},
    };
}

function setup(env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmp, "studio-"));
    mkdirSync(dir, { recursive: true });
    const auth = new Auth(dir, { envTokens: [] });
    const store = fakeStore();
    const backups = new Backups({ dir, store, auth, files: null, env: { BACKUP_HOUR: "off", ...env }, log: quiet });
    return { dir, auth, store, backups };
}

async function addAdmin(auth: any): Promise<void> {
    await auth.createUser({ login: "admin", name: "Адмін", password: "Adm1n-Pass!", role: "admin" });
    auth.saveNow();
}

/** The record shape studio/server mirror() writes for a wiki user. */
function bridgeUser(id: string, login: string, role = "editor") {
    return { id, login, name: "Дмитро", role, access: "all", provider: "wikirazom", createdAt: 1_700_000_000_000 };
}

describe("studio backups that carry bridge-mirrored users", () => {
    it("a backup with mirrored users passes the restore check, from the bundle and from the file on disk, and restores", async () => {
        const { dir, auth, store, backups } = setup();
        await addAdmin(auth);
        auth.db.users.u_w1 = bridgeUser("u_w1", "dmytro.kalinichenko+studio@example.test");
        auth.db.users.u_w2 = bridgeUser("u_w2", "x".repeat(60) + "@example.test", "admin");
        auth.db.tokens.t_w1 = { id: "t_w1", name: "Агент", prefix: "wrz_…", scope: "write", projects: null, hash: "wikirazom:" + "ab".repeat(16), createdAt: 1, createdBy: "WikiRazom" };

        const bundle = JSON.parse(JSON.stringify(backups.bundle()));
        expect(() => Backups.check(bundle)).not.toThrow();

        const made = await backups.run("manual");
        const onDisk = JSON.parse(gunzipSync(readFileSync(join(dir, "backups", made.name))).toString("utf8"));
        expect(onDisk.auth.users.u_w1.provider).toBe("wikirazom");
        expect(() => Backups.check(onDisk)).not.toThrow();

        await backups.restore(onDisk);
        expect(store.replaced).toHaveLength(1);
        expect(auth.db.users.u_w1).toMatchObject({ login: "dmytro.kalinichenko+studio@example.test", provider: "wikirazom" });
        expect(auth.db.users.u_w2.role).toBe("admin");
        expect(auth.db.tokens.t_w1.hash).toMatch(/^wikirazom:/);
    });

    it("a mirrored login that equals a studio login is not a duplicate (the live directory can hold both)", async () => {
        const { auth, backups } = setup();
        await addAdmin(auth);
        auth.db.users.u_w1 = bridgeUser("u_w1", "Admin@example.test");
        auth.db.users.u_n1 = { ...auth.db.users[Object.keys(auth.db.users)[0]], id: "u_n1", login: "admin@example.test" };
        const bundle = JSON.parse(JSON.stringify(backups.bundle()));
        expect(() => Backups.check(bundle)).not.toThrow();
    });

    it("still refuses what the studio itself never writes", async () => {
        const { auth, backups, store } = setup();
        await addAdmin(auth);
        const good = JSON.parse(JSON.stringify(backups.bundle()));
        const cases: [string, (b: any) => void, RegExp][] = [
            ["native user without a password", (b) => { b.auth.users.u_np = { id: "u_np", login: "viewer1", role: "viewer", access: "all", createdAt: 1 }; }, /пароль користувача viewer1/],
            ["mirrored user with an unknown role", (b) => { b.auth.users.u_w = bridgeUser("u_w", "wiki@example.test", "root"); }, /роль користувача/],
            ["mirrored user whose login has a space", (b) => { b.auth.users.u_w = bridgeUser("u_w", "bad login@example.test"); }, /логін користувача u_w/],
            ["mirrored user with an empty login", (b) => { b.auth.users.u_w = bridgeUser("u_w", ""); }, /логін користувача u_w/],
            ["two native users with the same login", (b) => { const a = Object.values(b.auth.users)[0] as any; b.auth.users.u_dup = { ...a, id: "u_dup", login: a.login.toUpperCase() }; }, /повторюється/],
        ];
        for (const [what, mutate, msg] of cases) {
            const b = JSON.parse(JSON.stringify(good));
            mutate(b);
            expect(() => Backups.check(b), what).toThrow(msg);
        }
        // a refused bundle writes nothing
        const bad = JSON.parse(JSON.stringify(good));
        bad.auth.users.u_np = { id: "u_np", login: "viewer1", role: "viewer", access: "all", createdAt: 1 };
        await expect(backups.restore(bad)).rejects.toThrow(/пароль користувача viewer1/);
        expect(store.replaced).toHaveLength(0);
        expect(auth.db.users.u_np).toBeUndefined();
    });

    it("keeps accepting OIDC users without a password", async () => {
        const { auth, backups } = setup();
        await addAdmin(auth);
        auth.db.users.u_o = { id: "u_o", login: "oidc.user@example.test", name: "OIDC", role: "viewer", access: "all", provider: "oidc", createdAt: 1 };
        expect(() => Backups.check(JSON.parse(JSON.stringify(backups.bundle())))).not.toThrow();
    });
});

describe("off-site upload of a backup is retried the same day", () => {
    let server: Server;
    let port = 0;
    let failNext = 0;
    const received: { path: string; ok: boolean }[] = [];

    beforeAll(async () => {
        server = createServer((req, res) => {
            req.resume();
            req.on("end", () => {
                const ok = failNext <= 0;
                if (!ok) failNext--;
                received.push({ path: req.url ?? "", ok });
                res.statusCode = ok ? 200 : 500;
                res.end();
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        port = (server.address() as AddressInfo).port;
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    beforeEach(() => {
        failNext = 0;
        received.length = 0;
    });

    const webhookEnv = () => ({ BACKUP_WEBHOOK_URL: `http://127.0.0.1:${port}/{name}` });

    it("a failed upload is kept as pending, sent again when due, and cleared after success", async () => {
        const { backups } = setup(webhookEnv());
        failNext = 1;
        const made = await backups.run("scheduled");
        expect(made.errors).toHaveLength(1);
        expect(backups.state.pendingRemote).toMatchObject({ name: made.name, targets: ["webhook"], tries: 1 });
        expect(backups.state.lastError).toMatch(/Webhook/);

        backups.state.pendingRemote.nextAt = Date.now() + 60_000;
        await backups.tick();
        expect(received).toHaveLength(1);

        backups.state.pendingRemote.nextAt = 0;
        await backups.tick();
        expect(received).toHaveLength(2);
        expect(received[1]).toEqual({ path: "/" + made.name, ok: true });
        expect(backups.state.pendingRemote).toBeNull();
        expect(backups.state.lastError).toBeNull();
        expect(backups.state.remote).toEqual(["webhook"]);
    });

    it("gives up after the attempt limit and stops sending", async () => {
        const { backups } = setup(webhookEnv());
        failNext = 1000;
        await backups.run("manual");
        for (let i = 0; i < REMOTE_TRIES + 5; i++) {
            if (backups.state.pendingRemote) backups.state.pendingRemote.nextAt = 0;
            await backups.tick();
        }
        expect(received).toHaveLength(REMOTE_TRIES);
        expect(backups.state.pendingRemote).toBeNull();
        expect(backups.state.lastError).toMatch(/Webhook/);
    });

    it("a pending copy from an earlier day is dropped without sending", async () => {
        const { backups } = setup(webhookEnv());
        failNext = 1;
        await backups.run("scheduled");
        backups.state.pendingRemote.at = "2001-01-01T03:00:00.000Z";
        backups.state.pendingRemote.nextAt = 0;
        await backups.tick();
        expect(received).toHaveLength(1);
        expect(backups.state.pendingRemote).toBeNull();
    });

    it("the pending retry survives a restart of the studio", async () => {
        const first = setup(webhookEnv());
        failNext = 1;
        const made = await first.backups.run("scheduled");
        const again = new Backups({ dir: first.dir, store: fakeStore(), auth: first.auth, files: null, env: { BACKUP_HOUR: "off", ...webhookEnv() }, log: quiet });
        expect(again.state.pendingRemote).toMatchObject({ name: made.name, targets: ["webhook"] });
        again.state.pendingRemote.nextAt = 0;
        await again.tick();
        expect(received).toHaveLength(2);
        expect(again.state.pendingRemote).toBeNull();
    });

    it("a scheduled run and a retry never overlap: two ticks at once make one copy", async () => {
        const { backups } = setup(webhookEnv());
        backups.hour = new Date().getHours();
        expect(backups.state.last).toBeNull();
        await Promise.all([backups.tick(), backups.tick()]);
        expect(backups.list()).toHaveLength(1);
        expect(received).toHaveLength(1);
    });
});
