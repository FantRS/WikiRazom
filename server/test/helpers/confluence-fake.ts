/**
 * An in-memory Confluence that answers the REST API v1 calls the importer makes: spaces, paged page listings, a minimal
 * CQL search ("space = KEY", "id in (...)"), pages with storage, attachments with their files, page restrictions (answered
 * like Server 6.x: an expanded request gets the operation names only), group members, users looked up by key, user name
 * or account id, and space permissions through JSON-RPC, refused like Confluence for an account that is no space admin.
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
    /** Who made the current version; the author when left out. */
    editor?: string;
    created?: string;
    labels?: string[];
    /** Sibling order; "none" as Server reports it for pages never reordered. */
    position?: number | "none";
    restrictions?: { read?: FakeRestriction; update?: FakeRestriction };
    /** Answer of the restriction call as given, for shapes other Confluence versions send. */
    rawRestrictions?: unknown;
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
    /** Gone from Confluence's disk: the download answers 200 with an HTML "not found" page, as Server does. */
    lost?: boolean;
}

export interface FakeComment {
    id: string;
    pageId: string;
    author: string;
    created: string;
    body: string;
    /** The selected text of an inline comment. */
    quote?: string;
    resolved?: boolean;
    /** The comment it replies to. */
    parentId?: string;
}

/** One holder of a space permission: a user name, a group, or neither for anonymous access. */
export interface FakeSpacePermission {
    type: string;
    userName?: string;
    groupName?: string;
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
    /** Only the request for exactly this path, not the ones under it. */
    exact?: boolean;
    headers?: Record<string, string>;
}

