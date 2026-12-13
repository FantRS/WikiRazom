import { IconFileText } from "@tabler/icons-react";

/** The compact label that follows the pointer while a page is dragged. */
export function TreeDragChip({ title }: { title: string }) {
    return (
        <div className="tree-drag-chip">
            <IconFileText size={16} stroke={1.6} aria-hidden="true" />
            <span className="tree-drag-chip-title">{title}</span>
        </div>
    );
}
