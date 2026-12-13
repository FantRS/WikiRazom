import { memo, useCallback, useMemo, useState } from "react";
import { Badge, Button, Drawer, Group, Modal, Select, Stack, Text, TextInput } from "@mantine/core";
import { IconEyeOff, IconFileText, IconFolder, IconInfoCircle, IconSearch } from "@tabler/icons-react";
import { api, type AgentDto, type GrantDto, type Level, type SpaceDto, type TreeNode } from "../../api";
import { atLeast } from "../../levels";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess } from "../../notify";
import { EmptyState, ErrorAlert, LoadingLines } from "../Common";
import { type Kind, type Loaded, type Resolved, type Row, resolve, withGrant, withKeyBusy } from "./agentAccessModel";

/** Agent-facing level names. "none" is the explicit deny that hides a node and its subtree. */
export const AGENT_LEVEL_LABELS: Record<Level, string> = {
    none: "Немає доступу",
    read: "Читання",
    comment: "Коментування",
    propose: "Пропозиції",
    edit: "Редагування",
    admin: "Адміністрування",
};

/** Levels an agent can hold on a node (admin is never granted to an agent). */
export const AGENT_LEVELS: readonly Level[] = ["none", "read", "comment", "propose", "edit"];

const LEVEL_SELECT = AGENT_LEVELS.map((level) => ({ value: level, label: AGENT_LEVEL_LABELS[level] }));
const INHERIT = "inherit";
const GRANT_SELECT = [{ value: INHERIT, label: "Успадкувати" }, ...LEVEL_SELECT];
const SPACE_GRANT_SELECT = AGENT_LEVELS.filter((level) => level !== "none").map((level) => ({ value: level, label: AGENT_LEVEL_LABELS[level] }));

/** Loads the spaces, each space's page tree, and the agent's grants. One request per space, plus one for the grants. */
async function loadAccess(agentId: string): Promise<Loaded> {
    const spaces = await api.listSpaces();
    const trees = await Promise.all(spaces.map((space) => api.getTree(space.id)));
    const rows: Row[] = [];
    const nodes: { space: SpaceDto; tree: TreeNode[] }[] = spaces.map((space, i) => ({ space, tree: trees[i] ?? [] }));

    for (const { space, tree } of nodes) {
        const spaceKey = `space:${space.id}`;
        rows.push({ key: spaceKey, kind: "space", id: space.id, spaceId: space.id, spaceName: space.name, title: space.name, depth: 0, parentKey: null });
        const ids = new Set(tree.map((n) => n.id));
        const children = new Map<string | null, TreeNode[]>();
        for (const node of tree) {
            // A page whose parent is not in the tree is shown at the top of its space.
            const parent = node.parentId && ids.has(node.parentId) ? node.parentId : null;
            const list = children.get(parent) ?? [];
            list.push(node);
            children.set(parent, list);
        }
        const walk = (parentId: string | null, parentKey: string, depth: number): void => {
            for (const node of (children.get(parentId) ?? []).slice().sort((a, b) => a.position - b.position)) {
                const key = `page:${node.id}`;
                rows.push({ key, kind: "page", id: node.id, spaceId: space.id, spaceName: space.name, title: node.title || "Без назви", depth, parentKey });
                walk(node.id, key, depth + 1);
            }
        };
        walk(null, spaceKey, 1);
    }

    // One request for every grant of this agent, with its resource; no per-node calls.
    const mine = await api.listPrincipalGrants("agent", agentId);
    const grants: Record<string, GrantDto> = {};
    for (const g of mine) grants[`${g.resourceType}:${g.resourceId}`] = g;
    return { spaces, rows, grants };
}

