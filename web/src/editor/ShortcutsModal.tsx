/*
 * Keyboard shortcuts help of the page editor, opened with Ctrl+/ or from the toolbar.
 */
import { Kbd, Modal, Stack, Text } from "@mantine/core";

const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
    {
        title: "Текст",
        rows: [
            { keys: ["Ctrl", "B"], label: "Жирний" },
            { keys: ["Ctrl", "I"], label: "Курсив" },
            { keys: ["Ctrl", "U"], label: "Підкреслення" },
            { keys: ["Ctrl", "Shift", "S"], label: "Перекреслення" },
            { keys: ["Ctrl", "E"], label: "Код у рядку" },
            { keys: ["Ctrl", "Z"], label: "Скасувати" },
            { keys: ["Ctrl", "Shift", "Z"], label: "Повторити" },
        ],
    },
    {
        title: "Блоки",
        rows: [
            { keys: ["/"], label: "Меню блоків: графік, діаграма, формула, виноска та інші" },
            { keys: ["Ctrl", "Alt", "1"], label: "Заголовок 1 (також 2 і 3)" },
            { keys: ["Tab"], label: "Вкласти пункт списку" },
            { keys: ["Shift", "Tab"], label: "Винести пункт списку" },
        ],
    },
    {
        title: "Редактор",
        rows: [
            { keys: ["Ctrl", "/"], label: "Ця довідка" },
            { keys: ["Esc"], label: "Вийти з режиму фокусу" },
        ],
    },
];

export interface ShortcutsModalProps {
    opened: boolean;
    onClose: () => void;
}

export function ShortcutsModal({ opened, onClose }: ShortcutsModalProps) {
    return (
        <Modal opened={opened} onClose={onClose} title="Гарячі клавіші" size="md">
            <Stack gap="lg">
                {GROUPS.map((group) => (
                    <div key={group.title}>
                        <Text size="xs" fw={600} c="var(--app-text-faint)" mb={8}>
                            {group.title}
                        </Text>
                        <Stack gap={8}>
                            {group.rows.map((row) => (
                                <div key={row.label} className="editor-shortcut-row">
                                    <span className="editor-shortcut-keys">
                                        {row.keys.map((key) => (
                                            <Kbd key={key} size="sm">
                                                {key}
                                            </Kbd>
                                        ))}
                                    </span>
                                    <Text size="sm">{row.label}</Text>
                                </div>
                            ))}
                        </Stack>
                    </div>
                ))}
            </Stack>
        </Modal>
    );
}
