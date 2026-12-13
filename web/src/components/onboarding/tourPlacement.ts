// Geometry of the tour: where the tip goes next to a framed element. Pure functions, so the rules are tested without a DOM.

export type TourSide = "top" | "bottom" | "left" | "right";

export interface Box {
    top: number;
    left: number;
    width: number;
    height: number;
}

export interface Size {
    width: number;
    height: number;
}

export interface Placement {
    side: TourSide;
    top: number;
    left: number;
}

/** Space between the framed element and the tip. */
export const TIP_GAP = 12;
/** The tip keeps this distance from every edge of the window. */
export const VIEW_MARGIN = 12;

const ALL_SIDES: TourSide[] = ["bottom", "top", "right", "left"];

/** The smallest box that holds every given box, or null when there are none. */
export function unionBox(boxes: Box[]): Box | null {
    if (boxes.length === 0) return null;
    const top = Math.min(...boxes.map((b) => b.top));
    const left = Math.min(...boxes.map((b) => b.left));
    const bottom = Math.max(...boxes.map((b) => b.top + b.height));
    const right = Math.max(...boxes.map((b) => b.left + b.width));
    return { top, left, width: right - left, height: bottom - top };
}

/** True when the box has area and overlaps the window. A sidebar pushed off-canvas on a phone does not count. */
export function isOnScreen(box: Box, viewport: Size): boolean {
    if (box.width <= 0 || box.height <= 0) return false;
    return box.left < viewport.width && box.left + box.width > 0 && box.top < viewport.height && box.top + box.height > 0;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Top-left corner of the tip on one side of the target, before any clamping. */
function candidate(side: TourSide, target: Box, tip: Size): { top: number; left: number } {
    const centreX = target.left + target.width / 2;
    const centreY = target.top + target.height / 2;
    switch (side) {
        case "bottom":
            return { top: target.top + target.height + TIP_GAP, left: centreX - tip.width / 2 };
        case "top":
            return { top: target.top - TIP_GAP - tip.height, left: centreX - tip.width / 2 };
        case "right":
            return { top: centreY - tip.height / 2, left: target.left + target.width + TIP_GAP };
        case "left":
            return { top: centreY - tip.height / 2, left: target.left - TIP_GAP - tip.width };
    }
}

/**
 * Picks the first preferred side where the tip fits inside the window, then clamps it to the window's edges along the
 * other axis (a bottom or top tip may slide sideways, a side tip may slide up or down). The fit is checked before any
 * clamping: a clamped tip would sit on the target and look like a fit. When no side fits, the first preferred side is
 * used, clamped, so the tip stays on screen even if it covers the target.
 */
export function placeTip(target: Box, tip: Size, viewport: Size, sides: TourSide[] = ALL_SIDES): Placement {
    const order = sides.length > 0 ? sides : ALL_SIDES;
    const clamped = (side: TourSide): Placement => {
        const at = candidate(side, target, tip);
        return {
            side,
            left: clamp(at.left, VIEW_MARGIN, viewport.width - tip.width - VIEW_MARGIN),
            top: clamp(at.top, VIEW_MARGIN, viewport.height - tip.height - VIEW_MARGIN),
        };
    };
    for (const side of order) {
        const at = candidate(side, target, tip);
        const fits =
            side === "top" || side === "bottom"
                ? at.top >= VIEW_MARGIN && at.top + tip.height <= viewport.height - VIEW_MARGIN
                : at.left >= VIEW_MARGIN && at.left + tip.width <= viewport.width - VIEW_MARGIN;
        if (fits) return clamped(side);
    }
    return clamped(order[0] ?? "bottom");
}
