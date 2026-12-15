import { useText } from "../settings/SettingsProvider";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Anchor, Badge, Button, Skeleton } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
    IconClockExclamation,
    IconFileText,
    IconFolderPlus,
    IconGitPullRequest,
    IconHistory,
    IconLayoutGrid,
    IconStar,
    IconStarFilled,
} from "@tabler/icons-react";
import { api, type ProposalSummaryDto, type ReviewDueItem } from "../api";
import { useMe } from "../components/AuthContext";
import { AppPage, EmptyState, ErrorAlert, PageHeader, Surface } from "../components/Common";
import { NoFavoritesIllustration, NoProposalsIllustration } from "../components/illustrations";
import { ContinueCard, ContinueSkeleton } from "../components/home/ContinueCard";
import { FeedGroupRow, FeedItem, FeedSkeleton, groupByDay, type FeedGroup } from "../components/home/FeedItem";
import { groupFeed } from "../components/home/groupFeed";
import { canReview, canReviewSomewhere, greetingFor, hasRows, showProposalsBlock } from "../components/home/homeRules";
import { CompactRow, CompactRowsSkeleton, PageRow, QuietEmpty } from "../components/home/PageRow";
import { StatTile } from "../components/home/StatTile";
import { formatShortTime } from "../components/home/shortTime";
import { isOutdated } from "../components/ProposalListItem";
import { SpaceFormModal } from "../components/SpaceFormModal";
import { useSpaceContext } from "../components/SpaceContext";
import { discovery, useFavorites, type DiscoveryItem, type ViewedItem } from "../discovery";
import { formatRelative, pluralUk } from "../format";
import { type AsyncState, useAsync } from "../hooks";
import { useListMotion } from "../motion/useListMotion";

/** Rows shown by the draft, review and proposal blocks. */
const PREVIEW_COUNT = 5;
/** The feed shows a short list; "Показати ще" reloads it with up to FEED_EXPANDED changes, in place. */
const FEED_PREVIEW = 8;
const FEED_EXPANDED = 30;
const FAVORITES_LIMIT = 8;
/** "Продовжити читання" is one row of cards. */
const CONTINUE_LIMIT = 4;
/** Open proposals read to find the ones this viewer can review; the review list is filtered from them locally. */
const PROPOSALS_FETCH = 100;

