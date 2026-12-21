import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Db, openDb } from "../src/db.js";
import { buildApp, spaContentSecurityPolicy } from "../src/http.js";
import { RemoteShell } from "../src/web-shell.js";

// The site is served by another container (docker-compose.yml): the server answers pages with that container's index.html.
const shellOf = (version: string): string => `<!doctype html><html><head><title>WikiRazom</title></head><body data-build="${version}"></body></html>`;

/** Stands in for the web container's internal index.html: ETag per version, 304 on a match, and it can be switched off. */
class FakeWeb {
    version = "v1";
    up = true;
    readonly requests: IncomingHttpHeaders[] = [];
    private server?: Server;

    async start(): Promise<string> {
        this.server = createServer((req, res) => {
            this.requests.push(req.headers);
            if (!this.up) return void res.writeHead(503).end();
            const etag = `"${this.version}"`;
            if (req.headers["if-none-match"] === etag) return void res.writeHead(304, { etag }).end();
            res.writeHead(200, { "content-type": "text/html", etag }).end(shellOf(this.version));
        });
        await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/index.html`;
    }

    stop(): Promise<void> {
        return new Promise((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    }
}

let web: FakeWeb;
let url: string;

beforeEach(async () => {
    await web?.stop();
    web = new FakeWeb();
    url = await web.start();
});

afterAll(async () => {
    await web?.stop();
});

describe("RemoteShell", () => {
    it("revalidates with the ETag and picks up a new build", async () => {
        const shell = new RemoteShell(url, { maxAgeMs: 0 });
        expect(await shell.read()).toBe(shellOf("v1"));
        expect(await shell.read()).toBe(shellOf("v1"));
        expect(web.requests[1]["if-none-match"]).toBe('"v1"');
        web.version = "v2";
        expect(await shell.read()).toBe(shellOf("v2"));
    });

    it("uses its copy without asking again within maxAge", async () => {
        const shell = new RemoteShell(url, { maxAgeMs: 60_000 });
        await shell.read();
        await shell.read();
        expect(web.requests).toHaveLength(1);
    });

    it("shares one fetch between concurrent reads", async () => {
        const shell = new RemoteShell(url);
        const pages = await Promise.all(Array.from({ length: 5 }, () => shell.read()));
        expect(new Set(pages)).toEqual(new Set([shellOf("v1")]));
        expect(web.requests).toHaveLength(1);
    });

    it("keeps answering with the last copy while the web container is down", async () => {
        const shell = new RemoteShell(url, { maxAgeMs: 0 });
        await shell.read();
        web.up = false;
        expect(await shell.read()).toBe(shellOf("v1"));
    });

    it("fails when it never got a copy", async () => {
        web.up = false;
        await expect(new RemoteShell(url).read()).rejects.toThrow(/HTTP 503/);
    });
});

describe("buildApp with webShellUrl", () => {
    let db: Db;
    let app: FastifyInstance;
    let site: FakeWeb;

    beforeAll(async () => {
        db = await openDb({ pgliteDir: "memory" });
        site = new FakeWeb();
        app = await buildApp({ db, webShellUrl: await site.start() });
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        await site?.stop();
        await db?.close();
    });

    it("answers pages with the shell and the server's security policy", async () => {
        const res = await app.inject({ method: "GET", url: "/p/some-page" });
        expect(res.statusCode).toBe(200);
        expect(res.body).toBe(shellOf("v1"));
        expect(res.headers["content-security-policy"]).toBe(spaContentSecurityPolicy(false));
        expect(res.headers["cache-control"]).toBe("no-cache");
    });

    it("keeps unknown API paths a JSON 404", async () => {
        const res = await app.inject({ method: "GET", url: "/api/no-such-route" });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: { code: "not_found", message: "Не знайдено" } });
    });

    it("gives link preview bots the card in the shell", async () => {
        const res = await app.inject({ method: "GET", url: "/", headers: { "user-agent": "TelegramBot (like TwitterBot)" } });
        expect(res.statusCode).toBe(200);
        expect(res.body).toContain('<meta property="og:title" content="WikiRazom" />');
        expect(res.body).toContain('data-build="v1"');
    });

    it("answers 503 while the site has never been reachable", async () => {
        const down = new FakeWeb();
        down.up = false;
        const isolated = await buildApp({ db, webShellUrl: await down.start() });
        try {
            expect((await isolated.inject({ method: "GET", url: "/p/some-page" })).statusCode).toBe(503);
        } finally {
            await isolated.close();
            await down.stop();
        }
    });
});
