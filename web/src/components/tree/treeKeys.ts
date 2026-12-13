import { childrenOf, type TreeModel } from "./treeModel";

/** One row the keyboard can reach: a visible page, in the order it is drawn. */
export interface TreeKeyRow {
    id: string;
    /** 1 for the space root, as aria-level counts it. */
    level: number;
    /** The page has children, so the row can be opened and closed. */
    expandable: boolean;
    expanded: boolean;
}

export type TreeKeyAction = { kind: "focus"; id: string } | { kind: "toggle"; id: string } | { kind: "open"; id: string };

/** The rows on screen: every page whose ancestors are all open, in drawing order. */
export function visibleTreeRows(model: TreeModel, expanded: ReadonlySet<string>): TreeKeyRow[] {
    const rows: TreeKeyRow[] = [];
    const walk = (parentId: string | null, level: number) => {
        for (const node of childrenOf(model, parentId)) {
            const expandable = childrenOf(model, node.id).length > 0;
            const open = expandable && expanded.has(node.id);
            rows.push({ id: node.id, level, expandable, expanded: open });
            if (open) walk(node.id, level + 1);
        }
    };
    walk(null, 1);
    return rows;
}

/**
 * What a key does on the row at `index`, following the WAI-ARIA tree pattern: arrows move between visible rows, Right
 * opens a folded row or enters an open one, Left closes an open row or goes to its parent, Home and End go to the ends,
 * Enter opens the page. Returns null for keys the tree does not use, so the browser keeps them.
 */
export function treeKeyAction(rows: readonly TreeKeyRow[], index: number, key: string): TreeKeyAction | null {
    const row = rows[index];
    if (!row) return null;
    switch (key) {
        case "ArrowDown":
            return index + 1 < rows.length ? { kind: "focus", id: rows[index + 1].id } : null;
        case "ArrowUp":
            return index > 0 ? { kind: "focus", id: rows[index - 1].id } : null;
        case "ArrowRight": {
            if (row.expandable && !row.expanded) return { kind: "toggle", id: row.id };
            // An open row's first child is the next row drawn.
            const next = rows[index + 1];
            return row.expandable && next && next.level === row.level + 1 ? { kind: "focus", id: next.id } : null;
        }
        case "ArrowLeft": {
            if (row.expanded) return { kind: "toggle", id: row.id };
            for (let i = index - 1; i >= 0; i--) {
                if (rows[i].level === row.level - 1) return { kind: "focus", id: rows[i].id };
            }
            return null;
        }
        case "Home":
            return { kind: "focus", id: rows[0].id };
        case "End":
            return { kind: "focus", id: rows[rows.length - 1].id };
        case "Enter":
            return { kind: "open", id: row.id };
        default:
            return null;
    }
}
