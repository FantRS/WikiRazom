import { describe, expect, it } from "vitest";
import type { Level } from "../../server/src/types.js";
import { ApiError } from "../../web/src/api.js";
import {
    acceptOffer,
    isNoAccessError,
    isOutdated,
    isTargetGone,
    mergeVerdict,
    reviewLevel,
    type LevelSource,
    type ReviewTarget,
} from "../../web/src/proposalReview.js";

const editOfPage: ReviewTarget = { kind: "edit", pageId: "page-1", parentId: null, spaceId: "space-1" };
const newUnderParent: ReviewTarget = { kind: "create", pageId: null, parentId: "parent-1", spaceId: "space-1" };
const newAtSpaceRoot: ReviewTarget = { kind: "create", pageId: null, parentId: null, spaceId: "space-1" };

/** A source whose every lookup runs `answer`, and which records the page or space each lookup asked for. */
function sourceWith(answer: () => Promise<{ level: Level }>) {
    const asked: string[] = [];
    const source: LevelSource = {
        getPage: async (id) => {
            asked.push(`page:${id}`);
            return answer();
        },
        getSpace: async (id) => {
            asked.push(`space:${id}`);
            return answer();
        },
    };
    return { source, asked };
}

const granted = (level: Level) => async () => ({ level });
const failingWith = (error: unknown) => async (): Promise<{ level: Level }> => {
    throw error;
};

describe("reviewLevel: which target the level is read from", () => {
    it("reads an edit proposal's level from its page", async () => {
        const { source, asked } = sourceWith(granted("edit"));
        expect(await reviewLevel(editOfPage, source)).toBe("edit");
        expect(asked).toEqual(["page:page-1"]);
    });

    it("reads a new page's level from the parent page it is created under", async () => {
        const { source, asked } = sourceWith(granted("propose"));
        expect(await reviewLevel(newUnderParent, source)).toBe("propose");
        expect(asked).toEqual(["page:parent-1"]);
    });

    it("reads a new page's level from the space when it has no parent", async () => {
        const { source, asked } = sourceWith(granted("admin"));
        expect(await reviewLevel(newAtSpaceRoot, source)).toBe("admin");
        expect(asked).toEqual(["space:space-1"]);
    });

    it("returns a granted none as none, without treating it as an error", async () => {
        const { source } = sourceWith(granted("none"));
        expect(await reviewLevel(editOfPage, source)).toBe("none");
    });
});

describe("reviewLevel: no-access answers mean none", () => {
    // The server answers 404 for a target the user cannot read, and 403 when the level is too low.
    it("maps 404 on a page to none", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Сторінку не знайдено")));
        expect(await reviewLevel(editOfPage, source)).toBe("none");
    });

    it("maps 404 on a space to none", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Простір не знайдено")));
        expect(await reviewLevel(newAtSpaceRoot, source)).toBe("none");
    });

    it("maps 403 to none", async () => {
        const { source } = sourceWith(failingWith(new ApiError(403, "forbidden", "Недостатньо прав")));
        expect(await reviewLevel(newUnderParent, source)).toBe("none");
    });
});

describe("reviewLevel: failures are not evidence of a missing right", () => {
    it("rejects on a server error so the page can show it and offer a retry", async () => {
        const error = new ApiError(500, "error", "Помилка сервера (500)");
        const { source } = sourceWith(failingWith(error));
        await expect(reviewLevel(editOfPage, source)).rejects.toBe(error);
    });

    it("rejects on a network failure", async () => {
        const error = new ApiError(0, "network", "Немає з'єднання з сервером");
        const { source } = sourceWith(failingWith(error));
        await expect(reviewLevel(newAtSpaceRoot, source)).rejects.toBe(error);
    });

    it("rejects on a timeout or any other non-API error", async () => {
        const error = new TypeError("Failed to fetch");
        const { source } = sourceWith(failingWith(error));
        await expect(reviewLevel(newUnderParent, source)).rejects.toBe(error);
    });
});

describe("isNoAccessError", () => {
    it("is true only for 403 and 404 API errors", () => {
        expect(isNoAccessError(new ApiError(403, "forbidden", "x"))).toBe(true);
        expect(isNoAccessError(new ApiError(404, "not_found", "x"))).toBe(true);
        expect(isNoAccessError(new ApiError(500, "error", "x"))).toBe(false);
        expect(isNoAccessError(new ApiError(401, "unauthorized", "x"))).toBe(false);
        expect(isNoAccessError(new ApiError(0, "network", "x"))).toBe(false);
    });

    it("is false for anything that is not an API error", () => {
        expect(isNoAccessError(new Error("404"))).toBe(false);
        expect(isNoAccessError(undefined)).toBe(false);
    });
});

