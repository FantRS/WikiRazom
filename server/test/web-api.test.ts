import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, UNAUTHORIZED_EVENT } from "../../web/src/api.js";

const ORIGIN = "https://wiki.example";

type FetchStub = (url: string, init?: RequestInit) => Promise<Response>;

let calls: string[];
let dispatched: string[];
let respond: () => Response | Promise<Response>;
const originalFetch = globalThis.fetch;

beforeEach(() => {
    calls = [];
    dispatched = [];
    respond = () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    (globalThis as { window?: unknown }).window = {
        location: { origin: ORIGIN },
        dispatchEvent: (event: Event) => {
            dispatched.push(event.type);
            return true;
        },
    };
    const stub: FetchStub = async (url) => {
        calls.push(url);
        return respond();
    };
    globalThis.fetch = stub as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (globalThis as { window?: unknown }).window;
});

/** The URL the client asked fetch for, resolved the way a browser resolves it (dot segments, %2F, ? and #). */
const sentUrl = () => new URL(calls.at(-1) ?? "", ORIGIN);

describe("api query strings", () => {
    it("round-trips special characters in the search term", async () => {
        respond = () => new Response("[]", { status: 200 });
        await api.search("a&b=c#d +é?");
        expect(sentUrl().pathname).toBe("/api/search");
        expect(sentUrl().searchParams.get("q")).toBe("a&b=c#d +é?");
    });

    it("omits empty, null and undefined parameters and keeps 0 and false-like values as text", async () => {
        await api.listAudit({ limit: 0, actorType: undefined, before: 7 });
        const params = sentUrl().searchParams;
        expect(params.get("limit")).toBe("0");
        expect(params.get("before")).toBe("7");
        expect(params.has("actorType")).toBe(false);
    });

    it("sends the mine flag only when requested", async () => {
        await api.listProposals({ status: "open", mine: true });
        expect(sentUrl().searchParams.get("mine")).toBe("1");
        expect(sentUrl().searchParams.get("spaceId")).toBeNull();
    });
});

describe("api path segments", () => {
    // Expected: every id is one encoded path segment. Actual: most calls interpolate the id raw. A route param such as
    // /p/..%2Fadmin%2Fusers is decoded by react-router to "../admin/users", and the browser then normalizes the
    // request to /api/admin/users. The same applies to "?" and "#" inside an id.
    it.each([
        ["getPage", (id: string) => api.getPage(id), (id: string) => `/api/pages/${encodeURIComponent(id)}`],
        ["deletePage", (id: string) => api.deletePage(id), (id: string) => `/api/pages/${encodeURIComponent(id)}`],
        [
            "updatePage",
            (id: string) => api.updatePage(id, { baseVersion: 1, contentMd: "" } as never),
            (id: string) => `/api/pages/${encodeURIComponent(id)}`,
        ],
        ["getProposal", (id: string) => api.getProposal(id), (id: string) => `/api/proposals/${encodeURIComponent(id)}`],
        ["getTree", (id: string) => api.getTree(id), (id: string) => `/api/spaces/${encodeURIComponent(id)}/tree`],
        ["listDiagrams", (id: string) => api.listDiagrams(id), (id: string) => `/api/spaces/${encodeURIComponent(id)}/diagrams`],
        ["revokeToken", (id: string) => api.revokeToken(id), (id: string) => `/api/admin/tokens/${encodeURIComponent(id)}`],
    ])("%s keeps a hostile id inside its own segment", async (_name, call, expectedPath) => {
        for (const id of ["../admin/users", "abc?x=1", "abc#frag"]) {
            calls = [];
            await call(id).catch(() => undefined);
            expect(sentUrl().pathname).toBe(expectedPath(id));
            expect(sentUrl().search).toBe("");
            expect(sentUrl().hash).toBe("");
        }
    });
});

