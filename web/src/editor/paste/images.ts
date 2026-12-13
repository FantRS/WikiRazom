/*
 * Image sources of pasted HTML. Pure: the kind of a source is decided by its text, the bytes by decoding it.
 *   data           an inline picture: uploaded as an attachment of the page
 *   googleusercontent  a picture hosted by Google: re-hosted through the server (from-url)
 *   remote         any other https or http picture: kept as a link
 * Anything else (file paths from Word, cid references) has no usable address and is dropped.
 */

export type PastedImageKind = "data" | "googleusercontent" | "remote";

const DATA_IMAGE = /^data:(image\/(?:png|jpe?g|gif|webp));base64,/i;

export function classifyImageSource(source: string): PastedImageKind | null {
    const value = source.trim();
    if (DATA_IMAGE.test(value)) return "data";
    const url = parseUrl(value);
    if (!url) return null;
    if (url.protocol === "https:" && isGoogleUserContentHost(url.hostname)) return "googleusercontent";
    if (url.protocol === "https:" || url.protocol === "http:") return "remote";
    return null;
}

export function isGoogleUserContentHost(host: string): boolean {
    const value = host.toLowerCase();
    return value === "googleusercontent.com" || value.endsWith(".googleusercontent.com");
}

/** Decoded picture of a data image: its MIME type and bytes. Null when the text is not a valid base64 picture. */
export function parseDataImage(source: string): { mime: string; bytes: Uint8Array<ArrayBuffer> } | null {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(source.trim());
    if (!match) return null;
    try {
        const binary = atob(match[2].replace(/\s+/g, ""));
        const bytes = new Uint8Array(new ArrayBuffer(binary.length));
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        return { mime: match[1].toLowerCase(), bytes };
    } catch {
        return null;
    }
}

export function parseUrl(value: string): URL | null {
    try {
        return new URL(value);
    } catch {
        return null;
    }
}
