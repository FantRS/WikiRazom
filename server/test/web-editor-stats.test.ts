/**
 * Editor word counts and the debounce that spaces them out. Both are pure, so they run here; the editor only wires them
 * up (web/src/components/BlockEditor.tsx). A recount must follow typing after a pause, not run on every keystroke.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { debouncedCall } from "../../web/src/editor/debouncedCall.js";
import { documentStats, sameStats } from "../../web/src/editor/textStats.js";

describe("documentStats", () => {
    it("counts the words and characters of nested blocks and of links", () => {
        const stats = documentStats([
            { content: [{ type: "text", text: "Один два", styles: {} }] },
            {
                content: "три",
                children: [{ content: [{ type: "link", content: [{ type: "text", text: "чотири", styles: {} }] }] }],
            },
        ]);

        expect(stats).toEqual({ words: 4, characters: 17, readingMinutes: 1 });
    });

    it("gives a page without text no words and no reading time; blocks without text (a chart, a diagram) add none", () => {
        expect(documentStats([])).toEqual({ words: 0, characters: 0, readingMinutes: 0 });
        // A chart or a diagram has no inline content, so its title and labels are not counted.
        expect(documentStats([{ content: [] }, {}])).toEqual({ words: 0, characters: 0, readingMinutes: 0 });
    });
});

describe("sameStats", () => {
    it("is true only when words, characters and reading time all match", () => {
        const base = { words: 10, characters: 60, readingMinutes: 1 };

        expect(sameStats(base, { ...base })).toBe(true);
        expect(sameStats(base, { ...base, words: 11 })).toBe(false);
        expect(sameStats(base, { ...base, characters: 61 })).toBe(false);
        expect(sameStats(base, { ...base, readingMinutes: 2 })).toBe(false);
    });
});

describe("debouncedCall", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("runs once, after the pause, and a call during the pause moves the run later", () => {
        vi.useFakeTimers();
        const run = vi.fn();
        const recount = debouncedCall(run, 300);

        recount.call();
        vi.advanceTimersByTime(200);
        recount.call();
        vi.advanceTimersByTime(200);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        expect(run).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(5000);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("does not recount per keystroke: a burst of calls gives one run", () => {
        vi.useFakeTimers();
        const run = vi.fn();
        const recount = debouncedCall(run, 300);

        for (let keystroke = 0; keystroke < 1000; keystroke += 1) {
            recount.call();
            vi.advanceTimersByTime(10);
        }
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(300);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("cancel drops a pending run, and a later call still works", () => {
        vi.useFakeTimers();
        const run = vi.fn();
        const recount = debouncedCall(run, 300);

        recount.call();
        recount.cancel();
        vi.advanceTimersByTime(1000);
        expect(run).not.toHaveBeenCalled();

        recount.call();
        vi.advanceTimersByTime(300);
        expect(run).toHaveBeenCalledTimes(1);
    });
});
