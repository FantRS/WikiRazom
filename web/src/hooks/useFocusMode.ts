import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/** Dispatched on window by the "f" shortcut on a page. The page toggles focus mode when it is in view mode. */
export const FOCUS_MODE_EVENT = "wrz:focus-mode";

/** localStorage key of the reader's choice. A missing or unreadable value means off. */
const STORAGE_KEY = "wrz:focus-mode";

/** Overlays that take Esc first: a menu, a dialog, a drawer or a link card. */
const OVERLAY_SELECTOR = ".mantine-Modal-content, .mantine-Drawer-content, .mantine-Menu-dropdown, .mantine-Popover-dropdown";

function readPreference(): boolean {
    try {
        return window.localStorage.getItem(STORAGE_KEY) === "on";
    } catch {
        // Private windows and blocked storage: the choice then lasts until the reader leaves the page.
        return false;
    }
}

function writePreference(on: boolean): void {
    try {
        if (on) window.localStorage.setItem(STORAGE_KEY, "on");
        else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Nothing to do: the page keeps working without the saved choice.
    }
}

// Whether focus mode is on screen now. The shell reads it to collapse the sidebar; only the page sets it.
let activeNow = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function publishActive(next: boolean): void {
    if (next === activeNow) return;
    activeNow = next;
    for (const listener of listeners) listener();
}

/** Whether focus mode is on screen right now. */
export function useFocusModeActive(): boolean {
    return useSyncExternalStore(subscribe, () => activeNow, () => false);
}

/** Forgets the reader's choice. The shell calls it on every screen that is not a page, so focus mode starts off there. */
export function resetFocusPreference(): void {
    writePreference(false);
}

export interface FocusMode {
    /** Focus mode is on for this page. */
    active: boolean;
    toggle: () => void;
    exit: () => void;
}

/**
 * Focus mode of a page: the article alone, with the sidebar, the top bar and the right rail hidden. `enabled` is true
 * for the page in view mode on a wide screen. The choice is kept in localStorage, so the next page opens in focus mode
 * too, until the reader goes to a screen that is not a page.
 */
export function useFocusMode(enabled: boolean): FocusMode {
    const [preference, setPreference] = useState(readPreference);
    const active = enabled && preference;

    const toggle = useCallback(() => {
        const next = !preference;
        writePreference(next);
        setPreference(next);
    }, [preference]);

    const exit = useCallback(() => {
        writePreference(false);
        setPreference(false);
    }, []);

    // "f" from the shell's shortcuts. Outside view mode (editing a page) the key does nothing here.
    useEffect(() => {
        if (!enabled) return;
        const onToggle = () => toggle();
        window.addEventListener(FOCUS_MODE_EVENT, onToggle);
        return () => window.removeEventListener(FOCUS_MODE_EVENT, onToggle);
    }, [enabled, toggle]);

    // Esc leaves focus mode, unless an overlay is open: the overlay takes the key first. The capture phase runs before the
    // editor: its floating layers stop Esc on the document, which would keep it from a listener on window in the bubble phase.
    useEffect(() => {
        if (!active) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            if (document.querySelector(OVERLAY_SELECTOR) !== null) return;
            exit();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [active, exit]);

    // The attribute drives the layout rules in reading.css; the shell subscribes to the same state.
    useEffect(() => {
        const root = document.documentElement;
        publishActive(active);
        if (active) root.dataset.focusMode = "on";
        else delete root.dataset.focusMode;
        return () => {
            publishActive(false);
            delete root.dataset.focusMode;
        };
    }, [active]);

    return { active, toggle, exit };
}
