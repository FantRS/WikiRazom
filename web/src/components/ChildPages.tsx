import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconChevronRight, IconFileText } from "@tabler/icons-react";
import { useText } from "../settings/SettingsProvider";
import { pluralUk } from "../format";
import { useSpaceContext } from "./SpaceContext";
import { childCards } from "./childPagesModel";

/** Cards for the direct children of a page, under its body: the wiki's "what to read next". Hidden when there are none. */
export function ChildPages({ spaceId, pageId }: { spaceId: string; pageId: string }) {
    const { treeCache } = useSpaceContext();
    const nodes = treeCache?.spaceId === spaceId ? treeCache.nodes : undefined;
    const cards = useMemo(() => nodes ? childCards(nodes, pageId) : [], [nodes, pageId]);
    const ui = useText();
    const [limit, setLimit] = useState(12);
    const grid = useRef<HTMLDivElement>(null);
    const more = Math.min(12, cards.length - limit);
    if (cards.length === 0) return null;

    return (
        <section className="child-pages" aria-labelledby="child-pages-title">
            <h2 id="child-pages-title" className="child-pages-title">
                {ui("Підсторінки", "Subpages")} <span className="child-pages-count">{cards.length}</span>
            </h2>
            <div className="child-pages-grid" ref={grid} id="child-page-links">
                {cards.slice(0, limit).map(({ node: child, grandchildCount: count }) => {
                    return (
                        <Link key={child.id} to={`/p/${child.id}`} className="child-page-card card-interactive">
                            <span className="child-page-icon" aria-hidden>
                                <IconFileText size={18} stroke={1.7} />
                            </span>
                            <span className="child-page-text">
                                <span className="child-page-title" title={child.title}>{child.title || "Без назви"}</span>
                                <span className="child-page-meta">
                                    {child.status === "draft"
                                        ? "Чернетка"
                                        : count > 0
                                          ? `${count} ${ui(pluralUk(count, "підсторінка", "підсторінки", "підсторінок"), count === 1 ? "subpage" : "subpages")}`
                                          : "Сторінка"}
                                </span>
                            </span>
                            <IconChevronRight size={16} className="child-page-chevron" aria-hidden />
                        </Link>
                    );
                })}
            </div>
            {more > 0 && (
                <button type="button" className="child-pages-more" aria-controls="child-page-links"
                    onClick={() => {
                        setLimit(limit + more);
                        requestAnimationFrame(() => grid.current?.querySelectorAll("a")[limit]?.focus());
                    }}>
                    {ui("Показати ще", "Show more")} ({more})
                </button>
            )}
        </section>
    );
}
