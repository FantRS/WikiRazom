import { useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Group, Menu, Modal, MultiSelect, Stack, Text, TextInput, Textarea } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconUsers, IconUsersGroup, IconUsersPlus } from "@tabler/icons-react";
import { api, ApiError, type GroupDto, type GroupMember } from "../../api";
import { ErrorAlert, LoadingLines } from "../Common";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess } from "../../notify";
import { DataTable } from "../table/DataTable";
import { DATA_TABLE_ACTIONS_COLUMN, createDataTableColumnHelper, type DataTableColumnDef } from "../table/features";
import { Person, RowActions, RowMenu } from "./adminUi";

const NO_GROUPS: GroupDto[] = [];
const groupRowId = (group: GroupDto) => group.id;

export function GroupsTab() {
    const groups = useAsync(() => api.listGroups(), []);
    const [createOpened, createHandlers] = useDisclosure(false);
    const [editing, setEditing] = useState<GroupDto | null>(null);

    const list = groups.data ?? NO_GROUPS;

    const columns = useMemo<DataTableColumnDef<GroupDto>[]>(() => {
        const h = createDataTableColumnHelper<GroupDto>();
        return [
            h.accessor((group) => group.name, {
                id: "name",
                header: "Група",
                size: 240,
                cell: ({ row }) => (
                    <Person
                        name={row.original.isEveryone ? "Усі" : row.original.name}
                        icon={<IconUsersGroup size={16} stroke={1.8} />}
                        tone="teal"
                        suffix={
                            row.original.isEveryone ? (
                                <Badge size="xs" variant="light" color="gray" ml={6}>
                                    Усі
                                </Badge>
                            ) : null
                        }
                    />
                ),
            }),
            h.accessor((group) => group.description, {
                id: "description",
                header: "Опис",
                size: 260,
                cell: ({ getValue,row }) => {
                    const text = row.original.isEveryone ? "Усі люди в системі (агенти сюди не входять)" : getValue();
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
            h.accessor((group) => group.members.length, {
                id: "members",
                header: "Учасники",
                size: 360,
                enableGlobalFilter: false,
                cell: ({ row }) => {
                    const group = row.original;
                    if (group.isEveryone) {
                        return (
                            <Text size="sm" c="var(--app-text-muted)">
                                Усі користувачі workspace. Агенти до неї не входять
                            </Text>
                        );
                    }
                    if (group.members.length === 0) {
                        return (
                            <Text size="sm" c="var(--app-text-faint)">
                                Порожньо
                            </Text>
                        );
                    }
                    return (
                        <Group gap={6} wrap="nowrap">
                            <IconUsers size={14} aria-hidden style={{ color: "var(--app-text-faint)", flexShrink: 0 }} />
                            <Text size="sm" c="var(--app-text-muted)" lineClamp={1}>
                                {group.members.length}: {group.members.map((m) => m.name).join(", ")}
                            </Text>
                        </Group>
                    );
                },
            }),
            h.display({
                id: DATA_TABLE_ACTIONS_COLUMN,
                header: "Дії",
                enableSorting: false,
                enableHiding: false,
                cell: ({ row }) => {
                    const group = row.original;
                    if (group.isEveryone) return null;
                    return (
                        <RowActions>
                            <RowMenu label={`Дії для групи ${group.name}`}>
                                <Menu.Item leftSection={<IconUsers size={16} />} onClick={() => setEditing(group)}>
                                    Редагувати учасників
                                </Menu.Item>
                            </RowMenu>
                        </RowActions>
                    );
                },
            }),
        ];
    }, []);

    return (
        <Stack gap="md">
            <DataTable
                label="Групи workspace"
                data={list}
                columns={columns}
                getRowId={groupRowId}
                initialSorting={[{ id: "name", desc: false }]}
                loading={groups.loading}
                error={groups.error}
                errorTitle="Не вдалося завантажити групи"
                emptyTitle="Груп немає"
                emptyDescription="Групи спрощують видачу прав одразу кільком людям або агентам."
                searchPlaceholder="Пошук за назвою або описом"
                searchLabel="Пошук груп"
                exportFileName="groups"
                actions={
                    <Button leftSection={<IconUsersPlus size={16} stroke={1.8} />} size="sm" onClick={createHandlers.open}>
                        Нова група
                    </Button>
                }
            />

            <CreateGroupModal
                opened={createOpened}
                onClose={createHandlers.close}
                onCreated={(group) => groups.setData((list) => [...list, group])}
            />

            {editing && (
                <GroupMembersModal
                    key={editing.id}
                    group={editing}
                    onClose={() => setEditing(null)}
                    onSaved={(updated) => {
                        groups.setData((list) => list.map((item) => (item.id === updated.id ? updated : item)));
                        setEditing(null);
                    }}
                    onStale={() => {
                        setEditing(null);
                        groups.reload();
                    }}
                />
            )}
        </Stack>
    );
}

function CreateGroupModal({
    opened,
    onClose,
    onCreated,
}: {
    opened: boolean;
    onClose: () => void;
    onCreated: (group: GroupDto) => void;
}) {
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        try {
            const group = await api.createGroup({ name: name.trim(), description: description.trim() });
            onCreated(group);
            notifySuccess(`Групу «${group.name}» створено`);
            setName("");
            setDescription("");
            onClose();
        } catch (error) {
            notifyError(error, "Не вдалося створити групу");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Нова група" centered radius="lg" size="md">
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label="Назва"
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

function GroupMembersModal({
    group,
    onClose,
    onSaved,
    onStale,
}: {
    group: GroupDto;
    onClose: () => void;
    onSaved: (group: GroupDto) => void;
    /** The group changed since it was loaded: the caller closes this dialog and reloads the list. */
    onStale: () => void;
}) {
    const directory = useAsync(() => api.directory(), []);
    const [selected, setSelected] = useState<string[]>(() => group.members.map((m) => `${m.type}:${m.id}`));
    const [busy, setBusy] = useState(false);

    const data = directory.data
        ? [
              { group: "Люди", items: directory.data.users.map((u) => ({ value: `user:${u.id}`, label: u.name })) },
              { group: "Агенти", items: directory.data.agents.map((a) => ({ value: `agent:${a.id}`, label: a.name })) },
          ].filter((section) => section.items.length > 0)
        : [];

    const save = async () => {
        const members: GroupMember[] = selected.map((value) => {
            const [type, id] = value.split(":") as [GroupMember["type"], string];
            return { type, id };
        });
        setBusy(true);
        try {
            // The membership as it was loaded: the server keeps any change another admin made since, by refusing this save.
            const loaded = group.members.map((m): GroupMember => ({ type: m.type, id: m.id }));
            const updated = await api.setGroupMembers(group.id, members, loaded);
            notifySuccess(`Склад групи «${group.name}» збережено`);
            onSaved(updated);
        } catch (error) {
            notifyError(error, "Не вдалося зберегти склад групи");
            if (error instanceof ApiError && error.status === 409) onStale();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened onClose={onClose} title={`Учасники: ${group.name}`} centered radius="lg" size="md">
            <Stack gap="md">
                {directory.error !== undefined && directory.data === undefined ? (
                    <ErrorAlert error={directory.error} title="Не вдалося завантажити список" />
                ) : directory.loading && directory.data === undefined ? (
                    <LoadingLines rows={2} />
                ) : (
                    <MultiSelect
                        label="Учасники групи"
                        description="Люди та агенти"
                        data={data}
                        value={selected}
                        onChange={setSelected}
                        searchable
                        clearable
                        clearButtonProps={{ "aria-label": "Очистити учасників" }}
                        hidePickedOptions
                        nothingFoundMessage="Нікого не знайдено"
                    />
                )}
                <Group justify="flex-end" gap="xs" mt="xs">
                    <Button variant="default" onClick={onClose} disabled={busy}>
                        Скасувати
                    </Button>
                    <Button onClick={() => void save()} loading={busy} disabled={directory.data === undefined}>
                        Зберегти
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}
