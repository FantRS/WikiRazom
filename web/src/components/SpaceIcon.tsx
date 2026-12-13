import { Box } from "@mantine/core";
import {
    IconBook,
    IconBriefcase,
    IconBulb,
    IconChartBar,
    IconCode,
    IconDatabase,
    IconFile,
    IconGlobe,
    IconLock,
    IconRobot,
    IconRocket,
    IconShield,
    IconTools,
    IconUsers,
} from "@tabler/icons-react";
import type { ComponentType } from "react";

type IconComponent = ComponentType<{ size?: number; stroke?: number }>;

export interface SpaceIconOption {
    key: string;
    label: string;
    Icon: IconComponent;
    /** Mantine palette name, so light and dark themes both get a readable tile. */
    color: string;
}

/** The icons a space can use. Values are stored in the space's `icon` field. */
export const SPACE_ICON_OPTIONS: SpaceIconOption[] = [
    { key: "book", label: "Документація", Icon: IconBook, color: "brand" },
    { key: "briefcase", label: "Бізнес-процеси", Icon: IconBriefcase, color: "grape" },
    { key: "users", label: "Команди", Icon: IconUsers, color: "teal" },
    { key: "robot", label: "Агенти", Icon: IconRobot, color: "violet" },
    { key: "lock", label: "Конфіденційне", Icon: IconLock, color: "red" },
    { key: "shield", label: "Безпека", Icon: IconShield, color: "orange" },
    { key: "code", label: "Розробка", Icon: IconCode, color: "blue" },
    { key: "database", label: "Дані", Icon: IconDatabase, color: "cyan" },
    { key: "chart", label: "Аналітика", Icon: IconChartBar, color: "green" },
    { key: "rocket", label: "Запуски", Icon: IconRocket, color: "pink" },
    { key: "globe", label: "Клієнти", Icon: IconGlobe, color: "lime" },
    { key: "bulb", label: "Ідеї", Icon: IconBulb, color: "yellow" },
    { key: "tools", label: "Інструменти", Icon: IconTools, color: "gray" },
    { key: "file", label: "Файли", Icon: IconFile, color: "gray" },
];

export const DEFAULT_SPACE_ICON = "book";

const byKey = new Map(SPACE_ICON_OPTIONS.map((option) => [option.key, option]));

/**
 * Spaces seeded before the icon set stored emoji. Each one maps to the Tabler icon with the same meaning.
 * Emoji variation selectors (U+FE0F) are stripped on both sides, so "🛡" and "🛡️" match the same entry.
 */
const LEGACY_EMOJI_KEYS: Record<string, string> = {
    "📘": "book",
    "📚": "book",
    "📖": "book",
    "💼": "briefcase",
    "👥": "users",
    "🤖": "robot",
    "🔒": "lock",
    "🔐": "lock",
    "🛡": "shield",
    "💻": "code",
    "🗄": "database",
    "📊": "chart",
    "🚀": "rocket",
    "🌍": "globe",
    "💡": "bulb",
    "🛠": "tools",
    "📄": "file",
    "📁": "file",
};

const stripVariationSelector = (value: string): string => value.replace(/️/g, "");

const legacyByEmoji = new Map(Object.entries(LEGACY_EMOJI_KEYS).map(([emoji, key]) => [stripVariationSelector(emoji), key]));

/** The option key a stored value stands for: a key as is, a legacy emoji as its key, anything else unchanged. */
export function resolveSpaceIconKey(value: string): string {
    if (byKey.has(value)) return value;
    return legacyByEmoji.get(stripVariationSelector(value)) ?? value;
}

/** Human label for a stored icon value. Legacy emoji get the label of their mapped icon. */
export function spaceIconLabel(value: string): string {
    return byKey.get(resolveSpaceIconKey(value))?.label ?? "Власна іконка";
}

/**
 * The value a select shows for a stored icon: its option key (a legacy emoji maps to its key), or the stored value itself
 * when no option matches.
 */
export function spaceIconSelectValue(value: string): string {
    const current = value || DEFAULT_SPACE_ICON;
    const key = resolveSpaceIconKey(current);
    return byKey.has(key) ? key : current;
}

/**
 * The options of the icon select. A stored value that matches no option is listed too, as "Власна: …", so the select shows
 * it instead of looking empty; choosing another icon replaces it.
 */
export function spaceIconSelectData(value: string): { value: string; label: string }[] {
    const options = SPACE_ICON_OPTIONS.map((option) => ({ value: option.key, label: option.label }));
    const current = value || DEFAULT_SPACE_ICON;
    if (byKey.has(resolveSpaceIconKey(current))) return options;
    return [...options, { value: current, label: `Власна: ${current}` }];
}

/** A square tile with the space's icon. Values that map to no icon are shown as plain text. */
export function SpaceIcon({ value, size = 40 }: { value: string; size?: number }) {
    const option = byKey.get(resolveSpaceIconKey(value));
    const tileStyle = {
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        boxShadow: "inset 0 0 0 1px var(--app-border)",
    } as const;
    if (!option) {
        return (
            <Box aria-hidden style={{ ...tileStyle, background: "var(--app-surface-sunken)", fontSize: size * 0.5, lineHeight: 1 }}>
                {value || "•"}
            </Box>
        );
    }
    const { Icon, color } = option;
    return (
        <Box
            aria-hidden
            style={{
                ...tileStyle,
                background: `var(--mantine-color-${color}-light)`,
                color: `var(--mantine-color-${color}-light-color)`,
            }}
        >
            {/* Small tiles (sidebar) need a relatively larger, bolder glyph to stay legible. */}
            <Icon size={Math.round(size * (size <= 24 ? 0.66 : 0.5))} stroke={size <= 24 ? 2 : 1.7} />
        </Box>
    );
}
