/*
 * Chart editor modal: a gallery of the chart types, the options that apply to the chosen type, a spreadsheet-like data
 * grid and a live preview drawn by the real renderer. The grid takes a paste of TSV or CSV from Excel or Google Sheets
 * and replaces the data with it. The form works on strings and only becomes a ChartSpec through parseChartSpec, so save
 * and read share one validator. Fields that the chosen type does not use are left out of the saved spec.
 */
import { useMemo, useState, type ClipboardEvent, type ReactNode } from "react";
import { ActionIcon, Alert, Button, Group, Modal, NumberInput, Select, Stack, Switch, Text, TextInput, UnstyledButton } from "@mantine/core";
import {
    IconChartArea,
    IconChartBar,
    IconChartBubble,
    IconChartDonut2,
    IconChartDots,
    IconChartInfographic,
    IconChartLine,
    IconChartPie,
    IconChartRadar,
    IconFilter,
    IconGrid4x4,
    IconPlus,
    IconTrash,
    IconTrendingUp,
} from "@tabler/icons-react";
import {
    CHART_HEIGHT_DEFAULT,
    CHART_HEIGHT_MAX,
    CHART_HEIGHT_MIN,
    CHART_MAX_POINTS,
    CHART_MAX_REFERENCE_LINES,
    CHART_MAX_SERIES,
    CHART_TYPE_HINTS,
    CHART_TYPE_LABELS,
    CHART_TYPE_OPTIONS,
    CHART_TYPES,
    parseChartSpec,
    type ChartCurve,
    type ChartOption,
    type ChartAxis,
    type ChartSeriesKind,
    type ChartSpec,
    type ChartType,
} from "./chartSpec";
import { ChartView } from "./ChartView";
import { seriesHex } from "./charts/chartModel";
import { pluralUk } from "../format";

export interface ChartEditorProps {
    opened: boolean;
    /** Chart to edit. Null is not used: a new chart starts from the sample spec of the slash menu. */
    spec: ChartSpec;
    onClose: () => void;
    onSave: (spec: ChartSpec) => void;
}

interface DraftSeries {
    name: string;
    /** Cell texts as typed or pasted; empty means no value. */
    values: string[];
    /** Colour as chosen by the author: a hex value or a palette name. Undefined means the palette colour. */
    color?: string;
    /** Composite only: how the series is drawn. */
    kind: ChartSeriesKind;
    /** Composite only: the value axis, and the unit shown with the series. */
    axis?: ChartAxis;
    unit?: string;
}

interface DraftLine {
    /** Text as typed, so an invalid value is reported by the parser. */
    y: string;
    label: string;
}

interface Draft {
    type: ChartType;
    title: string;
    unit: string;
    labels: string[];
    series: DraftSeries[];
    stacked: boolean;
    percent: boolean;
    horizontal: boolean;
    curve: ChartCurve;
    showValues: boolean;
    referenceLines: DraftLine[];
    legend: boolean;
    yMin: number | string;
    yMax: number | string;
    height: number | string;
}

const TYPE_ICONS: Record<ChartType, ReactNode> = {
    bar: <IconChartBar size={20} stroke={1.6} />,
    line: <IconChartLine size={20} stroke={1.6} />,
    area: <IconChartArea size={20} stroke={1.6} />,
    pie: <IconChartPie size={20} stroke={1.6} />,
    donut: <IconChartDonut2 size={20} stroke={1.6} />,
    scatter: <IconChartDots size={20} stroke={1.6} />,
    bubble: <IconChartBubble size={20} stroke={1.6} />,
    radar: <IconChartRadar size={20} stroke={1.6} />,
    composite: <IconChartInfographic size={20} stroke={1.6} />,
    funnel: <IconFilter size={20} stroke={1.6} />,
    heatmap: <IconGrid4x4 size={20} stroke={1.6} />,
    sparkline: <IconTrendingUp size={20} stroke={1.6} />,
};

const CURVE_OPTIONS = [
    { value: "linear", label: "Прямі відрізки" },
    { value: "monotone", label: "Плавна лінія" },
    { value: "step", label: "Сходинки" },
];

