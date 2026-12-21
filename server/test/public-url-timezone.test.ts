/**
 * PUBLIC_URL and TZ for the Docker stack, checked without Docker: the server service's environment in docker-compose.yml,
 * the README quick start that writes .env, the start-up order in index.ts (the settings store before the studio), and
 * general.publicUrl, the setting the studio takes its public address from.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Db, openDb } from "../src/db.js";
import { createSettingsStore } from "../src/settings/index.js";

const COMPOSE = readFileSync(new URL("../../docker-compose.yml", import.meta.url), "utf8");
const README = readFileSync(new URL("../../README.uk.md", import.meta.url), "utf8");
const INDEX = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

/** The `environment:` entries of one compose service as written: `NAME: value` lines, comments and blank lines skipped. */
function serviceEnvironment(service: string): Map<string, string> {
    const lines = COMPOSE.split(/\r?\n/);
    const start = lines.findIndex((line) => line === `  ${service}:`);
    expect(start, `service ${service} in docker-compose.yml`).toBeGreaterThan(-1);
    const env = new Map<string, string>();
    let inEnvironment = false;
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        // A line at column 0 or at the two-space service level ends this service block.
        if (/^(\S| {2}\S)/.test(line)) break;
        if (/^ {4}environment:\s*$/.test(line)) {
            inEnvironment = true;
            continue;
        }
        if (/^ {4}\S/.test(line)) {
            inEnvironment = false;
            continue;
        }
        if (!inEnvironment) continue;
        const entry = /^ {6}([A-Z_]+):\s*(.*)$/.exec(line);
        if (entry) env.set(entry[1], entry[2]);
    }
    return env;
}

describe("docker-compose.yml server service", () => {
    it("requires PUBLIC_URL from .env instead of letting the server fall back to localhost", () => {
        expect(serviceEnvironment("server").get("PUBLIC_URL")).toMatch(/^\$\{PUBLIC_URL:\?[^}]+\}$/);
    });

    it("sets the process timezone from APP_TZ, defaulting to Europe/Kyiv (the container otherwise runs in UTC)", () => {
        expect(serviceEnvironment("server").get("TZ")).toBe("${APP_TZ:-Europe/Kyiv}");
        expect(() => new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv" })).not.toThrow();
    });
});

describe("README Docker quick start", () => {
    it("writes PUBLIC_URL into .env together with POSTGRES_PASSWORD", () => {
        const start = README.indexOf("Швидкий старт (Docker Compose)");
        const end = README.indexOf("- Сервіси:", start);
        expect(start).toBeGreaterThan(-1);
        const section = README.slice(start, end);
        expect(section).toMatch(/POSTGRES_PASSWORD=/);
        expect(section).toMatch(/PUBLIC_URL=/);
    });
});

describe("studio public address", () => {
    it("is created from the settings store, which is created before the studio", () => {
        const storeAt = INDEX.indexOf("await createSettingsStore(db)");
        const studioAt = INDEX.indexOf("await createStudio({");
        expect(storeAt).toBeGreaterThan(-1);
        expect(studioAt).toBeGreaterThan(storeAt);
        expect(INDEX).toMatch(/const publicUrl = settings\.get\("general\.publicUrl"\)/);
        expect(INDEX).toMatch(/createStudio\(\{[^}]*\bpublicUrl\b/);
        expect(INDEX).not.toMatch(/process\.env\.PUBLIC_URL/);
    });

    describe("general.publicUrl", () => {
        const dirs: string[] = [];
        const dbs: Db[] = [];

        afterAll(async () => {
            for (const db of dbs) await db.close();
            for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
        });

        async function storeWithEnv(env: NodeJS.ProcessEnv) {
            const dataDir = mkdtempSync(join(tmpdir(), "wrz-publicurl-"));
            dirs.push(dataDir);
            const db = await openDb({ pgliteDir: "memory" });
            dbs.push(db);
            return createSettingsStore(db, { dataDir, env });
        }

        it("resolves to PUBLIC_URL when no database value is set", async () => {
            const store = await storeWithEnv({ PUBLIC_URL: "https://wiki.example.com" });
            expect(store.get("general.publicUrl")).toBe("https://wiki.example.com");
        });

        it("is empty without PUBLIC_URL, so the studio falls back to localhost", async () => {
            const store = await storeWithEnv({});
            expect(store.get("general.publicUrl")).toBe("");
        });
    });
});
