/*
 * The Google Picker: the window in which the user chooses the Docs, Sheets, folders or files to import. Multi-select, in
 * Ukrainian. The Picker sees only what the user picks, which is why the Drive scope is the narrow drive.file.
 */
import type { GoogleConfig } from "./config";
import { IMPORTABLE_FILE_MIMES, MIME } from "./mime";
import { loadPickerApi } from "./scripts";
import type { PickerDocsView, PickerNamespace, PickerResponse } from "./types";

export type PickKind = "docs" | "sheets" | "all";

export interface PickedFile {
    id: string;
    name: string;
    mimeType: string;
    url: string | null;
}

const TITLES: Record<PickKind, string> = {
    docs: "Оберіть документи Google",
    sheets: "Оберіть таблиці Google",
    all: "Оберіть документи, таблиці, файли або папки",
};

/** The views of one Picker window. Folders join only when the admin allows folder import. */
function viewsFor(picker: PickerNamespace, kind: PickKind, allowFolders: boolean): PickerDocsView[] {
    const views: PickerDocsView[] = [];
    if (kind === "docs" || kind === "all") {
        views.push(new picker.DocsView(picker.ViewId.DOCUMENTS).setMimeTypes(MIME.doc));
    }
    if (kind === "sheets" || kind === "all") {
        views.push(new picker.DocsView(picker.ViewId.SPREADSHEETS).setMimeTypes(MIME.sheet));
    }
    if (kind === "all") {
        if (allowFolders) {
            views.push(new picker.DocsView(picker.ViewId.FOLDERS).setSelectFolderEnabled(true).setMimeTypes(MIME.folder));
        }
        views.push(new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(IMPORTABLE_FILE_MIMES.join(",")));
    }
    return views;
}

/** Opens the Picker and resolves with the picked files; an empty list when the user cancels. */
export async function pickFromDrive(config: GoogleConfig, token: string, kind: PickKind): Promise<PickedFile[]> {
    const picker = await loadPickerApi();
    const views = viewsFor(picker, kind, config.allowFolderImport);

    return new Promise<PickedFile[]>((resolve) => {
        const builder = new picker.PickerBuilder();
        for (const view of views) builder.addView(view);
        const dialog = builder
            .setOAuthToken(token)
            .setDeveloperKey(config.apiKey)
            .setAppId(config.appId)
            .setLocale("uk")
            .setOrigin(`${window.location.protocol}//${window.location.host}`)
            .setTitle(TITLES[kind])
            .enableFeature(picker.Feature.MULTISELECT_ENABLED)
            .setCallback((data: PickerResponse) => {
                if (data.action === "picked") resolve(toPicked(data));
                else if (data.action === "cancel") resolve([]);
            })
            .build();
        dialog.setVisible(true);
    });
}

function toPicked(data: PickerResponse): PickedFile[] {
    return (data.docs ?? [])
        .filter((doc) => typeof doc.id === "string" && doc.id !== "")
        .map((doc) => ({ id: doc.id, name: doc.name || "Без назви", mimeType: doc.mimeType, url: doc.url ?? null }));
}