export function HomePage() {
    const ui=useText();
    const me = useMe();
    const { bumpTree } = useSpaceContext();
    const spaces = useAsync(() => api.listSpaces(), []);
    const [feedExpanded, setFeedExpanded] = useState(false);
    const feed = useAsync(() => discovery.recentChanges(feedExpanded ? FEED_EXPANDED : FEED_PREVIEW), [feedExpanded]);
    const viewed = useAsync(() => discovery.recentlyViewed(CONTINUE_LIMIT), []);
    const favorites = useFavorites();
    const drafts = useAsync(() => api.listMyDrafts(PREVIEW_COUNT), []);
    const myStale = useAsync(() => api.listMyStale(PREVIEW_COUNT), []);
    // Only those who may review read the open proposals; the spaces say who is an edit-level member, so the read waits for them.
    const reviewRight = canReviewSomewhere(me.isAdmin, spaces.data);
    const proposals = useAsync(reviewRight ? () => api.listProposals({ status: "open", limit: PROPOSALS_FETCH }) : null, [reviewRight]);
    const staleCount = useAsync(() => api.countStale(), []);
    // The admin's counters are not requested for anyone else.
    const proposalCount = useAsync(me.isAdmin ? () => api.countProposals({ status: "open" }) : null, [me.isAdmin]);
    const [createOpened, createHandlers] = useDisclosure(false);

    const now = new Date();

    // The proposals the viewer may review: never their own, and only in spaces where they edit (or everywhere, for an admin).
    const levels = new Map((spaces.data ?? []).map((space) => [space.id, space.level] as const));
    const reviewable = proposals.data?.filter((p) => canReview(p, me, levels));
    const showProposals = showProposalsBlock(reviewRight, reviewable !== undefined, failed(proposals));

    const proposalsDue = reviewable?.length ?? 0;
    const staleDue = staleCount.data ?? 0;

    return (
        <AppPage>
            <div className="home-head">
                <PageHeader
                    eyebrow={todayLabel(now)}
                    title={greetingFor(now)}
                    description={proposalsDue > 0 || staleDue > 0 ? <ActionLine proposals={proposalsDue} stale={staleDue} /> : undefined}
                    actions={
                        me.isAdmin ? (
                            <Button size="sm" variant="default" leftSection={<IconFolderPlus size={16} />} onClick={createHandlers.open}>
                                {ui("Новий простір","New space")}
                            </Button>
                        ) : undefined
                    }
                />
            </div>

            {me.isAdmin && (
                <div className="home-stats">
                    <StatTile
                        label={ui("Простори","Spaces")}
                        icon={<IconLayoutGrid size={18} stroke={1.7} />}
                        value={countValue(spaces, (list) => list.length)}
                    />
                    <StatTile
                        label={ui("Сторінки","Pages")}
                        icon={<IconFileText size={18} stroke={1.7} />}
                        value={countValue(spaces, (list) => list.reduce((sum, space) => sum + space.pageCount, 0))}
                    />
                    <StatTile
                        label={ui("Відкриті пропозиції","Open suggestions")}
                        icon={<IconGitPullRequest size={18} stroke={1.7} />}
                        value={countValue(proposalCount, (n) => n)}
                        to="/proposals"
                    />
                    <StatTile
                        label={ui("Потребують перевірки","Review due")}
                        icon={<IconClockExclamation size={18} stroke={1.7} />}
                        value={countValue(staleCount, (n) => n)}
                        to="/stale"
                    />
                </div>
            )}

            <div className="home-grid">
                <div className="home-main">
                    <section className="home-block--continue" aria-labelledby="home-continue">
                        <div className="home-section-head">
                            <h2 id="home-continue" className="home-section-title">
                                {ui("Продовжити читання","Continue reading")}
                            </h2>
                        </div>
                        <ContinueBody viewed={viewed} />
                    </section>

                    {hasRows(drafts) && (
                        <Surface className="home-block--drafts" title={blockTitle(ui("Мої чернетки","My drafts"))} flush>
                            <DraftsBody items={drafts.data ?? []} />
                        </Surface>
                    )}

                    <Surface className="home-block--feed" title={blockTitle(ui("Нове в моїх просторах","Updates in my spaces"))} flush>
                        <FeedBody feed={feed} />
                        {feed.data !== undefined && feed.data.length > 0 && (
                            <FeedMore
                                expanded={feedExpanded}
                                loading={feedExpanded && feed.loading}
                                failed={feedExpanded && !feed.loading && feed.error !== undefined}
                                canMore={feed.data.length >= FEED_PREVIEW}
                                onMore={() => setFeedExpanded(true)}
                            />
                        )}
                    </Surface>
                </div>

                <div className="home-side">
                    <Surface className="home-block--favorites" title={blockTitle(ui("Обране","Favorites"))} flush>
                        <FavoritesBody favorites={favorites} />
                    </Surface>

                    {hasRows(myStale) && (
                        <Surface className="home-block--stale" title={blockTitle(ui("Мої сторінки, що потребують перевірки","My pages due for review"))} flush>
                            <MineStaleBody items={myStale.data ?? []} />
                        </Surface>
                    )}

                    {showProposals && (
                        <Surface
                            className="home-block--proposals"
                            title={blockTitle("Пропозиції на розгляд")}
                            action={
                                <Anchor component={Link} to="/proposals" size="sm">
                                    {ui("Усі","All")}
                                </Anchor>
                            }
                            flush
                        >
                            <ProposalsBody proposals={proposals} reviewable={reviewable} />
                        </Surface>
                    )}
                </div>
            </div>

            <SpaceFormModal
                opened={createOpened}
                onClose={createHandlers.close}
                onSaved={() => {
                    spaces.reload();
                    // The sidebar's spaces list is keyed on treeRev, so it refetches only when the tree is bumped.
                    bumpTree();
                }}
            />
        </AppPage>
    );
}

