import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { Collapse } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import { useReducedMotion } from "motion/react";
import { uniqueSlugs } from "./page/pageText";

export interface TocHeading {
    level: 1 | 2 | 3;
    text: string;
    /** Anchor of the heading. It is the element id, so the TOC links and the "#" copy links use the same value. */
    slug: string;
    /** The heading element inside the rendered editor. */
    el: HTMLElement;
}

const HEADING_SELECTOR = ".bn-editor h1, .bn-editor h2, .bn-editor h3";
/** Viewport line (px from the top) under which a heading counts as "the current section". */
const ACTIVE_LINE = 120;

function sameHeadings(a: TocHeading[], b: TocHeading[]): boolean {
    return (
        a.length === b.length &&
        a.every(
            (heading, index) =>
                heading.el === b[index].el && heading.level === b[index].level && heading.text === b[index].text && heading.slug === b[index].slug,
        )
    );
}

/**
 * Headings (h1-h3) of the rendered page. Each one gets its slug as element id, so `#slug` links scroll to it.
 * Re-read whenever the editor changes the DOM, so the list follows content loaded later by the lazy editor.
 * Nothing is read when `enabled` is false.
 */
export function usePageHeadings(root: HTMLElement | null, enabled: boolean): TocHeading[] {
    const [headings, setHeadings] = useState<TocHeading[]>([]);

    useEffect(() => {
        if (!enabled || !root) {
            setHeadings([]);
            return;
        }
        let frame = 0;
        const scan = () => {
            frame = 0;
            const found = Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR)).filter((el) => (el.textContent ?? "").trim() !== "");
            const texts = found.map((el) => (el.textContent ?? "").trim());
            const slugs = uniqueSlugs(texts);
            // Setting an id does not touch the childList/characterData the observer watches, so this cannot loop.
            const next: TocHeading[] = found.map((el, index) => {
                if (el.id !== slugs[index]) el.id = slugs[index];
                return { level: Number(el.tagName.charAt(1)) as 1 | 2 | 3, text: texts[index], slug: slugs[index], el };
            });
            setHeadings((prev) => (sameHeadings(prev, next) ? prev : next));
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(scan);
        };
        const observer = new MutationObserver(schedule);
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        scan();
        return () => {
            observer.disconnect();
            if (frame) cancelAnimationFrame(frame);
        };
    }, [root, enabled]);

    return headings;
}

/**
 * Scrolls to the heading named in the URL hash, once, when the headings are known (the editor renders lazily).
 * Later content changes do not move the reader again.
 */
export function useHashScroll(headings: TocHeading[]): void {
    const { hash } = useLocation();
    const done = useRef(false);

    useEffect(() => {
        if (done.current || !hash) return;
        let slug = "";
        try {
            slug = decodeURIComponent(hash.slice(1));
        } catch {
            return;
        }
        const target = headings.find((heading) => heading.slug === slug);
        if (!target) return;
        done.current = true;
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        target.el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }, [headings, hash]);
}

/** "На цій сторінці": jump links to the headings, the current section highlighted. Hidden with fewer than two headings. */
export function PageToc({ headings }: { headings: TocHeading[] }) {
    const [activeIndex, setActiveIndex] = useState(0);
    const [open, setOpen] = useState(true);
    const reduceMotion = useReducedMotion();

    useEffect(() => {
        if (headings.length < 2 || typeof IntersectionObserver === "undefined") return;
        // The observer only signals that a heading crossed the reading band; the current one is picked from positions.
        const update = () => {
            let current = 0;
            headings.forEach((heading, index) => {
                if (heading.el.getBoundingClientRect().top <= ACTIVE_LINE) current = index;
            });
            setActiveIndex(current);
        };
        const observer = new IntersectionObserver(update, { rootMargin: "-80px 0px -60% 0px" });
        headings.forEach((heading) => observer.observe(heading.el));
        update();
        return () => observer.disconnect();
    }, [headings]);

    if (headings.length < 2) return null;

    const jump = (event: MouseEvent<HTMLAnchorElement>, heading: TocHeading, index: number) => {
        event.preventDefault();
        setActiveIndex(index);
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        heading.el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        // Keeps the section in the address bar without a router navigation (the page does not reload).
        window.history.replaceState(window.history.state, "", `#${heading.slug}`);
    };

    return (
        <nav className="page-toc" aria-label="На цій сторінці">
            <button type="button" className="page-toc-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                <span>На цій сторінці</span>
                <IconChevronDown size={14} stroke={1.8} aria-hidden className={`page-toc-chevron${open ? " is-open" : ""}`} />
            </button>
            <Collapse expanded={open} transitionDuration={reduceMotion ? 0 : 200}>
                <ul className="page-toc-list">
                    {headings.map((heading, index) => (
                        <li key={heading.slug}>
                            <a
                                href={`#${heading.slug}`}
                                className="page-toc-item"
                                data-level={heading.level}
                                data-active={index === activeIndex ? "true" : undefined}
                                aria-current={index === activeIndex ? "location" : undefined}
                                onClick={(event) => jump(event, heading, index)}
                            >
                                {heading.text}
                            </a>
                        </li>
                    ))}
                </ul>
            </Collapse>
        </nav>
    );
}
