/**
 * An in-memory Confluence that answers the REST API v1 calls the importer makes: spaces, paged page listings, a minimal
 * CQL search ("space = KEY", "id in (...)"), pages with storage, attachments with their files, page restrictions and
 * users looked up by key, user name or account id.
 * Every request is recorded; failures can be scripted per path prefix; responses can be delayed to measure concurrency.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeSpace {
    key: string;
    name: string;
    description?: string;
    homepageId?: string;
}

export interface FakePage {
    id: string;
    space: string;
    title: string;
    parentId?: string;
    storage?: string;
    version?: number;
    when?: string;
    author?: string;
    created?: string;
    labels?: string[];
    /** Sibling order; "none" as Server reports it for pages never reordered. */
    position?: number | "none";
    restrictions?: { read?: FakeRestriction; update?: FakeRestriction };
}

export interface FakeRestriction {
    users?: string[];
    groups?: string[];
}

export interface FakeAttachment {
    id: string;
    pageId: string;
    title: string;
    data: Buffer;
    mediaType: string;
    version?: number;
}

export interface FakeUser {
    username: string;
    displayName: string;
    accountId?: string;
}

export interface FakeRequest {
    path: string;
    headers: IncomingHttpHeaders;
}

export interface FakeFailure {
    status: number;
    headers?: Record<string, string>;
}

export class FakeConfluence {
    spaces: FakeSpace[] = [];
    pages: FakePage[] = [];
    attachments: FakeAttachment[] = [];
    users: FakeUser[] = [];
    readonly requests: FakeRequest[] = [];
    /** Required Authorization header; requests without it get 401. */
    authorization?: string;
    delayMs = 0;
    /** Files are sent chunked, without Content-Length, so only the bytes read reveal their size. */
    chunkedFiles = false;
    maxInFlight = 0;
    private inFlight = 0;
    private readonly failures: { prefix: string; failure: FakeFailure }[] = [];
    private server?: Server;

    /** `basePath` is the context path: "" for a root install, "/wiki" like Cloud. */
    constructor(private readonly basePath = "") {}

    /** The next request whose path (without the base path) starts with `prefix` gets this failure; queued in order. */
    fail(prefix: string, ...failures: FakeFailure[]): void {
        for (const failure of failures) this.failures.push({ prefix, failure });
    }

