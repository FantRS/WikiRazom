// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { act, createElement, useEffect, useImperativeHandle, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PageDto } from "../../web/src/api.js";
import type { BlockEditorProps } from "../../web/src/components/BlockEditor.js";
import { PageEditForm } from "../../web/src/components/PageEditForm.js";
import { clearDraft, draftCopies, writeDraft } from "../../web/src/editor/drafts.js";

vi.mock("../../web/src/components/AuthContext", () => ({ useMe: () => ({ id: "u" }) }));
vi.mock("../../web/src/settings/SettingsProvider", () => ({ useText: () => (text: string) => text }));
vi.mock("../../web/src/components/RichEditor", () => ({
    RichEditor({ ref, locked, onReady }: BlockEditorProps) {
        useImperativeHandle(ref, () => ({ getMarkdown: () => "Зміни" }));
        useEffect(() => { onReady?.(); }, [onReady]);
        return createElement("div", { "data-locked": String(locked) });
    },
}));

it("блокує редагування під час запиту, зберігає чернетку після збою, очищує після успіху", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        get length() { return items.size; },
        key: (index: number) => Array.from(items.keys())[index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => { items.set(key, value); },
        removeItem: (key: string) => { items.delete(key); },
        clear: () => items.clear(),
    });
    Object.defineProperty(document, "fonts", { configurable: true, value: new EventTarget() });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let finish!: (saved: boolean) => void;
    function Form() {
        const [busy, setBusy] = useState(false);
        return createElement(PageEditForm, {
            page: { id: "p", version: 1, title: "Тест", contentMd: "", spaceId: "s", updatedAt: "2020-01-01T00:00:00Z" } as PageDto,
            mode: "edit", busy, onCancel() {},
            onSubmit: () => {
                setBusy(true);
                return new Promise<boolean>(resolve => { finish = resolve; }).finally(() => setBusy(false));
            },
        });
    }
    try {
        writeDraft("u", "p", { title: "Тест", markdown: "Інша вкладка", savedAt: new Date().toISOString(), baseVersion: 1 }, "other");
        await act(async () => { root.render(createElement(MantineProvider, null, createElement(Form))); });
        const independent = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("зберігши інші чернетки"));
        await act(async () => { independent!.click(); });
        for (const success of [false, true]) {
            await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
            expect(host.querySelector("textarea")!.readOnly).toBe(true);
            expect(host.querySelector("[data-locked=true]")).toBeTruthy();
            expect(host.querySelector(".page-body")!.hasAttribute("inert")).toBe(true);
            expect(draftCopies("u", "p").find(copy => copy.session !== "other")?.draft.markdown).toBe("Зміни");
            await act(async () => { finish(success); });
            expect(host.querySelector("textarea")!.readOnly).toBe(false);
            expect(draftCopies("u", "p")).toHaveLength(success ? 1 : 2);
            expect(draftCopies("u", "p").find(copy => copy.session === "other")?.draft.markdown).toBe("Інша вкладка");
        }
    } finally {
        await act(async () => root.unmount());
        clearDraft("u", "p", "other");
        host.remove();
        vi.unstubAllGlobals();
    }
});