describe("reviewLevel: a workspace admin and a deleted target", () => {
    // The server keeps a proposal whose target is gone for workspace admins only (levelOfProposal), so their 404 is not a
    // missing right. For everyone else it stays "none".
    it("maps 404 on a page to admin for an admin", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Сторінку не знайдено")));
        expect(await reviewLevel(editOfPage, source, true)).toBe("admin");
    });

    it("maps 404 on a parent page to admin for an admin", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Сторінку не знайдено")));
        expect(await reviewLevel(newUnderParent, source, true)).toBe("admin");
    });

    it("maps 404 on a space to admin for an admin", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Простір не знайдено")));
        expect(await reviewLevel(newAtSpaceRoot, source, true)).toBe("admin");
    });

    it("keeps 404 as none for someone who is not an admin", async () => {
        const { source } = sourceWith(failingWith(new ApiError(404, "not_found", "Сторінку не знайдено")));
        expect(await reviewLevel(editOfPage, source, false)).toBe("none");
    });

    it("keeps 403 as none for an admin: only the missing target is the admin case", async () => {
        const { source } = sourceWith(failingWith(new ApiError(403, "forbidden", "Недостатньо прав")));
        expect(await reviewLevel(editOfPage, source, true)).toBe("none");
    });

    it("still rejects a server error for an admin", async () => {
        const error = new ApiError(500, "error", "Помилка сервера (500)");
        const { source } = sourceWith(failingWith(error));
        await expect(reviewLevel(editOfPage, source, true)).rejects.toBe(error);
    });
});

describe("isTargetGone: the page was deleted after the proposal", () => {
    it("is true only for 409 with the page_gone code", () => {
        expect(isTargetGone(new ApiError(409, "page_gone", "Сторінку видалено"))).toBe(true);
        expect(isTargetGone(new ApiError(409, "conflict", "Сторінку змінили"))).toBe(false);
        expect(isTargetGone(new ApiError(404, "page_gone", "x"))).toBe(false);
        expect(isTargetGone(new Error("page_gone"))).toBe(false);
    });
});

describe("mergeVerdict and acceptOffer: which state the reviewer sees", () => {
    it("uses the server's mergeState when it is sent", () => {
        expect(mergeVerdict({ mergeState: "unknown", mergeable: null })).toBe("unknown");
        expect(mergeVerdict({ mergeState: "conflict", mergeable: false })).toBe("conflict");
        expect(mergeVerdict({ mergeState: "clean", mergeable: true })).toBe("clean");
    });

    it("falls back to the older boolean for a server that sends no mergeState", () => {
        expect(mergeVerdict({ mergeable: true })).toBe("clean");
        expect(mergeVerdict({ mergeable: false })).toBe("conflict");
    });

    it("has no verdict when neither field says anything", () => {
        expect(mergeVerdict({ mergeState: null, mergeable: null })).toBeNull();
        expect(mergeVerdict({})).toBeNull();
    });

    it("offers a plain accept with no verdict or a clean one", () => {
        expect(acceptOffer(null)).toBe("plain");
        expect(acceptOffer("clean")).toBe("plain");
    });

    it("offers a forced accept after a conflict", () => {
        expect(acceptOffer("conflict")).toBe("forceConflict");
    });

    it("asks for an explicit confirmation after an unfinished check, and never a plain accept", () => {
        expect(acceptOffer("unknown")).toBe("confirmUnknown");
    });
});

describe("isOutdated: only an open edit proposal whose page moved on", () => {
    const moved = { kind: "edit" as const, status: "open" as const, baseVersion: 3, currentVersion: 5 };

    it("is true for an open edit proposal whose page moved on", () => {
        expect(isOutdated(moved)).toBe(true);
    });

    it("is false once the proposal is accepted, rejected or withdrawn", () => {
        for (const status of ["accepted", "rejected", "withdrawn"] as const) {
            expect(isOutdated({ ...moved, status })).toBe(false);
        }
    });

    it("is false while the page is still at the base version", () => {
        expect(isOutdated({ ...moved, currentVersion: 3 })).toBe(false);
    });

    it("is false for a new page, and when the current version is unknown", () => {
        expect(isOutdated({ ...moved, kind: "create" })).toBe(false);
        expect(isOutdated({ ...moved, currentVersion: null })).toBe(false);
    });
});
