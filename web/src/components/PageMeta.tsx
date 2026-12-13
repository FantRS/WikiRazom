import { useMemo } from "react";
import { Group, Tooltip } from "@mantine/core";
import type { PageDto } from "../api";
import { formatDateTime, formatRelative } from "../format";
import { ActorName, FreshnessBadge } from "./Badges";
import { ActorAvatar } from "./ActorAvatar";
import { readingMinutes } from "./page/pageText";

/**
 * Line under the title: who made the last edit and when, reading time, version, and freshness only when overdue.
 * An agent's edit gets its own plain sentence with the agent's avatar, so readers see at once that no person wrote it.
 */
export function PageMetaLine({ page }: { page: PageDto }) {
    const minutes = useMemo(() => readingMinutes(page.contentMd), [page.contentMd]);
    const byAgent = page.updatedBy.type === "agent";
    const when = (
        <Tooltip label={formatDateTime(page.updatedAt)} withArrow>
            <span>{formatRelative(page.updatedAt)}</span>
        </Tooltip>
    );
    return (
        <div className="page-meta-line">
            {byAgent ? (
                <span className="page-meta-agent">
                    <ActorAvatar actor={page.updatedBy} size="sm" tooltip={null} />
                    <span>
                        Остання правка — агент <span className="page-meta-strong">{page.updatedBy.name}</span> {when}
                    </span>
                </span>
            ) : (
                <Group gap={8} wrap="nowrap" className="page-meta-author">
                    <span>
                        оновив{" "}
                        <span className="page-meta-strong">
                            <ActorName actor={page.updatedBy} size="sm" />
                        </span>{" "}
                        {when}
                    </span>
                </Group>
            )}
            {minutes > 0 && <span className="meta-dot">{minutes} хв читання</span>}
            <span className="meta-dot">Версія {page.version}</span>
            {page.stale && (
                <span className="meta-dot page-meta-fresh">
                    <FreshnessBadge page={page} />
                </span>
            )}
        </div>
    );
}
