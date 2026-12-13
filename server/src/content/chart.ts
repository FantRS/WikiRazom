/**
 * Chart blocks: the zod schema an agent's chart input is validated with, and the ```chart fence it becomes.
 * The rules mirror web/src/editor/chartSpec.ts (the editor's parser), so a spec that passes here renders in the editor.
 *
 * Agent charts (insert_chart) are capped at 500 points (labels x series). The editor accepts up to 5000, so
 * validate_content checks stored charts against the larger limit and does not flag a chart a person made in the editor.
 */
import { z } from "zod";

export const CHART_TYPES = ["bar", "line", "area", "pie", "donut", "scatter", "bubble", "radar", "composite", "funnel", "heatmap", "sparkline"] as const;
export const CHART_COLOR_NAMES = ["brand", "teal", "orange", "grape", "cyan", "pink", "lime", "yellow", "green", "red", "blue", "gray"] as const;
export const CHART_SERIES_KINDS = ["bar", "line", "area"] as const;
export const CHART_CURVES = ["linear", "monotone", "step"] as const;
export const CHART_AXES = ["left", "right"] as const;
export const CHART_MAX_SERIES = 12;
/** Points an agent may insert: labels times series. */
export const CHART_MAX_POINTS = 500;
/** Points a stored chart may have, as the editor allows them. */
export const CHART_STORED_MAX_POINTS = 5000;
export const CHART_HEIGHT_MIN = 160;
export const CHART_HEIGHT_MAX = 640;
export const CHART_MAX_REFERENCE_LINES = 10;

const chartTypeText = CHART_TYPES.join(", ");

/** Fields of a chart. `strict` applies the agent limits (range of height, a point budget); stored charts are clamped by the editor instead. */
function chartShape(maxPoints: number, strictHeight: boolean) {
    return {
        type: z.enum(CHART_TYPES).describe(`Тип: ${chartTypeText}.`),
        title: z.string().min(1).max(200).optional().describe("Заголовок графіка (необов'язково)."),
        labels: z
            .array(z.string().max(200))
            .min(1)
            .max(maxPoints)
            .describe("Підписи: категорії; для scatter і bubble - числа як рядки. Кількість має дорівнювати довжині кожного values."),
        series: z
            .array(
                z.object({
                    name: z.string().min(1).max(100).describe("Назва ряду (для легенди)."),
                    values: z.array(z.number().finite().nullable()).max(maxPoints).describe("Числа; null - пропуск."),
                    color: z
                        .string()
                        .max(20)
                        .optional()
                        .describe(`#hex або назва кольору: ${CHART_COLOR_NAMES.join(", ")}.`),
                    type: z.enum(CHART_SERIES_KINDS).optional().describe("Тільки для composite: bar, line або area."),
                    axis: z
                        .enum(CHART_AXES)
                        .optional()
                        .describe("Тільки для composite: left (ліва вісь) або right (права вісь, для ряду з іншим масштабом)."),
                    unit: z.string().min(1).max(30).optional().describe("Одиниця ряду: показується в підказці, для правої осі - на її поділках."),
                }),
            )
            .min(1)
            .max(CHART_MAX_SERIES)
            .describe(`Ряди даних, до ${CHART_MAX_SERIES}. Кожен values має довжину labels.`),
        stacked: z.boolean().optional().describe("true - стовпчики або площі складаються одні на одні (bar, area)."),
        percent: z.boolean().optional().describe("true - частки від 100% (bar, area); має пріоритет над stacked."),
        horizontal: z.boolean().optional().describe("true - горизонтальні стовпчики (bar)."),
        curve: z.enum(CHART_CURVES).optional().describe("Форма лінії: linear, monotone або step (line, area, composite, sparkline)."),
        showValues: z.boolean().optional().describe("true - показувати значення на точках або стовпчиках."),
        referenceLines: z
            .array(
                z.object({
                    y: z.number().finite().describe("Значення осі Y, на якому проведена лінія."),
                    label: z.string().min(1).max(60).optional().describe("Підпис лінії, наприклад «План»."),
                }),
            )
            .max(CHART_MAX_REFERENCE_LINES)
            .optional()
            .describe(`Горизонтальні опорні лінії, до ${CHART_MAX_REFERENCE_LINES}.`),
        legend: z.boolean().optional().describe("Показувати легенду."),
        unit: z.string().min(1).max(30).optional().describe("Одиниця виміру для підписів, наприклад «тис. грн»."),
        yMin: z.number().finite().optional().describe("Мінімум осі Y (менший за yMax)."),
        yMax: z.number().finite().optional().describe("Максимум осі Y."),
        height: strictHeight
            ? z.number().int().min(CHART_HEIGHT_MIN).max(CHART_HEIGHT_MAX).optional().describe(`Висота в пікселях, ${CHART_HEIGHT_MIN}-${CHART_HEIGHT_MAX} (типово 300).`)
            : z.number().finite().optional(),
    };
}

/** Top-level chart fields as the MCP input shape of insert_chart. */
export const chartFields = chartShape(CHART_MAX_POINTS, true);

const COLOR_PATTERN = /^#[0-9a-fA-F]{3,8}$/;
const NUMERIC_LABEL = (label: string) => label.trim() !== "" && Number.isFinite(Number(label.replace(",", ".")));

