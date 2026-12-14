import { useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Group, Menu, Modal, Stack, Text, TextInput, Textarea } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconBan, IconCircleCheck, IconEye, IconKey, IconPlus } from "@tabler/icons-react";
import { api, type AgentDto } from "../../api";
import { formatDate } from "../../format";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess } from "../../notify";
import { ActorAvatar } from "../ActorAvatar";
import { DataTable } from "../table/DataTable";
import { DATA_TABLE_ACTIONS_COLUMN, createDataTableColumnHelper, type DataTableColumnDef } from "../table/features";
import { RowActions, RowMenu } from "./adminUi";
import { AgentTokensModal } from "./AgentTokensModal";
import { AgentAccessDrawer } from "./AgentAccessDrawer";

const NO_AGENTS: AgentDto[] = [];
const agentRowId = (agent: AgentDto) => agent.id;
const isAgentMuted = (agent: AgentDto) => agent.disabled;

export function AgentsTab() {
    const requests = useAsync(() => api.agentRequests(), []);
    const [deciding, setDeciding] = useState(false);
    async function decide(id: string,spaceId: string|null) {
        setDeciding(true);
        try {
            await api.decideRequest(id,spaceId);
            requests.reload();
            notifySuccess(spaceId ? "Доступ надано" : "Запит відхилено");
        } catch(error) { notifyError(error,"Не вдалося опрацювати запит"); }
        finally { setDeciding(false); }
    }
    const agents = useAsync(() => api.listAgents(), []);
    const [createOpened, createHandlers] = useDisclosure(false);
    const [tokensFor, setTokensFor] = useState<AgentDto | null>(null);
    const [accessFor, setAccessFor] = useState<AgentDto | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const toggleDisabled = async (agent: AgentDto, disabled: boolean) => {
        setBusyId(agent.id);
        try {
            const updated = await api.updateAgent(agent.id, { disabled });
            agents.setData((list) => list.map((item) => (item.id === updated.id ? updated : item)));
            notifySuccess(disabled ? `Агента «${agent.name}» вимкнено` : `Агента «${agent.name}» увімкнено`);
        } catch (error) {
            notifyError(error, "Не вдалося змінити агента");
        } finally {
            setBusyId(null);
        }
    };

    const list = agents.data ?? NO_AGENTS;

    // Rebuilt when the data or the busy row changes, so the action handlers always see the current list.
    const columns = useMemo<DataTableColumnDef<AgentDto>[]>(() => {
        const h = createDataTableColumnHelper<AgentDto>();
        return [
            h.accessor((agent) => agent.name, {
                id: "name",
                header: "Агент",
                size: 260,
                cell: ({ row }) => (
                    <div className="admin-person">
                        {/* The same card as in the feeds: the agent's rounded square in its own tone. */}
                        <ActorAvatar
                            actor={{ id: row.original.id, name: row.original.name, type: "agent" }}
                            size="md"
                            tooltip={null}
                        />
                        <div className="admin-person-text">
                            <div className="admin-person-name">{row.original.name}</div>
                        </div>
                    </div>
                ),
            }),
            h.accessor((agent) => agent.description, {
                id: "description",
                header: "Опис",
                size: 300,
                cell: ({ getValue }) => {
                    const text = getValue();
                    return text ? (
                        <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                            {text}
                        </Text>
                    ) : (
                        <Text size="sm" c="var(--app-text-faint)">
                            Без опису
                        </Text>
                    );
                },
            }),
            h.accessor((agent) => (agent.disabled ? "Вимкнено" : "Активний"), {
                id: "status",
                header: "Статус",
                size: 140,
                enableGlobalFilter: false,
                cell: ({ row }) =>
                    row.original.disabled ? (
                        <Badge variant="light" color="red" size="sm">
                            Вимкнено
                        </Badge>
                    ) : (
                        <Badge variant="light" color="green" size="sm">
                            Активний
                        </Badge>
                    ),
            }),
            h.accessor((agent) => agent.createdAt, {
                id: "createdAt",
                header: "Створено",
                size: 150,
                enableGlobalFilter: false,
                cell: ({ getValue }) => (
                    <Text size="sm" c="var(--app-text-muted)">
                        {formatDate(getValue())}
                    </Text>
                ),
            }),
            h.display({
                id: DATA_TABLE_ACTIONS_COLUMN,
                header: "Дії",
                enableSorting: false,
                enableHiding: false,
                cell: ({ row }) => {
                    const agent = row.original;
                    const busy = busyId === agent.id;
                    return (
                        <RowActions>
                            <RowMenu label={`Дії для агента ${agent.name}`}>
                                <Menu.Item leftSection={<IconEye size={16} />} onClick={() => setAccessFor(agent)}>
                                    Доступ до сторінок
                                </Menu.Item>
                                <Menu.Item leftSection={<IconKey size={16} />} onClick={() => setTokensFor(agent)}>
                                    Токени
                                </Menu.Item>
                                <Menu.Divider />
                                <Menu.Item
                                    color={agent.disabled ? "green" : "red"}
                                    leftSection={agent.disabled ? <IconCircleCheck size={16} /> : <IconBan size={16} />}
                                    disabled={busy}
                                    onClick={() => void toggleDisabled(agent, !agent.disabled)}
                                >
                                    {agent.disabled ? "Увімкнути" : "Вимкнути"}
                                </Menu.Item>
                            </RowMenu>
                        </RowActions>
                    );
                },
            }),
        ];
    }, [busyId, agents.data]);

    return (
        <Stack gap="md">
            <Text size="sm" c="var(--app-text-muted)" className="admin-lead">
                Агенти діють через токени. Кожен токен обмежений простором, сторінками, рівнем і інструментами. Без явного
                права агент нічого не бачить.
            </Text>

            {requests.error ? <Button onClick={() => requests.reload()}>Повторити завантаження запитів</Button> : null}
            {requests.data?.map(r => (
                <Stack key={r.id} className="agent-request" gap="xs">
                    <Text fw={600}>{r.agent} просить доступ {r.requested} до «{r.space || r.key}»</Text>
                    <Text size="sm">{r.reason}</Text>
                    <Text size="xs">Доступ отримає агент у межах його токенів. {r.spaceId ? "" : "Простір із таким ключем відсутній або архівний."}</Text>
                    <Group>
                        <Button size="xs" disabled={!r.spaceId || deciding} onClick={() => decide(r.id,r.spaceId)}>Надати {r.requested}</Button>
                        <Button size="xs" variant="default" disabled={deciding} onClick={() => decide(r.id,null)}>Відхилити</Button>
                    </Group>
                </Stack>
            ))}
            <DataTable
                label="Агенти"
                data={list}
                columns={columns}
                getRowId={agentRowId}
                isRowMuted={isAgentMuted}
                initialSorting={[{ id: "name", desc: false }]}
                loading={agents.loading}
                error={agents.error}
                errorTitle="Не вдалося завантажити агентів"
                emptyTitle="Агентів ще немає"
                emptyDescription="Створіть агента, щоб видати йому токен для MCP."
                searchPlaceholder="Пошук за назвою або описом"
                searchLabel="Пошук агентів"
                exportFileName="agents"
                actions={
                    <Button leftSection={<IconPlus size={16} stroke={1.8} />} size="sm" onClick={createHandlers.open}>
                        Новий агент
                    </Button>
                }
            />

            <CreateAgentModal
                opened={createOpened}
                onClose={createHandlers.close}
                onCreated={(agent) => agents.setData((list) => [...list, agent])}
            />

            {tokensFor && (
                <AgentTokensModal key={tokensFor.id} agent={tokensFor} onClose={() => setTokensFor(null)} />
            )}

            {accessFor && <AgentAccessDrawer key={accessFor.id} agent={accessFor} onClose={() => setAccessFor(null)} />}
        </Stack>
    );
}

function CreateAgentModal({
    opened,
    onClose,
    onCreated,
}: {
    opened: boolean;
    onClose: () => void;
    onCreated: (agent: AgentDto) => void;
}) {
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        try {
            const agent = await api.createAgent({ name: name.trim(), description: description.trim() });
            onCreated(agent);
            notifySuccess(`Агента «${agent.name}» створено`);
            setName("");
            setDescription("");
            onClose();
        } catch (error) {
            notifyError(error, "Не вдалося створити агента");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Новий агент" centered radius="lg" size="md">
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label="Назва"
                        placeholder="Наприклад, Claude для підтримки"
                        value={name}
                        onChange={(e) => setName(e.currentTarget.value)}
                        required
                        maxLength={120}
                        data-autofocus
                    />
                    <Textarea
                        label="Опис"
                        value={description}
                        onChange={(e) => setDescription(e.currentTarget.value)}
                        autosize
                        minRows={2}
                        maxLength={500}
                    />
                    <Group justify="flex-end" gap="xs" mt="xs">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button type="submit" loading={busy} disabled={!name.trim()}>
                            Створити
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}
