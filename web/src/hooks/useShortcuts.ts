import { useEffect, useRef } from "react";

/** Dispatched on window when "e" is pressed on a page. PagePage may listen for it to switch into edit mode. */
export const EDIT_PAGE_EVENT = "wrz:edit-page";

/** Second key of the "g h" sequence must follow within this many milliseconds. */
const SEQUENCE_MS = 1000;

export interface ShortcutHandlers {
    /** "/" or Ctrl/Cmd+K: opens the search palette. */
    onSearch: () => void;
    /** "?": opens the shortcuts help. */
    onHelp: () => void;
    /** "g" then "h": goes to the home page. */
    onHome: () => void;
    /** "e" on a page: asks the page to switch into edit mode. */
    onEdit: () => void;
    /** "f" on a page: toggles focus mode (reading without the chrome). */
    onFocusMode: () => void;
}

/**
 * Opens the search palette the same way Ctrl+K does: a real keydown goes through the one listener in useShortcuts,
 * so buttons and the keyboard share a single code path.
 */
export function requestSearch(): void {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
}

/** True when the focused element takes text, so the key must be typed rather than trigger a shortcut. */
function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.isContentEditable) return true;
    return (
        target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], .ProseMirror") !== null
    );
}

/** A Mantine modal or drawer is open: letter shortcuts must not act on the page underneath it. */
function overlayOpen(): boolean {
    return document.querySelector(".mantine-Modal-content, .mantine-Drawer-content") !== null;
}

/**
 * Global keyboard shortcuts. Register once (AppLayout). Handlers are read through a ref, so callers may pass
 * fresh closures on every render without re-subscribing the window listener.
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
    const ref = useRef(handlers);
    useEffect(() => {
        ref.current = handlers;
    });

    useEffect(() => {
        let gPressedAt = 0;

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing) return;

            // Ctrl/Cmd+K works everywhere, including inside fields: it is a chord, not typed text.
            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
                event.preventDefault();
                ref.current.onSearch();
                return;
            }

            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (isTypingTarget(event.target) || overlayOpen()) {
                gPressedAt = 0;
                return;
            }

            const key = event.key;
            const now = Date.now();

            if (key === "/") {
                event.preventDefault();
                gPressedAt = 0;
                ref.current.onSearch();
                return;
            }
            if (key === "?") {
                event.preventDefault();
                gPressedAt = 0;
                ref.current.onHelp();
                return;
            }
            if (key === "g" && !event.shiftKey) {
                gPressedAt = now;
                return;
            }
            if (key === "h" && !event.shiftKey && gPressedAt !== 0 && now - gPressedAt < SEQUENCE_MS) {
                event.preventDefault();
                gPressedAt = 0;
                ref.current.onHome();
                return;
            }
            if (key === "e" && !event.shiftKey) {
                gPressedAt = 0;
                event.preventDefault();
                ref.current.onEdit();
                return;
            }
            // By physical key, so the shortcut is the same on the Ukrainian layout, where the letter sits on the same key.
            if (event.code === "KeyF" && !event.shiftKey) {
                gPressedAt = 0;
                event.preventDefault();
                ref.current.onFocusMode();
                return;
            }
            gPressedAt = 0;
        };

        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);
}
