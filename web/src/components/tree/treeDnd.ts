import type { PointerEvent as ReactPointerEvent } from "react";
import {
    MeasuringStrategy,
    PointerSensor,
    closestCenter,
    type CollisionDetection,
    type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { TREE_END_ID } from "./treeModel";

/**
 * Rows below a page that opens during a drag move down, and dnd-kit only re-measures on drag start by default. Re-measure
 * every ~120 ms while the pointer moves, so the drop lines and hover zones follow the new layout.
 */
export const TREE_MEASURING = {
    droppable: { strategy: MeasuringStrategy.WhileDragging, frequency: 120 },
};

/**
 * Mouse and pen only, 6px before a drag starts, so a click on the title still navigates. Touch has its own sensor
 * (press and hold), so a finger sliding across the sidebar scrolls it instead of dragging.
 */
export class PointerDragSensor extends PointerSensor {
    static activators = [
        {
            eventName: "onPointerDown" as const,
            handler: ({ nativeEvent: event }: ReactPointerEvent) =>
                event.isPrimary && event.button === 0 && event.pointerType !== "touch",
        },
    ];
}

/** Where the dragged row's centre sits inside a target row, as a share of its height. */
const SLOT = { before: 0.2, after: 0.8, middle: 0.5 } as const;

/**
 * Arrow keys walk the same slots a pointer reaches: up parks the dragged row at the top of the row above it (before
 * that row), down at the bottom of the row below (after it), right nests it under the row it is on. Rows are picked by
 * sortableKeyboardCoordinates, which returns the chosen row's top-left corner; that corner is matched back to the row
 * and the dragged row is placed inside it.
 */
export const treeKeyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
    const { context } = args;
    const box = context.collisionRect;
    if (!box) return undefined;

    if (event.code === "ArrowRight") {
        event.preventDefault();
        const over = context.over;
        if (!over) return undefined;
        return { x: box.left, y: over.rect.top + over.rect.height * SLOT.middle - box.height / 2 };
    }
    if (event.code === "ArrowLeft") {
        event.preventDefault();
        return undefined;
    }

    // With `over` hidden, sortable never skips the row the dragged row already sits on, so one press is one slot.
    const next = sortableKeyboardCoordinates(event, { ...args, context: { ...context, over: null } });
    if (!next) return undefined;

    let picked: { id: string | number; top: number; height: number } | undefined;
    for (const [id, rect] of context.droppableRects) {
        if (rect.left === next.x && rect.top === next.y) {
            picked = { id, top: rect.top, height: rect.height };
            break;
        }
    }
    if (!picked) return next;

    const share =
        picked.id === TREE_END_ID ? SLOT.middle : event.code === "ArrowDown" ? SLOT.after : SLOT.before;
    return { x: next.x, y: picked.top + picked.height * share - box.height / 2 };
};

/**
 * The row under the dragged centre decides, and the dragged row or any page below it decides to hold nothing: hovering
 * it shows no drop line instead of a neighbour's. Between rows (and below the last one) the nearest allowed row wins.
 */
export function createTreeCollision(subtreeOf: (activeId: string) => ReadonlySet<string>): CollisionDetection {
    return (args) => {
        const subtree = subtreeOf(String(args.active.id));
        const centerY = args.collisionRect.top + args.collisionRect.height / 2;
        for (const [id, rect] of args.droppableRects) {
            if (centerY < rect.top || centerY >= rect.bottom) continue;
            return subtree.has(String(id)) ? [] : [{ id }];
        }
        return closestCenter({
            ...args,
            droppableContainers: args.droppableContainers.filter((container) => !subtree.has(String(container.id))),
        });
    };
}
