import { useCallback, useEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { Collapse, SegmentedControl, UnstyledButton } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import { useReducedMotion } from "motion/react";
import { api, type CommentAnchor, type CommentDto } from "../../../api";
import type { AsyncState } from "../../../hooks";
import { useListMotion } from "../../../motion/useListMotion";
import { notifyError } from "../../../notify";
import { useMe } from "../../AuthContext";
import { EmptyState, ErrorAlert, LoadingLines } from "../../Common";
import { NoCommentsIllustration } from "../../illustrations";
import { anchorFound, indexBlocks, type PickedQuote } from "../commentAnchor";
import { useArticleTick } from "../useArticleTick";
import { CommentCard } from "./CommentCard";
import { CommentComposer } from "./CommentComposer";
import type { CommentDraft } from "./commentDraft";

type Filter = "open" | "all";

interface CommentsPanelProps {
    pageId: string;
    canComment: boolean;
    /** Users with edit level can resolve any comment; others only their own. */
    canModerate: boolean;
    /** Comments of the page, loaded by the page screen so the top bar and the panel share one list. */
    comments: AsyncState<CommentDto[]>;
    /** The unsent comment, owned by the page screen so closing the drawer keeps it. */
    draft: CommentDraft;
    onDraftChange: Dispatch<SetStateAction<CommentDraft>>;
    /** Total from the count endpoint. Falls back to the list length. */
    total?: number;
    /** Shows "Коментарі · N" above the filter. The drawer has its own title, so it turns this off. */
    showHeading?: boolean;
    /** Focus target for the comments icon (the rail composer on wide screens, the drawer's composer below 1200px). */
    composerRef?: RefObject<HTMLTextAreaElement | null>;
    className?: string;
    /** The article column: the quotes of comments are looked up in it. Null while the article is not rendered. */
    article?: HTMLElement | null;
    /** The quote the comment being written is attached to (set by a selection). */
    anchor: PickedQuote | null;
    onAnchorChange: Dispatch<SetStateAction<PickedQuote | null>>;
    /** Scrolls the article to a comment's quote and marks it. */
    onShowAnchor?: (anchor: CommentAnchor) => void;
}

/** Whether two sets hold the same ids. Unchanged sets keep the old state, so a check that finds nothing new does not render. */
function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    if (a.size !== b.size) return false;
    for (const id of a) if (!b.has(id)) return false;
    return true;
}

/**
 * Comments of a page for the right rail (wide screens) and the drawer (narrow screens): filter, composer at the top,
 * compact cards, resolved comments collapsed. Permissions follow the page level, as in the former comments tab.
 */
