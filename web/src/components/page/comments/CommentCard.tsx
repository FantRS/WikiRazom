import { memo } from "react";
import { Button, Tooltip } from "@mantine/core";
import { IconCircleCheck, IconCursorText, IconRotate } from "@tabler/icons-react";
import type { CommentDto } from "../../../api";
import { formatDateTime, formatRelative } from "../../../format";
import { ActorName } from "../../Badges";
import { ActorAvatar } from "../../ActorAvatar";

interface CommentCardProps {
    comment: CommentDto;
    /** Edit-level users resolve any comment; others only their own. */
    canResolve: boolean;
    onToggleResolved: (comment: CommentDto) => void;
    /** The quote is no longer in the article: the card says so and the show action is off. */
    anchorMissing?: boolean;
    /** Scrolls the article to the quote and marks it. Absent when the article is not on screen. */
    onShowAnchor?: (comment: CommentDto) => void;
}

/**
 * One comment as a compact card. A comment with an inline anchor shows its quote first, with a way to find it in the text.
 * The resolve action shows on hover and keyboard focus, and always on touch screens. Memoised: while a reader types in the
 * composer the panel renders again, and the cards keep their DOM when their own props have not changed.
 */
export const CommentCard = memo(function CommentCard({
    comment,
    canResolve,
    onToggleResolved,
    anchorMissing = false,
    onShowAnchor,
}: CommentCardProps) {
    return (
        <article className={`comment-card${comment.resolved ? " is-resolved" : ""}`} data-comment-id={comment.id}>
            <ActorAvatar actor={comment.author} size="md" tooltip={null} />
            <div className="comment-card-main">
                {comment.anchor && (
                    <div className="comment-anchor">
                        <p className="comment-anchor-quote">{`«${comment.anchor.quote}»`}</p>
                        <div className="comment-anchor-foot">
                            <Button
                                size="compact-xs"
                                variant="subtle"
                                color="gray"
                                leftSection={<IconCursorText size={13} stroke={1.8} />}
                                disabled={anchorMissing || !onShowAnchor}
                                onClick={() => onShowAnchor?.(comment)}
                            >
                                Показати в тексті
                            </Button>
                            {anchorMissing && <span className="comment-anchor-missing">Фрагмент змінено або видалено</span>}
                        </div>
                    </div>
                )}
                <div className="comment-card-head">
                    <span className="comment-card-author">
                        {/* The avatar already sits at the left edge of the card. */}
                        <ActorName actor={comment.author} size="sm" avatar={false} />
                    </span>
                    <Tooltip label={formatDateTime(comment.createdAt)} withArrow>
                        <time className="comment-card-time" dateTime={comment.createdAt}>
                            {formatRelative(comment.createdAt)}
                        </time>
                    </Tooltip>
                </div>
                <div className="comment-card-body">{comment.body}</div>
                {canResolve && (
                    <div className="comment-card-actions">
                        <Button
                            size="compact-xs"
                            variant="subtle"
                            color="gray"
                            leftSection={comment.resolved ? <IconRotate size={13} /> : <IconCircleCheck size={13} />}
                            onClick={() => onToggleResolved(comment)}
                        >
                            {comment.resolved ? "Відкрити знову" : "Вирішити"}
                        </Button>
                    </div>
                )}
            </div>
        </article>
    );
});