const KIND_OPTIONS: { value: ChartSeriesKind; label: string }[] = [
    { value: "bar", label: "Стовпці" },
    { value: "line", label: "Лінія" },
    { value: "area", label: "Площа" },
];

/** How many series a type takes: bubble needs exactly two (y and size), pie, donut, funnel and sparkline use one. */
export function seriesLimits(type: ChartType): { min: number; max: number } {
    if (type === "bubble") return { min: 2, max: 2 };
    if (type === "pie" || type === "donut" || type === "funnel" || type === "sparkline") return { min: 1, max: 1 };
    return { min: 1, max: CHART_MAX_SERIES };
}

/** Header of the first column of the grid, named after what the labels mean for the type. */
function labelHeader(type: ChartType): string {
    switch (type) {
        case "scatter":
        case "bubble":
            return "X";
        case "radar":
            return "Вісь";
        case "funnel":
            return "Етап";
        case "pie":
        case "donut":
            return "Сегмент";
        case "heatmap":
            return "Колонка";
        case "sparkline":
            return "Крок";
        default:
            return "Категорія";
    }
}

/** Short note under the grid for the types whose columns mean something other than the usual. */
const GRID_NOTES: Partial<Record<ChartType, string>> = {
    bubble: "Ряд 1 — значення осі Y, ряд 2 — розмір бульбашки. Підписи — числа по осі X.",
    heatmap: "Підписи — колонки матриці, ряди — її рядки. Кожна клітинка — одне число.",
    radar: "Кожен ряд — один багатокутник. Підписи — осі (щонайменше три).",
    composite: "Вид кожного ряду: стовпці, лінія або площа. Ряди накладаються на одну вісь.",
};

const isRoundType = (type: ChartType) => type === "pie" || type === "donut";

function draftFromSpec(spec: ChartSpec): Draft {
    return {
        type: spec.type,
        title: spec.title ?? "",
        unit: spec.unit ?? "",
        labels: [...spec.labels],
        series: spec.series.map((item) => ({
            name: item.name,
            values: item.values.map((value) => (value === null ? "" : String(value))),
            color: item.color,
            kind: item.type ?? "bar",
            axis: item.axis,
            unit: item.unit,
        })),
        stacked: Boolean(spec.stacked),
        percent: Boolean(spec.percent),
        horizontal: Boolean(spec.horizontal),
        curve: spec.curve ?? "linear",
        showValues: Boolean(spec.showValues),
        referenceLines: (spec.referenceLines ?? []).map((line) => ({ y: String(line.y), label: line.label ?? "" })),
        legend: spec.legend ?? (spec.series.length > 1 || isRoundType(spec.type)),
        yMin: spec.yMin ?? "",
        yMax: spec.yMax ?? "",
        height: spec.height ?? CHART_HEIGHT_DEFAULT,
    };
}

/** A number when the text is one, otherwise the text itself, so the parser names the bad value. */
function numberOrText(text: string): number | string {
    const value = Number(text.trim().replace(",", "."));
    return text.trim() !== "" && Number.isFinite(value) ? value : text;
}

