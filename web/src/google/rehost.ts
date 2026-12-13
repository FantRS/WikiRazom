/*
 * Images of an imported Doc are copied to the page as attachments: the server fetches each picture from Google itself
 * (POST /api/pages/:id/attachments/from-url), so the page keeps its own copy and no browser request goes to Google for it.
 * A picture that cannot be copied keeps its Google address; the import reports how many.
 */
import { ApiError, UNAUTHORIZED_EVENT, type AttachmentDto } from "../api";
import type { Run } from "./limiter";

/** Hosts the server accepts for re-hosting; the same list is checked here, so no request goes out for any other host. */
function isGoogleHost(host: string): boolean {
    const value = host.toLowerCase();
    return value === "docs.google.com" || value === "drive.google.com" || value === "googleusercontent.com" || value.endsWith(".googleusercontent.com");
}

/** True for an https address on a Google host that the server can fetch. */
export function isGoogleHostedImage(source: string): boolean {
    try {
        const url = new URL(source);
        return url.protocol === "https:" && isGoogleHost(url.hostname);
    } catch {
        return false;
    }
}

/** The distinct Google picture addresses of the Markdown images, in their order. */
export function imageUrlsOf(markdown: string): string[] {
    const found = new Set<string>();
    for (const match of markdown.matchAll(/!\[[^\]]*\]\((https:\/\/[^)\s]+)/g)) {
        if (isGoogleHostedImage(match[1])) found.add(match[1]);
    }
    return [...found];
}

/** Copies one picture to the page. The server checks the host, the size and the file's bytes. */
export async function attachFromUrl(pageId: string, source: string): Promise<AttachmentDto> {
    let response: Response;
    try {
        response = await fetch(`/api/pages/${encodeURIComponent(pageId)}/attachments/from-url`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: source }),
        });
    } catch {
        throw new ApiError(0, "network", "Немає з'єднання з сервером");
    }

    const text = await response.text();
    let json: unknown = undefined;
    if (text) {
        try {
            json = JSON.parse(text);
        } catch {
            json = undefined;
        }
    }

    if (!response.ok) {
        if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
        const error = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
        throw new ApiError(response.status, error?.code ?? "error", error?.message ?? `Помилка сервера (${response.status})`);
    }
    return json as AttachmentDto;
}

export interface RehostResult {
    /** The Markdown with every copied picture pointing to its attachment. */
    markdown: string;
    /** Pictures copied. */
    moved: number;
    /** Addresses that could not be copied; they stay as they are. */
    failed: string[];
}

/** Copies the pictures of a page's Markdown and rewrites their addresses to the attachments. */
export async function rehostImages(pageId: string, markdown: string, urls: readonly string[], run: Run): Promise<RehostResult> {
    const copied = new Map<string, string>();
    const failed: string[] = [];
    await Promise.all(
        urls.map((url) =>
            run(async () => {
                try {
                    const attachment = await attachFromUrl(pageId, url);
                    copied.set(url, attachment.url);
                } catch {
                    failed.push(url);
                }
            }),
        ),
    );
    let next = markdown;
    for (const [from, to] of copied) next = next.split(from).join(to);
    return { markdown: next, moved: copied.size, failed };
}
