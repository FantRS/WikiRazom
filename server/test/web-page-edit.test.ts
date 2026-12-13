import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canUploadFiles, offeredDraft, submittedText, type EditablePage } from "../../web/src/editor/pageEditRules.js";
import type { EditorDraft } from "../../web/src/editor/drafts.js";

// The rules behind the page edit form (web/src/components/PageEditForm.tsx): which local draft is offered, what a save
// sends, and who may upload files. The form itself is a React component; these are its pure decisions.

const page: EditablePage = {
    version: 6,
    title: "Опис",
    contentMd: "# Опис\n\nТекст, який зберіг Б.",
    updatedAt: "2026-10-20T11:00:00.000Z",
};

function draft(overrides: Partial<EditorDraft> = {}): EditorDraft {
    return {
        title: "Опис",
        markdown: "# Опис\n\nМій текст, написаний на версії 5.",
        savedAt: "2026-10-20T10:30:00.000Z",
        baseVersion: 5,
        ...overrides,
    };
}

describe("offeredDraft: a draft from an older version is kept and offered", () => {
    // Regression: the draft used to be cleared at mount, so the only copy of the edit was lost after a 409 and a reload.
    it("offers a draft started from an older version, marked stale, with its own text", () => {
        const stored = draft();
        expect(offeredDraft(stored, page)).toEqual({ draft: stored, stale: true });
    });

    it("offers a stale draft even when it was saved before the page's last change", () => {
        // A stale draft is older than the page's last change by definition, so the savedAt check does not apply to it.
        const stored = draft({ savedAt: "2026-10-20T10:59:59.000Z" });
        expect(offeredDraft(stored, page)?.stale).toBe(true);
    });

    it("does not offer a stale draft whose text is already the page's text", () => {
        // After a save from this browser, an autosave can leave a copy of the saved text behind; there is nothing to recover.
        const stored = draft({ title: page.title, markdown: page.contentMd });
        expect(offeredDraft(stored, page)).toBeNull();
    });

    it("offers a draft of the current version that was saved after the page's last change", () => {
        const stored = draft({ baseVersion: 6, savedAt: "2026-10-20T11:30:00.000Z" });
        expect(offeredDraft(stored, page)).toEqual({ draft: stored, stale: false });
    });

    it("does not offer a draft of the current version saved before the page's last change", () => {
        const stored = draft({ baseVersion: 6, savedAt: "2026-10-20T10:00:00.000Z" });
        expect(offeredDraft(stored, page)).toBeNull();
    });

    it("does not offer a draft from a newer version than the page, or a missing draft", () => {
        expect(offeredDraft(draft({ baseVersion: 7, savedAt: "2026-10-20T12:00:00.000Z" }), page)).toBeNull();
        expect(offeredDraft(null, page)).toBeNull();
    });

    it("never changes the stored draft (the form decides when it is removed)", () => {
        const stored = draft();
        const before = JSON.stringify(stored);
        offeredDraft(stored, page);
        expect(JSON.stringify(stored)).toBe(before);
    });
});

describe("submittedText: nothing is saved before the editor has loaded", () => {
    // Regression: with the editor not mounted yet, the form used to send the stored body and drop the draft.
    it("returns null while the editor has not loaded, even when the title is filled in", () => {
        expect(submittedText("Опис", "", undefined)).toBeNull();
    });

    it("returns null for a blank title", () => {
        expect(submittedText("   ", "коментар", "# Текст")).toBeNull();
    });

    it("sends the editor's own Markdown, trimmed title and message", () => {
        expect(submittedText("  Опис  ", "  правка  ", "# Новий текст")).toEqual({
            title: "Опис",
            contentMd: "# Новий текст",
            message: "правка",
        });
    });

    it("accepts an empty body once the editor has loaded (the user cleared the page)", () => {
        expect(submittedText("Опис", "", "")).toEqual({ title: "Опис", contentMd: "", message: "" });
    });
});

describe("canUploadFiles: only an edit may upload, a proposal may not", () => {
    // Regression: proposal editors offered uploads that the server always refuses with 403 (attachments need edit access).
    it("allows uploads in edit mode and denies them in propose mode", () => {
        expect(canUploadFiles("edit")).toBe(true);
        expect(canUploadFiles("propose")).toBe(false);
    });
});

describe("PageEditForm wiring", () => {
    const formSource = readFileSync(new URL("../../web/src/components/PageEditForm.tsx", import.meta.url), "utf8");

    it("has no fallback to the stored body when the editor's Markdown is missing", () => {
        expect(formSource).not.toMatch(/\?\?\s*page\.contentMd/);
    });

    it("passes the upload permission from the form mode to the editor", () => {
        expect(formSource).toMatch(/allowUploads=\{canUploadFiles\(mode\)\}/);
    });

    it("clears the local draft only after the server confirms the save", () => {
        // Two places remove a draft: the explicit discard, and the save's result once the server has answered with success.
        const clears = formSource.match(/clearDraft\(userId, page\.id\)/g) ?? [];
        expect(clears.length).toBe(2);
        expect(formSource).toMatch(/\.then\(\(saved\) => \{\s*if \(saved\) clearDraft\(userId, page\.id\);/);
    });
});
