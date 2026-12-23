/**
 * Deployment config and the docs that operators copy from. Three things are guarded here:
 * - the Docker backup covers the appdata volume (studio data and settings.key), not only the database;
 * - docker-compose.yml forwards SETTINGS_ENCRYPTION_KEY from .env, with an empty default that changes nothing;
 * - the cross-site check follows the Host the proxy sends, as the README deployment section says: a proxy that rewrites
 *   Host to the upstream address gets 403 on login and on cookie writes, a proxy that passes Host through does not.
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { CROSS_SITE_MESSAGE } from "../src/origin.js";

const repoFile = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** Text of one level-2 section of the README: from its heading up to the next level-2 heading. */
function readmeSection(heading: string): string {
    const readme = repoFile("README.uk.md");
    const head = new RegExp(`^## ${heading}\\s*$`, "m").exec(readme);
    if (!head) throw new Error(`README has no section «${heading}»`);
    const rest = readme.slice(head.index + head[0].length);
    const next = /^## /m.exec(rest);
    return next ? rest.slice(0, next.index) : rest;
}

it("upgrades with the old project still configured and checks both persistent volumes", () => {
    const workflow = repoFile(".github/workflows/ci.yml");
    const upgrade = workflow.slice(workflow.indexOf("export COMPOSE_PROJECT_NAME=wikirazom-upgrade"));
    expect(upgrade).toContain("bash /tmp/single-app/scripts/deploy.sh");
    expect(upgrade).toContain("test \"$admin_id\" =");
    expect(upgrade).toContain("server cat /app/data/upgrade-marker");
    expect(workflow).not.toMatch(/set -o pipefail\s+docker compose down -v/);
    expect(repoFile("scripts/deploy.sh")).toContain("--remove-orphans postgres");
});

describe("docker-compose.yml forwards the settings key from .env", () => {
    it("passes SETTINGS_ENCRYPTION_KEY with an empty default, so an unset .env changes nothing", () => {
        expect(repoFile("docker-compose.yml")).toMatch(/^ {6}SETTINGS_ENCRYPTION_KEY: \$\{SETTINGS_ENCRYPTION_KEY:-\}\s*$/m);
    });
});

describe("the README backup section covers the appdata volume", () => {
    const backup = readmeSection("Резервне копіювання");

    it("archives /app/data after stopping the server, next to the pg_dump", () => {
        const stop = backup.indexOf("docker compose stop server");
        const archive = backup.indexOf("tar -czf - -C /app/data .");
        expect(stop).toBeGreaterThanOrEqual(0);
        expect(archive).toBeGreaterThan(stop);
        expect(backup).toContain("docker compose exec -T postgres pg_dump");
    });

    it("restores the appdata archive into /app/data", () => {
        expect(backup).toContain("tar -xzf - -C /app/data");
    });

    it("names settings.key and shows how to pin it in .env", () => {
        expect(backup).toContain("settings.key");
        expect(backup).toContain("SETTINGS_ENCRYPTION_KEY=");
    });
});

describe("the README deployment section states the Host requirement", () => {
    const deploy = readmeSection("Розгортання");

    it("says the proxy must pass the Host header through unchanged", () => {
        expect(deploy).toMatch(/передавати заголовок `Host` без змін/);
    });

    it("gives an nginx snippet that forwards the browser Host to the wiki", () => {
        expect(deploy).toContain("proxy_pass http://127.0.0.1:3000;");
        expect(deploy).toContain("proxy_set_header Host $http_host;");
    });
});

describe("the cross-site check follows the Host the proxy sends", () => {
    let db: Db;
    let app: FastifyInstance;
    const ADMIN_EMAIL = "deploy-config-admin@deploy.test";
    const ADMIN_PASSWORD = "deploy-config-pass-123";
    const PUBLIC_ORIGIN = "https://wiki.example.com";
    const PASSED_HOST = "wiki.example.com";
    const REWRITTEN_HOST = "127.0.0.1:3000";

    const login = (host: string) =>
        app.inject({
            method: "POST",
            url: "/api/auth/login",
            headers: { host, origin: PUBLIC_ORIGIN },
            payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        });

    beforeAll(async () => {
        db = await openDb({ pgliteDir: "memory" });
        await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
            newId(),
            ADMIN_EMAIL,
            "Адмін деплою",
            await hashPassword(ADMIN_PASSWORD),
        ]);
        app = await buildApp({ db });
    }, 120_000);

    afterAll(async () => {
        await app?.close();
        await db?.close();
    });

    it("login succeeds when the proxy passes Host through", async () => {
        const res = await login(PASSED_HOST);
        expect(res.statusCode).toBe(200);
    });

    it("login is refused with the cross-site message when the proxy rewrites Host", async () => {
        const res = await login(REWRITTEN_HOST);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.message).toBe(CROSS_SITE_MESSAGE);
    });

    it("a cookie write is refused under a rewritten Host and accepted under a passed-through Host", async () => {
        const session = await login(PASSED_HOST);
        const raw = session.headers["set-cookie"];
        const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
        const match = /wrz_session=([^;]+)/.exec(header);
        if (!match) throw new Error("no session cookie in login response");
        const cookie = `wrz_session=${match[1]}`;
        const write = (host: string) =>
            app.inject({
                method: "POST",
                url: "/api/spaces",
                headers: { host, origin: PUBLIC_ORIGIN, cookie },
                payload: { key: "DPLY", name: "Простір деплою" },
            });

        const refused = await write(REWRITTEN_HOST);
        expect(refused.statusCode).toBe(403);
        expect(refused.json().error.message).toBe(CROSS_SITE_MESSAGE);

        const accepted = await write(PASSED_HOST);
        expect(accepted.statusCode).toBe(201);
    });
});
