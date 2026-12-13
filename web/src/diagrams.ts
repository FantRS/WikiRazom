/** Links from wiki pages to diagrams of "Студія схем": /studio/#p-<id>, relative or absolute. */

const STUDIO_PATHS = ["/studio", "/studio/"];

/** Markdown link to a diagram, as stored in a page. */
export function diagramHref(diagramId: string): string {
    return `/studio/#p-${diagramId}`;
}

/** Stand-in base when there is no window (server-side tests); absolute links to any real origin then fail the check. */
const NO_WINDOW_BASE = "http://relative.invalid";

/** Diagram id behind a studio link on this site; null for any other href. */
export function studioDiagramId(href: string | null | undefined): string | null {
    if (!href) return null;
    const pageOrigin = typeof window !== "undefined" ? window.location.origin : NO_WINDOW_BASE;
    let url: URL;
    try {
        url = new URL(href, pageOrigin);
    } catch {
        return null;
    }
    // Other origins are not ours: protocol-relative hosts, absolute URLs, and script or data schemes (their origin is "null").
    if (url.origin !== pageOrigin) return null;
    if (!STUDIO_PATHS.includes(url.pathname)) return null;
    // The studio also accepts node deep links (#p-<id>~<node>); the diagram is the part before "~".
    const match = /^#p-([^~\s]+)/.exec(url.hash);
    if (!match) return null;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return null;
    }
}

/** Escapes the characters that would break a Markdown link label. */
export function escapeLinkLabel(text: string): string {
    return text.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ").trim();
}

/** Absolute address of a diagram for window.open. */
export function absoluteUrl(url: string): string {
    return new URL(url, window.location.origin).href;
}