export function AgentAccessDrawer({ agent, onClose }: { agent: AgentDto; onClose: () => void }) {
    const access = useAsync(() => loadAccess(agent.id), [agent.id]);
    const { setData: setAccessData } = access;
    const [query, setQuery] = useState("");
    const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
    const [spaceModal, setSpaceModal] = useState(false);
    const [hideModal, setHideModal] = useState(false);

    const data = access.data;
    const resolved = useMemo(() => (data ? resolve(data.rows, data.grants) : new Map<string, Resolved>()), [data]);
    // Titles by row key, so a row can name the grant it inherits from without scanning every row.
    const titles = useMemo(() => new Map((data?.rows ?? []).map((row): [string, string] => [row.key, row.title])), [data]);

    const needle = query.trim().toLocaleLowerCase("uk");
    const visibleKeys = useMemo(() => {
        if (!data) return new Set<string>();
        if (!needle) return new Set(data.rows.map((r) => r.key));
        const keep = new Set<string>();
        for (const row of data.rows) {
            if (!row.title.toLocaleLowerCase("uk").includes(needle)) continue;
            // Keep the match together with its ancestors, so it stays inside its tree.
            let cur: string | null = row.key;
            while (cur && !keep.has(cur)) {
                keep.add(cur);
                cur = resolved.get(cur)?.parentKey ?? null;
            }
        }
        return keep;
    }, [data, needle, resolved]);

    const spacesWithAccess = data ? data.spaces.filter((s) => atLeast(resolved.get(`space:${s.id}`)?.level ?? "none", "read")).length : 0;
    const pagesWithAccess = data ? data.rows.filter((r) => r.kind === "page" && atLeast(resolved.get(r.key)?.level ?? "none", "read")).length : 0;

    // An updater runs on the latest loaded access, so responses that arrive out of order each keep their own change.
    const setGrant = useCallback(
        (key: string, grant: GrantDto | null) => setAccessData((latest: Loaded) => withGrant(latest, key, grant)),
        [setAccessData],
    );
    const setBusy = useCallback((key: string, isBusy: boolean) => setBusyKeys((prev) => withKeyBusy(prev, key, isBusy)), []);

    // Stable across renders, so memoized rows skip re-rendering when only the query or another row changes.
    const changeRow = useCallback(
        async (row: Resolved, value: string) => {
            setBusy(row.key, true);
            try {
                if (value === INHERIT) {
                    if (row.explicitGrantId) await api.removeGrant(row.explicitGrantId);
                    setGrant(row.key, null);
                    notifySuccess(`«${row.title}»: право успадковується`);
                } else {
                    const grant = await api.setGrant({
                        resourceType: row.kind,
                        resourceId: row.id,
                        principalType: "agent",
                        principalId: agent.id,
                        level: value as Level,
                    });
                    setGrant(row.key, grant);
                    notifySuccess(`«${row.title}»: ${AGENT_LEVEL_LABELS[value as Level]}`);
                }
            } catch (error) {
                notifyError(error, "Не вдалося змінити доступ");
            } finally {
                setBusy(row.key, false);
            }
        },
        [agent.id, setBusy, setGrant],
    );

    const applyQuick = async (kind: Kind, id: string, level: Level) => {
        const grant = await api.setGrant({ resourceType: kind, resourceId: id, principalType: "agent", principalId: agent.id, level });
        setGrant(`${kind}:${id}`, grant);
        notifySuccess(level === "none" ? "Сторінку приховано" : `Доступ надано: ${AGENT_LEVEL_LABELS[level]}`);
    };

    return (
        <Drawer
            opened
            onClose={onClose}
            position="right"
            size="lg"
            padding="lg"
            radius="lg"
            title={`Доступ агента: ${agent.name}`}
            className="agent-access-drawer"
        >
            <Stack gap="md">
                <div className="aa-explain">
                    <IconInfoCircle size={16} stroke={1.8} aria-hidden />
                    <Text size="sm" c="var(--app-text-muted)">
                        Агент не бачить нічого без явного доступу. «Немає доступу» приховує сторінку з усіма підсторінками. Права,
                        які агент отримує через групи, тут не показані.
                    </Text>
                </div>

                {data && (
                    <Group gap={8} className="aa-chips" aria-live="polite">
                        <Badge variant="light" color="gray" size="md">
                            {`Просторів: ${spacesWithAccess} з ${data.spaces.length}`}
                        </Badge>
                        <Badge variant="light" color="brand" size="md">
                            {`Сторінок видно агенту: ${pagesWithAccess}`}
                        </Badge>
                    </Group>
                )}

                <div className="aa-actions">
                    <Button variant="default" size="sm" leftSection={<IconFolder size={16} />} disabled={!data} onClick={() => setSpaceModal(true)}>
                        Дати доступ до простору
                    </Button>
                    <Button variant="default" size="sm" leftSection={<IconEyeOff size={16} />} disabled={!data} onClick={() => setHideModal(true)}>
                        Сховати сторінку
                    </Button>
                </div>

                <TextInput
                    size="sm"
                    placeholder="Пошук простору чи сторінки"
                    leftSection={<IconSearch size={16} />}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    aria-label="Пошук простору чи сторінки"
                    disabled={!data}
                />

                {access.error !== undefined && access.data === undefined ? (
                    <ErrorAlert error={access.error} title="Не вдалося завантажити доступи" />
                ) : access.loading && access.data === undefined ? (
                    <LoadingLines rows={4} />
                ) : !data || data.spaces.length === 0 ? (
                    <EmptyState title="Просторів ще немає" description="Створіть простір, щоб видати агенту доступ." />
                ) : (
                    <ul className="aa-tree" aria-label="Дерево доступу агента">
                        {data.rows
                            .filter((row) => visibleKeys.has(row.key))
                            .map((row) => {
                                const r = resolved.get(row.key);
                                if (!r) return null;
                                return (
                                    <AccessRow
                                        key={row.key}
                                        row={r}
                                        sourceTitle={r.sourceKey ? (titles.get(r.sourceKey) ?? null) : null}
                                        busy={busyKeys.has(row.key)}
                                        onChange={changeRow}
                                    />
                                );
                            })}
                        {needle && visibleKeys.size === 0 && (
                            <li className="aa-empty">
                                <Text size="sm" c="var(--app-text-faint)">
                                    Нічого не знайдено
                                </Text>
                            </li>
                        )}
                    </ul>
                )}
            </Stack>

            {data && (
                <GrantSpaceModal
                    opened={spaceModal}
                    onClose={() => setSpaceModal(false)}
                    spaces={data.spaces}
                    onSave={async (spaceId, level) => {
                        await applyQuick("space", spaceId, level);
                        setSpaceModal(false);
                    }}
                />
            )}
            {data && (
                <HidePageModal
                    opened={hideModal}
                    onClose={() => setHideModal(false)}
                    pages={data.rows.filter((r) => r.kind === "page")}
                    onSave={async (pageId) => {
                        await applyQuick("page", pageId, "none");
                        setHideModal(false);
                    }}
                />
            )}
        </Drawer>
    );
}

