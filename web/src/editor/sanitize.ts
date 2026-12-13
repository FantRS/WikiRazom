/*
 * The only way the editor puts markup from a library (Mermaid SVG, KaTeX HTML) into the page.
 * DOMPurify removes scripts, event handlers and unsafe URLs; the result is built as a DOM fragment, never as a string.
 */
import DOMPurify from "dompurify";

/** "svg" for diagrams, "katex" for formulas (HTML and MathML, with SVG for the wide symbols). */
export type SanitizeProfile = "svg" | "katex";

/**
 * Replaces the children of `container` with the sanitised `markup`. Mermaid's own <style> block is kept: without it the
 * diagram loses its colours. Foreign objects are not allowed; Mermaid runs with htmlLabels off, so it does not need them.
 */
export function renderSanitized(container: HTMLElement, markup: string, profile: SanitizeProfile): void {
    const fragment = DOMPurify.sanitize(markup, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: profile === "svg" ? { svg: true, svgFilters: true } : { html: true, mathMl: true, svg: true },
        FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"],
    }) as DocumentFragment;
    container.replaceChildren(fragment);
}
