import { useState } from "react";
import { Link } from "react-router-dom";
import { Anchor, Button, Select, Text } from "@mantine/core";
import { IconShieldCheck } from "@tabler/icons-react";
import { api, type PageSummaryDto } from "../api";
import { ActorName, FreshnessBadge } from "../components/Badges";
import { AppPage, EmptyState, ErrorAlert, LoadingLines, PageHeader, Surface } from "../components/Common";
import { AllCaughtUpIllustration } from "../components/illustrations";
import { useSpaceContext } from "../components/SpaceContext";
import { formatDate, pluralUk } from "../format";
import { useAsync } from "../hooks";
import { atLeast } from "../levels";
import { notifyError, notifySuccess } from "../notify";

export function StalePage() {
    const spaces = useAsync(() => api.listSpaces(), []);
    const [spaceId, setSpaceId] = useState<string | null>(null);
    const stale = useAsync(() => api.listStale({ spaceId: spaceId ?? undefined, limit: 200 }), [spaceId]);
    const { bumpTree } = useSpaceContext();
    const [busyId, setBusyId] = useState<string | null>(null);

    const verify = async (page: PageSummaryDto) => {
        setBusyId(page.id);
        try {
            await api.verifyPage(page.id, page.version);
            notifySuccess(`«${page.title || "Сторінку"}» позначено як перевірену`);
            stale.setData((list) => list.filter((item) => item.id !== page.id));
            bumpTree();
        } catch (error) {
            notifyError(error, "Не вдалося позначити перевірку");
        } finally {
            setBusyId(null);
        }
    };

    const list = stale.data ?? [];
    const spaceOptions = (spaces.data ?? []).map((space) => ({ value: space.id, label: space.name }));
    const failed = stale.error !== undefined && stale.data === undefined;

    return (
        <AppPage>
            <PageHeader
                title="Актуалізація"
                description="Сторінки, у яких минув термін перегляду. Найпрострочені спочатку."
            />

            <div className="filter-bar">
                <Select
                    className="filter-select"
                    placeholder="Усі простори"
                    data={spaceOptions}
                    value={spaceId}
                    onChange={setSpaceId}
                    clearable
                    clearButtonProps={{ "aria-label": "Скинути фільтр простору" }}
                    aria-label="Фільтр за простором"
                />
                {stale.data !== undefined && list.length > 0 && (
                    <Text size="sm" c="var(--app-text-muted)">
                        {list.length} {pluralUk(list.length, "сторінка", "сторінки", "сторінок")}
                    </Text>
                )}
            </div>

            {failed ? (
                <ErrorAlert error={stale.error} title="Не вдалося завантажити список" />
            ) : stale.loading && stale.data === undefined ? (
                <Surface>
                    <LoadingLines rows={5} />
                </Surface>
            ) : list.length === 0 ? (
                <EmptyState
                    bordered
                    illustration={<AllCaughtUpIllustration size={144} />}
                    title="Усе актуально"
                    description={spaceId ? "У цьому просторі прострочених сторінок немає." : "Прострочених сторінок немає."}
                />
            ) : (
                <Surface flush>
                    {list.map((page) => (
                        <StaleRow key={page.id} page={page} busy={busyId === page.id} onVerify={() => void verify(page)} />
                    ))}
                </Surface>
            )}
        </AppPage>
    );
}

function StaleRow({ page, busy, onVerify }: { page: PageSummaryDto; busy: boolean; onVerify: () => void }) {
    return (
        <div className="list-row">
            <div className="list-row-body">
                <Link to={`/p/${page.id}`} className="list-row-title" style={{ textDecoration: "none" }}>
                    {page.title || "Без назви"}
                </Link>
                <div className="list-row-meta">
                    <span className="key-chip">{page.spaceKey}</span>
                    <span className="meta-dot">
                        <ActorName actor={page.owner} size="xs" />
                    </span>
                    {page.reviewDueAt && <span className="meta-dot">термін {formatDate(page.reviewDueAt)}</span>}
                </div>
            </div>
            <div className="list-row-end">
                <FreshnessBadge page={page} />
                {atLeast(page.level, "edit") && (
                    <Button size="sm" variant="light" leftSection={<IconShieldCheck size={16} />} loading={busy} onClick={onVerify}>
                        Перевірено
                    </Button>
                )}
                <Anchor component={Link} to={`/p/${page.id}`} size="sm" c="var(--app-text-muted)">
                    Відкрити
                </Anchor>
            </div>
        </div>
    );
}