function AccessRowView({
    row,
    sourceTitle,
    busy,
    onChange,
}: {
    row: Resolved;
    sourceTitle: string | null;
    busy: boolean;
    onChange: (row: Resolved, value: string) => void;
}) {
    const value = row.explicitLevel ?? INHERIT;
    const hidden = row.explicitLevel === "none";
    return (
        <li
            className={`aa-row is-${row.kind}${hidden ? " is-hidden" : ""}${row.explicitLevel ? "" : " is-inherited"}`}
            style={{ paddingLeft: 12 + row.depth * 20 }}
        >
            <span className="aa-icon" aria-hidden>
                {row.kind === "space" ? <IconFolder size={16} stroke={1.8} /> : <IconFileText size={16} stroke={1.8} />}
            </span>
            <div className="aa-main">
                <div className="aa-title">{row.title}</div>
                <AccessState row={row} sourceTitle={sourceTitle} />
            </div>
            <Select
                className="aa-level"
                size="xs"
                data={GRANT_SELECT}
                value={value}
                allowDeselect={false}
                disabled={busy}
                aria-label={`Рівень для «${row.title}»`}
                onChange={(next) => {
                    if (next && next !== value) onChange(row, next);
                }}
            />
        </li>
    );
}

const AccessRow = memo(AccessRowView);

