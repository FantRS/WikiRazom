// @vitest-environment jsdom
/**
 * The loading hook of the web client (web/src/hooks.ts). A change made through setData is newer than a response that is
 * still on its way, so that response must not overwrite it; and an updater has nothing to change before the first load,
 * so the load in flight stays and fills the list.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAsync, type AsyncState } from "../../web/src/hooks.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row {
    id: string;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let latest: AsyncState<Row[]> | null = null;
let answers: Array<{ resolve: (rows: Row[]) => void }> = [];

/** A loader call whose answer the test gives later, when it chooses. */
function pendingLoad(): Promise<Row[]> {
    return new Promise<Row[]>((resolve) => answers.push({ resolve }));
}

function Probe({ load }: { load: () => Promise<Row[]> }) {
    latest = useAsync(load, []);
    return null;
}

async function mount(load: () => Promise<Row[]>) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(Probe, { load })));
}

/** Gives the answer of the oldest pending load, and lets the hook take it. */
async function answer(rows: Row[]) {
    const next = answers.shift();
    if (!next) throw new Error("no load in flight");
    await act(async () => {
        next.resolve(rows);
        await new Promise<void>((done) => setTimeout(done, 0));
    });
}

const ids = () => latest?.data?.map((row) => row.id);

beforeEach(() => {
    answers = [];
    latest = null;
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
});

describe("useAsync.setData", () => {
    it("keeps a local change when a response that was already on its way arrives later", async () => {
        await mount(pendingLoad);
        await answer([{ id: "a" }]);
        expect(ids()).toEqual(["a"]);

        // A reload goes out, and the reader adds a row before its answer comes back.
        await act(async () => latest!.reload());
        await act(async () => latest!.setData((list) => [...list, { id: "c" }]));
        expect(ids()).toEqual(["a", "c"]);
        expect(latest!.loading).toBe(false);

        // The reload's answer is older than the change: it is dropped, not applied over it.
        await answer([{ id: "a" }, { id: "b" }]);
        expect(ids()).toEqual(["a", "c"]);
    });

    it("ends the loading state, so the list does not wait for a response that is now ignored", async () => {
        await mount(pendingLoad);
        await answer([{ id: "a" }]);
        await act(async () => latest!.reload());
        expect(latest!.loading).toBe(true);

        await act(async () => latest!.setData((list) => list.filter((row) => row.id !== "a")));
        expect(latest!.loading).toBe(false);
        expect(ids()).toEqual([]);
    });

    it("applies updaters in the order they are given, each to the latest value", async () => {
        await mount(pendingLoad);
        await answer([{ id: "a" }]);
        await act(async () => {
            latest!.setData((list) => [...list, { id: "b" }]);
            latest!.setData((list) => [...list, { id: "c" }]);
        });
        expect(ids()).toEqual(["a", "b", "c"]);
    });

    it("does nothing with an updater before the first load, and the load in flight still fills the list", async () => {
        await mount(pendingLoad);
        expect(latest!.loading).toBe(true);

        await act(async () => latest!.setData((list) => [...list, { id: "x" }]));
        expect(latest!.data).toBeUndefined();
        expect(latest!.loading).toBe(true);

        await answer([{ id: "a" }]);
        expect(ids()).toEqual(["a"]);
    });

    it("takes a whole value before the first load, and the load that was in flight does not replace it", async () => {
        await mount(pendingLoad);
        await act(async () => latest!.setData([{ id: "x" }]));
        expect(ids()).toEqual(["x"]);
        expect(latest!.loading).toBe(false);

        await answer([{ id: "a" }]);
        expect(ids()).toEqual(["x"]);
    });
});