/** Raw object for parseChartSpec. Only the options of the chosen type are written. Cell texts stay strings. */
function rawFromDraft(draft: Draft): Record<string, unknown> {
    const options = CHART_TYPE_OPTIONS[draft.type];
    const has = (option: ChartOption) => options.includes(option);
    const raw: Record<string, unknown> = {
        type: draft.type,
        labels: draft.labels,
        series: draft.series.map((item) => ({
            name: item.name.trim() || "Ряд",
            values: item.values.map((value) => (value.trim() === "" ? null : value.trim())),
            ...(item.color && has("seriesColor") ? { color: item.color } : {}),
            ...(has("seriesKind") ? { type: item.kind } : {}),
            ...(has("seriesAxis") && item.axis ? { axis: item.axis } : {}),
            ...(has("seriesAxis") && item.unit?.trim() ? { unit: item.unit.trim() } : {}),
        })),
    };
    if (draft.title.trim()) raw.title = draft.title.trim();
    if (has("unit") && draft.unit.trim()) raw.unit = draft.unit.trim();
    if (has("stacked") && draft.stacked) raw.stacked = true;
    if (has("percent") && draft.percent) raw.percent = true;
    if (has("horizontal") && draft.horizontal) raw.horizontal = true;
    if (has("curve") && draft.curve !== "linear") raw.curve = draft.curve;
    if (has("showValues") && draft.showValues) raw.showValues = true;
    if (has("referenceLines")) {
        const lines = draft.referenceLines
            .filter((line) => line.y.trim() !== "" || line.label.trim() !== "")
            .map((line) => ({ y: numberOrText(line.y), ...(line.label.trim() ? { label: line.label.trim() } : {}) }));
        if (lines.length > 0) raw.referenceLines = lines;
    }
    if (has("legend")) raw.legend = draft.legend;
    if (has("yRange")) {
        for (const key of ["yMin", "yMax"] as const) {
            const value = draft[key];
            const number = typeof value === "number" ? value : value === "" ? NaN : Number(String(value).replace(",", "."));
            if (Number.isFinite(number)) raw[key] = number;
        }
    }
    if (has("height")) {
        const number = typeof draft.height === "number" ? draft.height : Number(String(draft.height).replace(",", "."));
        if (Number.isFinite(number)) raw.height = number;
    }
    return raw;
}

/** Detects the delimiter of pasted text: tab (spreadsheets), semicolon (European CSV) or comma. */
export function detectDelimiter(text: string): string {
    if (text.includes("\t")) return "\t";
    const firstLine = text.split(/\r?\n/)[0] ?? "";
    return (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
}

/** Splits TSV or CSV text into rows of cells. Quoted CSV fields may hold delimiters and line breaks. */
export function parseTabular(text: string): string[][] {
    const delimiter = detectDelimiter(text);
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                field += char;
            }
            continue;
        }
        if (char === '"' && field === "") {
            quoted = true;
        } else if (char === delimiter) {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[index + 1] === "\n") index += 1;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else {
            field += char;
        }
    }
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows.filter((cells) => !(cells.length === 1 && cells[0].trim() === ""));
}

const looksNumeric = (cell: string) => {
    const value = cell.trim().replace(/\s/g, "").replace(",", ".");
    return value === "" || Number.isFinite(Number(value));
};

/** Builds a draft from a pasted table. The first row is a header when its cells after the label column are text. */
export function draftFromMatrix(matrix: string[][], base: Draft): Draft {
    const width = Math.max(1, ...matrix.map((row) => row.length));
    const rows = matrix.map((row) => Array.from({ length: width }, (_, column) => (row[column] ?? "").trim()));
    const dataRowsForLabels = rows.slice(rows.length > 1 ? 1 : 0);
    const hasLabelColumn = width > 1 && dataRowsForLabels.some((row) => !looksNumeric(row[0]));
    const labelColumn = hasLabelColumn ? 1 : 0;
    const headerRow = rows[0] ?? [];
    const hasHeader = rows.length > 1 && headerRow.slice(labelColumn).some((cell) => cell !== "" && !looksNumeric(cell));
    const dataRows = hasHeader ? rows.slice(1) : rows;
    const seriesCount = Math.max(1, width - labelColumn);
    const names = Array.from({ length: seriesCount }, (_, index) => {
        const name = hasHeader ? headerRow[labelColumn + index] : "";
        return name || `Ряд ${index + 1}`;
    });
    return {
        ...base,
        labels: dataRows.map((row, index) => (hasLabelColumn ? row[0] : String(index + 1))),
        series: names.map((name, index) => ({
            name,
            values: dataRows.map((row) => row[labelColumn + index] ?? ""),
            kind: "bar",
        })),
    };
}

/** Series of a draft brought within the limits of a type: single-series types keep the first, bubble gets its size series. */
function fitSeries(series: DraftSeries[], labels: string[], type: ChartType): DraftSeries[] {
    const { min, max } = seriesLimits(type);
    const kept = series.slice(0, max);
    while (kept.length < min) {
        const name = type === "bubble" ? "Розмір" : `Ряд ${kept.length + 1}`;
        kept.push({ name, values: labels.map(() => ""), kind: "bar" });
    }
    return kept;
}

