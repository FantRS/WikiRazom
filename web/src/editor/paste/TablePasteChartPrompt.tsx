/*
 * The offer after a pasted table: a small floating prompt, with "Перетворити на графік" (the chart editor opens with the
 * table's data, and saving replaces the table with the chart) and "Залишити таблицею". The prompt sits at the table's
 * top-right corner, just above its border, or below the table when there is no room; it never covers text (placement.ts).
 * It hides after TABLE_PROMPT_MS without a choice and while the chart editor is open, and follows the table on scroll.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BlockNoteEditor } from "@blocknote/core";
import { Button, Group, Paper } from "@mantine/core";
import { IconChartBar } from "@tabler/icons-react";
import { ChartEditor } from "../ChartEditor";
import { stringifyChartSpec, type ChartSpec } from "../chartSpec";
import { blocksInBand, overlaps, placePrompt, type Box, type Size } from "./placement";
import type { TablePasteOffer } from "./handler";

type AnyEditor = BlockNoteEditor<any, any, any>;

/** How long the prompt stays on screen without a choice, in ms. */
export const TABLE_PROMPT_MS = 8000;

/** Size of the prompt until it is measured: two small buttons with their padding, in px. */
const FALLBACK_SIZE: Size = { width: 320, height: 36 };
/** Frames to wait for the table to be drawn after a paste. */
const MAX_LOOKUPS = 30;
/** Vertical band around the table in which text lines are checked for overlap, in px. */
const TEXT_BAND = 80;

interface Position {
    top: number;
    left: number;
}

export interface TablePasteChartPromptProps {
    editor: AnyEditor;
    offer: TablePasteOffer | null;
    /** Called when the prompt goes away: after a choice, after the timer, or after the chart is saved. */
    onDone: () => void;
}

export function TablePasteChartPrompt({ editor, offer, onDone }: TablePasteChartPromptProps) {
    const [editing, setEditing] = useState(false);
    const [position, setPosition] = useState<Position | null>(null);
    const doneRef = useRef(onDone);
    doneRef.current = onDone;
    const promptRef = useRef<HTMLDivElement>(null);
    const sizeRef = useRef<Size>(FALLBACK_SIZE);
    const relocateRef = useRef<() => void>(() => undefined);
    const offerId = offer?.id;
    const blockId = offer?.blockId;

    // A new offer starts with the chart editor closed.
    useEffect(() => {
        setEditing(false);
    }, [offerId]);

    // Auto-hide. The timer restarts with each offer and pauses while the chart editor is open.
    useEffect(() => {
        if (offerId === undefined || editing) return;
        const timer = window.setTimeout(() => doneRef.current(), TABLE_PROMPT_MS);
        return () => window.clearTimeout(timer);
    }, [offerId, editing]);

    // Placement: followed while the page scrolls or resizes; hidden while no clear place is on screen.
    useEffect(() => {
        if (blockId === undefined) {
            setPosition(null);
            return;
        }
        let frame = 0;
        let lookups = 0;
        let followFrame = 0;
        const update = () => {
            const next = locate(editor, blockId, sizeRef.current);
            setPosition((previous) => (samePosition(previous, next) ? previous : next));
            // The table is drawn a moment after the paste: look again for a few frames.
            if (!next && lookups < MAX_LOOKUPS) {
                lookups += 1;
                frame = window.requestAnimationFrame(update);
            }
        };
        // A scroll or resize can arrive several times in one frame (one event per scrolling element): the prompt moves once per frame.
        const follow = () => {
            if (followFrame) return;
            followFrame = window.requestAnimationFrame(() => {
                followFrame = 0;
                update();
            });
        };
        relocateRef.current = update;
        update();
        window.addEventListener("scroll", follow, true);
        window.addEventListener("resize", follow);
        return () => {
            window.cancelAnimationFrame(frame);
            window.cancelAnimationFrame(followFrame);
            window.removeEventListener("scroll", follow, true);
            window.removeEventListener("resize", follow);
            relocateRef.current = () => undefined;
        };
    }, [editor, blockId]);

    // The prompt's real size replaces the estimate once it is drawn; the placement is then computed again.
    useLayoutEffect(() => {
        const node = promptRef.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        const known = sizeRef.current;
        if (Math.abs(rect.width - known.width) > 0.5 || Math.abs(rect.height - known.height) > 0.5) {
            sizeRef.current = { width: rect.width, height: rect.height };
            relocateRef.current();
        }
    });

    if (!offer) return null;

    const current = offer;
    const save = (spec: ChartSpec) => {
        const chart = { type: "chart", props: { spec: stringifyChartSpec(spec) } };
        const block = editor.getBlock(current.blockId);
        if (block) {
            editor.replaceBlocks([block], [chart]);
        } else {
            const last = editor.document[editor.document.length - 1];
            if (last) editor.insertBlocks([chart], last, "after");
        }
        setEditing(false);
        doneRef.current();
    };

    return (
        <>
            {!editing &&
                position &&
                createPortal(
                    <Paper
                        ref={promptRef}
                        className="table-paste-prompt"
                        role="group"
                        aria-label="Дії з таблицею"
                        withBorder
                        shadow="md"
                        radius="md"
                        p={4}
                        style={{ position: "fixed", top: position.top, left: position.left }}
                    >
                        <Group gap={4} wrap="nowrap">
                            <Button color="brand" size="xs" leftSection={<IconChartBar size={14} />} onClick={() => setEditing(true)}>
                                Перетворити на графік
                            </Button>
                            <Button variant="subtle" color="gray" size="xs" onClick={() => doneRef.current()}>
                                Залишити таблицею
                            </Button>
                        </Group>
                    </Paper>,
                    document.body,
                )}
            <ChartEditor opened={editing} spec={current.spec} onClose={() => setEditing(false)} onSave={save} />
        </>
    );
}

