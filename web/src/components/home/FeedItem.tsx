import { useState } from "react";
import { Link } from "react-router-dom";
import { Skeleton } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import type { DiscoveryItem } from "../../discovery";
import { formatRelative, pluralUk } from "../../format";
import { stripTitlePrefix } from "../../excerpt";
import { ActorAvatar } from "../ActorAvatar";
import { AgentBadge } from "../Badges";
import { type FeedEntry } from "./groupFeed";
import { formatShortTime } from "./shortTime";
import { withPageIcon } from "../page/PageEmoji";

const dayFormat = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long" });
const dayYearFormat = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "long", year: "numeric" });

export interface FeedGroup {
    key: string;
    label: string;
    items: DiscoveryItem[];
}

/** Calendar-day key in the viewer's local time. */
const dayKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** Splits latest-first changes into "Сьогодні", "Вчора" and calendar days. Unparsable dates go to "Раніше". */
export function groupByDay(items: DiscoveryItem[], now = new Date()): FeedGroup[] {
    const today = dayKey(now);
    const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const groups: FeedGroup[] = [];
    const byKey = new Map<string, FeedGroup>();

    for (const item of items) {
        const date = new Date(item.updatedAt);
        const valid = !Number.isNaN(date.getTime());
        const key = valid ? dayKey(date) : "unknown";
        let group = byKey.get(key);
        if (!group) {
            group = { key, label: valid ? dayLabel(date, now, today, yesterday) : "Раніше", items: [] };
            byKey.set(key, group);
            groups.push(group);
        }
        group.items.push(item);
    }
    return groups;
}

function dayLabel(date: Date, now: Date, today: string, yesterday: string): string {
    const key = dayKey(date);
    if (key === today) return "Сьогодні";
    if (key === yesterday) return "Вчора";
    return date.getFullYear() === now.getFullYear() ? dayFormat.format(date) : dayYearFormat.format(date);
}

/** One change: who made it as an avatar, then the page, an excerpt, and the space badge, the author and the time as meta. */
export function FeedItem({ item }: { item: DiscoveryItem }) {
    const title = item.title || "Без назви";
    const excerpt = stripTitlePrefix(item.excerpt, item.title);
    const actor = item.updatedBy;
    return (
        <Link to={`/p/${item.pageId}`} className="list-row home-feed-row">
            <ActorAvatar actor={actor} size="md" tooltip={null} />
            <div className="home-feed-body">
                <div className="home-feed-title" title={title}>
                    {withPageIcon(item.icon, title)}
                </div>
                {excerpt && <div className="home-feed-excerpt">{excerpt}</div>}
                <div className="home-feed-meta">
                    <span className="home-feed-space" title={item.spaceName}>
                        {item.spaceName}
                    </span>
                    <span className="meta-dot">
                        {actor ? (
                            <>
                                оновив {actor.name}
                                {actor.type === "agent" && (
                                    <>
                                        {" "}
                                        <AgentBadge />
                                    </>
                                )}
                            </>
                        ) : (
                            "оновлено"
                        )}
                    </span>
                    <span className="meta-dot">{formatRelative(item.updatedAt)}</span>
                </div>
            </div>
        </Link>
    );
}

/**
 * Several changes by one author in one space, as one line: the count and the space in the title, the newest time in the
 * meta. The button expands the pages underneath it (aria-expanded), so the list stays short by default.
 */
export function FeedGroupRow({ entry }: { entry: Extract<FeedEntry, { kind: "group" }> }) {
    const [open, setOpen] = useState(false);
    const { actor, items, spaceName } = entry;
    const listId = `${entry.key}-pages`;
    const count = items.length;
    const title = `${actor.name} оновив ${count} ${pluralUk(count, "сторінку", "сторінки", "сторінок")} в «${spaceName}»`;
    return (
        <div className="home-feed-group-entry">
            {/* A button takes phrasing content only, so the text blocks inside are spans (see styles/home-fixes.css). */}
            <button
                type="button"
                className="list-row home-feed-row home-feed-toggle"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setOpen((value) => !value)}
            >
                <ActorAvatar actor={actor} size="md" tooltip={null} />
                <span className="home-feed-body">
                    <span className="home-feed-title" title={title}>
                        {title}
                    </span>
                    <span className="home-feed-meta">
                        <span>{formatRelative(items[0]?.updatedAt)}</span>
                    </span>
                </span>
                <IconChevronDown size={16} stroke={1.7} aria-hidden className={`home-feed-chevron${open ? " is-open" : ""}`} />
            </button>
            <ul id={listId} className="home-feed-sublist" hidden={!open}>
                {items.map((item) => (
                    <li key={item.pageId}>
                        <Link to={`/p/${item.pageId}`} className="home-feed-subrow">
                            <span className="home-feed-subtitle" title={item.title}>
                                {item.title || "Без назви"}
                            </span>
                            <span className="home-feed-subtime">{formatShortTime(item.updatedAt)}</span>
                        </Link>
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** Placeholder rows shaped like FeedItem, so the feed keeps its height while it loads. */
export function FeedSkeleton({ rows = 5 }: { rows?: number }) {
    return (
        <div aria-busy="true">
            {Array.from({ length: rows }, (_, index) => (
                <div key={index} className="list-row home-feed-row" aria-hidden>
                    <Skeleton height={28} width={28} radius="xl" />
                    <div className="home-feed-body">
                        <Skeleton height={13} width={`${58 - index * 4}%`} radius="sm" />
                        <Skeleton height={11} width="84%" radius="sm" mt={6} />
                        <Skeleton height={10} width="36%" radius="sm" mt={6} />
                    </div>
                </div>
            ))}
        </div>
    );
}