export function CommentsPanel({
    pageId,
    canComment,
    canModerate,
    comments,
    draft,
    onDraftChange,
    total,
    showHeading = true,
    composerRef,
    className,
    article = null,
    anchor,
    onAnchorChange,
    onShowAnchor,
}: CommentsPanelProps) {
    const me = useMe();
    const [filter, setFilter] = useState<Filter>("open");
    const [resolvedOpen, setResolvedOpen] = useState(false);
    const reduceMotion = useReducedMotion();
    // Comments added, resolved or reloaded animate in place (auto-animate; off under reduced motion).
    const listRef = useListMotion<HTMLDivElement>();

    const all = comments.data ?? [];
    const openItems = all.filter((comment) => !comment.resolved);
    const resolvedItems = all.filter((comment) => comment.resolved);
    const count = total ?? all.length;

    // Quotes whose text the article no longer holds. The article changes size when its blocks render, resize or load images,
    // so the check runs again on those events (see useArticleTick), not on a timer.
    const layoutTick = useArticleTick(article);
    const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
    useEffect(() => {
        if (!article) return;
        const anchored = (comments.data ?? []).filter((c) => c.anchor);
        // One read of the article's blocks for all the comments; nothing is read when no comment has an anchor.
        const index = anchored.length > 0 ? indexBlocks(article) : undefined;
        const next = new Set(anchored.filter((c) => c.anchor && !anchorFound(article, c.anchor, index)).map((c) => c.id));
        setMissing((previous) => (sameIds(previous, next) ? previous : next));
    }, [article, comments.data, layoutTick]);

    const canResolve = (comment: CommentDto) => canModerate || (comment.author.type === "user" && comment.author.id === me.id);

    // The list is changed through the updater of setData, so these callbacks do not depend on the list and stay the same
    // while the draft changes (the cards are memoised on their props).
    const setComments = comments.setData;
    const addComment = async (text: string) => {
        const quoted = anchor;
        const created = await api.addComment(pageId, text, quoted?.anchor);
        if (comments.data === undefined) {
            // Nothing is loaded yet, so the load under way may predate the comment: the list is fetched again, after the POST.
            try {
                setComments(await api.listComments(pageId));
            } catch (error) {
                notifyError(error, "Не вдалося оновити коментарі");
            }
        } else {
            // The server's copy of the comment goes into the list; a comment already there is not added twice.
            setComments((list) => (list.some((item) => item.id === created.id) ? list : [...list, created]));
        }
        // The quote goes with the comment it was sent with; a different quote chosen meanwhile stays.
        if (quoted) onAnchorChange((current) => (current === quoted ? null : current));
    };

    // Read through a ref, so a new callback from the page does not renew the cards' props.
    const showAnchorRef = useRef(onShowAnchor);
    useEffect(() => {
        showAnchorRef.current = onShowAnchor;
    }, [onShowAnchor]);
    const showQuote = useCallback((comment: CommentDto) => {
        if (comment.anchor) showAnchorRef.current?.(comment.anchor);
    }, []);

    const toggleResolved = useCallback(
        async (comment: CommentDto) => {
            try {
                const updated = await api.resolveComment(comment.id, !comment.resolved);
                // Patch the latest list, not the snapshot from this render: another toggle or a reload may have landed meanwhile.
                setComments((latest) => latest.map((item) => (item.id === updated.id ? updated : item)));
            } catch (error) {
                notifyError(error, "Не вдалося змінити статус коментаря");
            }
        },
        [setComments],
    );

    const renderCard = (comment: CommentDto) => (
        <CommentCard
            key={comment.id}
            comment={comment}
            canResolve={canResolve(comment)}
            onToggleResolved={toggleResolved}
            anchorMissing={missing.has(comment.id)}
            onShowAnchor={onShowAnchor ? showQuote : undefined}
        />
    );

    let body: ReactNode;
    if (comments.error !== undefined && comments.data === undefined) {
        body = <ErrorAlert error={comments.error} title="Не вдалося завантажити коментарі" />;
    } else if (comments.loading && comments.data === undefined) {
        body = <LoadingLines rows={3} />;
    } else if (all.length === 0) {
        body = (
            <div className="ill-compact">
                <EmptyState
                    illustration={<NoCommentsIllustration size={88} />}
                    title="Поки без коментарів"
                    description="Почніть обговорення."
                />
            </div>
        );
    } else {
        body = (
            <>
                <div className="comment-list" ref={listRef}>
                    {openItems.map(renderCard)}
                </div>
                {openItems.length === 0 && <p className="comments-empty">Усі коментарі вирішено.</p>}
                {filter === "all" && resolvedItems.length > 0 && (
                    <div className="comment-resolved">
                        <UnstyledButton
                            type="button"
                            className="comment-resolved-toggle"
                            aria-expanded={resolvedOpen}
                            onClick={() => setResolvedOpen((value) => !value)}
                        >
                            Вирішені ({resolvedItems.length})
                            <IconChevronDown size={14} stroke={1.8} aria-hidden className={`comment-resolved-chevron${resolvedOpen ? " is-open" : ""}`} />
                        </UnstyledButton>
                        <Collapse expanded={resolvedOpen} transitionDuration={reduceMotion ? 0 : 200}>
                            <div className="comment-list is-resolved">{resolvedItems.map(renderCard)}</div>
                        </Collapse>
                    </div>
                )}
            </>
        );
    }

    return (
        <section className={`comments-panel${className ? ` ${className}` : ""}`} aria-label="Коментарі">
            <div className="comments-panel-head">
                {showHeading ? (
                    <h2 className="comments-title">
                        Коментарі · <span className="comments-title-count">{count}</span>
                    </h2>
                ) : (
                    <span />
                )}
                <SegmentedControl
                    size="xs"
                    value={filter}
                    onChange={(value) => setFilter(value === "all" ? "all" : "open")}
                    data={[
                        { value: "open", label: "Відкриті" },
                        { value: "all", label: "Усі" },
                    ]}
                    aria-label="Фільтр коментарів"
                />
            </div>

            {canComment ? (
                <div className="comments-composer-wrap">
                    <CommentComposer
                        draft={draft}
                        onDraftChange={onDraftChange}
                        onSubmit={addComment}
                        inputRef={composerRef}
                        anchor={anchor}
                        onRemoveAnchor={() => onAnchorChange(null)}
                    />
                </div>
            ) : (
                <p className="comments-locked">Коментувати можна з рівнем доступу «Коментування» і вище.</p>
            )}

            <div className="comments-scroll">{body}</div>
        </section>
    );
}
