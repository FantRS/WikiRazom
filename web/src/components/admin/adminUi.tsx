import type { ReactNode } from "react";
import { ActionIcon, Avatar, Group, Menu, TextInput } from "@mantine/core";
import { IconDots, IconSearch } from "@tabler/icons-react";

/** Toolbar above a table: filters on the left, the primary action on the right. Wraps on narrow screens. */
export function AdminToolbar({ filters, action }: { filters?: ReactNode; action?: ReactNode }) {
    return (
        <div className="admin-toolbar">
            <div className="admin-toolbar-filters">{filters}</div>
            {action && <div className="admin-toolbar-action">{action}</div>}
        </div>
    );
}

export function SearchField({
    value,
    onChange,
    placeholder,
    label,
}: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    label: string;
}) {
    return (
        <TextInput
            className="admin-search"
            size="sm"
            value={value}
            onChange={(event) => onChange(event.currentTarget.value)}
            placeholder={placeholder}
            aria-label={label}
            leftSection={<IconSearch size={15} aria-hidden />}
        />
    );
}

/** Initials for the avatar: first letters of the first two words. */
export function initialsOf(name: string): string {
    return (
        name
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((part) => part[0]?.toUpperCase() ?? "")
            .join("") || "?"
    );
}

/** Avatar, name and an optional secondary line. The first cell of most admin tables. */
export function Person({
    name,
    meta,
    icon,
    tone = "brand",
    suffix,
}: {
    name: string;
    meta?: ReactNode;
    icon?: ReactNode;
    tone?: string;
    suffix?: ReactNode;
}) {
    return (
        <div className="admin-person">
            <Avatar size={32} radius="xl" variant="light" color={tone} aria-hidden>
                {icon ?? initialsOf(name)}
            </Avatar>
            <div className="admin-person-text">
                <div className="admin-person-name">
                    {name}
                    {suffix}
                </div>
                {meta && <div className="admin-person-meta">{meta}</div>}
            </div>
        </div>
    );
}

/** Row actions: an icon button with a menu. Labelled for screen readers. */
export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
    return (
        <Menu position="bottom-end" width={240} shadow="lg" radius="md" withinPortal>
            <Menu.Target>
                <ActionIcon variant="subtle" color="gray" aria-label={label}>
                    <IconDots size={16} />
                </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>{children}</Menu.Dropdown>
        </Menu>
    );
}

/** Keeps the row actions column narrow and aligned to the right edge. */
export function RowActions({ children }: { children: ReactNode }) {
    return (
        <Group gap={4} wrap="nowrap" justify="flex-end" className="admin-row-actions">
            {children}
        </Group>
    );
}
