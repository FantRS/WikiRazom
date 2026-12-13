/**
 * The merge check of an open edit proposal has three answers: clean, conflict, and unknown (the library gave up, or the
 * base revision is gone). Unknown is not a conflict: the reviewer is told the check did not finish. A deleted target
 * answers 409 with its own code, so the screen can stop offering a forced accept that cannot succeed.
 */
import { structuredPatch } from "diff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "../src/db.js";
import { setTextPool, mergeResultAsync } from "../src/text-ops.js";
import type { TextPool } from "../src/workers/text-pool.js";
import type { Actor } from "../src/types.js";
import { type PayloadFixture, startPayloadFixture } from "./helpers/payload-fixture.js";

vi.mock("diff", async (importOriginal) => {
    const actual = await importOriginal<typeof import("diff")>();
    return { ...actual, structuredPatch: vi.fn(actual.structuredPatch) };
});

let fx: PayloadFixture;

beforeAll(async () => {
    fx = await startPayloadFixture();
}, 60_000);

afterAll(async () => {
    await fx?.close();
});

async function newEditor(name: string): Promise<Actor> {
    const id = newId();
    const email = `${id}@merge-state.test.local`;
    await fx.db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', FALSE)", [id, email, name]);
    await fx.svc.setGrant(fx.admin, { resourceType: "space", resourceId: fx.spaceId, principalType: "user", principalId: id, level: "edit" });
    return { type: "user", id, name, email, isAdmin: false };
}

/** Eight lines; the proposal edits line 2 and the page edits line 7, so the two changes do not touch. */
const BASE = "p1\np2\np3\np4\np5\np6\np7\np8\n";
const PROPOSED = "p1\nP2\np3\np4\np5\np6\np7\np8\n";
const CURRENT_FAR = "p1\np2\np3\np4\np5\np6\nP7\np8\n";
/** The page changed line 2 too: the proposal's edit to the same line cannot be replayed. */
const CURRENT_SAME = "p1\nP2-other\np3\np4\np5\np6\np7\np8\n";

/** A page at version 1 with BASE, and an open edit proposal on it from an editor, plus the page moved to `current`. */
async function outdatedProposal(title: string, current: string, proposed = PROPOSED) {
    const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title, contentMd: BASE });
    const editor = await newEditor(`Автор: ${title}`);
    const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: proposed });
    const moved = await fx.svc.updatePage(fx.admin, page.id, { baseVersion: page.version, contentMd: current });
    return { pageId: page.id, proposalId: dto.id, currentVersion: moved.version };
}

describe("merge state of an open edit proposal", () => {
    it("is clean when the page changed somewhere the proposal does not touch, and the merge is mergeable", async () => {
        const { proposalId } = await outdatedProposal("Стан: чисте злиття", CURRENT_FAR);
        const screen = await fx.svc.getProposal(fx.admin, proposalId);
        expect(screen.mergeState).toBe("clean");
        expect(screen.mergeable).toBe(true);
    });

    it("is conflict when the same line changed on the page, and the old boolean says false", async () => {
        const { proposalId } = await outdatedProposal("Стан: конфлікт", CURRENT_SAME);
        const screen = await fx.svc.getProposal(fx.admin, proposalId);
        expect(screen.mergeState).toBe("conflict");
        expect(screen.mergeable).toBe(false);
    });

    it("is unknown when the library gives up on the merge: no verdict, and the boolean is null", async () => {
        const { proposalId } = await outdatedProposal("Стан: таймаут", CURRENT_FAR);
        vi.mocked(structuredPatch).mockReturnValueOnce(undefined as never);
        const screen = await fx.svc.getProposal(fx.admin, proposalId);
        expect(screen.mergeState).toBe("unknown");
        expect(screen.mergeable).toBeNull();
    });

    it("is unknown when the base revision is gone, because the change cannot be replayed", async () => {
        const { proposalId } = await outdatedProposal("Стан: немає бази", CURRENT_FAR);
        await fx.db.query("UPDATE proposals SET base_version = 999 WHERE id = $1", [proposalId]);
        const screen = await fx.svc.getProposal(fx.admin, proposalId);
        expect(screen.mergeState).toBe("unknown");
        expect(screen.mergeable).toBeNull();
    });

    it("has no merge state for a proposal that is not open", async () => {
        const { proposalId } = await outdatedProposal("Стан: закрита", CURRENT_FAR);
        await fx.svc.rejectProposal(fx.admin, proposalId);
        const screen = await fx.svc.getProposal(fx.admin, proposalId);
        expect(screen.mergeState).toBeNull();
        expect(screen.mergeable).toBeNull();
    });
});

