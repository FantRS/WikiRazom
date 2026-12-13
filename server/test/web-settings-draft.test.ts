import { describe, expect, it } from "vitest";
import { settleDraft } from "../../web/src/components/admin/settings/fieldUtils.js";

// Saving settings settles only the values the request carried. An edit made while the PATCH is in flight must stay
// pending after the response, including a revert back to the value the server held before the save.

const savedAs = (values: Record<string, unknown>) => (key: string) => values[key];

describe("settleDraft: a save settles only what it sent", () => {
    it("drops the sent entry the server now holds and keeps an unrelated edit made in flight", () => {
        const draft = { "ai.model": "m2", "general.workspaceName": "Нова назва" };

        const next = settleDraft(draft, { "ai.model": "m2" }, new Set(), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({ "general.workspaceName": "Нова назва" });
    });

    it("keeps a sent field edited again in flight, with the newer value", () => {
        const draft = { "ai.model": "m3" };

        const next = settleDraft(draft, { "ai.model": "m2" }, new Set(["ai.model"]), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({ "ai.model": "m3" });
    });

    it("drops a sent entry that was edited in flight back to the sent value", () => {
        const next = settleDraft({ "ai.model": "m2" }, { "ai.model": "m2" }, new Set(["ai.model"]), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({});
    });

    it("restores the saved value of a sent field reverted in flight, so the revert stays pending", () => {
        // Saved m1, the admin picked m2 and saved, then went back to m1 while the request was still running.
        const next = settleDraft({}, { "ai.model": "m2" }, new Set(["ai.model"]), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({ "ai.model": "m1" });
    });

    it("restores a saved boolean false, which is a value and not a missing one", () => {
        const next = settleDraft({}, { "security.agentsEnabled": true }, new Set(["security.agentsEnabled"]), savedAs({ "security.agentsEnabled": false }));

        expect(next).toEqual({ "security.agentsEnabled": false });
    });

    it("leaves a sent entry out when it was not touched and is simply absent", () => {
        // A discard during the request empties the draft without an edit to that key: nothing comes back.
        const next = settleDraft({}, { "ai.model": "m2" }, new Set(), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({});
    });

    it("does not restore a write-only secret that has no readable saved value", () => {
        const next = settleDraft({}, { "security.key": "abc" }, new Set(["security.key"]), savedAs({}));

        expect(next).toEqual({});
    });

    it("does not restore a null saved value, because null is the reset marker in the draft", () => {
        const next = settleDraft({}, { "general.note": "x" }, new Set(["general.note"]), savedAs({ "general.note": null }));

        expect(next).toEqual({});
    });

    it("keeps a reset made in flight on a field whose sent value was a real value", () => {
        const next = settleDraft({ "ai.model": null }, { "ai.model": "m2" }, new Set(["ai.model"]), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({ "ai.model": null });
    });

    it("clears a sent reset once the server stored it", () => {
        const next = settleDraft({ "ai.model": null }, { "ai.model": null }, new Set(), savedAs({ "ai.model": "m1" }));

        expect(next).toEqual({});
    });

    it("does not change the draft it was given", () => {
        const draft = { "ai.model": "m2", "general.workspaceName": "Нова назва" };
        const snapshot = { ...draft };

        settleDraft(draft, { "ai.model": "m2" }, new Set(["ai.model"]), savedAs({ "ai.model": "m1" }));

        expect(draft).toEqual(snapshot);
    });
});
