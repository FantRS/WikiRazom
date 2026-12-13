/*
 * Google links of the read mode, parsed. Pure, so the card and the tests use one rule: only https links on the two Google
 * hosts with a file id, and only the kinds the cards know.
 */

export type GoogleLinkKind = "document" | "spreadsheet" | "presentation" | "form" | "file";

export interface GoogleLinkInfo {
    kind: GoogleLinkKind;
    id: string;
    /** The link as the author wrote it (normalised by the URL parser). */
    href: string;
    /** Label of the kind, shown on the card. */
    label: string;
    /** Address of the file's preview for the embed, or null when the kind has none. */
    previewUrl: string | null;
}

export const GOOGLE_KIND_LABELS: Record<GoogleLinkKind, string> = {
    document: "Документ Google",
    spreadsheet: "Таблиця Google",
    presentation: "Презентація Google",
    form: "Форма Google",
    file: "Файл у Google Drive",
};

/** docs.google.com/{document|spreadsheets|presentation|forms}/d/<id>; the forms' long id has an "e/" before it. */
const DOCS_PATH = /^\/(document|spreadsheets|presentation|forms)\/d\/(?:e\/)?([A-Za-z0-9_-]{10,})(?:\/|$)/;
/** drive.google.com/file/d/<id> */
const DRIVE_FILE_PATH = /^\/file\/d\/([A-Za-z0-9_-]{10,})(?:\/|$)/;

const DOCS_KINDS: Record<string, GoogleLinkKind> = {
    document: "document",
    spreadsheets: "spreadsheet",
    presentation: "presentation",
    forms: "form",
};

export function parseGoogleLink(href: string | null | undefined): GoogleLinkInfo | null {
    if (!href) return null;
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    if (url.protocol !== "https:") return null;

    if (url.hostname === "docs.google.com") {
        const match = DOCS_PATH.exec(url.pathname);
        if (!match) return null;
        const kind = DOCS_KINDS[match[1]];
        const id = match[2];
        return {
            kind,
            id,
            href: url.href,
            label: GOOGLE_KIND_LABELS[kind],
            previewUrl: kind === "form" ? null : `https://docs.google.com/${match[1]}/d/${id}/preview`,
        };
    }

    if (url.hostname === "drive.google.com") {
        const match = DRIVE_FILE_PATH.exec(url.pathname);
        if (!match) return null;
        const id = match[1];
        return {
            kind: "file",
            id,
            href: url.href,
            label: GOOGLE_KIND_LABELS.file,
            previewUrl: `https://drive.google.com/file/d/${id}/preview`,
        };
    }

    return null;
}

/** Address of a Google Doc for the author to open (the note of an import and the picker's fallback). */
export function docUrl(id: string): string {
    return `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
}

/** Address of a Drive folder. */
export function driveFolderUrl(id: string): string {
    return `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
}

/** Address of any Drive file, for the note of an imported file. */
export function driveFileUrl(id: string): string {
    return `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;
}
