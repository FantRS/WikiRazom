import { useMemo } from "react";
import { Link } from "react-router-dom";
import { IconChevronRight, IconFileText } from "@tabler/icons-react";
import { api } from "../api";
import { useAsync } from "../hooks";
import { pluralUk } from "../format";
import { useSpaceContext } from "./SpaceContext";
import { childCards } from "./childPagesModel";

/** Cards for the direct children of a page, under its body: the wiki's "what to read next". Hidden when there are none. */
export function ChildPages({ spaceId, pageId }: { spaceId: string; pageId: string }) {
    const { treeRev } = useSpaceContext();
    const tree = useAsync(() => api.getTree(spaceId), [spaceId, treeRev]);
    const cards = useMemo(() => childCards(tree.data ?? [], pageId), [tree.data, pageId]);
    if (cards.length === 0) return null;

    return (
        <section className="child-pages" aria-labelledby="child-pages-title">
            <h2 id="child-pages-title" className="child-pages-title">
                Підсторінки <span className="child-pages-count">{cards.length}</span>
            </h2>
            <div className="child-pages-grid">
                {cards.map(({ node: child, grandchildCount: count }) => {
                    return (
                        <Link key={child.id} to={`/p/${child.id}`} className="child-page-card card-interactive">
                            <span className="child-page-icon" aria-hidden>
                                <IconFileText size={18} stroke={1.7} />
                            </span>
                            <span className="child-page-text">
                                <span className="child-page-title">{child.title || "Без назви"}</span>
                                <span className="child-page-meta">
                                    {child.status === "draft"
                                        ? "Чернетка"
                                        : count > 0
                                          ? `${count} ${pluralUk(count, "підсторінка", "підсторінки", "підсторінок")}`
                                          : "Сторінка"}
                                </span>
                            </span>
                            <IconChevronRight size={16} className="child-page-chevron" aria-hidden />
                        </Link>
                    );
                })}
            </div>
        </section>
    );
}
