import { IconFileText } from "@tabler/icons-react";
import { api } from "../../api";
import { formatDate } from "../../format";
import { useAsync } from "../../hooks";
import { ListRow, LoadingLines, Surface } from "../Common";

const RELATED_LIMIT = 5;

/**
 * "Схожі сторінки" under an article: pages that share tags or words with this one. Hidden when there are none, and
 * when the list cannot be loaded (for example before the endpoint is deployed): it is a convenience, so no alert.
 */
export function RelatedPages({ pageId }: { pageId: string }) {
    const state = useAsync(() => api.relatedPages(pageId, RELATED_LIMIT), [pageId]);
    if (state.error) return null;
    if (!state.data) {
        return (
            <Surface title="Схожі сторінки">
                <LoadingLines rows={3} />
            </Surface>
        );
    }
    if (state.data.length === 0) return null;

    return (
        <Surface title="Схожі сторінки" flush>
            {state.data.map((page) => (
                <ListRow key={page.id} to={`/p/${page.id}`}>
                    <span className="related-row-icon" aria-hidden>
                        <IconFileText size={16} stroke={1.6} />
                    </span>
                    <span className="related-row-text">
                        <span className="related-row-title">{page.title || "Без назви"}</span>
                        <span className="related-row-meta">
                            {page.spaceName} · {formatDate(page.updatedAt)}
                        </span>
                    </span>
                </ListRow>
            ))}
        </Surface>
    );
}
