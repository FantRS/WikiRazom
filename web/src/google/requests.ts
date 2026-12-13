/*
 * How an entry point asks the import host to start. The host is mounted once, in the app shell, and outlives the screen
 * that asked: a modal can close and the import still runs. Pure: no React here.
 */
import type { BlockNoteEditor } from "@blocknote/core";

type AnyEditor = BlockNoteEditor<any, any, any>;

export type ImportRequest =
    /** A Google Doc becomes a new page, in a space and under a parent chosen in the dialog. */
    | { kind: "doc-page"; spaceId: string; parentId: string | null }
    /** A Google Doc is inserted into the open editor at the cursor. */
    | { kind: "doc-insert"; editor: AnyEditor; pageId: string | undefined }
    /** A Google Sheet (a tab or a range) is inserted into the open editor as a table or a chart. */
    | { kind: "sheet-insert"; editor: AnyEditor; pageId: string | undefined }
    /** Folders, Docs and files of Drive become pages and attachments of a space. */
    | { kind: "space"; spaceId: string };

type Listener = (request: ImportRequest) => void;

const listeners = new Set<Listener>();

/** The host calls this on mount; the returned function removes the listener. */
export function subscribeGoogleImport(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** Starts an import. False when no host is mounted, so the caller can say so. */
export function requestGoogleImport(request: ImportRequest): boolean {
    if (listeners.size === 0) return false;
    for (const listener of listeners) listener(request);
    return true;
}
