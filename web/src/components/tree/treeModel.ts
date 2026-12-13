import type { Level, TreeNode } from "../../api";
import { atLeast } from "../../levels";

/** Pseudo id of the drop zone under the last root page: a drop there appends to the space root. */
export const TREE_END_ID = "__tree-end__";

/** Left padding of depth 0 and the step per level; the 20px chevron slot sits inside it. */
const BASE_INDENT = 4;
const LEVEL_STEP = 14;

export function indentOf(depth: number): number {
    return BASE_INDENT + depth * LEVEL_STEP;
}

/** Share of a row's height at its top or bottom that means "before" or "after"; the middle half nests. */
const EDGE = 0.25;

export const TREE_DRAG_INSTRUCTIONS =
    "Щоб перемістити сторінку, натисніть Пробіл або Enter. Стрілками вгору й униз оберіть місце, стрілкою вправо зробіть її підсторінкою, Пробіл або Enter покладе, Esc скасує.";

export function titleOf(node: TreeNode): string {
    return node.title || "Без назви";
}

export interface TreeModel {
    nodes: TreeNode[];
    byId: Map<string, TreeNode>;
    /** Children of each parent (null = space root), ordered by position. */
    children: Map<string | null, TreeNode[]>;
    /** The actor's level on the space root; decides whether a page may be placed at the top level. */
    spaceLevel: Level;
}

const NO_CHILDREN: TreeNode[] = [];

export function buildTreeModel(nodes: TreeNode[], spaceLevel: Level): TreeModel {
    const byId = new Map<string, TreeNode>();
    const children = new Map<string | null, TreeNode[]>();
    for (const node of nodes) {
        byId.set(node.id, node);
        const list = children.get(node.parentId);
        if (list) list.push(node);
        else children.set(node.parentId, [node]);
    }
    for (const list of children.values()) list.sort((a, b) => a.position - b.position);
    return { nodes, byId, children, spaceLevel };
}

export function childrenOf(model: TreeModel, parentId: string | null): TreeNode[] {
    return model.children.get(parentId) ?? NO_CHILDREN;
}

/** The page and every page below it. A move may never target one of these: that would create a cycle. */
export function subtreeIds(model: TreeModel, rootId: string): Set<string> {
    const ids = new Set<string>([rootId]);
    const pending = [rootId];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
        for (const child of childrenOf(model, id)) {
            if (!ids.has(child.id)) {
                ids.add(child.id);
                pending.push(child.id);
            }
        }
    }
    return ids;
}

/** Where the dragged row is, read from dnd-kit. Pointer and keyboard drags both reduce to this. */
export interface DragPointer {
    activeId: string;
    /** The row (or TREE_END_ID) under the dragged row; null when over nothing. */
    overId: string | null;
    /** Vertical centre of the dragged row in viewport pixels. */
    centerY: number | null;
    overTop: number;
    overHeight: number;
}

export type DropMode = "before" | "after" | "child" | "nest" | "end";

/**
 * A move: the new parent and the index among that parent's children, counted without the moved page (the same
 * count the server's movePage takes). "blocked" is a target the actor cannot edit.
 */
export type DropPlan =
    | { kind: "move"; mode: DropMode; targetId: string | null; parentId: string | null; index: number }
    | { kind: "blocked"; targetId: string };

interface Place {
    mode: DropMode;
    targetId: string | null;
    parentId: string | null;
    index: number;
}

function zoneFraction(pointer: DragPointer): number {
    if (pointer.centerY === null || pointer.overHeight <= 0) return 0.5;
    const raw = (pointer.centerY - pointer.overTop) / pointer.overHeight;
    return Math.min(1, Math.max(0, raw));
}

function canEditParent(model: TreeModel, parentId: string | null): boolean {
    const level: Level = parentId === null ? model.spaceLevel : (model.byId.get(parentId)?.level ?? "none");
    return atLeast(level, "edit");
}

function locate(model: TreeModel, pointer: DragPointer, overId: string, expanded: ReadonlySet<string>, activeId: string): Place | null {
    const withoutActive = (parentId: string | null) => childrenOf(model, parentId).filter((node) => node.id !== activeId);
    if (overId === TREE_END_ID) {
        return { mode: "end", targetId: null, parentId: null, index: withoutActive(null).length };
    }
    const target = model.byId.get(overId);
    if (!target) return null;

    const fraction = zoneFraction(pointer);
    const siblingIndex = () => withoutActive(target.parentId).findIndex((node) => node.id === target.id);
    if (fraction < EDGE) {
        return { mode: "before", targetId: target.id, parentId: target.parentId, index: siblingIndex() };
    }
    if (fraction > 1 - EDGE) {
        // An open parent shows its children under the row, so "after" the row means its first child.
        if (expanded.has(target.id) && childrenOf(model, target.id).length > 0) {
            return { mode: "child", targetId: target.id, parentId: target.id, index: 0 };
        }
        return { mode: "after", targetId: target.id, parentId: target.parentId, index: siblingIndex() + 1 };
    }
    return { mode: "nest", targetId: target.id, parentId: target.id, index: withoutActive(target.id).length };
}