/** Where the prompt goes for the table of the block, or null when the table is not drawn or no place is clear. */
function locate(editor: AnyEditor, blockId: string, size: Size): Position | null {
    const root = editor.domElement;
    const table = root?.querySelector(`[data-id="${CSS.escape(blockId)}"] table`);
    if (!root || !table) return null;
    const rect = table.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    const tableBox = toBox(rect);
    const band: Box = { top: tableBox.top - TEXT_BAND, left: tableBox.left, right: tableBox.right, bottom: tableBox.bottom + TEXT_BAND };
    const obstacles = textObstacles(root, table, band);
    return placePrompt(tableBox, size, obstacles, { width: window.innerWidth, height: window.innerHeight });
}

/** Boxes of the text lines near the table (other than the table's own), and of the editor toolbar. */
function textObstacles(root: HTMLElement, table: Element, band: Box): Box[] {
    const obstacles: Box[] = [];
    const toolbar = root.querySelector(".editor-toolbar-sticky");
    if (toolbar) obstacles.push(toBox(toolbar.getBoundingClientRect()));
    // The text blocks in document order, without the table's own cells. Only the blocks that reach the band are measured:
    // a long page has hundreds of blocks, and each scroll frame would otherwise read every one of them.
    const blocks = Array.from(root.querySelectorAll(".bn-inline-content")).filter((element) => !table.contains(element));
    const firstAfter = blocks.findIndex((element) => (table.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    const range = document.createRange();
    const boxAt = (index: number) => toBox(blocks[index].getBoundingClientRect());
    for (const index of blocksInBand(blocks.length, firstAfter < 0 ? blocks.length : firstAfter, boxAt, band)) {
        range.selectNodeContents(blocks[index]);
        for (const line of Array.from(range.getClientRects())) {
            if (line.width === 0 || line.height === 0) continue;
            const box = toBox(line);
            if (overlaps(box, band)) obstacles.push(box);
        }
    }
    return obstacles;
}

function toBox(rect: { top: number; left: number; right: number; bottom: number }): Box {
    return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom };
}

function samePosition(a: Position | null, b: Position | null): boolean {
    if (a === null || b === null) return a === b;
    return a.top === b.top && a.left === b.left;
}
