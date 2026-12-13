import { useMemo, useState, type FormEvent } from "react";
import { Badge, Button, Group, Menu, Modal, PasswordInput, Stack, Switch, Text, TextInput } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconBan, IconCircleCheck, IconShieldCheck, IconShieldOff, IconUserPlus } from "@tabler/icons-react";
import { api, type UserDto } from "../../api";
import { useMe } from "../AuthContext";
import { formatDate } from "../../format";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess } from "../../notify";
import { DataTable } from "../table/DataTable";
import { DATA_TABLE_ACTIONS_COLUMN, createDataTableColumnHelper, type DataTableColumnDef } from "../table/features";
import { Person, RowActions, RowMenu } from "./adminUi";

const NO_USERS: UserDto[] = [];
const userRowId = (user: UserDto) => user.id;
const isUserMuted = (user: UserDto) => user.disabled;

export function UsersTab() {
    const me = useMe();
    const users = useAsync(() => api.listUsers(), []);
    const [createOpened, createHandlers] = useDisclosure(false);
    const [busyId, setBusyId] = useState<string | null>(null);

    const update = async (user: UserDto, patch: Parameters<typeof api.updateUser>[1], message: string) => {
        setBusyId(user.id);
        try {
            const updated = await api.updateUser(user.id, patch);
            users.setData((list) => list.map((item) => (item.id === updated.id ? updated : item)));
            notifySuccess(message);
        } catch (error) {
            notifyError(error, "Не вдалося оновити користувача");
        } finally {
            setBusyId(null);
        }
    };

    const list = users.data ?? NO_USERS;

    // Rebuilt when the data or the busy row changes, so the action handlers always see the current list.
    const columns = useMemo<DataTableColumnDef<UserDto>[]>(() => {
        const h = createDataTableColumnHelper<UserDto>();
        return [
            h.accessor((user) => user.name, {
                id: "name",
                header: "Користувач",
                size: 260,
                cell: ({ row }) => {
                    const user = row.original;
                    return (
                        <Person
                            name={user.name}
                            suffix={
                                user.id === me.id ? (
                                    <Text span size="xs" c="var(--app-text-faint)" fw={500} ml={6}>
                                        (ви)
                                    </Text>
                                ) : null
                            }
                        />
                    );
                },
            }),
            h.accessor((user) => user.email, {
                id: "email",
                header: "Email",
                size: 200,
                cell: ({ getValue }) => (
                    <Text size="sm" c="var(--app-text-muted)" truncate>
                        {getValue()}
                    </Text>
                ),
            }),
            h.accessor((user) => (user.isAdmin ? "Адміністратор" : "Користувач"), {
                id: "role",
                header: "Роль",
                size: 150,
                cell: ({ row }) =>
                    row.original.isAdmin ? (
                        <Badge variant="light" color="brand" size="sm">
                            Адміністратор
                        </Badge>
                    ) : (
                        <Badge variant="light" color="gray" size="sm">
                            Користувач
                        </Badge>
                    ),
            }),
            h.accessor((user) => (user.disabled ? "Заблоковано" : "Активний"), {
                id: "status",
                header: "Статус",
                size: 120,
                enableGlobalFilter: false,
                cell: ({ row }) =>
                    row.original.disabled ? (
                        <Badge variant="light" color="red" size="sm">
                            Заблоковано
                        </Badge>
                    ) : (
                        <Badge variant="light" color="green" size="sm">
                            Активний
                        </Badge>
                    ),
            }),
            h.accessor((user) => user.createdAt, {
                id: "createdAt",
                header: "Створено",
                size: 140,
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
                    const user = row.original;
                    if (user.id === me.id) return null;
                    const busy = busyId === user.id;
                    return (
                        <RowActions>
                            <RowMenu label={`Дії для ${user.name}`}>
                                <Menu.Item
                                    leftSection={user.isAdmin ? <IconShieldOff size={16} /> : <IconShieldCheck size={16} />}
                                    disabled={busy}
                                    onClick={() =>
                                        void update(
                                            user,
                                            { isAdmin: !user.isAdmin },
                                            user.isAdmin
                                                ? `${user.name} більше не адміністратор`
                                                : `${user.name} тепер адміністратор`,
                                        )
                                    }
                                >
                                    {user.isAdmin ? "Прибрати права адміністратора" : "Зробити адміністратором"}
                                </Menu.Item>
                                <Menu.Divider />
                                <Menu.Item
                                    color={user.disabled ? "green" : "red"}
                                    leftSection={user.disabled ? <IconCircleCheck size={16} /> : <IconBan size={16} />}
                                    disabled={busy}
                                    onClick={() =>
                                        void update(
                                            user,
                                            { disabled: !user.disabled },
                                            user.disabled ? `${user.name} розблоковано` : `${user.name} заблоковано`,
                                        )
                                    }
                                >
                                    {user.disabled ? "Розблокувати" : "Заблокувати"}
                                </Menu.Item>
                            </RowMenu>
                        </RowActions>
                    );
                },
            }),
        ];
    }, [me.id, busyId, users.data]);

    return (
        <Stack gap="md">
            <DataTable
                label="Користувачі workspace"
                data={list}
                columns={columns}
                getRowId={userRowId}
                isRowMuted={isUserMuted}
                initialSorting={[{ id: "name", desc: false }]}
                loading={users.loading}
                error={users.error}
                errorTitle="Не вдалося завантажити користувачів"
                emptyTitle="Користувачів немає"
                searchPlaceholder="Пошук за іменем, email або роллю"
                searchLabel="Пошук користувачів"
                exportFileName="users"
                actions={
                    <Button leftSection={<IconUserPlus size={16} stroke={1.8} />} size="sm" onClick={createHandlers.open}>
                        Новий користувач
                    </Button>
                }
            />

            <CreateUserModal
                opened={createOpened}
                onClose={createHandlers.close}
                onCreated={(user) => users.setData((list) => [...list, user])}
            />
        </Stack>
    );
}

function CreateUserModal({
    opened,
    onClose,
    onCreated,
}: {
    opened: boolean;
    onClose: () => void;
    onCreated: (user: UserDto) => void;
}) {
    const [email, setEmail] = useState("");
    const [name, setName] = useState("");
    const [password, setPassword] = useState("");
    const [isAdmin, setIsAdmin] = useState(false);
    const [busy, setBusy] = useState(false);

    const reset = () => {
        setEmail("");
        setName("");
        setPassword("");
        setIsAdmin(false);
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        try {
            const user = await api.createUser({ email: email.trim(), name: name.trim(), password, isAdmin });
            onCreated(user);
            notifySuccess(`Користувача ${user.name} створено`);
            reset();
            onClose();
        } catch (error) {
            notifyError(error, "Не вдалося створити користувача");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Новий користувач" centered radius="lg" size="md">
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label="Email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.currentTarget.value)}
                        required
                        data-autofocus
                    />
                    <TextInput label="Ім'я" value={name} onChange={(e) => setName(e.currentTarget.value)} required maxLength={120} />
                    <PasswordInput
                        label="Початковий пароль"
                        description="Передайте його користувачу безпечним каналом"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.currentTarget.value)}
                        required
                    />
                    <Switch
                        label="Адміністратор workspace"
                        description="Матиме повний доступ до всіх просторів і налаштувань"
                        checked={isAdmin}
                        onChange={(e) => setIsAdmin(e.currentTarget.checked)}
                    />
                    <Group justify="flex-end" gap="xs" mt="xs">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button
                            type="submit"
                            loading={busy}
                            disabled={!email.trim() || !name.trim() || password.length === 0}
                        >
                            Створити
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}
