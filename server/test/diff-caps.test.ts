/**
 * The line-diff library runs uncapped only if production forgets the `timeout` option. These tests check that every
 * production call into the library passes a finite cap, and that a diff the library gives up on is refused with 422.
 * No timing is asserted here: the budgets are in test/perf-payloads.test.ts.
 */
import { diffLines, structuredPatch } from "diff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mergeProposal } from "../src/services.js";
import { type PayloadFixture, seedRevisionedPage, startPayloadFixture } from "./helpers/payload-fixture.js";

vi.mock("diff", async (importOriginal) => {
    const actual = await importOriginal<typeof import("diff")>();
    return { ...actual, diffLines: vi.fn(actual.diffLines), structuredPatch: vi.fn(actual.structuredPatch) };
});

/** A cap is any finite positive limit at or below this; the production value is 2 s. */
const MAX_CAP_MS = 10_000;

describe("diff caps", () => {
    let fx: PayloadFixture;

    beforeAll(async () => {
        fx = await startPayloadFixture();
    }, 60_000);

    afterAll(async () => {
        await fx?.close();
    });

    it("the line diff of a page's revisions is called with a finite timeout", async () => {
        const page = await seedRevisionedPage(fx, "один\nдва\n", "один\nтри\n");
        vi.mocked(diffLines).mockClear();
        await fx.svc.diff(fx.admin, page, 1, 2);
        const options = vi.mocked(diffLines).mock.calls.at(-1)?.[2] as { timeout?: number } | undefined;
        expect(options?.timeout, "diffLines must be called with a timeout").toBeGreaterThan(0);
        expect(options?.timeout).toBeLessThanOrEqual(MAX_CAP_MS);
    });

    it("the three-way merge passes the same kind of cap to structuredPatch", () => {
        vi.mocked(structuredPatch).mockClear();
        expect(mergeProposal("a\nb", "a\nc", "a\nb\nd")).not.toBeNull();
        const options = vi.mocked(structuredPatch).mock.calls.at(-1)?.[6] as { timeout?: number } | undefined;
        expect(options?.timeout, "structuredPatch must be called with a timeout").toBeGreaterThan(0);
        expect(options?.timeout).toBeLessThanOrEqual(MAX_CAP_MS);
    });

    it("a diff the library gives up on (undefined) is refused with 422 diff_too_large", async () => {
        const page = await seedRevisionedPage(fx, "старий\n", "новий\n");
        vi.mocked(diffLines).mockReturnValueOnce(undefined as never);
        await expect(fx.svc.diff(fx.admin, page, 1, 2)).rejects.toMatchObject({ status: 422, code: "diff_too_large" });
    });

    it("a merge the library gives up on is a conflict, not an accepted write", () => {
        vi.mocked(structuredPatch).mockReturnValueOnce(undefined as never);
        expect(mergeProposal("база", "пропозиція", "поточна")).toBeNull();
    });
});
