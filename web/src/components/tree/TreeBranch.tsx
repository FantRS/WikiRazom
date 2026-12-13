import { memo, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useDroppable } from "@dnd-kit/core";
import type { TreeNode } from "../../api";
import { TreeRow } from "./TreeRow";
import { useTreeContext, useTreeDrag } from "./TreeContext";
import { TREE_END_ID, childrenOf, indentOf, rowDragOf, type RowDrag } from "./treeModel";

/** The children of one parent, in order; the space root uses parentId null. */
export function TreeLevel({ parentId, depth }: { parentId: string | null; depth: number }) {
    const { model } = useTreeContext();
    const drag = useTreeDrag();
    const siblings = childrenOf(model, parentId);
    return (
        <>
            {siblings.map((node, index) => (
                <TreeItem
                    key={node.id}
                    node={node}
                    depth={depth}
                    position={index + 1}
                    setSize={siblings.length}
                    {...rowDragOf(drag, node.id)}
                />
            ))}
        </>
    );
}

interface TreeItemProps extends RowDrag {
    node: TreeNode;
    depth: number;
    /** 1-based place among the siblings, for aria-posinset. */
    position: number;
    /** Number of siblings, for aria-setsize. */
    setSize: number;
}

/**
 * One row and, while it is open, its children. Memoized on its own props, so during a drag only the rows whose drag
 * state changed render. Levels below an open row read the drag themselves, so their rows still update.
 */
const TreeItem = memo(function TreeItem({ node, depth, position, setSize, isDragged, isInSubtree, dropMode }: TreeItemProps) {
    const { model, expanded } = useTreeContext();
    const hasChildren = childrenOf(model, node.id).length > 0;
    const isOpen = hasChildren && expanded.has(node.id);
    return (
        <>
            <TreeRow
                node={node}
                depth={depth}
                hasChildren={hasChildren}
                isOpen={isOpen}
                position={position}
                setSize={setSize}
                isDragged={isDragged}
                isInSubtree={isInSubtree}
                dropMode={dropMode}
            />
            <AnimatePresence initial={false}>
                {isOpen && (
                    <TreeChildren key={`children-${node.id}`}>
                        <TreeLevel parentId={node.id} depth={depth + 1} />
                    </TreeChildren>
                )}
            </AnimatePresence>
        </>
    );
});

/**
 * Children of an open row: height and fade, 160 ms. Reduced motion skips the tween. Overflow is clipped only while
 * the height moves, so drop lines and grips at the edges of a settled list are not cut off.
 */
function TreeChildren({ children }: { children: ReactNode }) {
    const reduce = useReducedMotion();
    const ref = useRef<HTMLDivElement | null>(null);
    const clip = (on: boolean) => {
        if (ref.current) ref.current.style.overflow = on ? "hidden" : "";
    };
    return (
        <motion.div
            ref={ref}
            role="group"
            className="tree-children"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.16, ease: "easeOut" }}
            onAnimationStart={() => clip(true)}
            onAnimationComplete={() => clip(false)}
        >
            {children}
        </motion.div>
    );
}

/** Drop zone under the last root page: a drop here appends to the space root. */
export function TreeEndZone() {
    const drag = useTreeDrag();
    const { setNodeRef } = useDroppable({ id: TREE_END_ID });
    const plan = drag?.plan ?? null;
    const showLine = plan?.kind === "move" && plan.mode === "end";
    return (
        <div ref={setNodeRef} className="tree-end-zone" aria-hidden="true">
            {showLine && <span className="tree-drop-line is-end" style={{ left: indentOf(0) }} />}
        </div>
    );
}
