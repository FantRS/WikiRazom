import { useEffect, useSyncExternalStore } from "react";

/** Steps of the article text size, as a share of its base size. 1 is the design default. */
export const READING_FONT_SCALES = [0.9, 1, 1.12, 1.25, 1.4] as const;
export type ReadingFontScale = (typeof READING_FONT_SCALES)[number];

const STORAGE_KEY = "wikirazom:reading-font-scale";
/** The article rules in editor.css multiply their base size by this variable. */
const SCALE_VAR = "--app-article-font-scale";
const DEFAULT_SCALE: ReadingFontScale = 1;

let current: ReadingFontScale | null = null;
const listeners = new Set<() => void>();

function readStored(): ReadingFontScale {
    try {
        const value = Number(window.localStorage.getItem(STORAGE_KEY));
        return READING_FONT_SCALES.find((step) => step === value) ?? DEFAULT_SCALE;
    } catch {
        // Private windows and blocked storage: the default size still applies.
        return DEFAULT_SCALE;
    }
}

function getScale(): ReadingFontScale {
    if (current === null) current = readStored();
    return current;
}

function applyScale(scale: ReadingFontScale): void {
    document.documentElement.style.setProperty(SCALE_VAR, String(scale));
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function setReadingFontScale(scale: ReadingFontScale): void {
    current = scale;
    try {
        window.localStorage.setItem(STORAGE_KEY, String(scale));
    } catch {
        // The size still applies for this visit.
    }
    applyScale(scale);
    listeners.forEach((listener) => listener());
}

/**
 * Article text size shared by every component: the saved step is written to the root element on mount, and the
 * control in the page menu changes it for all of them at once. Mount it once high up so a page opened from a link
 * already has its size.
 */
export function useReadingFontSize(): { scale: ReadingFontScale; setScale: (scale: ReadingFontScale) => void } {
    const scale = useSyncExternalStore(subscribe, getScale, () => DEFAULT_SCALE);
    useEffect(() => applyScale(scale), [scale]);
    return { scale, setScale: setReadingFontScale };
}
