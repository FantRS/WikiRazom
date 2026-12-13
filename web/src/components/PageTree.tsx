import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Text } from "@mantine/core";
import {
    DndContext,
    DragOverlay,
    KeyboardSensor,
    TouchSensor,
    useSensor,
    useSensors,
    type Active,
    type DragCancelEvent,
    type DragEndEvent,
    type DragMoveEvent,
    type DragStartEvent,
    type Over,
} from "@dnd-kit/core";
import { api, type Level, type TreeNode } from "../api";
import { useAsync } from "../hooks";
import { LoadingLines } from "./Common";
import { useSpaceContext } from "./SpaceContext";
import { CreatePageModal } from "./CreatePageModal";
import { TreeContext, TreeDragContext, type TreeContextValue } from "./tree/TreeContext";
import { TreeEndZone, TreeLevel } from "./tree/TreeBranch";
import { TreeDragChip } from "./tree/TreeDragChip";
import { PointerDragSensor, TREE_MEASURING, createTreeCollision, treeKeyboardCoordinates } from "./tree/treeDnd";
import { useTreeMove } from "./tree/useTreeMove";
import { treeKeyAction, visibleTreeRows } from "./tree/treeKeys";
import {
    TREE_DRAG_INSTRUCTIONS,
    TREE_END_ID,
    buildTreeModel,
    childrenOf,
    describePlan,
    nextDragView,
    planDrop,
    subtreeIds,
    titleOf,
    type DragPointer,
    type TreeDragView,
} from "./tree/treeModel";

const NO_NODES: TreeNode[] = [];

/** A row hovered this long while folded opens, so the drop can reach the pages inside it. */
const HOVER_EXPAND_MS = 600;

/**
 * Expanded nodes per space, kept in memory for the session only (no browser storage). Survives moving between
 * pages and between spaces; a reload starts folded, as the spec asks.
 */
const expandedBySpace = new Map<string, Set<string>>();

/**
 * Scrolls a row into view inside its own scroll area only, with "nearest" semantics: the row moves the minimum
 * distance, and neither the window nor the app shell scrolls.
 */
export function revealInScrollArea(row: HTMLElement, scrollArea: HTMLElement | null): void {
    if (!scrollArea) return;
    const rowBox = row.getBoundingClientRect();
    const areaBox = scrollArea.getBoundingClientRect();
    const above = rowBox.top - areaBox.top;
    const below = rowBox.bottom - areaBox.bottom;
    if (above < 0) scrollArea.scrollTop += above;
    else if (below > 0) scrollArea.scrollTop += below;
}

function readPointer(active: Active, over: Over | null): DragPointer {
    const box = active.rect.current.translated;
    return {
        activeId: String(active.id),
        overId: over ? String(over.id) : null,
        centerY: box ? box.top + box.height / 2 : null,
        overTop: over ? over.rect.top : 0,
        overHeight: over ? over.rect.height : 0,
    };
}

interface PageTreeProps {
    spaceId: string;
    activePageId: string | null;
    onNavigate: () => void;
    /** The sidebar's scroll viewport; the active row is revealed inside it and nowhere else. */
    scrollRef: RefObject<HTMLElement | null>;
}

