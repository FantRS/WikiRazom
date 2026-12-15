import { useText } from "../settings/SettingsProvider";
import { useEffect,useState } from "react";
import { Tabs, Text, Table, Alert } from "@mantine/core";
import { useSearchParams } from "react-router-dom";
import { IconAdjustments, IconHistory, IconRobot, IconUsers, IconUsersGroup } from "@tabler/icons-react";
import { useMe } from "../components/AuthContext";
import { AppPage, EmptyState, PageHeader } from "../components/Common";
import { UsersTab } from "../components/admin/UsersTab";
import { GroupsTab } from "../components/admin/GroupsTab";
import { AgentsTab } from "../components/admin/AgentsTab";
import { AuditTab } from "../components/admin/AuditTab";
import { SettingsTab } from "../components/admin/SettingsTab";

const TABS = ["users", "groups", "agents", "audit", "storage", "settings"] as const;
type AdminTab = (typeof TABS)[number];

function isAdminTab(value: string | null): value is AdminTab {
    return value !== null && (TABS as readonly string[]).includes(value);
}

export function AdminPage() {
    const ui=useText();
    const me = useMe();
    const [searchParams, setSearchParams] = useSearchParams();
    const requested = searchParams.get("tab");
    const tab: AdminTab = isAdminTab(requested) ? requested : "users";

    // Leaving the settings tab with unsaved changes is guarded by the router, see SettingsTab.
    const selectTab = (value: AdminTab) => {
        if (value === tab) return;
        setSearchParams(value === "users" ? {} : { tab: value }, { replace: true });
    };

    return (
        <AppPage width="wide">
            <PageHeader
                eyebrow="Робочий простір"
                title={ui("Адміністрування","Administration")}
                description="Користувачі, групи, агенти, налаштування і журнал дій у одному місці."
            />

            {!me.isAdmin ? (
                <EmptyState
                    bordered
                    title="Доступ обмежено"
                    description="Цей розділ доступний лише адміністраторам простору."
                />
            ) : (
                <Tabs value={tab} onChange={(value) => isAdminTab(value) && selectTab(value)} keepMounted={false} className="admin-tabs">
                    <Tabs.List className="admin-tab-list">
                        <Tabs.Tab value="users" leftSection={<IconUsers size={16} stroke={1.8} />}>
                            {ui("Користувачі","Users")}</Tabs.Tab>
                        <Tabs.Tab value="groups" leftSection={<IconUsersGroup size={16} stroke={1.8} />}>
                            {ui("Групи","Groups")}</Tabs.Tab>
                        <Tabs.Tab value="agents" leftSection={<IconRobot size={16} stroke={1.8} />}>
                            {ui("Агенти","Agents")}</Tabs.Tab>
                        <Tabs.Tab value="audit" leftSection={<IconHistory size={16} stroke={1.8} />}>
                            Аудит
                        </Tabs.Tab>
                        <Tabs.Tab value="storage">{ui("Сховище","Storage")}</Tabs.Tab>
                        <Tabs.Tab value="settings" leftSection={<IconAdjustments size={16} stroke={1.8} />}>
                            {ui("Налаштування","Settings")}</Tabs.Tab>
                    </Tabs.List>

                    <Tabs.Panel value="users" pt="lg">
                        <UsersTab />
                    </Tabs.Panel>
                    <Tabs.Panel value="groups" pt="lg">
                        <GroupsTab />
                    </Tabs.Panel>
                    <Tabs.Panel value="agents" pt="lg">
                        <AgentsTab />
                    </Tabs.Panel>
                    <Tabs.Panel value="audit" pt="lg">
                        <AuditTab />
                    </Tabs.Panel>
                    <Tabs.Panel value="storage" pt="lg"><Storage/></Tabs.Panel>
                    <Tabs.Panel value="settings" pt="lg">
                        <SettingsTab />
                    </Tabs.Panel>
                </Tabs>
            )}
        </AppPage>
    );
}

function Storage(){
    const ui=useText();
    const [data,set]=useState<{bytes:number;blobs:number;quota:number;spaceQuota:number;spaces:{id:string;name:string;files:number;bytes:number}[]}>();
    const [failed,fail]=useState(false);
    useEffect(()=>{fetch("/api/admin/storage",{cache:"no-store"}).then(r=>{if(!r.ok) throw Error();return r.json()}).then(set).catch(()=>fail(true))},[]);
    if(failed)return <Alert color="red">{ui("Помилка завантаження","Could not load usage")}</Alert>;
    if(!data)return <Text>…</Text>;
    const size=(n:number)=>n<1024?n+" B":(n/1048576).toFixed(3)+" MiB";
    const cap=(n:number)=>n?size(n):"∞";
    return <>
        <Text>{ui("Вкладення вікі","Wiki attachments")} · {size(data.bytes)} / {cap(data.quota)} · {data.blobs} {ui("унікальних файлів","unique files")}</Text>
        <Text c="dimmed">{ui("Заощаджено","Saved")} {size(Math.max(0,data.spaces.reduce((v,s)=>v+s.bytes,0)-data.bytes))} · {ui("Квота простору","Per space")} {cap(data.spaceQuota)}</Text>
        <Table><Table.Thead><Table.Tr><Table.Th>{ui("Простір","Space")}</Table.Th><Table.Th>{ui("Файли","Files")}</Table.Th><Table.Th>{ui("Обсяг","Size")}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{data.spaces.map(s=><Table.Tr key={s.id}><Table.Td>{s.name}</Table.Td><Table.Td>{s.files}</Table.Td><Table.Td>{size(s.bytes)}</Table.Td></Table.Tr>)}</Table.Tbody></Table>
    </>;
}
