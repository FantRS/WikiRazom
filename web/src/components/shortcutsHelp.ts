// Rows of the keyboard help overlay (ShortcutsModal.tsx), kept out of the component so the rules can be tested without a DOM.

export interface Shortcut {
    label: string;
    /** Keys pressed together, or in turn when `sequence` is set. */
    keys: string[];
    sequence?: boolean;
    /** An alternative combination, shown after "або". */
    alt?: string[];
}

export interface ShortcutGroup {
    title: string;
    items: Shortcut[];
}

export const LEFT_COLUMN: ShortcutGroup[] = [
    {
        title: "Навігація",
        items: [
            { label: "Пошук і команди", keys: ["/"], alt: ["Ctrl", "K"] },
            { label: "Головна", keys: ["G", "H"], sequence: true },
        ],
    },
    {
        title: "Сторінка",
        items: [
            { label: "Редагувати сторінку", keys: ["E"] },
            { label: "Режим фокусу", keys: ["F"] },
        ],
    },
];

/**
 * The right column. The AI row is listed only when the palette takes Tab for AI, so `aiEnabled` must be the palette's own
 * gate (SearchModal: AI status on and the palette feature on). With AI off, Tab moves focus, and the row would promise otherwise.
 */
export function rightColumn(aiEnabled: boolean): ShortcutGroup[] {
    const search: Shortcut[] = [
        { label: "Вибір результату", keys: ["↑", "↓"] },
        { label: "Відкрити", keys: ["Enter"] },
        ...(aiEnabled ? [{ label: "Запитати WikiRazom AI", keys: ["Tab"] }] : []),
        { label: "Закрити", keys: ["Esc"] },
    ];
    return [
        { title: "У пошуку", items: search },
        { title: "Довідка", items: [{ label: "Ця довідка", keys: ["?"] }] },
    ];
}
