import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENTER_OFFSET, ITEM_OFFSET, MOTION } from "../../web/src/motion/tokens.js";

// Motion tokens and the rules that the motion components follow. Durations and distances are checked against the
// token file; the behaviour of the components is checked against their sources, since no browser runs in these tests.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("motion tokens: short and calm", () => {
    it("keeps every duration in the 120-200 ms band, except the star pop the brief fixes at 220 ms", () => {
        for (const key of ["exit", "enter", "saved", "count"] as const) {
            expect(MOTION[key]).toBeGreaterThanOrEqual(0.12);
            expect(MOTION[key]).toBeLessThanOrEqual(0.2);
        }
        expect(MOTION.pop).toBe(0.22);
    });

    it("moves a page 8 px and a list item 6 px", () => {
        expect(ENTER_OFFSET).toBe(8);
        expect(ITEM_OFFSET).toBe(6);
    });
});

describe("route transition: the new page never waits for the old one to leave", () => {
    const source = read("../../web/src/motion/PageTransition.tsx");

    it("uses popLayout, so the entering page mounts at once", () => {
        expect(source).toContain('mode="popLayout"');
        expect(source).not.toContain('mode="wait"');
    });
});

describe("favourite star: pops when a page is added, stays still when removed", () => {
    const source = read("../../web/src/components/FavoriteButton.tsx");

    it("returns early for a removal or under reduced motion", () => {
        expect(source).toContain("if (!starred || reduce) return;");
    });
});

describe("lists: rows animate on the first load only", () => {
    const source = read("../../web/src/motion/useListMotion.ts");

    it("switches animation off for good once the list holds rows", () => {
        expect(source).toContain("settled.current = true");
        expect(source).toContain("setEnabled(!reduce && !settled.current)");
    });
});

describe("saved state: a success toast shows its check with the shared motion", () => {
    it("builds the success icon from SavedCheck", () => {
        const source = read("../../web/src/notify.tsx");
        expect(source).toContain('import { SavedCheck } from "./motion/SavedCheck";');
        expect(source).toContain("icon: <SavedCheck />");
    });
});
