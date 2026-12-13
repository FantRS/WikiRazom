import { Link } from "react-router-dom";
import { IconArrowLeft, IconArrowRight } from "@tabler/icons-react";
import { discovery, type PageNeighbour } from "../../discovery";
import { useAsync } from "../../hooks";
import { useSpaceContext } from "../SpaceContext";

/**
 * Previous and next page in tree order, after the child pages. Hidden when there are neither, and when the
 * request fails (for example while the endpoint is not deployed): navigation is a convenience, not content.
 */
export function PageNeighbours({ pageId }: { pageId: string }) {
    const { treeRev } = useSpaceContext();
    const state = useAsync(() => discovery.neighbours(pageId), [pageId, treeRev]);
    const previous = state.error ? null : (state.data?.previous ?? null);
    const next = state.error ? null : (state.data?.next ?? null);
    if (!previous && !next) return null;

    return (
        <nav className="page-neighbours" aria-label="Попередня і наступна сторінка">
            {previous && <NeighbourCard direction="prev" page={previous} />}
            {next && <NeighbourCard direction="next" page={next} />}
        </nav>
    );
}

function NeighbourCard({ direction, page }: { direction: "prev" | "next"; page: PageNeighbour }) {
    const isPrev = direction === "prev";
    const arrow = isPrev ? <IconArrowLeft size={14} stroke={1.8} aria-hidden /> : <IconArrowRight size={14} stroke={1.8} aria-hidden />;
    return (
        <Link to={`/p/${page.pageId}`} className={`page-neighbour card-interactive is-${direction}`}>
            <span className="page-neighbour-label">
                {isPrev ? arrow : null}
                {isPrev ? "Попередня" : "Наступна"}
                {isPrev ? null : arrow}
            </span>
            <span className="page-neighbour-title">{page.title || "Без назви"}</span>
        </Link>
    );
}
