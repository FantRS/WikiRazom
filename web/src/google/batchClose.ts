/*
 * Which ways of closing the batch import dialog are open in each step. While the import runs they are all shut: the run
 * keeps writing pages in the background, so a dialog that closed would leave it with no progress and no Cancel button.
 * Pure: no React here, so the rule is tested without a browser.
 */
export type BatchPhase = "scan" | "preview" | "run" | "done" | "error";

export interface BatchCloseControls {
    /** The X in the dialog header. */
    closeButton: boolean;
    /** The Escape key. */
    escape: boolean;
    /** A click outside the dialog. */
    clickOutside: boolean;
}

export function batchCloseControls(phase: BatchPhase): BatchCloseControls {
    const open = phase !== "run";
    return { closeButton: open, escape: open, clickOutside: open };
}
