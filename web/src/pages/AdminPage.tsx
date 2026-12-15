import { useText } from "../settings/SettingsProvider";
import { Tabs } from "@mantine/core";
import { useSearchParams } from "react-router-dom";
import { IconAdjustments, IconHistory, IconRobot, IconUsers, IconUsersGroup } from "@tabler/icons-react";
import { useMe } from "../components/AuthContext";
import { AppPage, EmptyState, PageHeader } from "../components/Common";
import { UsersTab } from "../components/admin/UsersTab";
import { GroupsTab } from "../components/admin/GroupsTab";
import { AgentsTab } from "../components/admin/AgentsTab";
import { AuditTab } from "../components/admin/AuditTab";
import { SettingsTab } from "../components/admin/SettingsTab";

const TABS = ["users", "groups", "agents", "audit", "settings"] as const;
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
                    <Tabs.Panel value="settings" pt="lg">
                        <SettingsTab />
                    </Tabs.Panel>
                </Tabs>
            )}
        </AppPage>
    );
}
