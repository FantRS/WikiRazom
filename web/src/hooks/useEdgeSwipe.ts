import { useEffect, useRef } from "react";

/** A swipe that opens the panel must start this close to the left edge (px). */
const EDGE_PX = 20;
/** Horizontal travel (px) that counts as a swipe. */
const DISTANCE_PX = 60;

interface EdgeSwipeOptions {
    /** Touch screens at phone and tablet widths only; the caller decides. */
    enabled: boolean;
    /** The sidebar panel is open: a swipe left inside it closes it. */
    open: boolean;
    onOpen: () => void;
    onClose: () => void;
}

interface Gesture {
    x: number;
    y: number;
    direction: "open" | "close";
}

/** An element that scrolls sideways keeps its own horizontal gestures (tables, charts, code). */
function insideHorizontalScroller(target: Element | null): boolean {
    for (let node: Element | null = target; node && node !== document.body; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth) {
            const overflowX = getComputedStyle(node).overflowX;
            if (overflowX === "auto" || overflowX === "scroll") return true;
        }
    }
    return false;
}

/** Text fields keep their own gestures: selection and caret placement. */
function insideEditable(target: Element | null): boolean {
    return target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") != null;
}

/** A Mantine modal or drawer is open: the edge gesture must not stack a second panel on top of it. */
function overlayOpen(): boolean {
    return document.querySelector(".mantine-Modal-content, .mantine-Drawer-content") !== null;
}

/**
 * Edge swipe for the sidebar panel. A right swipe that starts within 20px of the left edge opens it, a left swipe
 * inside the open panel closes it. Listeners are passive: the browser keeps its own scrolling and back gestures.
 */
export function useEdgeSwipe({ enabled, open, onOpen, onClose }: EdgeSwipeOptions): void {
    // Read through a ref so the document listeners are attached once per `enabled`, not on every render.
    const latest = useRef({ open, onOpen, onClose });
    useEffect(() => {
        latest.current = { open, onOpen, onClose };
    });

    useEffect(() => {
        if (!enabled) return;
        let gesture: Gesture | null = null;

        const onStart = (event: TouchEvent) => {
            gesture = null;
            // Two fingers are a pinch or a zoom, never a swipe.
            if (event.touches.length !== 1 || overlayOpen()) return;
            const touch = event.touches[0];
            const target = event.target instanceof Element ? event.target : null;
            if (insideEditable(target) || insideHorizontalScroller(target)) return;

            if (!latest.current.open && touch.clientX <= EDGE_PX) {
                gesture = { x: touch.clientX, y: touch.clientY, direction: "open" };
            } else if (latest.current.open && target?.closest(".app-navbar")) {
                gesture = { x: touch.clientX, y: touch.clientY, direction: "close" };
            }
        };

        const onEnd = (event: TouchEvent) => {
            const start = gesture;
            gesture = null;
            const touch = event.changedTouches[0];
            if (!start || !touch) return;

            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;
            // Mostly vertical movement is a page scroll, not a panel gesture.
            if (Math.abs(dy) > Math.abs(dx) * 0.5) return;

            if (start.direction === "open" && dx >= DISTANCE_PX) latest.current.onOpen();
            if (start.direction === "close" && dx <= -DISTANCE_PX) latest.current.onClose();
        };

        const onCancel = () => {
            gesture = null;
        };

        document.addEventListener("touchstart", onStart, { passive: true });
        document.addEventListener("touchend", onEnd, { passive: true });
        document.addEventListener("touchcancel", onCancel, { passive: true });
        return () => {
            document.removeEventListener("touchstart", onStart);
            document.removeEventListener("touchend", onEnd);
            document.removeEventListener("touchcancel", onCancel);
        };
    }, [enabled]);
}