/** Flat tree from GET /api/spaces/:id/tree, rendered as a collapsible hierarchy that pages can be dragged in. */
export function PageTree({ spaceId, activePageId, onNavigate, scrollRef }: PageTreeProps) {
    const { space, treeRev, setTreeCache, bumpTree } = useSpaceContext();
    const tree = useAsync(() => api.getTree(spaceId), [spaceId, treeRev]);

    useEffect(() => {
        if (tree.data) setTreeCache({ spaceId, nodes: tree.data });
    }, [tree.data, spaceId, setTreeCache]);

    const [expanded, setExpanded] = useState<Set<string>>(() => new Set<string>(expandedBySpace.get(spaceId)));
    const [createParentId, setCreateParentId] = useState<string | null | undefined>(undefined);
    /** The latest pointer reading, kept out of state so a pointer move does not render; see trackPointer. */
    const dragPointer = useRef<DragPointer | null>(null);
    const [drag, setDrag] = useState<TreeDragView | null>(null);
    const [focusHandleId, setFocusHandleId] = useState<string | null>(null);
    /** The row that last had focus; it keeps the Tab stop when the user moves away and comes back. */
    const [focusedId, setFocusedId] = useState<string | null>(null);
    const activeRowRef = useRef<HTMLDivElement | null>(null);
    const revealedFor = useRef<string | null>(null);
    const treeRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        expandedBySpace.set(spaceId, expanded);
    }, [spaceId, expanded]);

    const nodes = tree.data ?? NO_NODES;
    const spaceLevel: Level = space !== null && space.id === spaceId ? space.level : "none";
    const model = useMemo(() => buildTreeModel(nodes, spaceLevel), [nodes, spaceLevel]);

    // dnd-kit callbacks can run between two renders, so they read the latest tree through these refs.
    const nodesRef = useRef<TreeNode[]>(nodes);
    nodesRef.current = nodes;
    const latest = useRef({ model, expanded });
    latest.current = { model, expanded };

    const { move } = useTreeMove({ latest: nodesRef, replaceNodes: tree.setData, bumpTree });

    // Open the path to the active page so it is visible in the tree.
    useEffect(() => {
        if (!activePageId || nodes.length === 0) return;
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const ancestors: string[] = [];
        let current = byId.get(activePageId);
        while (current?.parentId) {
            ancestors.push(current.parentId);
            current = byId.get(current.parentId);
        }
        if (ancestors.length === 0) return;
        setExpanded((prev) => {
            if (ancestors.every((id) => prev.has(id))) return prev;
            const next = new Set(prev);
            ancestors.forEach((id) => next.add(id));
            return next;
        });
    }, [nodes, activePageId]);

    // Reveal the active row once per page change. It may appear one render later (after its ancestors open),
    // hence the dependency on `expanded`; toggling other nodes never moves the list.
    useEffect(() => {
        if (!activePageId) {
            revealedFor.current = null;
            return;
        }
        const row = activeRowRef.current;
        if (!row || revealedFor.current === activePageId) return;
        revealedFor.current = activePageId;
        revealInScrollArea(row, scrollRef.current);
    }, [activePageId, nodes, expanded, scrollRef]);

    const toggle = useCallback((id: string) => {
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    // Roving tabindex: one row is in the Tab order. It is the last focused row if still on screen, else the active
    // page, else the first row. Arrow keys move the focus from there.
    const visibleRows = useMemo(() => visibleTreeRows(model, expanded), [model, expanded]);
    const tabStopId = useMemo(() => {
        const onScreen = new Set(visibleRows.map((row) => row.id));
        if (focusedId !== null && onScreen.has(focusedId)) return focusedId;
        if (activePageId !== null && onScreen.has(activePageId)) return activePageId;
        return visibleRows[0]?.id ?? null;
    }, [visibleRows, focusedId, activePageId]);

    /**
     * Keys on a focused row (WAI-ARIA tree pattern). Only the row itself handles them: keys pressed on its grip or add
     * button, including the keyboard drag, belong to those controls.
     */
    const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const row = event.target as HTMLElement;
        if (row.getAttribute("role") !== "treeitem" || event.altKey || event.ctrlKey || event.metaKey) return;
        const { model: current, expanded: open } = latest.current;
        const rows = visibleTreeRows(current, open);
        const action = treeKeyAction(rows, rows.findIndex((r) => r.id === row.dataset.treeId), event.key);
        if (!action) return;
        event.preventDefault();
        if (action.kind === "focus") {
            treeRef.current?.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(action.id)}"]`)?.focus();
        } else if (action.kind === "toggle") {
            toggle(action.id);
        } else {
            row.querySelector<HTMLAnchorElement>("a")?.click();
        }
    };

    // ---- drag and drop

    /**
     * Records a pointer reading and re-plans the drop from it. State changes, and rows render, only when the drop
     * itself changes (another row, another zone, another target), never on every pointer move.
     */
    const trackPointer = useCallback((pointer: DragPointer | null) => {
        dragPointer.current = pointer;
        const { model: current, expanded: open } = latest.current;
        setDrag((prev) => nextDragView(prev, pointer, current, open));
    }, []);

    const activeId = drag?.activeId ?? null;
    const collision = useMemo(() => createTreeCollision((id) => subtreeIds(latest.current.model, id)), []);

    const sensors = useSensors(
        useSensor(PointerDragSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: treeKeyboardCoordinates }),
    );

    // Hovering a folded row for a moment opens it.
    const overId = drag?.overId ?? null;
    useEffect(() => {
        if (overId === null || overId === TREE_END_ID) return;
        if (expanded.has(overId) || childrenOf(model, overId).length === 0) return;
        const timer = window.setTimeout(() => {
            setExpanded((prev) => (prev.has(overId) ? prev : new Set(prev).add(overId)));
        }, HOVER_EXPAND_MS);
        return () => window.clearTimeout(timer);
    }, [overId, model, expanded]);

    // Opening or closing a row under a resting pointer changes the drop ("after" the row or its first child): re-plan.
    useEffect(() => {
        const pointer = dragPointer.current;
        if (pointer) trackPointer(pointer);
    }, [expanded, model, trackPointer]);

    // A keyboard drop or cancel leaves the moved row in a new place; focus goes back to its grip.
    useEffect(() => {
        if (focusHandleId === null) return;
        const handle = treeRef.current?.querySelector<HTMLElement>(`[data-tree-handle="${CSS.escape(focusHandleId)}"]`);
        handle?.focus({ preventScroll: true });
        setFocusHandleId(null);
    }, [focusHandleId, model]);

    const onDragStart = (event: DragStartEvent) => {
        trackPointer(readPointer(event.active, null));
    };

    const onDragMove = (event: DragMoveEvent) => {
        trackPointer(readPointer(event.active, event.over));
    };

    const onDragEnd = (event: DragEndEvent) => {
        const finished = readPointer(event.active, event.over);
        trackPointer(null);
        const { model: current, expanded: open } = latest.current;
        const node = current.byId.get(finished.activeId);
        if (node && event.activatorEvent instanceof KeyboardEvent) setFocusHandleId(node.id);

        const result = planDrop(current, finished, open);
        if (!node || !result || result.kind !== "move") return;
        if (result.mode === "nest" && result.targetId) {
            const targetId = result.targetId;
            setExpanded((prev) => (prev.has(targetId) ? prev : new Set(prev).add(targetId)));
        }
        const siblings = childrenOf(current, node.parentId);
        void move(
            { id: node.id, parentId: result.parentId, index: result.index },
            { id: node.id, parentId: node.parentId, index: siblings.findIndex((sibling) => sibling.id === node.id) },
        );
    };

    const onDragCancel = (event: DragCancelEvent) => {
        trackPointer(null);
        if (event.activatorEvent instanceof KeyboardEvent) setFocusHandleId(String(event.active.id));
    };

    const announcements = {
        onDragStart: ({ active }: { active: Active }) => {
            const node = latest.current.model.byId.get(String(active.id));
            return node ? `Сторінку «${titleOf(node)}» піднято` : undefined;
        },
        onDragOver: ({ active, over }: { active: Active; over: Over | null }) => {
            if (!over) return "Поза деревом сторінок";
            const { model: current, expanded: open } = latest.current;
            return describePlan(current, planDrop(current, readPointer(active, over), open));
        },
        onDragEnd: ({ active, over }: { active: Active; over: Over | null }) => {
            const { model: current, expanded: open } = latest.current;
            const node = current.byId.get(String(active.id));
            if (!node) return undefined;
            const moved = over !== null && planDrop(current, readPointer(active, over), open)?.kind === "move";
            return moved ? `Сторінку «${titleOf(node)}» переміщено` : `Сторінку «${titleOf(node)}» залишено на місці`;
        },
        onDragCancel: ({ active }: { active: Active }) => {
            const node = latest.current.model.byId.get(String(active.id));
            return node ? `Переміщення сторінки «${titleOf(node)}» скасовано` : undefined;
        },
    };

    const context = useMemo<TreeContextValue>(
        () => ({
            model,
            activePageId,
            activeRowRef,
            expanded,
            toggle,
            onNavigate,
            openCreate: setCreateParentId,
            tabStopId,
            onItemFocus: setFocusedId,
        }),
        [model, activePageId, expanded, toggle, onNavigate, tabStopId],
    );

    if (tree.loading && tree.data === undefined) return <LoadingLines rows={5} />;
    if (tree.error !== undefined && tree.data === undefined) {
        return (
            <Text size="xs" c="red" px="xs">
                Не вдалося завантажити дерево сторінок
            </Text>
        );
    }
    if (nodes.length === 0) {
        return (
            <Text size="xs" c="var(--app-text-faint)" px="xs">
                Сторінок ще немає
            </Text>
        );
    }

    const draggedNode = activeId ? model.byId.get(activeId) : undefined;
    const plan = drag?.plan ?? null;

    return (
        <>
            <TreeContext.Provider value={context}>
                <TreeDragContext.Provider value={drag}>
                    <DndContext
                        sensors={sensors}
                        measuring={TREE_MEASURING}
                        collisionDetection={collision}
                        onDragStart={onDragStart}
                        onDragMove={onDragMove}
                        onDragOver={onDragMove}
                        onDragEnd={onDragEnd}
                        onDragCancel={onDragCancel}
                        accessibility={{
                            announcements,
                            screenReaderInstructions: { draggable: TREE_DRAG_INSTRUCTIONS },
                        }}
                    >
                        {/* The navigation landmark wraps the ARIA tree: role=tree keeps its own keyboard model (see onTreeKeyDown). */}
                        <nav
                            ref={treeRef}
                            className="page-tree"
                            aria-label="Сторінки простору"
                            data-dragging={activeId !== null ? "" : undefined}
                            data-drop={plan?.kind === "blocked" ? "blocked" : undefined}
                        >
                            <div role="tree" aria-label="Дерево сторінок" onKeyDown={onTreeKeyDown}>
                                <TreeLevel parentId={null} depth={0} />
                            </div>
                            <TreeEndZone />
                        </nav>
                        {createPortal(
                            <DragOverlay dropAnimation={null} style={{ width: "max-content", height: "auto" }}>
                                {draggedNode && <TreeDragChip title={titleOf(draggedNode)} />}
                            </DragOverlay>,
                            document.body,
                        )}
                    </DndContext>
                </TreeDragContext.Provider>
            </TreeContext.Provider>
            <CreatePageModal
                opened={createParentId !== undefined}
                onClose={() => setCreateParentId(undefined)}
                spaceId={spaceId}
                parentId={createParentId ?? null}
            />
        </>
    );
}
