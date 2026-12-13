import { Link } from "react-router-dom";
import { Skeleton } from "@mantine/core";
import type { ViewedItem } from "../../discovery";
import { withPageIcon } from "../page/PageEmoji";
import { SpaceIcon } from "../SpaceIcon";
import { formatShortTime } from "./shortTime";

/**
 * A recently opened page as a card: its space's icon and name, the page title, and when it was opened. The card has no
 * progress bar: the API keeps no reading position, so there is nothing to draw.
 */
export function ContinueCard({ item }: { item: ViewedItem }) {
    const title = item.title || "Без назви";
    return (
        <Link to={`/p/${item.pageId}`} className="card-interactive home-continue-card">
            <span className="home-continue-head">
                <SpaceIcon value={item.spaceIcon} size={28} />
                <span className="home-continue-space" title={item.spaceName}>
                    {item.spaceName}
                </span>
            </span>
            <span className="home-continue-title" title={title}>
                {withPageIcon(item.icon, title)}
            </span>
            <span className="home-continue-meta">переглянуто {formatShortTime(item.viewedAt)}</span>
        </Link>
    );
}

/** Placeholder cards at the final card height, so the row does not jump when the pages arrive. */
export function ContinueSkeleton({ count = 4 }: { count?: number }) {
    return (
        <div className="home-continue-row" aria-busy="true">
            {Array.from({ length: count }, (_, index) => (
                <Skeleton key={index} height={108} radius="lg" className="home-continue-skel" />
            ))}
        </div>
    );
}