/**
 * Turns the pointer into a drop. Null when nothing is under the page, the target is its own subtree, or the page
 * would stay where it is. Blocked when the target parent is not editable by the actor.
 */
export function planDrop(model: TreeModel, pointer: DragPointer, expanded: ReadonlySet<string>): DropPlan | null {
    const active = model.byId.get(pointer.activeId);
    if (!active || pointer.overId === null) return null;
    const overId = pointer.overId;
    if (subtreeIds(model, active.id).has(overId)) return null;

    const place = locate(model, pointer, overId, expanded, active.id);
    if (!place) return null;
    if (!canEditParent(model, place.parentId)) return { kind: "blocked", targetId: overId };

    const currentIndex = childrenOf(model, active.parentId).findIndex((node) => node.id === active.id);
    if (place.parentId === active.parentId && place.index === currentIndex) return null;
    return { kind: "move", ...place };
}

/** A drag as the rows see it: the dragged page, the row under it, the dragged subtree and the drop it would make. */
export interface TreeDragView {
    activeId: string;
    /** The dragged page and every page below it: never a drop target. */
    subtree: ReadonlySet<string>;
    /** The row (or TREE_END_ID) under the dragged row. Hovering a folded row for a moment opens it. */
    overId: string | null;
    plan: DropPlan | null;
}

/** The drag state one row is given. Primitives only, so a memoized row is skipped when none of them changed. */
export interface RowDrag {
    isDragged: boolean;
    isInSubtree: boolean;
    dropMode: DropMode | null;
}

export function rowDragOf(drag: TreeDragView | null, id: string): RowDrag {
    const isDragged = drag?.activeId === id;
    const plan = drag?.plan ?? null;
    return {
        isDragged,
        isInSubtree: drag !== null && !isDragged && drag.subtree.has(id),
        dropMode: plan?.kind === "move" && plan.targetId === id ? plan.mode : null,
    };
}

/** Two plans look the same when they draw the same indicator and a release would make the same move. */
export function samePlan(a: DropPlan | null, b: DropPlan | null): boolean {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (a.kind === "blocked" && b.kind === "blocked") return a.targetId === b.targetId;
    if (a.kind === "move" && b.kind === "move") {
        return a.mode === b.mode && a.targetId === b.targetId && a.parentId === b.parentId && a.index === b.index;
    }
    return false;
}

/**
 * The drag view after one pointer reading. Returns `prev` itself when the reading leaves the view as it was, so a
 * pointer that only moves inside one row's zone changes nothing. `expanded` is part of the plan ("after" a folded row
 * versus its first child), so a row that opens under a resting pointer is re-planned as well.
 */
export function nextDragView(
    prev: TreeDragView | null,
    pointer: DragPointer | null,
    model: TreeModel,
    expanded: ReadonlySet<string>,
): TreeDragView | null {
    if (pointer === null) return null;
    const plan = planDrop(model, pointer, expanded);
    if (
        prev !== null &&
        prev.activeId === pointer.activeId &&
        prev.overId === pointer.overId &&
        samePlan(prev.plan, plan)
    ) {
        return prev;
    }
    return { activeId: pointer.activeId, subtree: subtreeIds(model, pointer.activeId), overId: pointer.overId, plan };
}

export interface MoveRequest {
    id: string;
    parentId: string | null;
    /** Index among the children of parentId, not counting the moved page. */
    index: number;
}

function siblingsOf(nodes: TreeNode[], parentId: string | null): TreeNode[] {
    return nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.position - b.position);
}

/** The tree after a move, with positions renumbered so each parent's order matches what the server will store. */
export function applyMove(nodes: TreeNode[], request: MoveRequest): TreeNode[] {
    const moving = nodes.find((node) => node.id === request.id);
    if (!moving) return nodes;

    const updates = new Map<string, { parentId: string | null; position: number }>();
    if (moving.parentId !== request.parentId) {
        siblingsOf(nodes, moving.parentId)
            .filter((node) => node.id !== moving.id)
            .forEach((node, position) => updates.set(node.id, { parentId: node.parentId, position }));
    }
    const target = siblingsOf(nodes, request.parentId).filter((node) => node.id !== moving.id);
    target.splice(Math.min(Math.max(0, request.index), target.length), 0, moving);
    target.forEach((node, position) => updates.set(node.id, { parentId: request.parentId, position }));

    return nodes.map((node) => {
        const update = updates.get(node.id);
        return update ? { ...node, ...update } : node;
    });
}

/** What a drop would do, in words for screen readers. */
export function describePlan(model: TreeModel, plan: DropPlan | null): string {
    if (plan === null) return "Місце не зміниться";
    if (plan.kind === "blocked") return "Сюди не можна перемістити: немає права на редагування";
    if (plan.mode === "end") return "Наприкінці простору";
    const target = plan.targetId ? model.byId.get(plan.targetId) : undefined;
    const name = target ? `«${titleOf(target)}»` : "";
    switch (plan.mode) {
        case "before":
            return `Перед сторінкою ${name}`;
        case "after":
            return `Після сторінки ${name}`;
        case "child":
            return `Першою підсторінкою сторінки ${name}`;
        case "nest":
            return `Останньою підсторінкою сторінки ${name}`;
    }
}
