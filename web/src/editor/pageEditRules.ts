import type { EditorDraft } from "./drafts";

/** The parts of a page that the edit form compares its draft against (a subset of the page DTO). */
export interface EditablePage {
    version: number;
    title: string;
    contentMd: string;
    updatedAt: string;
}

/** A local draft the form offers to restore. A `stale` draft was started from an older version than the page has now. */
export interface OfferedDraft {
    draft: EditorDraft;
    stale: boolean;
}

/**
 * The local draft worth offering for a page, or null. It is only read here, never removed: the form clears a draft after
 * the user restores or discards it, or after the server confirms a save.
 */
export function offeredDraft(stored: EditorDraft | null, page: EditablePage): OfferedDraft | null {
    if (!stored) return null;
    // Same text as the page: there is nothing to recover.
    if (stored.title === page.title && stored.markdown === page.contentMd) return null;
    // Started from an older version: the page was saved since. The text is the user's own, so it is kept and offered.
    if (stored.baseVersion < page.version) return { draft: stored, stale: true };
    if (stored.baseVersion !== page.version) return null;
    // Saved before the page's last change while on this version: the change came from elsewhere, so the draft is obsolete.
    if (Date.parse(stored.savedAt) <= Date.parse(page.updatedAt)) return null;
    return { draft: stored, stale: false };
}

/** Text that the form sends to the server. */
export interface SubmittedText {
    title: string;
    contentMd: string;
    message: string;
}

/**
 * The values of a save, or null when nothing may be sent yet. `editorMarkdown` is the editor's own Markdown, undefined while
 * the editor has not loaded. There is deliberately no fallback to the stored body: that would save an old text as a new
 * version.
 */
export function submittedText(title: string, message: string, editorMarkdown: string | undefined): SubmittedText | null {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || editorMarkdown === undefined) return null;
    return { title: trimmedTitle, contentMd: editorMarkdown, message: message.trim() };
}

/**
 * Whether the page's editor may upload files. The server accepts attachments only from users who can edit the page, so a
 * proposal (whose author can only propose changes) gets no uploads.
 */
export function canUploadFiles(mode: "edit" | "propose"): boolean {
    return mode === "edit";
}