describe("api responses and errors", () => {
    it("resolves undefined for 204 No Content", async () => {
        respond = () => new Response(null, { status: 204 });
        await expect(api.deletePage("p1")).resolves.toBeUndefined();
    });

    it("turns a non-JSON error body into a generic ApiError without echoing the body", async () => {
        respond = () => new Response("<html>upstream exploded <script>x</script></html>", { status: 502 });
        const error = await api.getPage("p1").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ status: 502, code: "error", message: "Помилка сервера (502)" });
    });

    it("uses the code and message of a JSON error body", async () => {
        respond = () =>
            new Response(JSON.stringify({ error: { code: "conflict", message: "Сторінку змінено" } }), {
                status: 409,
                headers: { "Content-Type": "application/json" },
            });
        await expect(api.updatePage("p1", { baseVersion: 1, contentMd: "" } as never)).rejects.toMatchObject({
            status: 409,
            code: "conflict",
            message: "Сторінку змінено",
        });
    });

    it("reports a network failure as status 0", async () => {
        globalThis.fetch = (async () => {
            throw new TypeError("Failed to fetch");
        }) as unknown as typeof fetch;
        await expect(api.me()).rejects.toMatchObject({ status: 0, code: "network" });
    });

    it("announces an expired session for ordinary requests but not for /auth calls", async () => {
        respond = () => new Response("{}", { status: 401 });
        await api.getPage("p1").catch(() => undefined);
        expect(dispatched).toEqual([UNAUTHORIZED_EVENT]);

        dispatched = [];
        await api.me().catch(() => undefined);
        expect(dispatched).toEqual([]);
    });
});

describe("api.listComments reads every page", () => {
    type Row = { id: string; body: string };

    /** Comments as the server stores them: oldest first. */
    const comments = (total: number): Row[] =>
        Array.from({ length: total }, (_, i) => ({ id: `c${String(i + 1).padStart(4, "0")}`, body: `Коментар ${i + 1}` }));

    /**
     * Answers like GET /api/pages/:id/comments: up to `limit` rows after the cursor, and the cursor of the last row in
     * X-Next-Cursor only when more rows follow. The cursor encoding mirrors server/src/cursor.ts.
     */
    function serveComments(rows: Row[]) {
        respond = () => {
            const url = new URL(calls.at(-1) ?? "", ORIGIN);
            const limit = Number(url.searchParams.get("limit") ?? 100);
            const cursor = url.searchParams.get("cursor");
            const after = cursor ? (JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as string[])[0] : undefined;
            const start = after === undefined ? 0 : rows.findIndex((row) => row.id === after) + 1;
            const slice = rows.slice(start, start + limit);
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (start + limit < rows.length) {
                headers["X-Next-Cursor"] = Buffer.from(JSON.stringify([slice[slice.length - 1]?.id])).toString("base64url");
            }
            return new Response(JSON.stringify(slice), { status: 200, headers });
        };
    }

    it("returns every comment across pages, oldest first, sending the cursor back", async () => {
        const rows = comments(250);
        serveComments(rows);
        expect(await api.listComments("p1")).toEqual(rows);
        expect(calls).toHaveLength(2);
    });

    it("makes one request when the comments fit on one page, and none are missing from an empty list", async () => {
        serveComments(comments(200));
        expect(await api.listComments("p1")).toHaveLength(200);
        expect(calls).toHaveLength(1);

        calls = [];
        serveComments([]);
        expect(await api.listComments("p1")).toEqual([]);
        expect(calls).toHaveLength(1);
    });

    it("fails instead of returning a partial list when a later page fails", async () => {
        serveComments(comments(250));
        const firstPage = respond;
        let served = 0;
        respond = () => (served++ === 0 ? firstPage() : new Response("{}", { status: 500 }));
        await expect(api.listComments("p1")).rejects.toMatchObject({ status: 500 });
    });

    it("stops with an error when the server repeats a cursor instead of looping", async () => {
        respond = () =>
            new Response(JSON.stringify([{ id: "c1" }]), { status: 200, headers: { "X-Next-Cursor": "same" } });
        await expect(api.listComments("p1")).rejects.toBeInstanceOf(ApiError);
        expect(calls).toHaveLength(2);
    });
});
