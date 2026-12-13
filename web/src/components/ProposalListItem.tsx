import { Badge, Tooltip } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import type { ActorRef, DiffLine, ProposalSummaryDto } from "../api";
import { formatRelative, pluralUk } from "../format";
import { ListRow } from "./Common";
import { ActorAvatar } from "./ActorAvatar";
import { countDiffLines } from "./diff/diffCounts";
import { isOutdated } from "../proposalReview";

export { isOutdated };

export const PROPOSAL_STATUS_LABELS: Record<ProposalSummaryDto["status"], string> = {
    open: "Відкрита",
    accepted: "Прийнято",
    rejected: "Відхилено",
    withdrawn: "Відкликано",
};

const PROPOSAL_STATUS_COLORS: Record<ProposalSummaryDto["status"], string> = {
    open: "brand",
    accepted: "green",
    rejected: "red",
    withdrawn: "gray",
};

const PROPOSAL_KIND_LABELS: Record<ProposalSummaryDto["kind"], string> = {
    edit: "Зміна сторінки",
    create: "Нова сторінка",
};

export function ProposalStatusBadge({ status }: { status: ProposalSummaryDto["status"] }) {
    return (
        <Badge size="sm" variant="light" color={PROPOSAL_STATUS_COLORS[status]}>
            {PROPOSAL_STATUS_LABELS[status]}
        </Badge>
    );
}

export function ProposalKindBadge({ kind }: { kind: ProposalSummaryDto["kind"] }) {
    return (
        <Badge size="sm" variant="outline" color="gray">
            {PROPOSAL_KIND_LABELS[kind]}
        </Badge>
    );
}

export function OutdatedBadge({ proposal }: { proposal: Pick<ProposalSummaryDto, "kind" | "status" | "baseVersion" | "currentVersion"> }) {
    if (!isOutdated(proposal)) return null;
    const note = `Сторінку змінено з v${proposal.baseVersion} до v${proposal.currentVersion}. Перевірте зміни перед прийняттям.`;
    // Focusable, and the tooltip opens on focus too, so the version note reaches keyboard users as it does mouse users.
    return (
        <Tooltip label={note} withArrow multiline w={260} events={{ hover: true, focus: true, touch: true }}>
            <Badge
                size="sm"
                variant="light"
                color="orange"
                leftSection={<IconAlertTriangle size={11} />}
                tabIndex={0}
                aria-label={`Застаріла. ${note}`}
            >
                Застаріла
            </Badge>
        </Tooltip>
    );
}

/** "Запропонував агент Ім'я" or "Запропонував Ім'я", with the author's avatar in front. Explicit about agents on purpose. */
export function ProposedBy({ author }: { author: ActorRef }) {
    return (
        <span className="proposed-by">
            <ActorAvatar actor={author} size="sm" tooltip={null} />
            <span className="proposed-by-text">
                {author.type === "agent" ? "Запропонував агент" : "Запропонував"}{" "}
                <span className="proposed-by-name">{author.name}</span>
            </span>
        </span>
    );
}

/** "+12 −3" from counts already known; the label names the change in words for screen readers and as a tooltip. */
export function DiffCounts({ added, removed, label }: { added: number; removed: number; label: string }) {
    return (
        <span className="diff-stat" role="img" aria-label={label} title={label}>
            <span className="diff-stat-add">+{added}</span>
            <span className="diff-stat-del">−{removed}</span>
        </span>
    );
}

/** Lines added and removed in a proposal, "+12 −3". Counted from the server diff, so it needs the proposal screen's data. */
export function DiffStat({ diff }: { diff: DiffLine[] }) {
    const { added, removed } = countDiffLines(diff);
    return <DiffCounts added={added} removed={removed} label={`Додано рядків: ${added}, видалено: ${removed}`} />;
}

const linesWord = (n: number): string => pluralUk(n, "рядок", "рядки", "рядків");

/** The change size to show: both counts known and the change not empty. An older server sends no counts: nothing is shown. */
function changeSize(p: Pick<ProposalSummaryDto, "addedLines" | "removedLines">): { added: number; removed: number } | null {
    const added = p.addedLines;
    const removed = p.removedLines;
    if (added == null || removed == null || (added === 0 && removed === 0)) return null;
    return { added, removed };
}

/** One proposal as a hairline row; links to the proposal screen. Used in lists of proposals and page tabs. */
export function ProposalListItem({ proposal }: { proposal: ProposalSummaryDto }) {
    const size = changeSize(proposal);
    return (
        <ListRow to={`/proposals/${proposal.id}`}>
            <div className="list-row-body">
                <div className="list-row-title">{proposal.title || "Без назви"}</div>
                {proposal.rationale && <div className="list-row-sub">{proposal.rationale}</div>}
                <div className="list-row-meta">
                    <ProposedBy author={proposal.author} />
                    <span className="meta-dot">{PROPOSAL_KIND_LABELS[proposal.kind]}</span>
                    <span className="meta-dot">{formatRelative(proposal.createdAt)}</span>
                    {size && (
                        <span className="meta-dot">
                            <DiffCounts
                                added={size.added}
                                removed={size.removed}
                                label={`Додано ${size.added} ${linesWord(size.added)}, видалено ${size.removed} ${linesWord(size.removed)}`}
                            />
                        </span>
                    )}
                </div>
            </div>
            <div className="list-row-end">
                <OutdatedBadge proposal={proposal} />
                <ProposalStatusBadge status={proposal.status} />
            </div>
        </ListRow>
    );
}