interface ChartFormProps {
    initial: ChartSpec;
    onSave: (spec: ChartSpec) => void;
    onClose: () => void;
}

function ChartForm({ initial, onSave, onClose }: ChartFormProps) {
    const [draft, setDraft] = useState<Draft>(() => draftFromSpec(initial));
    const [pasteNote, setPasteNote] = useState<string | null>(null);
    const options = CHART_TYPE_OPTIONS[draft.type];
    const has = (option: ChartOption) => options.includes(option);
    const limits = seriesLimits(draft.type);

    const result = useMemo(() => parseChartSpec(JSON.stringify(rawFromDraft(draft))), [draft]);
    const issue = !result.ok
        ? result.error
        : draft.labels.length === 0
          ? "Додайте хоча б один рядок даних"
          : draft.series.length === 0
            ? "Додайте хоча б один ряд"
            : null;
    const canSave = result.ok && issue === null;

    const update = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

    const changeType = (type: ChartType) =>
        setDraft((current) => ({ ...current, type, series: fitSeries(current.series, current.labels, type) }));

    const setCell = (row: number, series: number, value: string) =>
        setDraft((current) => ({
            ...current,
            series: current.series.map((item, index) => (index === series ? { ...item, values: item.values.map((cell, at) => (at === row ? value : cell)) } : item)),
        }));

    const setLabel = (row: number, value: string) =>
        setDraft((current) => ({ ...current, labels: current.labels.map((label, at) => (at === row ? value : label)) }));

    const setSeriesField = (series: number, patch: Partial<DraftSeries>) =>
        setDraft((current) => ({ ...current, series: current.series.map((item, index) => (index === series ? { ...item, ...patch } : item)) }));

    const addRow = () =>
        setDraft((current) => ({
            ...current,
            labels: [...current.labels, String(current.labels.length + 1)],
            series: current.series.map((item) => ({ ...item, values: [...item.values, ""] })),
        }));

    const removeRow = (row: number) =>
        setDraft((current) => ({
            ...current,
            labels: current.labels.filter((_, index) => index !== row),
            series: current.series.map((item) => ({ ...item, values: item.values.filter((_, index) => index !== row) })),
        }));

    const addSeries = () =>
        setDraft((current) => ({
            ...current,
            series: [...current.series, { name: `Ряд ${current.series.length + 1}`, values: current.labels.map(() => ""), kind: "bar" }],
        }));

    const removeSeries = (series: number) =>
        setDraft((current) => ({ ...current, series: current.series.filter((_, index) => index !== series) }));

    const addLine = () => setDraft((current) => ({ ...current, referenceLines: [...current.referenceLines, { y: "", label: "" }] }));

    const setLine = (index: number, patch: Partial<DraftLine>) =>
        setDraft((current) => ({
            ...current,
            referenceLines: current.referenceLines.map((line, at) => (at === index ? { ...line, ...patch } : line)),
        }));

    const removeLine = (index: number) =>
        setDraft((current) => ({ ...current, referenceLines: current.referenceLines.filter((_, at) => at !== index) }));

    const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
        const text = event.clipboardData.getData("text/plain");
        if (!text.includes("\t") && !text.includes("\n")) return;
        const matrix = parseTabular(text);
        if (matrix.length === 0) return;
        event.preventDefault();
        setDraft((current) => {
            const next = draftFromMatrix(matrix, current);
            return { ...next, series: fitSeries(next.series, next.labels, next.type) };
        });
        const columns = Math.max(...matrix.map((row) => row.length));
        const pastedRows = matrix.length;
        const pastedSeries = Math.max(1, columns - 1);
        setPasteNote(
            `Вставлено ${pastedRows} ${pluralUk(pastedRows, "рядок", "рядки", "рядків")} і ${pastedSeries} ${pluralUk(pastedSeries, "ряд", "ряди", "рядів")}. Дані таблиці замінено.`,
        );
    };

    const save = () => {
        if (result.ok && canSave) onSave(result.spec);
    };

    const note = GRID_NOTES[draft.type];

    return (
        <Stack gap="lg">
            <div className="editor-chart-form">
                <div className="editor-chart-form-main">
                    <div>
                        <Text component="div" size="sm" fw={600} mb={8}>
                            Тип графіка
                        </Text>
                        <div className="editor-chart-types" role="group" aria-label="Тип графіка">
                            {CHART_TYPES.map((type) => (
                                <UnstyledButton
                                    key={type}
                                    className="editor-chart-type"
                                    data-active={draft.type === type ? "true" : undefined}
                                    aria-pressed={draft.type === type}
                                    title={CHART_TYPE_HINTS[type]}
                                    onClick={() => changeType(type)}
                                >
                                    {TYPE_ICONS[type]}
                                    <span>{CHART_TYPE_LABELS[type]}</span>
                                </UnstyledButton>
                            ))}
                        </div>
                        <Text size="xs" c="var(--app-text-muted)" mt={8}>
                            {CHART_TYPE_HINTS[draft.type]}
                        </Text>
                    </div>

                    <div className="editor-chart-options">
                        <TextInput
                            label="Назва"
                            placeholder="Наприклад: Продажі за квартал"
                            value={draft.title}
                            maxLength={200}
                            onChange={(event) => update({ title: event.currentTarget.value })}
                        />
                        {has("unit") && (
                            <TextInput
                                label="Одиниця виміру"
                                placeholder="грн, %, шт."
                                value={draft.unit}
                                maxLength={24}
                                onChange={(event) => update({ unit: event.currentTarget.value })}
                            />
                        )}
                        {has("yRange") && (
                            <>
                                <NumberInput label="Мін. значення осі Y" placeholder="авто" value={draft.yMin} onChange={(value) => update({ yMin: value })} />
                                <NumberInput label="Макс. значення осі Y" placeholder="авто" value={draft.yMax} onChange={(value) => update({ yMax: value })} />
                            </>
                        )}
                        {has("height") && (
                            <NumberInput
                                label="Висота, px"
                                min={CHART_HEIGHT_MIN}
                                max={CHART_HEIGHT_MAX}
                                step={20}
                                value={draft.height}
                                onChange={(value) => update({ height: value })}
                            />
                        )}
                        {has("curve") && (
                            <Select
                                label="Форма лінії"
                                data={CURVE_OPTIONS}
                                value={draft.curve}
                                allowDeselect={false}
                                onChange={(value) => value && update({ curve: value as ChartCurve })}
                            />
                        )}
                    </div>

                    {(has("stacked") || has("percent") || has("horizontal") || has("showValues") || has("legend")) && (
                        <Group gap="lg">
                            {has("stacked") && (
                                <Switch
                                    label="Накопичувати"
                                    checked={draft.stacked}
                                    disabled={draft.percent}
                                    onChange={(event) => update({ stacked: event.currentTarget.checked })}
                                />
                            )}
                            {has("percent") && (
                                <Switch label="Частки від 100%" checked={draft.percent} onChange={(event) => update({ percent: event.currentTarget.checked })} />
                            )}
                            {has("horizontal") && (
                                <Switch label="Горизонтальні" checked={draft.horizontal} onChange={(event) => update({ horizontal: event.currentTarget.checked })} />
                            )}
                            {has("showValues") && (
                                <Switch label="Показувати значення" checked={draft.showValues} onChange={(event) => update({ showValues: event.currentTarget.checked })} />
                            )}
                            {has("legend") && <Switch label="Легенда" checked={draft.legend} onChange={(event) => update({ legend: event.currentTarget.checked })} />}
                        </Group>
                    )}

                    {has("referenceLines") && (
                        <div>
                            <Group justify="space-between" align="center" mb={4}>
                                <Text size="sm" fw={600}>
                                    Опорні лінії
                                </Text>
                                <Button
                                    variant="default"
                                    size="xs"
                                    leftSection={<IconPlus size={14} />}
                                    onClick={addLine}
                                    disabled={draft.referenceLines.length >= CHART_MAX_REFERENCE_LINES}
                                >
                                    Додати лінію
                                </Button>
                            </Group>
                            {draft.referenceLines.map((line, index) => (
                                <Group key={index} gap={8} mt={8} wrap="nowrap" align="center">
                                    <TextInput
                                        w={120}
                                        placeholder="Значення Y"
                                        aria-label={`Опорна лінія ${index + 1}: значення Y`}
                                        inputMode="decimal"
                                        value={line.y}
                                        onChange={(event) => setLine(index, { y: event.currentTarget.value })}
                                    />
                                    <TextInput
                                        style={{ flex: 1 }}
                                        placeholder="Підпис, наприклад «План»"
                                        aria-label={`Опорна лінія ${index + 1}: підпис`}
                                        maxLength={60}
                                        value={line.label}
                                        onChange={(event) => setLine(index, { label: event.currentTarget.value })}
                                    />
                                    <ActionIcon aria-label={`Видалити опорну лінію ${index + 1}`} onClick={() => removeLine(index)}>
                                        <IconTrash size={16} />
                                    </ActionIcon>
                                </Group>
                            ))}
                        </div>
                    )}

                    <div>
                        <Group justify="space-between" align="center" mb={8}>
                            <Text size="sm" fw={600}>
                                Дані
                            </Text>
                            <Group gap={8}>
                                <Button
                                    variant="default"
                                    size="xs"
                                    leftSection={<IconPlus size={14} />}
                                    onClick={addRow}
                                    disabled={(draft.labels.length + 1) * Math.max(1, draft.series.length) > CHART_MAX_POINTS}
                                >
                                    Додати рядок
                                </Button>
                                <Button
                                    variant="default"
                                    size="xs"
                                    leftSection={<IconPlus size={14} />}
                                    onClick={addSeries}
                                    disabled={draft.series.length >= limits.max}
                                >
                                    Додати ряд
                                </Button>
                            </Group>
                        </Group>
                        <div className="editor-chart-grid-wrap" onPaste={onPaste}>
                            <table className="editor-chart-grid" aria-label="Дані графіка">
                                <thead>
                                    <tr>
                                        <th scope="col" className="editor-chart-grid-label">
                                            {labelHeader(draft.type)}
                                        </th>
                                        {draft.series.map((item, series) => (
                                            <th scope="col" key={series}>
                                                <div className="editor-chart-series-head">
                                                    <input
                                                        className="editor-chart-cell"
                                                        aria-label={`Назва ряду ${series + 1}`}
                                                        value={item.name}
                                                        maxLength={60}
                                                        onChange={(event) => setSeriesField(series, { name: event.currentTarget.value })}
                                                    />
                                                    {has("seriesAxis") && (
                                                        <select
                                                            className="editor-chart-kind"
                                                            aria-label={`Вісь ряду ${series + 1}`}
                                                            value={item.axis ?? "left"}
                                                            onChange={(event) => setSeriesField(series, { axis: event.currentTarget.value as ChartAxis })}
                                                        >
                                                            <option value="left">Ліва вісь</option>
                                                            <option value="right">Права вісь</option>
                                                        </select>
                                                    )}
                                                    {has("seriesAxis") && (
                                                        <input
                                                            className="editor-chart-cell editor-chart-unit-input"
                                                            aria-label={`Одиниця ряду ${series + 1}`}
                                                            placeholder="одиниця"
                                                            maxLength={24}
                                                            value={item.unit ?? ""}
                                                            onChange={(event) => setSeriesField(series, { unit: event.currentTarget.value })}
                                                        />
                                                    )}
                                                    {has("seriesKind") && (
                                                        <select
                                                            className="editor-chart-kind"
                                                            aria-label={`Вид ряду ${series + 1}`}
                                                            value={item.kind}
                                                            onChange={(event) => setSeriesField(series, { kind: event.currentTarget.value as ChartSeriesKind })}
                                                        >
                                                            {KIND_OPTIONS.map((option) => (
                                                                <option key={option.value} value={option.value}>
                                                                    {option.label}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    )}
                                                    {has("seriesColor") && (
                                                        <input
                                                            type="color"
                                                            className="editor-chart-color"
                                                            aria-label={`Колір ряду ${series + 1}`}
                                                            title="Колір ряду"
                                                            value={seriesHex(item, series)}
                                                            onChange={(event) => setSeriesField(series, { color: event.currentTarget.value })}
                                                        />
                                                    )}
                                                    {has("seriesColor") && item.color && (
                                                        <button type="button" className="editor-chart-auto" onClick={() => setSeriesField(series, { color: undefined })}>
                                                            Авто
                                                        </button>
                                                    )}
                                                    {draft.series.length > limits.min && (
                                                        <button
                                                            type="button"
                                                            className="editor-chart-remove"
                                                            aria-label={`Видалити ряд ${series + 1}`}
                                                            onClick={() => removeSeries(series)}
                                                        >
                                                            <IconTrash size={14} />
                                                        </button>
                                                    )}
                                                </div>
                                            </th>
                                        ))}
                                        <th scope="col" className="editor-chart-grid-actions" aria-label="Дії з рядком" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {draft.labels.map((label, row) => (
                                        <tr key={row}>
                                            <td className="editor-chart-grid-label">
                                                <input
                                                    className="editor-chart-cell"
                                                    aria-label={`Рядок ${row + 1}, підпис`}
                                                    value={label}
                                                    maxLength={120}
                                                    onChange={(event) => setLabel(row, event.currentTarget.value)}
                                                />
                                            </td>
                                            {draft.series.map((item, series) => (
                                                <td key={series}>
                                                    <input
                                                        className="editor-chart-cell is-number"
                                                        inputMode="decimal"
                                                        aria-label={`${item.name}, рядок ${row + 1}`}
                                                        value={item.values[row] ?? ""}
                                                        onChange={(event) => setCell(row, series, event.currentTarget.value)}
                                                    />
                                                </td>
                                            ))}
                                            <td className="editor-chart-grid-actions">
                                                <button
                                                    type="button"
                                                    className="editor-chart-remove"
                                                    aria-label={`Видалити рядок ${row + 1}`}
                                                    onClick={() => removeRow(row)}
                                                    disabled={draft.labels.length <= 1}
                                                >
                                                    <IconTrash size={14} />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <Text size="xs" c="var(--app-text-faint)" mt={8}>
                            Скопіюйте таблицю з Excel або Google Таблиць і вставте в будь-яку клітинку. Дані таблиці замінять поточні.
                        </Text>
                        {note && (
                            <Text size="xs" c="var(--app-text-faint)" mt={4}>
                                {note}
                            </Text>
                        )}
                        {pasteNote && (
                            <Text size="xs" c="var(--app-text-muted)" mt={4} role="status">
                                {pasteNote}
                            </Text>
                        )}
                    </div>
                </div>

                <div className="editor-chart-form-preview">
                    <Text component="div" size="sm" fw={600} mb={8}>
                        Попередній перегляд
                    </Text>
                    {result.ok && issue === null ? (
                        <div className="editor-chart-preview-frame">
                            <ChartView spec={result.spec} fallbackHeight={260} tools={false} />
                        </div>
                    ) : (
                        <Alert color="orange" variant="light" title="Графік ще не готовий">
                            {issue ?? "Перевірте дані"}
                        </Alert>
                    )}
                </div>
            </div>

            <Group justify="flex-end" gap={8}>
                <Button variant="default" onClick={onClose}>
                    Скасувати
                </Button>
                <Button onClick={save} disabled={!canSave}>
                    Зберегти графік
                </Button>
            </Group>
        </Stack>
    );
}

/** Modal that edits one chart. The form is mounted per opening, so every session starts from the stored spec. */
export function ChartEditor({ opened, spec, onClose, onSave }: ChartEditorProps) {
    return (
        <Modal opened={opened} onClose={onClose} title="Редагування графіка" size="xl" centered>
            {opened && <ChartForm initial={spec} onSave={onSave} onClose={onClose} />}
        </Modal>
    );
}