type ChartCheckInput = {
    type: (typeof CHART_TYPES)[number];
    labels: string[];
    series: { name: string; values: (number | null)[]; color?: string; type?: string }[];
    yMin?: number;
    yMax?: number;
};

/** Rules that depend on several fields or on the type. The same checks the editor's parser makes, plus the agent limits. */
function chartRules(maxPoints: number) {
    return (spec: ChartCheckInput, ctx: z.RefinementCtx) => {
        spec.series.forEach((item, index) => {
            if (item.values.length !== spec.labels.length) {
                ctx.addIssue({
                    code: "custom",
                    path: ["series", index, "values"],
                    message: `Ряд ${index + 1}: values має ${item.values.length} значень, а labels - ${spec.labels.length}`,
                });
            }
            if (item.color !== undefined && !COLOR_PATTERN.test(item.color) && !(CHART_COLOR_NAMES as readonly string[]).includes(item.color)) {
                ctx.addIssue({ code: "custom", path: ["series", index, "color"], message: `Невідомий колір «${item.color}»` });
            }
        });
        if (spec.labels.length * spec.series.length > maxPoints) {
            ctx.addIssue({ code: "custom", path: ["labels"], message: `Забагато точок даних (більше ${maxPoints})` });
        }
        if (spec.yMin !== undefined && spec.yMax !== undefined && spec.yMin >= spec.yMax) {
            ctx.addIssue({ code: "custom", path: ["yMin"], message: "yMin має бути меншим за yMax" });
        }
        if (spec.type === "scatter" || spec.type === "bubble") {
            const kind = spec.type === "bubble" ? "бульбашкової" : "точкової";
            spec.labels.forEach((label, index) => {
                if (!NUMERIC_LABEL(label)) {
                    ctx.addIssue({ code: "custom", path: ["labels", index], message: `Для ${kind} діаграми підпис «${label}» має бути числом` });
                }
            });
        }
        if (spec.type === "bubble") {
            if (spec.series.length < 2) {
                ctx.addIssue({ code: "custom", path: ["series"], message: "Бульбашкова діаграма потребує два ряди: y і розмір бульбашки" });
            } else if ((spec.series[1]?.values ?? []).some((value) => value !== null && value < 0)) {
                ctx.addIssue({ code: "custom", path: ["series", 1, "values"], message: "Розмір бульбашки не може бути від'ємним" });
            }
        }
        if (spec.type === "radar" && spec.labels.length < 3) {
            ctx.addIssue({ code: "custom", path: ["labels"], message: "Радарна діаграма потребує щонайменше 3 осей (labels)" });
        }
        if (spec.type === "funnel") {
            spec.series.forEach((item, index) => {
                if (item.values.some((value) => value !== null && value < 0)) {
                    ctx.addIssue({ code: "custom", path: ["series", index, "values"], message: "Воронка не приймає від'ємні значення" });
                }
            });
        }
    };
}

/** Validates an agent's complete chart: lengths, colours, axis range, the point budget and the type rules. */
export const chartSpecSchema = z.object(chartFields).superRefine(chartRules(CHART_MAX_POINTS));

/** Stored charts: the editor's limits. validate_content uses this, so the editor's own charts are not flagged. */
const storedChartSchema = z.object(chartShape(CHART_STORED_MAX_POINTS, false)).superRefine(chartRules(CHART_STORED_MAX_POINTS));

export type ChartSpecInput = z.infer<typeof chartSpecSchema>;

/** Human-readable first problem of a failed chart validation, e.g. for validate_content. */
export function chartProblem(source: unknown): string | null {
    const result = storedChartSchema.safeParse(source);
    if (result.success) return null;
    const issue = result.error.issues[0];
    const where = issue.path.length ? `${issue.path.join(".")}: ` : "";
    return `${where}${issue.message}`;
}

/** The ```chart fence for a validated spec. Keys follow the editor's order; optional keys are left out when unset. */
export function chartFence(spec: ChartSpecInput): string {
    const ordered: Record<string, unknown> = { type: spec.type };
    if (spec.title !== undefined) ordered.title = spec.title;
    ordered.labels = spec.labels;
    ordered.series = spec.series.map((item) => ({
        name: item.name,
        values: item.values,
        ...(item.color !== undefined ? { color: item.color } : {}),
        ...(item.type !== undefined ? { type: item.type } : {}),
        ...(item.axis !== undefined ? { axis: item.axis } : {}),
        ...(item.unit !== undefined ? { unit: item.unit } : {}),
    }));
    if (spec.stacked !== undefined) ordered.stacked = spec.stacked;
    if (spec.percent !== undefined) ordered.percent = spec.percent;
    if (spec.horizontal !== undefined) ordered.horizontal = spec.horizontal;
    if (spec.curve !== undefined) ordered.curve = spec.curve;
    if (spec.showValues !== undefined) ordered.showValues = spec.showValues;
    if (spec.referenceLines !== undefined) ordered.referenceLines = spec.referenceLines;
    if (spec.legend !== undefined) ordered.legend = spec.legend;
    if (spec.unit !== undefined) ordered.unit = spec.unit;
    if (spec.yMin !== undefined) ordered.yMin = spec.yMin;
    if (spec.yMax !== undefined) ordered.yMax = spec.yMax;
    if (spec.height !== undefined) ordered.height = spec.height;
    return `\`\`\`chart\n${JSON.stringify(ordered, null, 2)}\n\`\`\``;
}
