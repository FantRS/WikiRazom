import { describe, expect, it, vi } from "vitest";
import { resolveDataUpdate } from "../../web/src/asyncData.js";

interface Comment {
    id: string;
    resolved: boolean;
}

const open = (id: string): Comment => ({ id, resolved: false });
const resolved = (id: string): Comment => ({ id, resolved: true });

/** What CommentsPanel does when a resolve response arrives: patch that one comment in the latest list. */
const applyToggleResponse = (current: Comment[] | undefined, updated: Comment) =>
    resolveDataUpdate(current, (latest: Comment[]) => latest.map((item) => (item.id === updated.id ? updated : item)));

describe("resolveDataUpdate: value form", () => {
    it("replaces the loaded value", () => {
        expect(resolveDataUpdate([open("a")], [open("b")])).toEqual([open("b")]);
    });

    it("sets the value before the first load", () => {
        expect(resolveDataUpdate<Comment[]>(undefined, [open("a")])).toEqual([open("a")]);
    });
});

describe("resolveDataUpdate: updater form", () => {
    it("passes the latest loaded value to the updater", () => {
        expect(resolveDataUpdate([open("a")], (latest: Comment[]) => [...latest, open("b")])).toEqual([open("a"), open("b")]);
    });

    it("leaves the state unloaded and does not call the updater before the first load", () => {
        const updater = vi.fn((latest: Comment[]) => [...latest, open("a")]);
        expect(resolveDataUpdate<Comment[]>(undefined, updater)).toBeUndefined();
        expect(updater).not.toHaveBeenCalled();
    });
});

describe("two quick resolves on the same list", () => {
    const start = () => [open("a"), open("b")];

    it("keeps both changes when the responses arrive in click order", () => {
        let state = start();
        state = applyToggleResponse(state, resolved("a")) ?? [];
        state = applyToggleResponse(state, resolved("b")) ?? [];
        expect(state).toEqual([resolved("a"), resolved("b")]);
    });

    it("keeps both changes when the second response arrives first", () => {
        let state = start();
        state = applyToggleResponse(state, resolved("b")) ?? [];
        state = applyToggleResponse(state, resolved("a")) ?? [];
        expect(state).toEqual([resolved("a"), resolved("b")]);
    });

    it("keeps a comment added by a reload that landed while a resolve was in flight", () => {
        let state = start();
        // The reload fetched the list with a new comment "c" before the resolve response for "a" came back.
        state = resolveDataUpdate(state, [open("a"), open("b"), open("c")]) ?? [];
        state = applyToggleResponse(state, resolved("a")) ?? [];
        expect(state).toEqual([resolved("a"), open("b"), open("c")]);
    });
});
