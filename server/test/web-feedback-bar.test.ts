// @vitest-environment jsdom
/**
 * "Чи була сторінка корисною?" under an article. The answer buttons are replaced by the thanks and "Змінити відповідь" as
 * soon as a person answers; the button that had the keyboard focus goes with them, and the focus used to fall to the page,
 * so the next Tab started at the top. The focus now moves to the control that takes the place of the one pressed.
 */
import { MantineProvider } from "@mantine/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FeedbackBar } from "../../web/src/components/page/FeedbackBar.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGIN = "https://wiki.example";
const PAGE = "page-1";
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let answered: { helpful: boolean; comment: string } | null;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

// jsdom has no matchMedia or ResizeObserver; Mantine looks for them when it mounts (the Textarea autosizes).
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

// The autosizing Textarea of Mantine listens to font loading, which jsdom does not model.
if (!("fonts" in document)) {
    Object.defineProperty(document, "fonts", { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
}

beforeEach(async () => {
    answered = null;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        if (path !== `/api/pages/${PAGE}/feedback`) return json(404, { error: { code: "not_found", message: "Немає" } });
        if (method === "PUT") answered = JSON.parse(String(init?.body)) as { helpful: boolean; comment: string };
        return json(200, { mine: answered, summary: null });
    }) as unknown as typeof fetch;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(createElement(MantineProvider, null, createElement(FeedbackBar, { pageId: PAGE })));
        await settle();
    });
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    globalThis.fetch = originalFetch;
});

/** The button with this text. */
function button(text: string): HTMLButtonElement {
    const found = [...container!.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);
    if (!found) throw new Error(`немає кнопки «${text}»`);
    return found;
}

async function press(text: string) {
    await act(async () => {
        // The focus is where the person's keyboard was: on the button they press.
        button(text).focus();
        button(text).click();
        await settle();
    });
}

const focusedText = () => document.activeElement?.textContent?.trim();

describe("FeedbackBar keeps the keyboard focus on a control", () => {
    it("moves it to «Змінити відповідь» after «Так», and back to «Так» after «Змінити відповідь»", async () => {
        await press("Так");
        expect(answered).toEqual({ helpful: true, comment: "" });
        expect(focusedText()).toBe("Змінити відповідь");

        await press("Змінити відповідь");
        expect(focusedText()).toBe("Так");
    });

    it("moves it to «Змінити відповідь» after «Пропустити» on the note of a «Ні»", async () => {
        await press("Ні");
        expect(container!.querySelector("textarea")).not.toBeNull();
        await press("Пропустити");
        expect(container!.querySelector("textarea")).toBeNull();
        expect(focusedText()).toBe("Змінити відповідь");
    });

    it("moves it to «Змінити відповідь» after «Надіслати»", async () => {
        await press("Ні");
        await press("Надіслати");
        expect(answered).toEqual({ helpful: false, comment: "" });
        expect(focusedText()).toBe("Змінити відповідь");
    });

    it("does not take the focus when the page opens with an answer already given", async () => {
        await press("Так");
        (document.activeElement as HTMLElement | null)?.blur();
        await act(async () => {
            root!.render(createElement(MantineProvider, null, createElement(FeedbackBar, { pageId: PAGE })));
            await settle();
        });
        expect(document.activeElement).toBe(document.body);
    });
});