describe("accepting an outdated proposal", () => {
    // The editor stores texts in its own Markdown form (a single line break becomes a hard break), so the stored text is
    // checked by its changed words, not by the whole string.
    it("merges a clean change into the current text: both the proposal's edit and the page's edit survive", async () => {
        const { pageId, proposalId } = await outdatedProposal("Прийняття: чисте", CURRENT_FAR);
        await fx.svc.acceptProposal(fx.admin, proposalId);
        const stored = (await fx.svc.getPage(fx.admin, pageId)).contentMd;
        expect(stored).toContain("P2");
        expect(stored).toContain("P7");
        expect(stored).not.toContain("p2");
    });

    it("refuses a conflict with 409 and the conflict message, unless forced", async () => {
        const { proposalId } = await outdatedProposal("Прийняття: конфлікт", CURRENT_SAME);
        const err = await fx.svc.acceptProposal(fx.admin, proposalId).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 409, code: "conflict" });
        expect((err as Error).message).toContain("зміни перетинаються");
    });

    it("refuses an unknown merge with 409 and the unfinished-check message, which says it did not check", async () => {
        const { pageId, proposalId } = await outdatedProposal("Прийняття: невідомо", CURRENT_FAR);
        const before = (await fx.svc.getPage(fx.admin, pageId)).contentMd;
        vi.mocked(structuredPatch).mockReturnValueOnce(undefined as never);
        const err = await fx.svc.acceptProposal(fx.admin, proposalId).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 409, code: "conflict" });
        expect((err as Error).message).toContain("Не вдалося автоматично перевірити злиття");
        expect((err as Error).message).not.toContain("перетинаються");
        // Nothing was written by the refused accept.
        expect((await fx.svc.getPage(fx.admin, pageId)).contentMd).toBe(before);
    });

    it("a forced accept of an unknown merge replaces the current text with the proposal's text, as the warning says", async () => {
        const { pageId, proposalId } = await outdatedProposal("Прийняття: примусово", CURRENT_FAR);
        vi.mocked(structuredPatch).mockReturnValueOnce(undefined as never);
        await fx.svc.acceptProposal(fx.admin, proposalId, { force: true });
        const stored = (await fx.svc.getPage(fx.admin, pageId)).contentMd;
        // The proposal's own edit is in, and the page's edit to the other line is gone: the whole text was written.
        expect(stored).toContain("P2");
        expect(stored).toContain("p7");
        expect(stored).not.toContain("P7");
    });

    it("answers 409 with the page_gone code when the target was deleted, and rejecting still works", async () => {
        const { pageId, proposalId } = await outdatedProposal("Прийняття: сторінку видалено", CURRENT_FAR);
        await fx.svc.deletePage(fx.admin, pageId);
        const err = await fx.svc.acceptProposal(fx.admin, proposalId, { force: true }).catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 409, code: "page_gone" });
        expect((err as Error).message).toContain("Сторінку видалено");
        const rejected = await fx.svc.rejectProposal(fx.admin, proposalId, { note: "сторінки більше немає" });
        expect(rejected.status).toBe("rejected");
    });
});

describe("worker answers of a merge", () => {
    /** A pool whose next answer is `reply`; only run() is used by text-ops. */
    const poolAnswering = (reply: unknown) => ({ run: async () => reply }) as unknown as TextPool;
    const longText = "x\n".repeat(20_000);

    it("a clean answer carries its text", async () => {
        setTextPool(poolAnswering({ kind: "ok", value: { op: "merge", merged: "злито" } }));
        try {
            expect(await mergeResultAsync(longText, longText + "a", longText + "b")).toEqual({ state: "clean", text: "злито" });
        } finally {
            setTextPool(undefined);
        }
    });

    it("a conflict answer without the unknown flag is a conflict", async () => {
        setTextPool(poolAnswering({ kind: "ok", value: { op: "merge", merged: null } }));
        try {
            expect(await mergeResultAsync(longText, longText + "a", longText + "b")).toEqual({ state: "conflict" });
        } finally {
            setTextPool(undefined);
        }
    });

    it("an answer flagged unknown is unknown", async () => {
        setTextPool(poolAnswering({ kind: "ok", value: { op: "merge", merged: null, unknown: true } }));
        try {
            expect(await mergeResultAsync(longText, longText + "a", longText + "b")).toEqual({ state: "unknown" });
        } finally {
            setTextPool(undefined);
        }
    });

    it("a worker that timed out gives unknown, never a conflict", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        setTextPool(poolAnswering({ kind: "timeout" }));
        try {
            expect(await mergeResultAsync(longText, longText + "a", longText + "b")).toEqual({ state: "unknown" });
        } finally {
            setTextPool(undefined);
            warn.mockRestore();
        }
    });
});
