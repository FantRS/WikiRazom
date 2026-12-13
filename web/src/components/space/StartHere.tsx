import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, Skeleton } from "@mantine/core";
import { IconFileText, IconSettings } from "@tabler/icons-react";
import { api, ApiError, type SpaceDto, type StartHereItemDto, type TreeNode } from "../../api";
import { useAsync } from "../../hooks";
import { ErrorAlert } from "../Common";
import { formatShortTime } from "../home/shortTime";
import { PageEmoji } from "../page/PageEmoji";
import { PinnedPagesModal } from "./PinnedPagesModal";

interface StartHereProps {
    space: SpaceDto;
    /** The space's readable pages, for the picker; undefined while the tree loads or failed. */
    pages: TreeNode[] | undefined;
    /** Why the tree did not load; the picker shows it with a retry. */
    pagesError?: unknown;
    onRetryPages?: () => void;
    /** Who may change the pins (the same rule as the space settings). */
    canEdit: boolean;
    onSaved: (space: SpaceDto) => void;
}

/**
 * "Почніть тут": the pinned pages as cards. A reader with nothing to see gets no block; an editor with nothing pinned gets a
 * short hint and the picker. An older server without the route shows no block at all.
 */
export function StartHere({ space, pages, pagesError, onRetryPages, canEdit, onSaved }: StartHereProps) {
    const pinKey = (space.pinnedPageIds ?? []).join(",");
    const cards = useAsync(() => api.getStartHere(space.id), [space.id, pinKey]);
    const [editing, setEditing] = useState(false);

    if (cards.error instanceof ApiError && cards.error.status === 404) return null;

    const picker = canEdit ? (
        <PinnedPagesModal
            opened={editing}
            onClose={() => setEditing(false)}
            space={space}
            pages={pages}
            pagesError={pagesError}
            onRetryPages={onRetryPages}
            onSaved={onSaved}
        />
    ) : null;
    const openPicker = () => setEditing(true);

    if (cards.data === undefined && cards.error === undefined) {
        return (
            <section className="start-here" aria-busy="true" aria-labelledby="start-here-title">
                <StartHeader title={<h2 id="start-here-title" className="home-block-title">Почніть тут</h2>} canEdit={canEdit} onEdit={openPicker} />
                <ul className="start-grid" aria-hidden>
                    {[0, 1, 2].map((index) => (
                        <li key={index} className="start-card-skeleton">
                            <Skeleton height={14} width="60%" radius="sm" />
                            <Skeleton height={10} mt={10} radius="sm" />
                            <Skeleton height={10} mt={6} width="80%" radius="sm" />
                        </li>
                    ))}
                </ul>
                {picker}
            </section>
        );
    }

    if (cards.data === undefined) {
        return (
            <section className="start-here" aria-labelledby="start-here-title">
                <StartHeader title={<h2 id="start-here-title" className="home-block-title">Почніть тут</h2>} canEdit={canEdit} onEdit={openPicker} />
                <ErrorAlert error={cards.error} title="Не вдалося завантажити «Почніть тут»" />
                {picker}
            </section>
        );
    }

    const items = cards.data;
    if (items.length === 0) {
        if (!canEdit) return null;
        return (
            <div className="start-hint">
                <span className="start-hint-text">Закріпіть сторінки, з яких варто почати</span>
                <Button variant="default" size="sm" leftSection={<IconSettings size={16} stroke={1.7} />} onClick={openPicker}>
                    Налаштувати
                </Button>
                {picker}
            </div>
        );
    }

    return (
        <section className="start-here" aria-labelledby="start-here-title">
            <StartHeader title={<h2 id="start-here-title" className="home-block-title">Почніть тут</h2>} canEdit={canEdit} onEdit={openPicker} />
            <ul className="start-grid">
                {items.map((card) => (
                    <li key={card.id}>
                        <StartCard card={card} />
                    </li>
                ))}
            </ul>
            {picker}
        </section>
    );
}

function StartHeader({ title, canEdit, onEdit }: { title: ReactNode; canEdit: boolean; onEdit: () => void }) {
    return (
        <div className="start-here-head">
            {title}
            {canEdit && (
                <Button variant="subtle" color="gray" size="xs" leftSection={<IconSettings size={14} stroke={1.7} />} onClick={onEdit}>
                    Налаштувати
                </Button>
            )}
        </div>
    );
}

/** One pinned page: its emoji and title, a two-line excerpt, and when it changed. The whole card is the link. */
function StartCard({ card }: { card: StartHereItemDto }) {
    return (
        <Link to={`/p/${card.id}`} className="start-card card-interactive">
            <span className="start-card-head">
                {card.icon ? (
                    <PageEmoji icon={card.icon} />
                ) : (
                    <span className="start-card-glyph" aria-hidden>
                        <IconFileText size={16} stroke={1.6} />
                    </span>
                )}
                <span className="start-card-title">{card.title || "Без назви"}</span>
            </span>
            {card.excerpt && <span className="start-card-excerpt">{card.excerpt}</span>}
            <span className="start-card-meta">
                Оновлено <time dateTime={card.updatedAt}>{formatShortTime(card.updatedAt)}</time>
            </span>
        </Link>
    );
}