export class FakeConfluence {
    spaces: FakeSpace[] = [];
    pages: FakePage[] = [];
    attachments: FakeAttachment[] = [];
    comments: FakeComment[] = [];
    users: FakeUser[] = [];
    /** Group name → user names. */
    groups: Record<string, string[]> = {};
    /** Space key → its permissions; a space missing here answers like Confluence to an account that is no space admin. */
    spacePermissions: Record<string, FakeSpacePermission[]> = {};
    readonly requests: FakeRequest[] = [];
    /** Required Authorization header; requests without it get 401. */
    authorization?: string;
    delayMs = 0;
    /** Files are sent chunked, without Content-Length, so only the bytes read reveal their size. */
    chunkedFiles = false;
    /** Restrictions list their people only when expanded, as Cloud does; Server 6.x lists them only when not. */
    expandedRestrictions = false;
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
        this.server = createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => void this.handle(req.url ?? "/", req.headers, res, Buffer.concat(chunks).toString("utf8")));
        });
        await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${this.basePath}`;
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    }

    private async handle(rawPath: string, headers: IncomingHttpHeaders, res: import("node:http").ServerResponse, body: string): Promise<void> {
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
            const failure = this.failures.findIndex((f) => (f.failure.exact ? url.pathname === f.prefix : url.pathname.startsWith(f.prefix)));
            if (failure >= 0) {
                const [{ failure: scripted }] = this.failures.splice(failure, 1);
                return send(scripted.status, { message: "scripted" }, scripted.headers);
            }
            const [status, answer, extra] = url.pathname.startsWith("/rpc/json-rpc/") ? [...this.rpc(url, body), undefined] : this.route(url);
            send(status, answer, extra);
        } finally {
            this.inFlight--;
        }
    }

    private route(url: URL): [number, unknown, Record<string, string>?] {
        const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
        const q = url.searchParams;
        if (parts[0] === "download" && parts[1] === "attachments") {
            const file = this.attachments.find((a) => a.pageId === parts[2] && a.title === parts[3]);
            if (file?.lost) return [200, Buffer.from("<!DOCTYPE html><title>Attachment not found</title>"), { "content-type": "text/html;charset=UTF-8" }];
            return file ? [200, file.data] : [404, { message: "no file" }];
        }
        if (parts[0] !== "rest" || parts[1] !== "api") return [404, { message: "unknown" }];
        const [, , kind, id, sub, op] = parts;
        if (kind === "user" && !id) {
            const user = this.users.find((u) => `key-${u.username}` === q.get("key") || u.username === q.get("username") || (u.accountId && u.accountId === q.get("accountId")));
            return user ? [200, this.user(user.username, user.displayName, user.accountId)] : [404, { message: "no user" }];
        }
        if (kind === "group" && id && sub === "member") {
            const members = this.groups[id];
            return members ? [200, this.paged(url, members.map((username) => this.user(username)))] : [404, { message: "no group" }];
        }
        if (kind === "space" && id) {
            const space = this.spaces.find((s) => s.key === id);
            if (!space) return [404, { message: "no space" }];
            return [200, { id: 1, key: space.key, name: space.name, description: { plain: { value: space.description ?? "" } }, ...(space.homepageId ? { homepage: { id: space.homepageId } } : {}) }];
        }
        if (kind !== "content") return [404, { message: "unknown" }];
        if (!id) return [200, this.paged(url, this.pages.filter((p) => p.space === q.get("spaceKey")).map((p) => this.summary(p, q.get("expand"))))];
        if (id === "search") return this.search(url);
        const page = this.pages.find((p) => p.id === id);
        if (!page) return [404, { message: "no page" }];
        if (!sub) return [200, this.full(page)];
        if (sub === "child" && op === "comment") {
            return [200, this.paged(url, this.comments.filter((c) => c.pageId === id).map((c) => this.comment(c)))];
        }
        if (sub === "child" && op === "attachment") {
            return [200, this.paged(url, this.attachments.filter((a) => a.pageId === id).map((a) => this.attachment(a)))];
        }
        if (sub === "restriction" && op === "byOperation") {
            if (url.searchParams.has("expand") !== this.expandedRestrictions) {
                const unlisted = { restrictions: { user: { _expandable: {} }, group: { _expandable: {} } } };
                return [200, this.expandedRestrictions ? { read: unlisted, update: unlisted } : { _expandable: { read: "", update: "" } }];
            }
            if (page.rawRestrictions !== undefined) return [200, page.rawRestrictions];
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

    private rpc(url: URL, body: string): [number, unknown] {
        if (!url.pathname.endsWith("/getSpacePermissionSets")) return [404, { message: "unknown method" }];
        const [key] = JSON.parse(body || "[]") as string[];
        const permissions = this.spacePermissions[key];
        if (!permissions) return [200, { id: null, error: { code: 500, message: `NotPermittedException: You don't have permission to administer the space: ${key}` } }];
        const types = [...new Set(permissions.map((p) => p.type))];
        return [200, types.map((type) => ({ type, spacePermissions: permissions.filter((p) => p.type === type).map((p) => ({ type, userName: p.userName ?? null, groupName: p.groupName ?? null })) }))];
    }

    private search(url: URL): [number, unknown] {
        const cql = url.searchParams.get("cql") ?? "";
        const space = /^space\s*=\s*"?([\w-]+)"?$/i.exec(cql);
        const ids = /^id\s+in\s*\(([^)]*)\)$/i.exec(cql);
        if (!space && !ids) return [400, { message: "unsupported CQL in the fake" }];
        const wanted = ids ? new Set(ids[1].split(",").map((s) => s.trim())) : undefined;
        const found = this.pages.filter((p) => (space ? p.space === space[1] : wanted!.has(p.id)));
        return [200, this.paged(url, found.map((p) => this.summary(p, url.searchParams.get("expand"))))];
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

    /** A page as listings give it; its history only when asked for, as Confluence does. */
    private summary(page: FakePage, expand: string | null = ""): Record<string, unknown> {
        return {
            ...((expand ?? "").split(",").includes("history") ? { history: this.history(page) } : {}),
            id: page.id,
            type: "page",
            status: "current",
            title: page.title,
            space: { key: page.space },
            version: { number: page.version ?? 1, when: page.when ?? "2026-01-02T03:04:05.000Z", by: this.user(page.editor ?? page.author ?? "author") },
            ancestors: this.ancestors(page),
            extensions: page.position === undefined ? {} : { position: page.position },
            _links: { webui: `/pages/viewpage.action?pageId=${page.id}` },
        };
    }

    private full(page: FakePage): Record<string, unknown> {
        return {
            ...this.summary(page, "history"),
            body: { storage: { value: page.storage ?? "", representation: "storage" } },
            metadata: { labels: { results: (page.labels ?? []).map((name) => ({ prefix: "global", name })) } },
        };
    }

    private history(page: FakePage): Record<string, unknown> {
        return { createdDate: page.created ?? "2026-01-01T00:00:00.000Z", createdBy: this.user(page.author ?? "author") };
    }

    private comment(c: FakeComment): Record<string, unknown> {
        return {
            id: c.id,
            type: "comment",
            version: { number: 1 },
            history: { createdDate: c.created, createdBy: this.user(c.author) },
            body: { storage: { value: c.body, representation: "storage" } },
            ancestors: c.parentId ? [{ id: c.parentId, type: "comment" }] : [],
            extensions: { location: c.quote ? "inline" : "footer", ...(c.quote ? { inlineProperties: { originalSelection: c.quote } } : {}), resolution: { status: c.resolved ? "resolved" : "open" } },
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
