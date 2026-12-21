/*
 * Ways to add a block: the extended slash menu (with the wiki's blocks, Ukrainian titles and English aliases) and the
 * insert actions of the toolbar. Both insert through the same table of block definitions.
 */
import type { ReactElement } from "react";
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu, type BlockNoteEditor, type PartialBlock } from "@blocknote/core";
import { getDefaultReactSlashMenuItems, type DefaultReactSuggestionItem } from "@blocknote/react";
import { IconAlertSquareRounded, IconChartBar, IconChevronRight, IconMathFunction, IconNumbers, IconSchema, IconSitemap } from "@tabler/icons-react";
import { sampleChartSpec, stringifyChartSpec } from "./chartSpec";
import { sampleKpiSpec, serializeKpiSpec } from "./kpiSpec";
import { DEFAULT_MATH_SOURCE } from "./MathBlock";
import { DEFAULT_MERMAID_SOURCE } from "./mermaidTemplates";

type AnyEditor = BlockNoteEditor<any, any, any>;

/** Blocks the toolbar's insert menu adds. "studio" opens the diagram picker instead of inserting a block. */
export type InsertKind = "table" | "image" | "file" | "chart" | "kpi" | "mermaid" | "math" | "callout" | "collapsible" | "divider" | "studio";

/** Block JSON for an insert kind. The chart starts from sample data, the diagram and formula from working examples. */
export function blockForKind(kind: Exclude<InsertKind, "studio">): PartialBlock<any, any, any> {
    switch (kind) {
        case "table":
            return { type: "table" };
        case "image":
            return { type: "image" };
        case "file":
            return { type: "file" };
        case "chart":
            return { type: "chart", props: { spec: stringifyChartSpec(sampleChartSpec("bar")) } };
        case "kpi":
            return { type: "kpi", props: { spec: serializeKpiSpec(sampleKpiSpec()) } };
        case "mermaid":
            return { type: "mermaid", props: { source: DEFAULT_MERMAID_SOURCE } };
        case "math":
            return { type: "math", props: { source: DEFAULT_MATH_SOURCE } };
        case "callout":
            return { type: "callout", props: { type: "note" }, content: "" };
        case "collapsible":
            return { type: "toggleListItem" };
        case "divider":
            return { type: "divider" };
    }
}

/** Inserts a block after the cursor block (or replaces the cursor block when it is empty). */
export function insertKind(editor: AnyEditor, kind: Exclude<InsertKind, "studio">): void {
    insertOrUpdateBlockForSlashMenu(editor, blockForKind(kind));
}

export interface SlashActions {
    /** Opens the picker of diagrams from "Студія схем". */
    openStudioPicker: () => void;
}

interface SlashEntry {
    kind: Exclude<InsertKind, "studio">;
    title: string;
    subtext: string;
    aliases: string[];
    icon: ReactElement;
}

const WIKI_ENTRIES: SlashEntry[] = [
    {
        kind: "chart",
        title: "Графік",
        subtext: "Стовпчикова, лінійна, кругова або точкова діаграма з даними",
        aliases: ["chart", "graph", "plot", "bar", "line", "pie", "donut", "графік", "діаграма даних", "діаграма"],
        icon: <IconChartBar size={18} />,
    },
    {
        kind: "kpi",
        title: "Ключові показники",
        subtext: "Два-чотири великі числа з динамікою для звіту",
        aliases: ["kpi", "metrics", "numbers", "stats", "показники", "ключові показники", "метрики", "цифри", "кпі"],
        icon: <IconNumbers size={18} />,
    },
    {
        kind: "mermaid",
        title: "Діаграма",
        subtext: "Блок-схема, послідовність, Ганта, mind map, таймлайн, ER",
        aliases: ["mermaid", "diagram", "flowchart", "flow", "gantt", "mindmap", "timeline", "діаграма", "блок-схема", "схема"],
        icon: <IconSitemap size={18} />,
    },
    {
        kind: "math",
        title: "Формула",
        subtext: "Математична формула у TeX",
        aliases: ["math", "formula", "latex", "tex", "katex", "формула", "рівняння"],
        icon: <IconMathFunction size={18} />,
    },
    {
        kind: "callout",
        title: "Виноска",
        subtext: "Примітка, порада, важливо, попередження або обережність",
        aliases: ["callout", "note", "alert", "tip", "warning", "important", "caution", "виноска", "примітка", "порада", "попередження"],
        icon: <IconAlertSquareRounded size={18} />,
    },
    {
        kind: "collapsible",
        title: "Згортка",
        subtext: "Заголовок, під яким сховано текст; читач розгортає його кліком",
        aliases: ["collapsible", "collapse", "expand", "toggle", "details", "spoiler", "згортка", "розгорнути", "спойлер", "розгортаємий"],
        icon: <IconChevronRight size={18} />,
    },
];

/**
 * BlockNote's items the wiki leaves out, by the key the items carry at run time (their type omits it): its toggle list is the wiki's "Згортка" above, and toggle headings have no
 * Markdown form, so they would be saved as plain headings.
 */
const HIDDEN_BUILTIN = /^toggle_(list|heading)/;

/**
 * Slash menu items: the wiki's blocks first, then BlockNote's own (headings, lists, table, media, divider).
 * The menu is built per editor; the same items feed the filter on every keystroke after "/".
 */
export function buildSlashItems(editor: AnyEditor, actions: SlashActions): DefaultReactSuggestionItem[] {
    const wiki: DefaultReactSuggestionItem[] = WIKI_ENTRIES.map((entry) => ({
        title: entry.title,
        subtext: entry.subtext,
        aliases: entry.aliases,
        group: "Блоки вікі",
        icon: entry.icon,
        onItemClick: () => insertKind(editor, entry.kind),
    }));
    const studio: DefaultReactSuggestionItem = {
        title: "Схема зі Студії",
        subtext: "Посилання на схему з «Студії схем» з карткою в тексті",
        aliases: ["studio", "схема", "студія", "студія схем", "studio diagram"],
        group: "Блоки вікі",
        icon: <IconSchema size={18} />,
        onItemClick: () => actions.openStudioPicker(),
    };
    const builtin = getDefaultReactSlashMenuItems(editor).filter((item) => !HIDDEN_BUILTIN.test((item as { key?: string }).key ?? ""));
    return [...wiki, studio, ...builtin];
}

/** The slash menu's filter, re-exported so the editor needs one import for its menu. */
export { filterSuggestionItems };
