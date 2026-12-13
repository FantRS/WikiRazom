// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useFocusMode } from "../../web/src/hooks/useFocusMode.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The jsdom of this test run has no working localStorage, so the reader's saved choice lives in a plain map.
function memoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key: string) => data.get(key) ?? null,
        key: (index: number) => Array.from(data.keys())[index] ?? null,
        removeItem: (key: string) => {
            data.delete(key);
        },
        setItem: (key: string, value: string) => {
            data.set(key, String(value));
        },
    };
}
Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });

// The page in view mode with focus mode on: the hook is the only thing mounted.
function Page() {
    useFocusMode(true);
    return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const focusOn = () => document.documentElement.dataset.focusMode === "on";

function press(target: EventTarget) {
    act(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
}

beforeEach(() => {
    window.localStorage.setItem("wrz:focus-mode", "on");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(createElement(Page)));
});

afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    document.body.innerHTML = "";
    window.localStorage.clear();
    delete document.documentElement.dataset.focusMode;
});

describe("Esc leaves focus mode", () => {
    it("on the page, with nothing open", () => {
        expect(focusOn()).toBe(true);
        press(document.body);
        expect(focusOn()).toBe(false);
        expect(window.localStorage.getItem("wrz:focus-mode")).toBeNull();
    });

    it("when another listener stops the key on the document, as the editor's floating layers do", () => {
        const stop = (event: Event) => event.stopPropagation();
        document.addEventListener("keydown", stop);
        try {
            press(document.body);
        } finally {
            document.removeEventListener("keydown", stop);
        }
        expect(focusOn()).toBe(false);
    });

    it("does not leave while a dialog is open: the dialog takes the key", () => {
        const dialog = document.createElement("div");
        dialog.className = "mantine-Modal-content";
        document.body.appendChild(dialog);
        press(dialog);
        expect(focusOn()).toBe(true);
    });
});
