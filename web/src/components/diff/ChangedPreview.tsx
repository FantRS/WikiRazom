import { useEffect, useMemo, useRef } from "react";
import { Stack } from "@mantine/core";
import "../../styles/diff.css";
import { RichEditor } from "../RichEditor";
import { addedNeedles, isChangedBlock } from "./changedBlocks";

export interface ChangedPreviewProps {
    /** The new version, as Markdown. */
    markdown: string;
    /** Page title; a leading level-1 heading with this text is not shown, as on the page itself. */
    title: string;
    /** Lines the new version added (server diff, op "add"), as Markdown. Blocks that contain them get an accent bar. */
    addedLines: string[];
}

/**
 * The new version rendered read-only, with a left accent bar on the blocks changed by the proposal.
 *
 * The marks are a text match, not a true block diff: a block is marked when its text is an added line, or starts with
 * one (see changedBlocks.ts). Rendered blocks can differ from their Markdown source (tables, merged paragraphs), so a few
 * changes may go unmarked.
 */
export function ChangedPreview({ markdown, title, addedLines }: ChangedPreviewProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const needles = useMemo(() => addedNeedles(addedLines), [addedLines]);

    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const mark = () => {
            root.querySelectorAll<HTMLElement>(".bn-block-content").forEach((block) => {
                block.classList.toggle("md-changed", isChangedBlock(block.textContent ?? "", needles));
            });
        };
        // BlockNote renders the document asynchronously and in bursts of DOM changes, so the marks are applied again at most
        // once per frame. Class changes are not observed, so the observer does not react to its own marks.
        let frame = 0;
        const scheduleMark = () => {
            if (frame !== 0) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                mark();
            });
        };
        mark();
        const observer = new MutationObserver(scheduleMark);
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        return () => {
            observer.disconnect();
            cancelAnimationFrame(frame);
        };
    }, [needles, markdown]);

    return (
        <Stack gap="sm">
            {addedLines.length > 0 && <div className="md-preview-legend">Позначено блоки, змінені в пропозиції</div>}
            <div ref={rootRef} className="page-body md-preview">
                <RichEditor markdown={markdown} editable={false} omitLeadingTitle={title} />
            </div>
        </Stack>
    );
}
