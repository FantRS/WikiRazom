import { useState } from "react";
import { Button, Group, Loader, SegmentedControl, Switch } from "@mantine/core";
import { api } from "../api";
import { AppPage, EmptyState, ErrorAlert, LoadingLines, PageHeader, Surface } from "../components/Common";
import { NoProposalsIllustration } from "../components/illustrations";
import { ProposalListItem } from "../components/ProposalListItem";
import { useAsync } from "../hooks";
import { notifyError } from "../notify";

const STATUS_FILTERS = [
    { value: "open", label: "Відкриті" },
    { value: "accepted", label: "Прийняті" },
    { value: "rejected", label: "Відхилені" },
    { value: "withdrawn", label: "Відкликані" },
    { value: "all", label: "Усі" },
];

/** Rows per request. More are fetched on demand with "Показати ще", following the server's cursor. */
const PAGE_SIZE = 50;

export function ProposalsPage() {
    const [status, setStatus] = useState<string>("open");
    const [mineOnly, setMineOnly] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);

    const filter = { status: status === "all" ? undefined : status, mine: mineOnly };
    // While a new filter loads, the hook keeps the previous rows: they are dimmed (aria-busy) rather than replaced at once.
    const proposals = useAsync(() => api.listProposalPage({ ...filter, limit: PAGE_SIZE }), [status, mineOnly]);
    const page = proposals.data;
    const list = page?.items ?? [];
    const busy = proposals.loading;

    const showMore = async () => {
        if (!page?.nextCursor) return;
        setLoadingMore(true);
        try {
            const next = await api.listProposalPage({ ...filter, limit: PAGE_SIZE, cursor: page.nextCursor });
            // The filter may have changed while this page was loading: its rows belong to the old list and are dropped.
            proposals.setData((latest) =>
                latest === page ? { items: [...latest.items, ...next.items], nextCursor: next.nextCursor } : latest,
            );
        } catch (error) {
            notifyError(error, "Не вдалося завантажити ще пропозиції");
        } finally {
            setLoadingMore(false);
        }
    };

    return (
        <AppPage>
            <PageHeader
                title="Пропозиції"
                description="Пропозиції змін сторінок і нових сторінок від людей та агентів"
            />

            <div className="filter-bar">
                <div className="segment-scroll">
                    <SegmentedControl value={status} onChange={setStatus} data={STATUS_FILTERS} size="sm" aria-label="Статус пропозицій" />
                </div>
                <div className="filter-bar-end">
                    {busy && <Loader size="xs" aria-label="Оновлюємо список" />}
                    <Switch
                        label="Лише мої"
                        checked={mineOnly}
                        onChange={(event) => setMineOnly(event.currentTarget.checked)}
                    />
                </div>
            </div>

            {proposals.error !== undefined && page === undefined ? (
                <ErrorAlert error={proposals.error} title="Не вдалося завантажити пропозиції" />
            ) : busy && list.length === 0 ? (
                <Surface>
                    <LoadingLines rows={4} />
                </Surface>
            ) : list.length === 0 ? (
                <EmptyState
                    bordered
                    illustration={<NoProposalsIllustration size={144} />}
                    title="Пропозицій немає"
                    description={mineOnly ? "Ваших пропозицій за цим фільтром немає." : "Змінені або нові сторінки з'являться тут."}
                />
            ) : (
                <>
                    <div className="proposal-list" aria-busy={busy}>
                        <Surface flush>
                            {list.map((proposal) => (
                                <ProposalListItem key={proposal.id} proposal={proposal} />
                            ))}
                        </Surface>
                    </div>
                    {page?.nextCursor && (
                        <Group justify="center" mt="md">
                            <Button variant="default" loading={loadingMore} onClick={() => void showMore()}>
                                Показати ще
                            </Button>
                        </Group>
                    )}
                </>
            )}
        </AppPage>
    );
}
