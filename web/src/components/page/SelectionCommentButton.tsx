import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconMessageCirclePlus } from "@tabler/icons-react";
import { readSelection, type PickedQuote, type SelectedQuote } from "./commentAnchor";

/** A scroll farther than this from where the selection was made hides the button. */
const SCROLL_HIDE_PX = 120;
/** Space between the selection and the button, and the least space kept from the screen edge. */
const GAP_PX = 8;
const EDGE_PX = 8;
/** Room the button needs above the selection; below it, the button goes under the selection. */
const ABOVE_MIN_PX = 48;
const BUTTON_WIDTH_PX = 200;
/** A release on the button is followed by its click; the press flag stays up until that click has come. */
const CLICK_GRACE_MS = 400;
const BUTTON_CLASS = "selection-comment-button";

interface SelectionCommentButtonProps {
    /** The article column. A selection counts only inside it. */
    article: HTMLElement | null;
    /** Only readers who can comment see the button. */
    enabled: boolean;
    /** Opens the comment composer with the picked quote. */
    onComment: (quote: PickedQuote) => void;
}

interface Shown extends SelectedQuote {
    /** Scroll position when the selection was made; a scroll far from it hides the button. */
    originY: number;
}

/** Whether the shown button already describes this quote, box and origin. Then the state keeps its object and nothing renders. */
function sameShown(shown: Shown | null, found: SelectedQuote, originY: number): boolean {
    if (!shown || shown.originY !== originY || shown.truncated !== found.truncated) return false;
    if (shown.anchor.blockId !== found.anchor.blockId || shown.anchor.quote !== found.anchor.quote) return false;
    const a = shown.rect;
    const b = found.rect;
    return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

/**
 * A floating "Коментувати" button over a text selection in the article (reading mode). Ctrl+Alt+M comments on the current
 * selection without the button. The button hides when the selection goes, after a scroll of more than 120px, and when the
 * screen unmounts (a page change or edit mode). On touch screens it sits under the selection, clear of the system menu.
 * Selection and scroll events are read once per animation frame, and the state changes only when the quote or its box moved.
 */
export function SelectionCommentButton({ article, enabled, onComment }: SelectionCommentButtonProps) {
    const [shown, setShown] = useState<Shown | null>(null);
    // A press on the button keeps the selection's quote on screen; while it lasts, selection changes do not move the button.
    const pressing = useRef(false);
    // Read through a ref: the page hands over a new callback on every render (each draft change), and the listeners
    // below must stay attached meanwhile.
    const commentRef = useRef(onComment);
    useEffect(() => {
        commentRef.current = onComment;
    }, [onComment]);

    useEffect(() => {
        if (!enabled || !article) return;

        // One pass per frame. A selection change takes the scroll position as the new origin; a scroll or resize keeps it.
        let frame = 0;
        let selectionChanged = false;
        const measure = (fresh: boolean) => {
            if (pressing.current) return;
            const found = readSelection(article);
            setShown((current) => {
                if (!found) return null;
                // A long scroll hides the button, and only a new selection brings it back.
                if (!fresh && (!current || Math.abs(window.scrollY - current.originY) > SCROLL_HIDE_PX)) return null;
                const originY = fresh || !current ? window.scrollY : current.originY;
                return sameShown(current, found, originY) ? current : { ...found, originY };
            });
        };
        const schedule = (fresh: boolean) => {
            selectionChanged ||= fresh;
            if (frame) return;
            frame = window.requestAnimationFrame(() => {
                frame = 0;
                const fresh = selectionChanged;
                selectionChanged = false;
                measure(fresh);
            });
        };

        // Watches the release of one press. A release on the button is followed by its click, which hides the button, so the
        // flag stays up until then. A release anywhere else, or a cancelled press, gets no click: the flag goes now and the
        // selection is read again, so the button does not keep an old quote.
        let stopWatching: (() => void) | null = null;
        const onPointerDown = (event: PointerEvent) => {
            if (!(event.target instanceof Element) || !event.target.closest(`.${BUTTON_CLASS}`)) return;
            pressing.current = true;
            stopWatching?.();
            const onRelease = (release: PointerEvent) => {
                stopWatching?.();
                const onButton =
                    release.type === "pointerup" && release.target instanceof Element && release.target.closest(`.${BUTTON_CLASS}`) !== null;
                if (onButton) {
                    window.setTimeout(() => {
                        pressing.current = false;
                    }, CLICK_GRACE_MS);
                } else {
                    pressing.current = false;
                    schedule(true);
                }
            };
            const stop = () => {
                document.removeEventListener("pointerup", onRelease, true);
                document.removeEventListener("pointercancel", onRelease, true);
                stopWatching = null;
            };
            stopWatching = stop;
            document.addEventListener("pointerup", onRelease, true);
            document.addEventListener("pointercancel", onRelease, true);
        };

        const onSelectionChange = () => schedule(true);
        // The selection rectangle moves with the page, so the button follows it until the scroll is too far.
        const onReposition = () => schedule(false);

        const onKeyDown = (event: KeyboardEvent) => {
            // Ctrl+Alt+M: comment on the current selection. The key is matched by code, so keyboard layouts do not matter.
            if (event.code !== "KeyM" || !event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey) return;
            const found = readSelection(article);
            if (!found) return;
            event.preventDefault();
            commentRef.current({ anchor: found.anchor, truncated: found.truncated });
        };

        document.addEventListener("selectionchange", onSelectionChange);
        document.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("scroll", onReposition, { passive: true });
        window.addEventListener("resize", onReposition);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("selectionchange", onSelectionChange);
            document.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("scroll", onReposition);
            window.removeEventListener("resize", onReposition);
            document.removeEventListener("keydown", onKeyDown);
            stopWatching?.();
            window.cancelAnimationFrame(frame);
            pressing.current = false;
        };
    }, [enabled, article]);

    if (!enabled || !shown) return null;

    const touch = window.matchMedia("(pointer: coarse)").matches;
    const { rect } = shown;
    const half = BUTTON_WIDTH_PX / 2;
    // The center follows the selection but stays on screen.
    const left = Math.min(Math.max(rect.left + rect.width / 2, EDGE_PX + half), window.innerWidth - EDGE_PX - half);
    const above = !touch && rect.top >= ABOVE_MIN_PX;
    const top = above ? rect.top - GAP_PX - 32 : rect.bottom + GAP_PX;

    return createPortal(
        <button
            type="button"
            className={BUTTON_CLASS}
            style={{ top, left }}
            // Keeps the selection while the mouse presses the button.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
                pressing.current = false;
                setShown(null);
                commentRef.current({ anchor: shown.anchor, truncated: shown.truncated });
            }}
            aria-keyshortcuts="Control+Alt+M"
            title="Коментувати виділений текст (Ctrl+Alt+M)"
        >
            <IconMessageCirclePlus size={16} stroke={1.8} aria-hidden />
            <span>Коментувати</span>
            <kbd className="selection-comment-keys" aria-hidden>
                Ctrl Alt M
            </kbd>
        </button>,
        document.body,
    );
}
