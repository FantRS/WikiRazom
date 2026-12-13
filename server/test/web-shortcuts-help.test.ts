/**
 * The keyboard help overlay (web/src/components/ShortcutsModal.tsx) must describe what the command palette does. The palette
 * takes Tab for WikiRazom AI only when AI is on and the palette feature is on (SearchModal: aiEnabled). The rows come from
 * shortcutsHelp.ts, which is tested here; the modal's gate is checked against its source, since no browser runs in these tests.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LEFT_COLUMN, rightColumn, type ShortcutGroup } from "../../web/src/components/shortcutsHelp.js";

const allItems = (groups: ShortcutGroup[]) => groups.flatMap((group) => group.items);

/** The "У пошуку" group, the one that lists the palette's keys. */
const searchItems = (aiEnabled: boolean) => rightColumn(aiEnabled).find((group) => group.title === "У пошуку")?.items ?? [];

/** Every help row that names the Tab key, in either combination. */
const tabRows = (groups: ShortcutGroup[]) =>
    allItems(groups).filter((item) => item.keys.includes("Tab") || item.alt?.includes("Tab"));

describe("the AI row of the help matches what Tab does in the palette", () => {
    it("lists the AI row for Tab when AI and the palette feature are on", () => {
        const rows = tabRows(rightColumn(true));
        expect(rows).toHaveLength(1);
        expect(rows[0]?.label).toContain("AI");
        expect(rows[0]?.keys).toEqual(["Tab"]);
    });

    it("hides the AI row and every Tab promise when AI is off, so Tab is not described as asking the AI", () => {
        expect(tabRows(rightColumn(false))).toEqual([]);
        expect(allItems(rightColumn(false)).some((item) => item.label.includes("AI"))).toBe(false);
    });

    it("keeps the other palette rows, in the same order, when AI is off", () => {
        expect(searchItems(false).map((item) => item.label)).toEqual(["Вибір результату", "Відкрити", "Закрити"]);
    });

    it("places the AI row between Відкрити and Закрити when AI is on", () => {
        const labels = searchItems(true).map((item) => item.label);
        expect(labels).toHaveLength(4);
        expect(labels[0]).toBe("Вибір результату");
        expect(labels[1]).toBe("Відкрити");
        expect(labels[2]).toContain("AI");
        expect(labels[3]).toBe("Закрити");
    });

    it("keeps the help group and the page groups in both states", () => {
        for (const aiEnabled of [true, false]) {
            expect(rightColumn(aiEnabled).map((group) => group.title)).toEqual(["У пошуку", "Довідка"]);
        }
        expect(LEFT_COLUMN.map((group) => group.title)).toEqual(["Навігація", "Сторінка"]);
    });

    it("never mentions AI or Tab in the left column", () => {
        expect(tabRows(LEFT_COLUMN)).toEqual([]);
        expect(allItems(LEFT_COLUMN).some((item) => item.label.includes("AI"))).toBe(false);
    });
});

describe("ShortcutsModal wiring: the help uses the palette's gate", () => {
    const modal = readFileSync(fileURLToPath(new URL("../../web/src/components/ShortcutsModal.tsx", import.meta.url)), "utf8");
    const palette = readFileSync(fileURLToPath(new URL("../../web/src/components/SearchModal.tsx", import.meta.url)), "utf8");

    it("reads the AI status and the palette feature, as the palette does", () => {
        expect(palette).toContain('useAiFeature("featurePalette")');
        expect(modal).toContain('useAiFeature("featurePalette")');
        expect(modal).toMatch(/useAiStatus\(\)\.enabled/);
        expect(modal).toContain("const aiEnabled = aiStatusOn && aiPalette;");
    });

    it("builds the right column from that gate instead of a fixed list", () => {
        expect(modal).toContain("rightColumn(aiEnabled)");
        expect(modal).not.toContain('keys: ["Tab"]');
    });
});
