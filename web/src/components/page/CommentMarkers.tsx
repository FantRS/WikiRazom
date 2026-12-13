import { useLayoutEffect, useRef, useState } from "react";
import type { CommentAnchor } from "../../api";
import { pluralUk } from "../../format";
import { groupOpenByElement, indexBlocks, locateQuote } from "./commentAnchor";
import { useArticleTick } from "./useArticleTick";

/** Set on the article while it has open comments with a quote: below 1200px it keeps a lane for the markers. */
const HAS_MARKERS_CLASS = "has-comment-anchors";

interface CommentMarkersProps {
    /** The article column. Markers are placed against the blocks their quotes are in. */
    article: HTMLElement | null;
    /** The comments of the page, oldest first. Only open comments with an anchor make markers. */
    comments: readonly { id: string; resolved: boolean; anchor?: CommentAnchor | null }[] | undefined;
    /** Opens the oldest open comment of a block: the card is shown and flashed. */
    onReveal: (commentId: string) => void;
}

interface Marker {
    /** The oldest open comment of the block; also the key of the bubble. */
    firstId: string;
    count: number;
    /** Offset from the top of the marker container, which covers the reading column. */
    top: number;
}

/**
 * A count bubble in the margin beside each block that has open comments: outside the column on wide screens (the gap
 * before the comments rail), at the block's right edge on narrow ones. Positions come from the blocks' boxes and are
 * measured again only on layout events: a resize of the article, an image load, or a change of the comment list.
 */
export function CommentMarkers({ article, comments, onReveal }: CommentMarkersProps) {
    const container = useRef<HTMLDivElement>(null);
    const layoutTick = useArticleTick(article);
    const [markers, setMarkers] = useState<Marker[]>([]);

    // The article reserves its lane for the markers only while it has something to mark.
    const hasOpenAnchors = (comments ?? []).some((comment) => !comment.resolved && !!comment.anchor);
    useLayoutEffect(() => {
        if (!article) return;
        article.classList.toggle(HAS_MARKERS_CLASS, hasOpenAnchors);
        return () => article.classList.remove(HAS_MARKERS_CLASS);
    }, [article, hasOpenAnchors]);

    useLayoutEffect(() => {
        const box = container.current;
        if (!article || !box) return;
        const origin = box.getBoundingClientRect().top;
        // One read of the article's blocks for all the comments of this pass.
        const index = indexBlocks(article);
        const groups = groupOpenByElement(comments ?? [], (anchor) => locateQuote(article, anchor, index)?.block ?? null);
        const next: Marker[] = [...groups].map(([block, group]) => ({
            firstId: group.firstId,
            count: group.count,
            top: block.getBoundingClientRect().top - origin,
        }));
        // Keep the old list when nothing moved, so an unchanged layout does not render again.
        setMarkers((previous) => (sameMarkers(previous, next) ? previous : next));
    }, [article, comments, layoutTick]);

    return (
        <div className="comment-markers" ref={container}>
            {markers.map((marker) => {
                const label = `${marker.count} ${pluralUk(marker.count, "коментар", "коментарі", "коментарів")}`;
                return (
                    <button
                        key={marker.firstId}
                        type="button"
                        className="comment-marker"
                        style={{ top: marker.top }}
                        aria-label={label}
                        title={label}
                        onClick={() => onReveal(marker.firstId)}
                    >
                        {marker.count}
                    </button>
                );
            })}
        </div>
    );
}

function sameMarkers(a: Marker[], b: Marker[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((marker, i) => {
        const other = b[i];
        return marker.firstId === other.firstId && marker.count === other.count && marker.top === other.top;
    });
}
