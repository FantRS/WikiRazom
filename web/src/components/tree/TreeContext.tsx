import { createContext, useContext, type RefObject } from "react";
import type { TreeDragView, TreeModel } from "./treeModel";

/**
 * What every row reads and what does not change while a drag moves. The drag itself has its own context so that a
 * pointer move never gives these readers a new value.
 */
export interface TreeContextValue {
    model: TreeModel;
    activePageId: string | null;
    activeRowRef: RefObject<HTMLDivElement | null>;
    expanded: ReadonlySet<string>;
    toggle: (id: string) => void;
    onNavigate: () => void;
    openCreate: (parentId: string) => void;
    /** The one row that is in the Tab order (roving tabindex); the others are reached with the arrow keys. */
    tabStopId: string | null;
    /** Reports the row that received focus, so the Tab stop follows the user. */
    onItemFocus: (id: string) => void;
}

export const TreeContext = createContext<TreeContextValue | null>(null);

/** The drag in progress, or null when nothing is being dragged. */
export const TreeDragContext = createContext<TreeDragView | null>(null);

export function useTreeContext(): TreeContextValue {
    const value = useContext(TreeContext);
    if (!value) throw new Error("useTreeContext must be used inside PageTree");
    return value;
}

export function useTreeDrag(): TreeDragView | null {
    return useContext(TreeDragContext);
}
