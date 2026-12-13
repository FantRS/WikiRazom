/*
 * Where the table prompt goes: right-aligned to the table's top-right corner, 8px above its border; below the table when
 * there is no room above. It never covers text: a position that overlaps a text line or the editor toolbar is skipped, and
 * when neither position is clear the prompt is not shown. Pure geometry, so it is tested without a browser.
 */

export interface Box {
    top: number;
    left: number;
    right: number;
    bottom: number;
}

export interface Size {
    width: number;
    height: number;
}

/** Gap between the prompt and the table border, and the margin kept from the viewport edges, in px. */
export const PROMPT_GAP = 8;

export function placePrompt(table: Box, size: Size, obstacles: readonly Box[], viewport: Size): { top: number; left: number } | null {
    const maxLeft = viewport.width - PROMPT_GAP - size.width;
    // Right edge on the table's right edge; kept inside the viewport on narrow screens.
    const left = Math.max(PROMPT_GAP, Math.min(table.right - size.width, maxLeft));
    const candidates = [table.top - PROMPT_GAP - size.height, table.bottom + PROMPT_GAP];
    for (const top of candidates) {
        const box: Box = { top, left, right: left + size.width, bottom: top + size.height };
        if (top < PROMPT_GAP || box.bottom > viewport.height - PROMPT_GAP) continue;
        if (obstacles.some((obstacle) => overlaps(box, obstacle))) continue;
        return { top, left };
    }
    return null;
}

/** True when the boxes share an area; boxes that only touch do not overlap. */
export function overlaps(a: Box, b: Box): boolean {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Indices of the blocks whose rows reach the band, in document order. `split` is the index of the first block after the
 * table, and the scan reads outward from it in both directions. Blocks come in document order, which is top-to-bottom
 * order in the single-column editor, so each direction stops at the first block wholly beyond the band; the blocks past
 * it are never read. A block with no area (not drawn) is passed over without ending the scan.
 */
export function blocksInBand(count: number, split: number, boxAt: (index: number) => Box, band: Box): number[] {
    const found: number[] = [];
    for (let index = Math.max(0, split); index < count; index += 1) {
        const box = boxAt(index);
        if (!hasArea(box)) continue;
        if (box.top > band.bottom) break;
        if (box.bottom >= band.top) found.push(index);
    }
    for (let index = Math.min(split, count) - 1; index >= 0; index -= 1) {
        const box = boxAt(index);
        if (!hasArea(box)) continue;
        if (box.bottom < band.top) break;
        if (box.top <= band.bottom) found.push(index);
    }
    return found.sort((a, b) => a - b);
}

function hasArea(box: Box): boolean {
    return box.right > box.left && box.bottom > box.top;
}
