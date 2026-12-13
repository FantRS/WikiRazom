import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, ApiError } from "../../web/src/api.js";

/**
 * The proposal list asks the server for pages: a limit and a cursor are sent, and the cursor of the next page comes back in
 * X-Next-Cursor. Before, the limit and the cursor never left the browser, so only the first 50 rows could be seen.
 */
const ORIGIN = "https://wiki.example";
const originalFetch = globalThis.fetch;

let calls: URL[];
let replies: Response[];

beforeEach(() => {
    calls = [];
    replies = [];
    (globalThis as { window?: unknown }).window = { location: { origin: ORIGIN }, dispatchEvent: () => true };
    globalThis.fetch = (async (url: string) => {
        calls.push(new URL(url, ORIGIN));
        const reply = replies.shift();
        if (!reply) throw new Error(`no reply queued for ${url}`);
        return reply;
    }) as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (globalThis as { window?: unknown }).window;
});

const json = (body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } });

describe("proposal list requests", () => {
    it("sends the limit of a plain list request", async () => {
        replies.push(json([]));
        await api.listProposals({ status: "open", limit: 100 });
        expect(calls[0]?.pathname).toBe("/api/proposals");
        expect(calls[0]?.searchParams.get("limit")).toBe("100");
    });

    it("sends the limit and the cursor, and returns the cursor of the next page", async () => {
        replies.push(json([{ id: "p1" }], { "X-Next-Cursor": "cursor-2" }));
        const page = await api.listProposalPage({ status: "open", mine: true, limit: 50 });
        expect(page.items.map((row) => row.id)).toEqual(["p1"]);
        expect(page.nextCursor).toBe("cursor-2");
        expect(calls[0]?.searchParams.get("limit")).toBe("50");
        expect(calls[0]?.searchParams.get("mine")).toBe("1");
    });

    it("sends the cursor of the page it asks for, and has no next cursor on the last page", async () => {
        replies.push(json([{ id: "p2" }]));
        const last = await api.listProposalPage({ status: "open", limit: 50, cursor: "cursor-2" });
        expect(calls[0]?.searchParams.get("cursor")).toBe("cursor-2");
        expect(last.nextCursor).toBeNull();
    });

    it("lists every row of a page's proposals, following the cursor to the end", async () => {
        replies.push(json([{ id: "a" }], { "X-Next-Cursor": "c1" }), json([{ id: "b" }], { "X-Next-Cursor": "c2" }), json([{ id: "c" }]));
        const rows = await api.listAllProposals({ pageId: "page-1", status: "open", limit: 200 });
        expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
        expect(calls.map((call) => call.searchParams.get("cursor"))).toEqual([null, "c1", "c2"]);
        expect(calls.every((call) => call.searchParams.get("pageId") === "page-1")).toBe(true);
        expect(calls.every((call) => call.searchParams.get("limit") === "200")).toBe(true);
    });

    it("fails the whole list when one of its pages fails: the caller never gets a partial list", async () => {
        replies.push(json([{ id: "a" }], { "X-Next-Cursor": "c1" }), new Response("{}", { status: 500 }));
        await expect(api.listAllProposals({ pageId: "page-1", status: "open", limit: 200 })).rejects.toBeInstanceOf(ApiError);
    });
});