    async start(): Promise<string> {
        this.server = createServer((req, res) => void this.handle(req.url ?? "/", req.headers, res));
        await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${this.basePath}`;
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    }

    private async handle(rawPath: string, headers: IncomingHttpHeaders, res: import("node:http").ServerResponse): Promise<void> {
        this.requests.push({ path: rawPath, headers });
        this.inFlight++;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        try {
            if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
            const send = (status: number, body: unknown, extra: Record<string, string> = {}): void => {
                const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
                const file = Buffer.isBuffer(body);
                const length = file && this.chunkedFiles ? {} : { "content-length": String(data.length) };
                res.writeHead(status, { "content-type": file ? "application/octet-stream" : "application/json", ...length, ...extra });
                res.end(data);
            };
            if (!rawPath.startsWith(`${this.basePath}/`)) return send(404, { message: "outside the context path" });
            const url = new URL(rawPath.slice(this.basePath.length), "http://fake");
            if (this.authorization && headers.authorization !== this.authorization) return send(401, { message: "unauthorized" });
            const failure = this.failures.findIndex((f) => url.pathname.startsWith(f.prefix));
            if (failure >= 0) {
                const [{ failure: scripted }] = this.failures.splice(failure, 1);
                return send(scripted.status, { message: "scripted" }, scripted.headers);
            }
            const [status, body] = this.route(url);
            send(status, body);
        } finally {
            this.inFlight--;
        }
    }

    private route(url: URL): [number, unknown] {
        const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
        const q = url.searchParams;
        if (parts[0] === "download" && parts[1] === "attachments") {
            const file = this.attachments.find((a) => a.pageId === parts[2] && a.title === parts[3]);
            return file ? [200, file.data] : [404, { message: "no file" }];
        }
        if (parts[0] !== "rest" || parts[1] !== "api") return [404, { message: "unknown" }];
        const [, , kind, id, sub, op] = parts;
        if (kind === "user" && !id) {
            const user = this.users.find((u) => `key-${u.username}` === q.get("key") || u.username === q.get("username") || (u.accountId && u.accountId === q.get("accountId")));
            return user ? [200, this.user(user.username, user.displayName, user.accountId)] : [404, { message: "no user" }];
        }
        if (kind === "space" && id) {
            const space = this.spaces.find((s) => s.key === id);
            if (!space) return [404, { message: "no space" }];
            return [200, { id: 1, key: space.key, name: space.name, description: { plain: { value: space.description ?? "" } }, ...(space.homepageId ? { homepage: { id: space.homepageId } } : {}) }];
        }
        if (kind !== "content") return [404, { message: "unknown" }];
        if (!id) return [200, this.paged(url, this.pages.filter((p) => p.space === q.get("spaceKey")).map((p) => this.summary(p)))];
        if (id === "search") return this.search(url);
        const page = this.pages.find((p) => p.id === id);
        if (!page) return [404, { message: "no page" }];
        if (!sub) return [200, this.full(page)];
        if (sub === "child" && op === "attachment") {
            return [200, this.paged(url, this.attachments.filter((a) => a.pageId === id).map((a) => this.attachment(a)))];
        }
        if (sub === "restriction" && op === "byOperation") {
            const restriction = (r?: FakeRestriction) => ({
                restrictions: {
                    user: { results: (r?.users ?? []).map((username) => ({ type: "known", username, userKey: `key-${username}`, displayName: username })) },
                    group: { results: (r?.groups ?? []).map((name) => ({ type: "group", name })) },
                },
            });
            return [200, { read: restriction(page.restrictions?.read), update: restriction(page.restrictions?.update) }];
        }
        return [404, { message: "unknown" }];
    }

    private search(url: URL): [number, unknown] {
        const cql = url.searchParams.get("cql") ?? "";
        const space = /^space\s*=\s*"?([\w-]+)"?$/i.exec(cql);
        const ids = /^id\s+in\s*\(([^)]*)\)$/i.exec(cql);
        if (!space && !ids) return [400, { message: "unsupported CQL in the fake" }];
        const wanted = ids ? new Set(ids[1].split(",").map((s) => s.trim())) : undefined;
        const found = this.pages.filter((p) => (space ? p.space === space[1] : wanted!.has(p.id)));
        return [200, this.paged(url, found.map((p) => this.summary(p)))];
    }

    private paged(url: URL, all: unknown[]): unknown {
        const start = Number(url.searchParams.get("start") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 25);
        const results = all.slice(start, start + limit);
        const next = new URLSearchParams(url.searchParams);
        next.set("start", String(start + limit));
        return { results, start, limit, size: results.length, _links: start + limit < all.length ? { next: `${url.pathname}?${next}` } : {} };
    }

    private ancestors(page: FakePage): { id: string; title: string }[] {
        const chain: { id: string; title: string }[] = [];
        for (let parent = this.pages.find((p) => p.id === page.parentId); parent; parent = this.pages.find((p) => p.id === parent!.parentId)) {
            chain.unshift({ id: parent.id, title: parent.title });
        }
        return chain;
    }

    private summary(page: FakePage): Record<string, unknown> {
        return {
            id: page.id,
            type: "page",
            status: "current",
            title: page.title,
            space: { key: page.space },
            version: { number: page.version ?? 1, when: page.when ?? "2026-01-02T03:04:05.000Z", by: this.user(page.author ?? "author") },
            ancestors: this.ancestors(page),
            extensions: page.position === undefined ? {} : { position: page.position },
            _links: { webui: `/pages/viewpage.action?pageId=${page.id}` },
        };
    }

    private full(page: FakePage): Record<string, unknown> {
        return {
            ...this.summary(page),
            body: { storage: { value: page.storage ?? "", representation: "storage" } },
            metadata: { labels: { results: (page.labels ?? []).map((name) => ({ prefix: "global", name })) } },
            history: { createdDate: page.created ?? "2026-01-01T00:00:00.000Z", createdBy: this.user(page.author ?? "author") },
        };
    }

    private user(username: string, displayName = username, accountId?: string): Record<string, unknown> {
        return { type: "known", username, userKey: `key-${username}`, displayName, ...(accountId ? { accountId } : {}) };
    }

    private attachment(file: FakeAttachment): Record<string, unknown> {
        return {
            id: file.id,
            type: "attachment",
            title: file.title,
            version: { number: file.version ?? 1 },
            metadata: { mediaType: file.mediaType },
            extensions: { mediaType: file.mediaType, fileSize: file.data.length },
            _links: { download: `/download/attachments/${file.pageId}/${encodeURIComponent(file.title)}?version=${file.version ?? 1}&api=v2` },
        };
    }
}
