// @vitest-environment jsdom
/**
 * The space edit form: a space whose icon is not in the option list shows that icon in the select, and the cover button
 * is named by its label (aria-labelledby points at the label, and at the button's own text).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SpaceDto } from "../../web/src/api.js";
import { SpaceFormModal } from "../../web/src/components/SpaceFormModal.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }) as MediaQueryList;
}
if (!("ResizeObserver" in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}
// The autosize textarea listens to document.fonts, which jsdom does not have.
if (!("fonts" in document)) {
    Object.defineProperty(document, "fonts", {
        value: { addEventListener: () => {}, removeEventListener: () => {}, ready: Promise.resolve() },
    });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function space(icon: string, cover: string): SpaceDto {
    return { id: "s1", key: "INSTR", name: "Інструкції", description: "", icon, cover, level: "admin", pageCount: 3, owners: [] } as unknown as SpaceDto;
}

async function renderEdit(value: SpaceDto): Promise<void> {
    await act(async () =>
        root.render(
            createElement(
                MantineProvider,
                { env: "test" },
                createElement(SpaceFormModal, { opened: true, onClose: () => {}, space: value, onSaved: () => {} }),
            ),
        ),
    );
}

describe("space edit form", () => {
    it("shows a custom icon in the select instead of an empty field", async () => {
        await renderEdit(space("🔥", ""));
        const shown = [...document.querySelectorAll<HTMLInputElement>("input")].map((input) => input.value);
        expect(shown).toContain("Власна: 🔥");
    });

    it("shows a legacy emoji as the icon it maps to", async () => {
        await renderEdit(space("📘", ""));
        const shown = [...document.querySelectorAll<HTMLInputElement>("input")].map((input) => input.value);
        expect(shown).toContain("Документація");
    });

    it("names the cover button by the cover label and by its own text", async () => {
        await renderEdit(space("book", ""));
        const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("Додати обкладинку"));
        expect(button).toBeDefined();
        const [labelId, textId] = (button!.getAttribute("aria-labelledby") ?? "").split(" ");
        expect(document.getElementById(labelId)?.textContent).toBe("Обкладинка");
        expect(document.getElementById(textId)?.textContent).toBe("Додати обкладинку");
        expect(button!.contains(document.getElementById(textId))).toBe(true);
    });
});
