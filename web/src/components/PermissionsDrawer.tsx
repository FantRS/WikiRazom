import { useText } from "../settings/SettingsProvider";
import { useEffect, useState, type ReactNode } from "react";
import { ActionIcon, Button, Drawer, TextInput, Select, Stack, Text, Tooltip } from "@mantine/core";
import { IconGitBranch, IconInfoCircle, IconPlus, IconRobot, IconTrash, IconUser, IconUsers } from "@tabler/icons-react";
import { api, type GrantDto, type Level, type ResourceType } from "../api";
import { LEVEL_LABELS, LEVEL_ORDER, levelSelectData } from "../levels";
import { useAsync } from "../hooks";
import { notifyError, notifySuccess } from "../notify";
import { ErrorAlert, LoadingLines } from "./Common";
import { AGENT_LEVEL_LABELS, AGENT_LEVELS } from "./admin/AgentAccessDrawer";

interface PermissionsDrawerProps {
    opened: boolean;
    onClose: () => void;
    resourceType: ResourceType;
    resourceId: string;
    title: string;
}

const PRINCIPAL_TYPE_LABELS: Record<GrantDto["principalType"], string> = {
    user: "Людина",
    agent: "Агент",
    group: "Група",
};

const LEVEL_DATA = levelSelectData(LEVEL_ORDER);
const AGENT_LEVEL_DATA = AGENT_LEVELS.map((level) => ({ value: level, label: AGENT_LEVEL_LABELS[level] }));

/**
 * How the server resolves a grant. Mirrors the rules in server/src/permissions.ts; keep the wording in sync with it.
 */
const RULES: ReactNode[] = [
    <>Діє найспецифічніше правило: право на сторінці перевизначає право на батьківських сторінках і на просторі.</>,
    <>На одному рівні пряме право людини або агента важливіше за права груп.</>,
    <>Серед груп на одному рівні «{LEVEL_LABELS.none}» перемагає будь-які інші групові права.</>,
    <>
        «{LEVEL_LABELS.none}» закриває піддерево: нижче доступу немає, доки конкретніше право його не відкриє.
    </>,
    <>
        Адміністратори workspace мають доступ завжди. Агенти без явного права нічого не бачать, і вони не входять до групи
        «Усі».
    </>,
];

