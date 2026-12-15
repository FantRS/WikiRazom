import { useComputedColorScheme, useMantineColorScheme, ActionIcon, Group, Menu, Tooltip } from "@mantine/core";
import { IconAdjustments, IconMoon, IconSun, IconCheck } from "@tabler/icons-react";
import { usePreferences } from "./SettingsProvider";

export function QuickPreferences() {
    const { language, density, choose } = usePreferences();
    const en = language === "en";
    const dark = useComputedColorScheme("light") === "dark";
    const { setColorScheme, clearColorScheme } = useMantineColorScheme();
    const label = dark ? (en ? "Light theme" : "Світла тема") : (en ? "Dark theme" : "Темна тема");
    const options = en ? "Language and appearance" : "Мова й вигляд";
    return <Group gap={2} wrap="nowrap">
        <Tooltip label={label}>
            <ActionIcon variant="subtle" color="gray" size="md" aria-label={label} onClick={()=>setColorScheme(dark ? "light" : "dark")}>
                {dark ? <IconSun size={18}/> : <IconMoon size={18}/>}
            </ActionIcon>
        </Tooltip>
        <Menu position="bottom-end" width={206}>
            <Menu.Target><ActionIcon variant="subtle" color="gray" size="md" aria-label={options} title={options}><IconAdjustments size={18}/></ActionIcon></Menu.Target>
            <Menu.Dropdown>
                <Menu.Label>{en ? "Language" : "Мова"}</Menu.Label>
                {(["uk","en"] as const).map(code=><Menu.Item key={code} onClick={()=>choose({language:code})} rightSection={language===code && <IconCheck size={15}/>}>{code==="uk"?"Українська":"English · beta"}</Menu.Item>)}
                <Menu.Label>{en ? "Spacing" : "Відступи"}</Menu.Label>
                {(["comfortable","compact"] as const).map(mode=><Menu.Item key={mode} onClick={()=>choose({density:mode})} rightSection={density===mode && <IconCheck size={15}/>}>{mode==="compact"?(en?"Compact":"Компактні"):(en?"Comfortable":"Вільні")}</Menu.Item>)}
                <Menu.Divider/>
                <Menu.Item onClick={()=>setColorScheme("auto")}>{en?"System theme":"Системна тема"}</Menu.Item>
                <Menu.Item onClick={()=>{choose({});clearColorScheme();}}>{en?"Workspace defaults":"Як у команді"}</Menu.Item>
            </Menu.Dropdown>
        </Menu>
    </Group>;
}