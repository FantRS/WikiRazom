/**
 * The home page's rules for its personal blocks: when a block is drawn, who may review proposals, and the greeting.
 * Pure functions, so the page itself is not rendered here.
 */
import { describe, expect, it } from "vitest";
import { canReview, canReviewSomewhere, greetingFor, hasRows, showProposalsBlock } from "../../web/src/components/home/homeRules.js";
import type { ProposalSummaryDto } from "../../web/src/api.js";

const at = (hour: number) => new Date(2026, 9, 26, hour, 0, 0);

describe("home greeting", () => {
    it("says the time of day without the viewer's name", () => {
        expect(greetingFor(at(9))).toBe("Доброго ранку");
        expect(greetingFor(at(12))).toBe("Добрий день");
        expect(greetingFor(at(17))).toBe("Добрий день");
        expect(greetingFor(at(18))).toBe("Доброго вечора");
    });
});

describe("personal blocks", () => {
    it("is drawn only when the list has rows", () => {
        expect(hasRows({ data: undefined })).toBe(false);
        expect(hasRows({ data: [] })).toBe(false);
        expect(hasRows({ data: [{ id: 1 }] })).toBe(true);
    });
});

describe("proposals block", () => {
    it("is never drawn for a reader, even while the spaces load or after they load", () => {
        const readerSpaces = [{ level: "read" as const }];
        expect(canReviewSomewhere(false, undefined)).toBe(false);
        expect(canReviewSomewhere(false, readerSpaces)).toBe(false);
        expect(showProposalsBlock(false, true, false)).toBe(false);
        expect(showProposalsBlock(false, false, true)).toBe(false);
    });

    it("is not drawn for a reviewer while its list is still loading", () => {
        expect(showProposalsBlock(true, false, false)).toBe(false);
    });

    it("is drawn for a reviewer once the list loaded, or when it failed", () => {
        expect(showProposalsBlock(true, true, false)).toBe(true);
        expect(showProposalsBlock(true, false, true)).toBe(true);
    });

    it("is reviewable by an admin, or by an edit-level member of some space", () => {
        expect(canReviewSomewhere(true, undefined)).toBe(true);
        expect(canReviewSomewhere(false, [{ level: "propose" }, { level: "edit" }])).toBe(true);
        expect(canReviewSomewhere(false, [{ level: "admin" }])).toBe(true);
        expect(canReviewSomewhere(false, [{ level: "comment" }, { level: "propose" }])).toBe(false);
    });
});

describe("which proposals a viewer may review", () => {
    const proposal = (authorId: string, spaceId: string) =>
        ({ id: `p-${authorId}-${spaceId}`, spaceId, author: { type: "user", id: authorId, name: "Автор" } }) as unknown as ProposalSummaryDto;

    it("never includes the viewer's own proposal, not even for an admin", () => {
        const levels = new Map([["s1", "admin" as const]]);
        expect(canReview(proposal("me", "s1"), { id: "me", isAdmin: true }, levels)).toBe(false);
        expect(canReview(proposal("me", "s1"), { id: "me", isAdmin: false }, levels)).toBe(false);
    });

    it("includes a proposal in a space where the viewer edits, and skips the spaces where they only read", () => {
        const levels = new Map([
            ["edit-space", "edit" as const],
            ["read-space", "read" as const],
        ]);
        const me = { id: "me", isAdmin: false };
        expect(canReview(proposal("someone", "edit-space"), me, levels)).toBe(true);
        expect(canReview(proposal("someone", "read-space"), me, levels)).toBe(false);
    });

    it("includes every proposal for an admin", () => {
        expect(canReview(proposal("someone", "read-space"), { id: "me", isAdmin: true }, new Map())).toBe(true);
    });
});