export function PermissionsDrawer({ opened, onClose, resourceType, resourceId, title }: PermissionsDrawerProps) {
    const ui=useText();
    const grants = useAsync(
        opened ? () => api.listGrants(resourceType, resourceId) : null,
        [opened, resourceType, resourceId],
    );
    const directory = useAsync(opened ? () => api.directory() : null, [opened]);

    const labels:Record<Level,string>={none:ui("Заборонено","Denied"),read:ui("Читання","Read"),comment:ui("Коментування","Comment"),propose:ui("Пропозиції","Suggest"),edit:ui("Редагування","Edit"),admin:ui("Адміністрування","Admin")};
    const [filter,setFilter]=useState("");
    const [subject,setSubject]=useState<string|null>(null);
    const [revision,setRevision]=useState(0);
    useEffect(()=>{setFilter("");setSubject(null);setPrincipal(null);setAgentId(null);setNewLevel("read");setAgentLevel("read");},[opened,resourceId,resourceType]);
    const effective=useAsync(opened && subject ? ()=>api.effectiveLevel({
        resourceType,resourceId,principalType:subject.startsWith("agent:")?"agent":"user",principalId:subject.split(":")[1],
    }):null,[opened,subject,resourceType,resourceId,revision]);
    const [principal, setPrincipal] = useState<string | null>(null);
    const [newLevel, setNewLevel] = useState<string>("read");
    const [agentId, setAgentId] = useState<string | null>(null);
    const [agentLevel, setAgentLevel] = useState<string>("read");
    const [busy, setBusy] = useState(false);

    const principalData = directory.data
        ? [
              {
                  group: ui("Люди","People"),
                  items: directory.data.users.map((u) => ({ value: `user:${u.id}`, label: u.name })),
              },
              {
                  group: ui("Групи","Groups"),
                  items: directory.data.groups.map((g) => ({ value: `group:${g.id}`, label: g.name })),
              },
          ].filter((section) => section.items.length > 0)
        : [];

    const applyGrant = async (principalType: GrantDto["principalType"], principalId: string, level: Level): Promise<boolean> => {
        setBusy(true);
        try {
            await api.setGrant({ resourceType, resourceId, principalType, principalId, level });
            grants.reload();
            setRevision(n=>n+1);
            return true;
        } catch (error) {
            notifyError(error, "Не вдалося змінити права");
            return false;
        } finally {
            setBusy(false);
        }
    };

    const addAgentGrant = async () => {
        if (!agentId) return;
        if (await applyGrant("agent", agentId, agentLevel as Level)) {
            notifySuccess("Право для агента збережено");
            setAgentId(null);
        }
    };

    const addGrant = async () => {
        if (!principal) return;
        const [principalType, principalId] = principal.split(":") as [GrantDto["principalType"], string];
        if (await applyGrant(principalType, principalId, newLevel as Level)) {
            notifySuccess("Право збережено");
            setPrincipal(null);
        }
    };

    const removeGrant = async (grant: GrantDto) => {
        if(!window.confirm("Прибрати явне правило для «"+grant.principalName+"»? Після цього діятимуть успадковані права."))return;
        setBusy(true);
        try {
            await api.removeGrant(grant.id);
            notifySuccess(`Право для «${grant.principalName}» видалено`);
            grants.reload();
            setRevision(n=>n+1);
        } catch (error) {
            notifyError(error, "Не вдалося видалити право");
        } finally {
            setBusy(false);
        }
    };

    const all = (grants.data ?? []).filter(g=>g.principalName.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
    // Agents have their own section: their grants never mix with people and groups here.
    const list = all.filter((grant) => grant.principalType !== "agent");
    const agentList = all.filter((grant) => grant.principalType === "agent");
    const agentData = (directory.data?.agents ?? []).map((a) => ({ value: a.id, label: a.name }));

    return (
        <Drawer
            opened={opened}
            onClose={onClose}
            position="right"
            size="lg"
            padding="lg"
            radius="lg"
            title={ui("Права доступу","Permissions")+" · "+title}
            className="perm-drawer"
        >
            <Stack gap="lg">
                <section className="grant-add" aria-label={ui("Додати право","Grant access")}>
                    <Text fw={650} size="sm" mb={8}>
                        {ui("Додати право","Grant access")}</Text>
                    <div className="grant-add-form">
                        <Select
                            className="grant-add-principal"
                            size="sm"
                            placeholder={directory.loading ? "Завантаження…" : ui("Людина або група","Person or group")}
                            data={principalData}
                            value={principal}
                            onChange={setPrincipal}
                            searchable
                            nothingFoundMessage="Нікого не знайдено"
                            aria-label="Кому надати право"
                        />
                        <Select
                            className="grant-add-level"
                            size="sm"
                            data={LEVEL_DATA.map(item=>({...item,label:labels[item.value]}))}
                            value={newLevel}
                            onChange={(value) => value && setNewLevel(value)}
                            allowDeselect={false}
                            aria-label={ui("Рівень доступу","Access level")}
                        />
                        <Button
                            size="sm"
                            leftSection={<IconPlus size={16} />}
                            disabled={!principal || busy}
                            onClick={() => void addGrant()}
                        >
                            {ui("Додати","Add")}</Button>
                    </div>
                    {directory.error !== undefined && (
                        <Text size="xs" c="red" mt={8}>
                            Не вдалося завантажити список користувачів
                        </Text>
                    )}
                </section>
                <Select searchable clearable label={ui("Перевірити фактичний доступ","Check effective access")} placeholder={ui("Знайти людину або агента","Find a person or agent")}
                    value={subject} onChange={setSubject} data={[
                        ...(directory.data?.users??[]).map(u=>({value:"user:"+u.id,label:u.name})),
                        ...(directory.data?.agents??[]).map(a=>({value:"agent:"+a.id,label:a.name+" · агент"})),
                    ]}/>
                {subject && <Text size="sm" role="status">{effective.loading?ui("Перевіряємо…","Checking…"):effective.error||!effective.data?ui("Не вдалося визначити доступ","Unable to check access"):ui("Поточний рівень з урахуванням успадкування — ","Effective access including inherited permissions — ")+labels[effective.data.level]}</Text>}
                <details className="perm-explain" aria-labelledby="perm-explain-title">
                    <summary className="perm-explain-head" style={{cursor:"pointer"}}>
                        <IconInfoCircle size={18} stroke={1.8} aria-hidden />
                        <Text id="perm-explain-title" fw={650} size="sm" component="h3">
                            {ui("Як діють права","How permissions work")}</Text>
                    </summary>
                    <ol className="perm-rules">
                        {RULES.map((rule, index) => (
                            <li key={index}>{rule}</li>
                        ))}
                    </ol>
                </details>
                {(grants.data?.length??0)>4 && <TextInput label="Фільтр правил" placeholder="Ім’я або назва групи" value={filter} onChange={e=>setFilter(e.currentTarget.value)}/>}
                {grants.error !== undefined && grants.data === undefined ? (
                    <ErrorAlert error={grants.error} title="Не вдалося завантажити права" />
                ) : grants.loading && grants.data === undefined ? (
                    <LoadingLines rows={3} />
                ) : (
                    <section className="perm-section" aria-label={ui("Явні права","Explicit permissions")}>
                        <div className="perm-section-head">
                            <Text fw={650} size="sm">
                                {ui("Явні права","Explicit permissions")}</Text>
                            <Text size="xs" c="var(--app-text-faint)">
                                {list.length === 0 ? "немає" : `${list.length}`}
                            </Text>
                        </div>

                        {list.length === 0 ? (
                            <div className="perm-inherit">
                                <IconGitBranch size={16} stroke={1.8} aria-hidden />
                                <Text size="sm" c="var(--app-text-muted)">
                                    {filter?"Немає збігів":"Явних правил немає. Перевірте успадковані права."}
                                </Text>
                            </div>
                        ) : (
                            <ul className="grant-list">
                                {list.map((grant) => (
                                    <li key={grant.id} className="grant-row">
                                        <span className={`grant-icon is-${grant.principalType}`} aria-hidden>
                                            <PrincipalIcon type={grant.principalType} />
                                        </span>
                                        <div className="grant-who">
                                            <div className="grant-name">{grant.principalName}</div>
                                            <div className="grant-meta">{PRINCIPAL_TYPE_LABELS[grant.principalType]}</div>
                                        </div>
                                        <Select
                                            size="sm"
                                            data={LEVEL_DATA.map(item=>({...item,label:labels[item.value]}))}
                                            value={grant.level}
                                            allowDeselect={false}
                                            disabled={busy}
                                            aria-label={`Рівень для ${grant.principalName}`}
                                            onChange={(value) => {
                                                if (value && value !== grant.level) {
                                                    void applyGrant(grant.principalType, grant.principalId, value as Level);
                                                }
                                            }}
                                            className="grant-level"
                                        />
                                        <Tooltip label={ui("Видалити право","Remove permission")} withArrow>
                                            <ActionIcon
                                                className="grant-remove"
                                                variant="subtle"
                                                color="red"
                                                aria-label={`Видалити право для ${grant.principalName}`}
                                                disabled={busy}
                                                onClick={() => void removeGrant(grant)}
                                            >
                                                <IconTrash size={16} />
                                            </ActionIcon>
                                        </Tooltip>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                )}

                <section className="perm-section perm-agents" aria-labelledby="perm-agents-title">
                    <div className="perm-section-head">
                        <Text id="perm-agents-title" component="h3" fw={650} size="sm">
                            AI-агенти
                        </Text>
                        <Text size="xs" c="var(--app-text-faint)">
                            {agentList.length === 0 ? "немає" : `${agentList.length}`}
                        </Text>
                    </div>
                    <Text size="xs" c="var(--app-text-muted)" className="perm-agents-rule">
                        Агенти не бачать нічого без явного доступу; «Немає доступу» приховує сторінку з усіма підсторінками.
                    </Text>

                    {grants.error !== undefined && grants.data === undefined ? null : agentList.length === 0 ? (
                        <div className="perm-inherit">
                            <IconRobot size={16} stroke={1.8} aria-hidden />
                            <Text size="sm" c="var(--app-text-muted)">
                                {filter?"Немає збігів":"Немає явних правил для агентів. Перевірте успадковані права."}
                            </Text>
                        </div>
                    ) : (
                        <ul className="grant-list">
                            {agentList.map((grant) => (
                                <li key={grant.id} className="grant-row">
                                    <span className="grant-icon is-agent" aria-hidden>
                                        <IconRobot size={16} stroke={1.8} />
                                    </span>
                                    <div className="grant-who">
                                        <div className="grant-name">{grant.principalName}</div>
                                        <div className="grant-meta">Агент</div>
                                    </div>
                                    <Select
                                        size="sm"
                                        data={AGENT_LEVEL_DATA}
                                        value={grant.level}
                                        allowDeselect={false}
                                        disabled={busy}
                                        aria-label={`Рівень для агента ${grant.principalName}`}
                                        onChange={(value) => {
                                            if (value && value !== grant.level) {
                                                void applyGrant("agent", grant.principalId, value as Level);
                                            }
                                        }}
                                        className="grant-level"
                                    />
                                    <Tooltip label={ui("Видалити право","Remove permission")} withArrow>
                                        <ActionIcon
                                            className="grant-remove"
                                            variant="subtle"
                                            color="red"
                                            aria-label={`Видалити право для агента ${grant.principalName}`}
                                            disabled={busy}
                                            onClick={() => void removeGrant(grant)}
                                        >
                                            <IconTrash size={16} />
                                        </ActionIcon>
                                    </Tooltip>
                                </li>
                            ))}
                        </ul>
                    )}

                    <div className="grant-add-form agent-add-form">
                        <Select
                            className="grant-add-principal"
                            size="sm"
                            placeholder={directory.loading ? "Завантаження…" : "Агент"}
                            data={agentData}
                            value={agentId}
                            onChange={setAgentId}
                            searchable
                            nothingFoundMessage="Агентів не знайдено"
                            aria-label="Агент, якому надати право"
                        />
                        <Select
                            className="grant-add-level"
                            size="sm"
                            data={AGENT_LEVEL_DATA}
                            value={agentLevel}
                            onChange={(value) => value && setAgentLevel(value)}
                            allowDeselect={false}
                            aria-label="Рівень доступу для агента"
                        />
                        <Button
                            size="sm"
                            leftSection={<IconPlus size={16} />}
                            disabled={!agentId || busy}
                            onClick={() => void addAgentGrant()}
                        >
                            {ui("Додати","Add")}</Button>
                    </div>
                </section>


            </Stack>
        </Drawer>
    );
}

function PrincipalIcon({ type }: { type: GrantDto["principalType"] }) {
    if (type === "agent") return <IconRobot size={16} stroke={1.8} />;
    if (type === "group") return <IconUsers size={16} stroke={1.8} />;
    return <IconUser size={16} stroke={1.8} />;
}
