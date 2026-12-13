// @vitest-environment jsdom
/**
 * The sidebar's badge counts (web/src/components/useSidebarCounts.ts) are full-scan counts on the server. They must not be
 * refetched on every navigation: a click through the wiki re-renders the sidebar with the same tree and proposal revisions.
 * They refetch on mount, on a tree or proposal change, and when the tab returns to the foreground.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSidebarCounts, type SidebarCountsOptions } from "../../web/src/components/useSidebarCounts.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPEN_PROPOSALS = "/api/proposals/count";
const STALE = "/api/stale/count";

let calls: string[];
let openCount: number;
let staleCount: number;
const originalFetch = globalThis.fetch;

let latest: ReturnType<typeof useSidebarCounts> | null = null;
function Probe(props: SidebarCountsOptions) {
    latest = useSidebarCounts(props);
    return null;
}

let container: HTMLDivElement;
let root: Root;

/** Lets resolved fetch promises and the state updates they trigger run inside act. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

async function render(props: SidebarCountsOptions) {
    await act(async () => {
        root.render(createElement(Probe, props));
        await flush();
    });
}

async function settle() {
    await act(async () => {
        await flush();
    });
}

const callsTo = (path: string) => calls.filter((call) => call === path).length;

function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

beforeEach(() => {
    calls = [];
    openCount = 3;
    staleCount = 5;
    globalThis.fetch = (async (input: string) => {
        const path = new URL(input, "https://wiki.example").pathname;
        calls.push(path);
        const count = path === OPEN_PROPOSALS ? openCount : path === STALE ? staleCount : null;
        if (count === null) return new Response(JSON.stringify({ error: { code: "not_found", message: "Немає" } }), { status: 404 });
        return new Response(JSON.stringify({ count }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    latest = null;
});

afterEach(async () => {
    await act(async () => {
        root.unmount();
    });
    container.remove();
    globalThis.fetch = originalFetch;
    delete (document as { visibilityState?: unknown }).visibilityState;
});

describe("sidebar counts: when they are fetched", () => {
    it("fetches both counts on mount and shows them", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();

        expect(callsTo(OPEN_PROPOSALS)).toBe(1);
        expect(callsTo(STALE)).toBe(1);
        expect(latest?.openProposals).toBe(3);
        expect(latest?.stale).toBe(5);
    });

    it("a navigation re-renders the sidebar with the same revisions and fetches nothing", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();

        for (let click = 0; click < 30; click += 1) {
            await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        }
        await settle();

        expect(callsTo(OPEN_PROPOSALS)).toBe(1);
        expect(callsTo(STALE)).toBe(1);
    });

    it("a tree change refetches both counts", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();
        staleCount = 4;

        await render({ enabled: true, treeRev: 1, proposalRev: 0 });
        await settle();

        expect(callsTo(OPEN_PROPOSALS)).toBe(2);
        expect(callsTo(STALE)).toBe(2);
        expect(latest?.stale).toBe(4);
    });

    it("a proposal change refetches only the open-proposals count", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();
        openCount = 2;

        await render({ enabled: true, treeRev: 0, proposalRev: 1 });
        await settle();

        expect(callsTo(OPEN_PROPOSALS)).toBe(2);
        expect(callsTo(STALE)).toBe(1);
        expect(latest?.openProposals).toBe(2);
    });

    it("returning to the foreground refetches both counts, hiding the tab does not", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();

        setVisibility("hidden");
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
            await flush();
        });
        expect(callsTo(OPEN_PROPOSALS)).toBe(1);
        expect(callsTo(STALE)).toBe(1);

        setVisibility("visible");
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
            await flush();
        });
        expect(callsTo(OPEN_PROPOSALS)).toBe(2);
        expect(callsTo(STALE)).toBe(2);
    });
});

describe("sidebar counts: the setting that hides them", () => {
    it("requests nothing and returns no counts while the badges are off", async () => {
        await render({ enabled: false, treeRev: 0, proposalRev: 0 });
        await settle();
        setVisibility("visible");
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
            await flush();
        });

        expect(calls).toEqual([]);
        expect(latest?.openProposals).toBeUndefined();
        expect(latest?.stale).toBeUndefined();
    });

    it("fetches once the badges are switched on", async () => {
        await render({ enabled: false, treeRev: 0, proposalRev: 0 });
        await settle();
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();

        expect(callsTo(OPEN_PROPOSALS)).toBe(1);
        expect(callsTo(STALE)).toBe(1);
        expect(latest?.stale).toBe(5);
    });

    it("stops refreshing on foreground once switched off", async () => {
        await render({ enabled: true, treeRev: 0, proposalRev: 0 });
        await settle();
        await render({ enabled: false, treeRev: 0, proposalRev: 0 });
        await settle();

        setVisibility("visible");
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
            await flush();
        });

        expect(callsTo(OPEN_PROPOSALS)).toBe(1);
        expect(callsTo(STALE)).toBe(1);
    });
});

describe("sidebar counts: wiring in the pages that change proposals", () => {
    const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    const sidebar = read("../../web/src/components/Sidebar.tsx");
    const proposalPage = read("../../web/src/pages/ProposalPage.tsx");
    const pagePage = read("../../web/src/pages/PagePage.tsx");

    it("the sidebar uses the hook and does not key the counts on the pathname", () => {
        expect(sidebar).toMatch(/useSidebarCounts\(\{ enabled: showCounts, treeRev, proposalRev \}\)/);
        expect(sidebar).not.toMatch(/\[location\.pathname\]/);
        expect(sidebar).not.toMatch(/api\.countProposals|api\.countStale/);
    });

    it("accept, reject and withdraw all bump the proposal revision", () => {
        const applied = proposalPage.match(/const applyUpdated = \(updated: ProposalDto\) => \{[\s\S]*?\n    \};/)?.[0];
        expect(applied).toBeDefined();
        expect(applied).toMatch(/bumpProposals\(\)/);
        expect(proposalPage).toMatch(/const \{ bumpProposals \} = useSpaceContext\(\);/);
    });

    it("submitting a proposal from a page bumps the proposal revision", () => {
        expect(pagePage).toMatch(/await api\.createProposal\(\{[\s\S]*?\}\);\s*bumpProposals\(\);/);
        expect(pagePage).toMatch(/bumpTree, diagramRev, bumpProposals \} = useSpaceContext\(\);/);
    });
});
