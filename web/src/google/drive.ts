/*
 * Drive v3 and Sheets v4 calls, made from the browser with the Bearer token. No Google token reaches our server, and
 * none goes into a URL. Every failure becomes a GoogleError with a short reason.
 */
import { GoogleError, googleErrorFromResponse } from "./errors";
import { invalidateToken } from "./token";

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
/** Walks stop after this many pages of one folder (1000 entries each). */
const MAX_LIST_PAGES = 50;

export interface DriveFile {
    id: string;
    name: string;
    mimeType: string;
}

export interface SheetTab {
    title: string;
    index: number;
}

/** Ids come from the Picker or the Drive listing; they are checked before they go into a URL or a query. */
const SAFE_ID = /^[A-Za-z0-9_-]{5,200}$/;

function checkedId(id: string): string {
    if (!SAFE_ID.test(id)) throw new GoogleError("not_found");
    return id;
}

async function readBody(response: Response): Promise<unknown> {
    try {
        return await response.json();
    } catch {
        return undefined;
    }
}

async function send(token: string, url: URL, accept?: string): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(url, {
            headers: { Authorization: `Bearer ${token}`, ...(accept ? { Accept: accept } : {}) },
            credentials: "omit",
            referrerPolicy: "no-referrer",
        });
    } catch {
        throw new GoogleError("network");
    }
    if (response.ok) return response;
    if (response.status === 401) invalidateToken(token);
    throw googleErrorFromResponse(response.status, response.status === 401 ? undefined : await readBody(response));
}

async function jsonOf<T>(response: Response): Promise<T> {
    try {
        return (await response.json()) as T;
    } catch {
        throw new GoogleError("unknown", response.status);
    }
}

/** Metadata of one file: name and type. */
export async function getFile(token: string, id: string): Promise<DriveFile> {
    const url = new URL(`${DRIVE_FILES}/${checkedId(id)}`);
    url.searchParams.set("fields", "id,name,mimeType");
    return jsonOf<DriveFile>(await send(token, url));
}

/** Direct children of a folder, folders first, all pages. */
export async function listChildren(token: string, folderId: string): Promise<DriveFile[]> {
    const query = `'${checkedId(folderId)}' in parents and trashed = false`;
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const url = new URL(DRIVE_FILES);
        url.searchParams.set("q", query);
        url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType)");
        url.searchParams.set("pageSize", "1000");
        url.searchParams.set("orderBy", "folder,name");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const body = await jsonOf<{ files?: DriveFile[]; nextPageToken?: string }>(await send(token, url));
        files.push(...(body.files ?? []));
        pageToken = body.nextPageToken;
        if (!pageToken) break;
    }
    return files;
}

function exportUrl(id: string, mimeType: string): URL {
    const url = new URL(`${DRIVE_FILES}/${checkedId(id)}/export`);
    url.searchParams.set("mimeType", mimeType);
    return url;
}

/** A Google file exported as text (Markdown or HTML). */
export async function exportText(token: string, id: string, mimeType: string): Promise<string> {
    const response = await send(token, exportUrl(id, mimeType));
    try {
        return await response.text();
    } catch {
        throw new GoogleError("network");
    }
}

/** A Google file exported to an Office or PDF format. */
export async function exportBlob(token: string, id: string, mimeType: string): Promise<Blob> {
    const response = await send(token, exportUrl(id, mimeType));
    return response.blob();
}

/** The bytes of a file that is stored as it is (PDF, images, Office files). */
export async function downloadBlob(token: string, id: string): Promise<Blob> {
    const url = new URL(`${DRIVE_FILES}/${checkedId(id)}`);
    url.searchParams.set("alt", "media");
    const response = await send(token, url);
    return response.blob();
}

/** The tabs of a spreadsheet, in their order. */
export async function sheetTabs(token: string, spreadsheetId: string): Promise<SheetTab[]> {
    const url = new URL(`${SHEETS}/${checkedId(spreadsheetId)}`);
    url.searchParams.set("fields", "sheets.properties(title,index)");
    const body = await jsonOf<{ sheets?: { properties?: { title?: string; index?: number } }[] }>(await send(token, url));
    return (body.sheets ?? [])
        .map((sheet) => ({ title: sheet.properties?.title ?? "", index: sheet.properties?.index ?? 0 }))
        .filter((tab) => tab.title !== "");
}

/** The displayed values of a range, as text. Empty cells are empty strings; rows may be ragged. */
export async function sheetValues(token: string, spreadsheetId: string, range: string): Promise<string[][]> {
    const url = new URL(`${SHEETS}/${checkedId(spreadsheetId)}/values/${encodeURIComponent(range)}`);
    url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
    const body = await jsonOf<{ values?: unknown[][] }>(await send(token, url));
    return (body.values ?? []).map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : String(cell))));
}