/** Today's date in long Ukrainian form, first letter capitalised: "Четвер, 16 жовтня 2026 р.". */
function todayLabel(date: Date): string {
    const text = new Intl.DateTimeFormat("uk-UA", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function blockTitle(text: string): ReactNode {
    return <h2 className="home-block-title">{text}</h2>;
}

/** The one line under the greeting: what waits for the viewer, with links. Shown only when something does. */
function ActionLine({ proposals, stale }: { proposals: number; stale: number }) {
    return (
        <>
            {proposals > 0 && (
                <Anchor component={Link} to="/proposals" size="sm">
                    {`${proposals} ${pluralUk(proposals, "пропозиція", "пропозиції", "пропозицій")} на розгляд`}
                </Anchor>
            )}
            {proposals > 0 && stale > 0 && <span className="meta-dot" aria-hidden />}
            {stale > 0 && (
                <Anchor component={Link} to="/stale" size="sm">
                    {`${stale} ${pluralUk(stale, "сторінка потребує", "сторінки потребують", "сторінок потребують")} перевірки`}
                </Anchor>
            )}
        </>
    );
}

function failed<T>(state: AsyncState<T>): boolean {
    return state.error !== undefined && state.data === undefined;
}

/** A stat value: the count once loaded, a skeleton while loading, a dash when this block failed. */
function countValue<T>(state: AsyncState<T>, count: (data: T) => ReactNode): ReactNode {
    if (state.data !== undefined) return count(state.data);
    if (failed(state)) return "—";
    return <Skeleton height={20} width={40} radius="sm" />;
}

/** A compact row list whose rows animate when they are added, removed or reordered. */
function AnimatedRows({ children }: { children: ReactNode }) {
    const ref = useListMotion<HTMLDivElement>();
    return (
        <div ref={ref} className="home-rows">
            {children}
        </div>
    );
}

function ContinueBody({ viewed }: { viewed: AsyncState<ViewedItem[]> }) {
    if (failed(viewed)) return <QuietEmpty icon={<IconHistory size={16} stroke={1.6} />}>Історія переглядів поки недоступна.</QuietEmpty>;
    if (viewed.data === undefined) return <ContinueSkeleton />;
    if (viewed.data.length === 0) {
        return <QuietEmpty icon={<IconHistory size={16} stroke={1.6} />}>Тут з'являться сторінки, які ви відкривали.</QuietEmpty>;
    }
    return (
        <div className="home-continue-row">
            {viewed.data.map((item) => (
                <ContinueCard key={item.pageId} item={item} />
            ))}
        </div>
    );
}

/** The block is drawn only with rows (see hasRows), so this gets the loaded items. */
function DraftsBody({ items }: { items: DiscoveryItem[] }) {
    const ui=useText();
    return (
        <AnimatedRows>
            {items.slice(0, PREVIEW_COUNT).map((item) => (
                <PageRow
                    key={item.pageId}
                    pageId={item.pageId}
                    title={item.title}
                    icon={item.icon}
                    meta={formatShortTime(item.updatedAt)}
                    end={
                        <Badge variant="light" color="gray" size="sm">
                            {ui("Чернетка","Draft")}</Badge>
                    }
                />
            ))}
        </AnimatedRows>
    );
}

/** The review line of a page: overdue in red, or the time left before its review is due. */
function reviewLabel(page: ReviewDueItem): string {
    return page.stale ? `прострочено ${formatRelative(page.reviewDueAt)}` : `перевірити ${formatRelative(page.reviewDueAt)}`;
}

/** Like DraftsBody: the block is drawn only with rows (see hasRows). */
function MineStaleBody({ items }: { items: ReviewDueItem[] }) {
    return (
        <AnimatedRows>
            {items.slice(0, PREVIEW_COUNT).map((page) => (
                <PageRow
                    key={page.pageId}
                    pageId={page.pageId}
                    title={page.title}
                    meta={<span className={page.stale ? "home-meta-danger" : undefined}>{reviewLabel(page)}</span>}
                />
            ))}
        </AnimatedRows>
    );
}

function FeedBody({ feed }: { feed: AsyncState<DiscoveryItem[]> }) {
    if (failed(feed)) return <QuietEmpty icon={<IconHistory size={16} stroke={1.6} />}>Нещодавні зміни поки недоступні.</QuietEmpty>;
    if (feed.data === undefined) return <FeedSkeleton rows={5} />;
    const groups = groupByDay(feed.data);
    if (groups.length === 0) {
        return <QuietEmpty icon={<IconFileText size={16} stroke={1.6} />}>Змін поки немає. Нові правки з'являться тут.</QuietEmpty>;
    }
    return <FeedGroups groups={groups} />;
}

/** Day groups of the feed. Groups animate when they are added, removed or reordered (auto-animate). */
function FeedGroups({ groups }: { groups: FeedGroup[] }) {
    const ref = useListMotion<HTMLDivElement>();
    return (
        <div ref={ref}>
            {groups.map((group) => (
                <FeedGroupBlock key={group.key} group={group} />
            ))}
        </div>
    );
}

/** One day: its heading, then its changes. Changes of one author in one space within two hours fold into one line. */
function FeedGroupBlock({ group }: { group: FeedGroup }) {
    const rowsRef = useListMotion<HTMLDivElement>();
    const entries = groupFeed(group.items);
    return (
        <div className="home-feed-group">
            <h3 className="home-day">{group.label}</h3>
            <div ref={rowsRef}>
                {entries.map((entry) =>
                    entry.kind === "group" ? (
                        <FeedGroupRow key={entry.key} entry={entry} />
                    ) : (
                        <FeedItem key={entry.key} item={entry.item} />
                    ),
                )}
            </div>
        </div>
    );
}

/** Feed footer: a subtle "Показати ще" that reloads the feed with the longer list, in place. */
function FeedMore({
    expanded,
    loading,
    failed,
    canMore,
    onMore,
}: {
    expanded: boolean;
    loading: boolean;
    failed: boolean;
    canMore: boolean;
    onMore: () => void;
}) {
    const ui=useText();
    if (failed) return <QuietEmpty>Не вдалося завантажити більше змін.</QuietEmpty>;
    if (!canMore || (expanded && !loading)) return null;
    return (
        <div className="home-feed-more">
            <Button size="xs" variant="subtle" color="gray" loading={loading} onClick={onMore}>
                {ui("Показати ще","Show more")}
            </Button>
        </div>
    );
}

function FavoritesBody({ favorites }: { favorites: ReturnType<typeof useFavorites> }) {
    const ui=useText();
    if (favorites.items.length === 0) {
        if (!favorites.loaded) return <CompactRowsSkeleton rows={3} />;
        if (favorites.error) return <QuietEmpty icon={<IconStar size={16} stroke={1.6} />}>Обране поки недоступне.</QuietEmpty>;
        return (
            <div className="ill-compact">
                <EmptyState
                    illustration={<NoFavoritesIllustration size={88} />}
                    title="Обране поки порожнє"
                    description="Позначайте сторінки зірочкою, щоб мати їх під рукою."
                />
            </div>
        );
    }
    return (
        <AnimatedRows>
            {favorites.items.slice(0, FAVORITES_LIMIT).map((item) => (
                <CompactRow
                    key={item.pageId}
                    to={`/p/${item.pageId}`}
                    icon={<IconStarFilled size={16} className="home-star" />}
                    title={item.title || ui("Без назви","Untitled")}
                    meta={item.spaceName}
                />
            ))}
        </AnimatedRows>
    );
}

/** The block is drawn once its list or its error is known (see showProposalsBlock), so there is no loading state here. */
function ProposalsBody({
    proposals,
    reviewable,
}: {
    proposals: AsyncState<ProposalSummaryDto[]>;
    reviewable: ProposalSummaryDto[] | undefined;
}) {
    const ui=useText();
    if (failed(proposals)) {
        return (
            <div className="home-pad">
                <ErrorAlert error={proposals.error} title="Не вдалося завантажити пропозиції" />
            </div>
        );
    }
    if (reviewable === undefined) return null;
    if (reviewable.length === 0) {
        return (
            <div className="ill-compact">
                <EmptyState
                    illustration={<NoProposalsIllustration size={88} />}
                    title="Відкритих пропозицій немає"
                    description="Нові пропозиції з'являтимуться тут."
                />
            </div>
        );
    }
    return (
        <div className="home-rows">
            {reviewable.slice(0, PREVIEW_COUNT).map((proposal) => (
                <CompactRow
                    key={proposal.id}
                    to={`/proposals/${proposal.id}`}
                    icon={<IconGitPullRequest size={16} stroke={1.6} />}
                    title={proposal.title || ui("Без назви","Untitled")}
                    meta={isOutdated(proposal) ? <span className="home-meta-warn">Застаріла</span> : formatShortTime(proposal.createdAt)}
                />
            ))}
        </div>
    );
}
