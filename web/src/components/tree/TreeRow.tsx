import { useCallback, useId } from "react";
import { Link } from "react-router-dom";
import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { IconChevronRight, IconGripVertical, IconPlus } from "@tabler/icons-react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { TreeNode } from "../../api";
import { atLeast } from "../../levels";
import { getFreshness } from "../../freshness";
import { useTreeContext } from "./TreeContext";
import { indentOf, titleOf, type RowDrag } from "./treeModel";

/** Width of the chevron slot and of the leaf spacer: equal, so sibling titles align at every depth. */
const TREE_SLOT = 20;

interface TreeRowProps extends RowDrag {
    node: TreeNode;
    depth: number;
    hasChildren: boolean;
    isOpen: boolean;
    /** 1-based place among the siblings, for aria-posinset. */
    position: number;
    /** Number of siblings, for aria-setsize. */
    setSize: number;
}

/**
 * The whole row starts a drag by pointer or touch (mouse and pen move 6px first, touch holds 250ms), so a plain click
 * on the title still navigates. Keyboard listeners are split off and stay on the grip button, the keyboard and
 * screen-reader path.
 */
function splitListeners(listeners: Record<string, Function> | undefined) {
    const entries = Object.entries(listeners ?? {});
    return {
        pointer: Object.fromEntries(entries.filter(([name]) => name !== "onKeyDown")),
        keyboard: Object.fromEntries(entries.filter(([name]) => name === "onKeyDown")),
    };
}

/** One page in the sidebar tree: the row drags, the title navigates, the grip is the keyboard handle. */
export function TreeRow({
    node,
    depth,
    hasChildren,
    isOpen,
    position,
    setSize,
    isDragged,
    isInSubtree,
    dropMode,
}: TreeRowProps) {
    const { activePageId, activeRowRef, onNavigate, openCreate, toggle, tabStopId, onItemFocus } = useTreeContext();
    const canEdit = atLeast(node.level, "edit");
    const isActive = node.id === activePageId;
    const title = titleOf(node);
    const titleId = useId();

    const draggable = useDraggable({ id: node.id, disabled: !canEdit });
    const droppable = useDroppable({ id: node.id });
    const { setNodeRef: setDraggableNode, setActivatorNodeRef, attributes, listeners } = draggable;
    const { setNodeRef: setDroppableNode } = droppable;
    const { pointer, keyboard } = splitListeners(listeners);

    const attachRow = useCallback(
        (element: HTMLDivElement | null) => {
            setDraggableNode(element);
            setDroppableNode(element);
            if (isActive) activeRowRef.current = element;
        },
        [setDraggableNode, setDroppableNode, isActive, activeRowRef],
    );

    const fresh = getFreshness(node);
    const rowClass = [
        "tree-row",
        isActive && "is-active",
        isDragged && "is-dragging",
        isInSubtree && "is-in-drag-subtree",
        dropMode === "nest" && "is-drop-target",
    ]
        .filter(Boolean)
        .join(" ");

    return (
        // The row is the tree item: focus, arrow keys and the name live here (see PageTree for the key handling).
        <Group
            ref={attachRow}
            {...pointer}
            role="treeitem"
            aria-level={depth + 1}
            aria-posinset={position}
            aria-setsize={setSize}
            aria-expanded={hasChildren ? isOpen : undefined}
            aria-selected={isActive}
            aria-labelledby={titleId}
            data-tree-id={node.id}
            tabIndex={node.id === tabStopId ? 0 : -1}
            onFocus={() => onItemFocus(node.id)}
            gap={2}
            wrap="nowrap"
            className={rowClass}
            style={{ paddingLeft: indentOf(depth) }}
        >
            {(dropMode === "before" || dropMode === "after" || dropMode === "child") && (
                <span
                    aria-hidden="true"
                    className={dropMode === "before" ? "tree-drop-line" : "tree-drop-line is-after"}
                    style={{ left: indentOf(dropMode === "child" ? depth + 1 : depth) }}
                />
            )}
            {hasChildren ? (
                <ActionIcon
                    size={TREE_SLOT}
                    variant="transparent"
                    color="gray"
                    tabIndex={-1}
                    onClick={() => toggle(node.id)}
                    aria-label={`Підсторінки «${title}»`}
                    aria-expanded={isOpen}
                >
                    <span className="tree-chevron" data-open={isOpen} aria-hidden="true">
                        <IconChevronRight size={14} />
                    </span>
                </ActionIcon>
            ) : (
                <span className="tree-spacer" style={{ width: TREE_SLOT }} />
            )}
            {/* draggable={false}: the browser must not start its own link drag over the row's pointer drag. tabIndex -1:
                the row is the Tab stop, and Enter on it opens the link. */}
            <Link
                to={`/p/${node.id}`}
                draggable={false}
                tabIndex={-1}
                onClick={onNavigate}
                className={node.icon ? "tree-link has-icon" : "tree-link"}
                title={title}
                aria-current={isActive ? "page" : undefined}
            >
                {node.icon && (
                    <span className="page-emoji" aria-hidden="true">
                        {node.icon}
                    </span>
                )}
                <Text
                    id={titleId}
                    size="sm"
                    component="span"
                    truncate
                    c={node.status === "draft" ? "var(--app-text-faint)" : undefined}
                    fs={node.status === "draft" ? "italic" : undefined}
                >
                    {title}
                </Text>
            </Link>
            {/* Only overdue pages get a dot in the tree; green and neutral states are noise here. */}
            {fresh?.tone === "red" && (
                <Tooltip label={fresh.label} withArrow>
                    <span
                        className="stale-dot"
                        role="img"
                        aria-label={fresh.label}
                        style={{ background: `var(--mantine-color-${fresh.tone}-6)` }}
                    />
                </Tooltip>
            )}
            {canEdit && (
                <button
                    ref={setActivatorNodeRef}
                    type="button"
                    className="tree-grip"
                    title="Перетягніть, щоб перемістити"
                    {...attributes}
                    {...keyboard}
                    // After the spread: dnd-kit gives its handle tabIndex 0. The row's own actions follow the row, so only
                    // the Tab stop's grip and add button are in the Tab order, not those of every row.
                    tabIndex={node.id === tabStopId ? 0 : -1}
                    aria-label={`Перемістити сторінку «${title}»`}
                    data-tree-handle={node.id}
                >
                    <IconGripVertical size={14} stroke={1.8} aria-hidden="true" />
                </button>
            )}
            {canEdit && (
                <Tooltip label="Нова підсторінка" withArrow>
                    <ActionIcon
                        size="sm"
                        variant="subtle"
                        color="gray"
                        className="tree-add"
                        tabIndex={node.id === tabStopId ? 0 : -1}
                        aria-label="Нова підсторінка"
                        onClick={() => openCreate(node.id)}
                    >
                        <IconPlus size={13} />
                    </ActionIcon>
                </Tooltip>
            )}
        </Group>
    );
}
