import type { IncomingHttpHeaders } from "node:http";

/** Methods that change state. Reads (GET, HEAD, OPTIONS) never need the cross-site check. */
export const WRITE_METHODS: readonly string[] = ["POST", "PUT", "PATCH", "DELETE"];

export const CROSS_SITE_MESSAGE = "Запит з іншого сайту відхилено";

/** Normalised host of a URL, with default ports dropped ("localhost:80" and "localhost" compare equal). */
const hostOf = (url: string): string | null => {
    try {
        return new URL(url).host;
    } catch {
        return null;
    }
};

/**
 * CSRF rule for writes authenticated by the session cookie. Bearer-token requests never reach it.
 *
 * - The write names its origin with Origin, or with Referer when Origin is absent. That host must equal the request Host.
 *   An unparsable value (including Origin: "null") is refused. Forwarded headers are not read: the wiki does not trust
 *   proxies (http.ts), so Host is the only reference.
 * - No Origin and no Referer: `strict` refuses it (the studio bridge does, see studio.ts). Otherwise it is refused only
 *   when Fetch Metadata says the browser sent it from another site (Sec-Fetch-Site cross-site or same-site). Every
 *   current browser sends Sec-Fetch-Site, so a browser cross-site write is still refused; a non-browser client with a
 *   cookie and no source headers (curl, scripts, tests) is let through as before.
 *
 * Returns true when the request must be refused.
 */
export function crossSiteWriteRefused(headers: IncomingHttpHeaders, strict = false): boolean {
    const source = headers.origin ?? headers.referer;
    if (source === undefined) {
        if (strict) return true;
        const site = headers["sec-fetch-site"];
        return site === "cross-site" || site === "same-site";
    }
    const expected = hostOf(`http://${String(headers.host ?? "")}`);
    return !expected || hostOf(String(source)) !== expected;
}