/** Explicit grants read as badges; inherited levels are faded and name the grant they come from. */
function AccessState({ row, sourceTitle }: { row: Resolved; sourceTitle: string | null }) {
    if (row.explicitLevel === "none") {
        return (
            <Group gap={6} wrap="nowrap">
                <Badge variant="light" color="red" size="sm">
                    Приховано
                </Badge>
                <Text size="xs" c="var(--app-text-faint)">
                    явна заборона для піддерева
                </Text>
            </Group>
        );
    }
    if (row.explicitLevel) {
        return (
            <Badge variant="light" color="brand" size="sm">
                {AGENT_LEVEL_LABELS[row.explicitLevel]}
            </Badge>
        );
    }
    const origin = sourceTitle ? `успадковано від «${sourceTitle}»` : "немає явного права";
    return (
        <Text size="xs" className="aa-inherited" c="var(--app-text-faint)">
            {AGENT_LEVEL_LABELS[row.level]} · {origin}
        </Text>
    );
}

function GrantSpaceModal({
    opened,
    onClose,
    spaces,
    onSave,
}: {
    opened: boolean;
    onClose: () => void;
    spaces: SpaceDto[];
    onSave: (spaceId: string, level: Level) => Promise<void>;
}) {
    const [spaceId, setSpaceId] = useState<string | null>(null);
    const [level, setLevel] = useState<Level>("read");
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        if (!spaceId) return;
        setBusy(true);
        try {
            await onSave(spaceId, level);
            setSpaceId(null);
        } catch (error) {
            notifyError(error, "Не вдалося надати доступ");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Дати доступ до простору" centered radius="lg" size="md">
            <Stack gap="md">
                <Select
                    label="Простір"
                    placeholder="Оберіть простір"
                    data={spaces.map((s) => ({ value: s.id, label: s.name }))}
                    value={spaceId}
                    onChange={setSpaceId}
                    searchable
                    nothingFoundMessage="Простір не знайдено"
                    data-autofocus
                />
                <Select
                    label="Рівень"
                    description="Діє на весь простір, крім сторінок, де право вже змінено"
                    data={SPACE_GRANT_SELECT}
                    value={level}
                    onChange={(value) => value && setLevel(value as Level)}
                    allowDeselect={false}
                />
                <Group justify="flex-end" gap="xs" mt="xs">
                    <Button variant="default" onClick={onClose} disabled={busy}>
                        Скасувати
                    </Button>
                    <Button onClick={() => void submit()} loading={busy} disabled={!spaceId}>
                        Надати доступ
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}

function HidePageModal({
    opened,
    onClose,
    pages,
    onSave,
}: {
    opened: boolean;
    onClose: () => void;
    pages: Row[];
    onSave: (pageId: string) => Promise<void>;
}) {
    const [pageId, setPageId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        if (!pageId) return;
        setBusy(true);
        try {
            await onSave(pageId);
            setPageId(null);
        } catch (error) {
            notifyError(error, "Не вдалося сховати сторінку");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Сховати сторінку" centered radius="lg" size="md">
            <Stack gap="md">
                <Text size="sm" c="var(--app-text-muted)">
                    Агент не побачить сторінку і всі її підсторінки, навіть якщо простір відкрито.
                </Text>
                <Select
                    label="Сторінка"
                    placeholder="Оберіть сторінку"
                    data={pages.map((p) => ({ value: p.id, label: `${p.title} · ${p.spaceName}` }))}
                    value={pageId}
                    onChange={setPageId}
                    searchable
                    nothingFoundMessage="Сторінку не знайдено"
                    data-autofocus
                />
                <Group justify="flex-end" gap="xs" mt="xs">
                    <Button variant="default" onClick={onClose} disabled={busy}>
                        Скасувати
                    </Button>
                    <Button color="red" onClick={() => void submit()} loading={busy} disabled={!pageId}>
                        Сховати
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}
