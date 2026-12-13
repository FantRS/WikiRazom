/**
 * The space icon select: a stored value (a key, a legacy emoji or a custom text) must always be a shown option, so the
 * select never looks empty.
 */
import { describe, expect, it } from "vitest";
import { SPACE_ICON_OPTIONS, spaceIconSelectData, spaceIconSelectValue } from "../../web/src/components/SpaceIcon.js";

const values = (data: { value: string }[]) => data.map((option) => option.value);

describe("space icon select value", () => {
    it("shows a known key as it is", () => {
        expect(spaceIconSelectValue("robot")).toBe("robot");
    });

    it("shows a legacy emoji as the key it maps to", () => {
        expect(spaceIconSelectValue("📘")).toBe("book");
        expect(spaceIconSelectValue("🛡️")).toBe("shield");
    });

    it("keeps an unknown value, so the select can show it", () => {
        expect(spaceIconSelectValue("🔥")).toBe("🔥");
    });

    it("falls back to the default icon for an empty value", () => {
        expect(spaceIconSelectValue("")).toBe("book");
    });
});

describe("space icon select options", () => {
    it("lists only the known icons when the value matches one", () => {
        expect(spaceIconSelectData("robot")).toHaveLength(SPACE_ICON_OPTIONS.length);
        expect(spaceIconSelectData("📘")).toHaveLength(SPACE_ICON_OPTIONS.length);
    });

    it("adds a custom value as a selected option, labelled as custom", () => {
        const data = spaceIconSelectData("🔥");
        expect(data).toHaveLength(SPACE_ICON_OPTIONS.length + 1);
        expect(data[data.length - 1]).toEqual({ value: "🔥", label: "Власна: 🔥" });
    });

    it("always contains the value the select shows", () => {
        for (const stored of ["robot", "📘", "🛡️", "🔥", "", "unknown-key"]) {
            expect(values(spaceIconSelectData(stored))).toContain(spaceIconSelectValue(stored));
        }
    });
});
