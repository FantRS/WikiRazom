/*
 * MIME types of Drive files the import knows. Pure constants, so the Picker, the walker and the tests share them.
 */

export const GOOGLE_APPS_PREFIX = "application/vnd.google-apps.";

export const MIME = {
    folder: `${GOOGLE_APPS_PREFIX}folder`,
    doc: `${GOOGLE_APPS_PREFIX}document`,
    sheet: `${GOOGLE_APPS_PREFIX}spreadsheet`,
    slides: `${GOOGLE_APPS_PREFIX}presentation`,
    pdf: "application/pdf",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

/** Files that go in as attachments unchanged: the same allowlist the server applies to uploads. */
export const IMPORTABLE_FILE_MIMES: readonly string[] = [
    MIME.pdf,
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    MIME.docx,
    MIME.xlsx,
    MIME.pptx,
    "text/plain",
    "text/csv",
    "application/zip",
];
