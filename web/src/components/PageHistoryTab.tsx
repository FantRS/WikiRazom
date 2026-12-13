import { useState } from "react";
import { Badge, Button, Group, Select, Stack, Text, Timeline, Tooltip } from "@mantine/core";
import { IconArrowBackUp, IconEye, IconHistory } from "@tabler/icons-react";
import { api, type PageDto, type RevisionDto } from "../api";
import { formatDateTime, formatRelative } from "../format";
import { useAsync } from "../hooks";
import { notifyError, notifySuccess } from "../notify";
import { ActorName } from "./Badges";
import { ConfirmModal, EmptyState, ErrorAlert, LoadingLines, Surface } from "./Common";
import { LazyMarkdownDiff } from "./diff/LazyMarkdownDiff";

interface PageHistoryTabProps {
    page: PageDto;
    canEdit: boolean;
    onRestored: (page: PageDto) => void;
}

export function PageHistoryTab({ page, canEdit, onRestored }: PageHistoryTabProps) {
    const revisions = useAsync(() => api.listRevisions(page.id), [page.id, page.version]);
    const list = revisions.data ?? [];

    const [fromOverride, setFromOverride] = useState<string | null>(null);
    const [toOverride, setToOverride] = useState<string | null>(null);
    const [restoreTarget, setRestoreTarget] = useState<RevisionDto | null>(null);
    const [restoring, setRestoring] = useState(false);

    // Default: compare the latest version with the one before it.
    const latest = list[0] ? String(list[0].version) : null;
    const previous = list[1] ? String(list[1].version) : latest;
    const toValue = toOverride ?? latest;
    const fromValue = fromOverride ?? previous;
    const canDiff = fromValue !== null && toValue !== null && fromValue !== toValue;

    // Both texts are needed for the Markdown diff; the server diff is requested only when a text is too large.
    const fromRevision = useAsync(
        canDiff ? () => api.getRevision(page.id, Number(fromValue)) : null,
        [page.id, fromValue, canDiff],
    );
    const toRevision = useAsync(
        canDiff ? () => api.getRevision(page.id, Number(toValue)) : null,
        [page.id, toValue, canDiff],
    );
    const comparisonError = fromRevision.error ?? toRevision.error;
    const comparisonReady =
        fromRevision.data !== undefined && toRevision.data !== undefined && !fromRevision.loading && !toRevision.loading;

    const versionOptions = list.map((rev) => ({
        value: String(rev.version),
        label: `v${rev.version}${rev.title ? ` · ${rev.title}` : ""}`,
    }));

    /** Selects this version and the one before it in the comparison below. */
    const compareWithPrevious = (index: number) => {
        const current = list[index];
        const before = list[index + 1];
        if (!current) return;
        setToOverride(String(current.version));
        setFromOverride(before ? String(before.version) : String(current.version));
        document.getElementById("page-history-compare")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    const restore = async () => {
        if (!restoreTarget) return;
        setRestoring(true);
        try {
            const updated = await api.restoreRevision(page.id, restoreTarget.version);
            notifySuccess(`Відновлено вміст версії v${restoreTarget.version}`);
            setRestoreTarget(null);
            onRestored(updated);
        } catch (error) {
            notifyError(error, "Не вдалося відновити версію");
        } finally {
            setRestoring(false);
        }
    };

    if (revisions.error !== undefined && revisions.data === undefined) {
        return <ErrorAlert error={revisions.error} title="Не вдалося завантажити історію" />;
    }
    if (revisions.loading && revisions.data === undefined) return <LoadingLines rows={3} />;
    if (list.length === 0) return <EmptyState title="Історія порожня" icon={<IconHistory size={24} stroke={1.7} />} />;

    return (
        <Stack gap="lg">
            <Surface title="Версії">
                <Timeline active={list.length} bulletSize={12} lineWidth={2} color="gray">
                    {list.map((rev, index) => {
                        const isCurrent = rev.version === page.version;
                        return (
                            <Timeline.Item
                                key={rev.id}
                                color={isCurrent ? "brand" : "gray"}
                                title={
                                    <div className="history-title">
                                        <span style={{ fontWeight: 600, color: "var(--app-text)" }}>v{rev.version}</span>
                                        {isCurrent && (
                                            <Badge size="sm" variant="light" color="brand">
                                                поточна
                                            </Badge>
                                        )}
                                    </div>
                                }
                            >
                                <div className="history-message">
                                    {rev.message || <Text span size="sm" c="var(--app-text-faint)">без коментаря</Text>}
                                </div>
                                <div className="history-meta">
                                    <ActorName actor={rev.author} size="xs" />
                                    <span className="meta-dot">
                                        <Tooltip label={formatDateTime(rev.createdAt)} withArrow>
                                            <span>{formatRelative(rev.createdAt)}</span>
                                        </Tooltip>
                                    </span>
                                </div>
                                <div className="history-actions">
                                    {index + 1 < list.length && (
                                        <Button
                                            size="compact-sm"
                                            variant="subtle"
                                            color="gray"
                                            leftSection={<IconEye size={14} />}
                                            onClick={() => compareWithPrevious(index)}
                                        >
                                            Показати зміни
                                        </Button>
                                    )}
                                    {canEdit && !isCurrent && (
                                        <Button
                                            size="compact-sm"
                                            variant="subtle"
                                            color="gray"
                                            leftSection={<IconArrowBackUp size={14} />}
                                            onClick={() => setRestoreTarget(rev)}
                                        >
                                            Відновити цю версію
                                        </Button>
                                    )}
                                </div>
                            </Timeline.Item>
                        );
                    })}
                </Timeline>
            </Surface>

            <div id="page-history-compare">
                <Surface title="Порівняння версій">
                    <Stack gap="md">
                        {list.length < 2 ? (
                            <Text size="sm" c="var(--app-text-muted)">
                                Для порівняння потрібно щонайменше дві версії.
                            </Text>
                        ) : (
                            <>
                                <Group align="flex-end" gap="sm" wrap="wrap">
                                    <Select
                                        label="Від версії"
                                        data={versionOptions}
                                        value={fromValue}
                                        onChange={setFromOverride}
                                        allowDeselect={false}
                                        w={240}
                                        maw="100%"
                                    />
                                    <Select
                                        label="До версії"
                                        data={versionOptions}
                                        value={toValue}
                                        onChange={setToOverride}
                                        allowDeselect={false}
                                        w={240}
                                        maw="100%"
                                    />
                                </Group>
                                {!canDiff ? (
                                    <Text size="sm" c="var(--app-text-muted)">
                                        Оберіть різні версії.
                                    </Text>
                                ) : comparisonError !== undefined && !comparisonReady ? (
                                    <ErrorAlert error={comparisonError} title="Не вдалося завантажити версії" />
                                ) : !comparisonReady ? (
                                    <LoadingLines rows={4} />
                                ) : (
                                    <LazyMarkdownDiff
                                        key={`${fromValue}-${toValue}`}
                                        oldText={fromRevision.data?.contentMd ?? ""}
                                        newText={toRevision.data?.contentMd ?? ""}
                                        oldLabel={`v${fromValue}`}
                                        newLabel={`v${toValue}`}
                                        loadFallback={() => api.diff(page.id, Number(fromValue), Number(toValue))}
                                    />
                                )}
                            </>
                        )}
                    </Stack>
                </Surface>
            </div>

            <ConfirmModal
                opened={restoreTarget !== null}
                title="Відновити версію?"
                message={
                    restoreTarget
                        ? `Вміст сторінки буде замінено на вміст версії v${restoreTarget.version}. Поточна версія збережеться в історії.`
                        : ""
                }
                confirmLabel="Відновити"
                color="brand"
                loading={restoring}
                onConfirm={() => void restore()}
                onClose={() => setRestoreTarget(null)}
            />
        </Stack>
    );
}
