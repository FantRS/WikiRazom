/**
 * Link helpers of read mode. Three kinds of link:
 * - a page of this app (same origin, not the API, the studio or a file): opens in the same tab, through the router;
 * - an outside site (http or https): opens in a new tab without access to this page, with the external-link icon;
 * - anything else (studio, downloads, mail): left as BlockNote renders it.
 * The anchors belong to BlockNote's rendering. The changes are attributes and a class, and they are undone when read
 * mode ends.
 */

/** Class of an external link: the external-link icon is drawn for it in CSS. */
export const EXTERNAL_LINK_CLASS = "readmode-external";

/** Paths the server answers itself: the API, the diagram studio and the MCP endpoint. The router does not serve them. */
const SERVER_PREFIXES = ["/api", "/studio", "/mcp"];

/** Attributes BlockNote gave an anchor before read mode changed it. */
const original = new WeakMap<HTMLAnchorElement, { target: string | null; rel: string | null }>();

export interface AppRoute {
    /** Path, query and hash, as the router takes them. */
    route: string;
    pathname: string;
    search: string;
    hash: string;
}

function resolve(href: string | null): URL | null {
    if (!href) return null;
    try {
        return new URL(href, window.location.href);
    } catch {
        return null;
    }
}

/** The route of a link to a page of this app; null for links the browser follows itself. */
export function appRoute(href: string | null): AppRoute | null {
    const url = resolve(href);
    if (!url || url.origin !== window.location.origin) return null;
    const { pathname, search, hash } = url;
    if (SERVER_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return null;
    // A last segment with an extension is a file the server sends, not a page.
    if (/\.[a-z0-9]+$/i.test(pathname.split("/").pop() ?? "")) return null;
    return { route: `${pathname}${search}${hash}`, pathname, search, hash };
}

/** Id of the page behind a link to this wiki ("/p/<id>", same origin). Null for any other link. */
export function previewPageId(href: string | null): string | null {
    const url = resolve(href);
    if (!url || url.origin !== window.location.origin) return null;
    const match = /^\/p\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return null;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return null;
    }
}

/** True for an http or https link to another site. Mail and other schemes are not external pages. */
export function isExternalHref(href: string | null): boolean {
    const url = resolve(href);
    if (!url) return false;
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin !== window.location.origin;
}

function rememberOriginal(anchor: HTMLAnchorElement): void {
    if (!original.has(anchor)) original.set(anchor, { target: anchor.getAttribute("target"), rel: anchor.getAttribute("rel") });
}

/**
 * Read mode marks: app links lose the new-tab attributes BlockNote gave them, so they open in the same tab. External links
 * get the new tab with noopener, and the icon class.
 */
export function markLinks(root: ParentNode): void {
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        if (anchor.hasAttribute("download")) continue;
        const href = anchor.getAttribute("href");

        if (appRoute(href)) {
            if (anchor.hasAttribute("target") || anchor.hasAttribute("rel")) {
                rememberOriginal(anchor);
                anchor.removeAttribute("target");
                anchor.removeAttribute("rel");
            }
            continue;
        }

        if (isExternalHref(href) && !anchor.classList.contains(EXTERNAL_LINK_CLASS)) {
            rememberOriginal(anchor);
            anchor.classList.add(EXTERNAL_LINK_CLASS);
            anchor.setAttribute("target", "_blank");
            anchor.setAttribute("rel", "noopener noreferrer");
        }
    }
}

/** Puts back the attributes and classes that markLinks changed, when read mode ends. */
export function unmarkLinks(root: ParentNode): void {
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a")) {
        const saved = original.get(anchor);
        if (!saved) continue;
        if (saved.target === null) anchor.removeAttribute("target");
        else anchor.setAttribute("target", saved.target);
        if (saved.rel === null) anchor.removeAttribute("rel");
        else anchor.setAttribute("rel", saved.rel);
        anchor.classList.remove(EXTERNAL_LINK_CLASS);
        original.delete(anchor);
    }
}
