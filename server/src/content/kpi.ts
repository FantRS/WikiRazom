/**
 * Key indicator blocks: the zod schema an agent's kpi input is validated with, the ```kpi fence it becomes, and the
 * plain text the search index reads from a stored block. The rules mirror web/src/editor/kpiSpec.ts (the editor's
 * parser), so a spec that passes here renders in the editor.
 */
import { z } from "zod";

export const KPI_MIN_ITEMS = 1;
export const KPI_MAX_ITEMS = 4;
export const KPI_LIMITS = { label: 60, value: 24, unit: 12, delta: 24, caption: 100 } as const;
export const KPI_TRENDS = ["up", "down", "flat"] as const;
export const KPI_GOOD_WHEN = ["up", "down"] as const;
/** The fence language of a kpi block in Markdown. */
export const KPI_FENCE_LANG = "kpi";

/** A text value as the editor reads it: a string or a finite number, trimmed. Any other type gets the message given. */
const scalar = (error: string) => z.union([z.string(), z.number().finite()], { error }).transform((value) => String(value).trim());

/** A required text: `ask` is the phrase for "вкажіть …" (accusative), `name` the field name for the other messages. */
const requiredText = (max: number, name: string, ask: string) =>
    scalar(`вкажіть ${ask}`).pipe(z.string().min(1, { error: `вкажіть ${ask}` }).max(max, { error: `${name} — не більше ${max} символів` }));

/**
 * An optional field. An empty string and null mean "not set", as they do in the editor (web/src/editor/kpiSpec.ts), so a
 * block that the editor shows is not reported as bad here. The check runs on what is left.
 */
const optionalField = <T extends z.ZodType>(schema: T) =>
    z.preprocess((value) => (value === "" || value === null ? undefined : value), schema.optional());

const optionalText = (max: number, name: string) =>
    optionalField(scalar(`${name} має бути текстом`).pipe(z.string().max(max, { error: `${name} — не більше ${max} символів` })));

export const kpiItemSchema = z.object({
    label: requiredText(KPI_LIMITS.label, "назва", "назву").describe("Назва показника, наприклад «Нових клієнтів»."),
    value: requiredText(KPI_LIMITS.value, "значення", "значення").describe("Велике число як текст, наприклад «128» або «4,2»."),
    unit: optionalText(KPI_LIMITS.unit, "одиниця").describe("Одиниця після числа, наприклад «%», «грн», «год»."),
    delta: optionalText(KPI_LIMITS.delta, "зміна").describe("Зміна з знаком, наприклад «+12 %» або «−0,8 год»."),
    trend: optionalField(z.enum(KPI_TRENDS, { error: "trend має бути up, down або flat" })).describe(
        "Напрямок зміни: up (зростання), down (спадання) або flat (без змін). Стрілка і колір.",
    ),
    goodWhen: optionalField(z.enum(KPI_GOOD_WHEN, { error: "goodWhen має бути up або down" })).describe(
        "Який напрямок добрий для показника: up або down. Типово up; зелений колір, коли напрямок збігається.",
    ),
    caption: optionalText(KPI_LIMITS.caption, "примітка").describe("Коротка примітка, наприклад «за місяць»."),
});

/** The items of a block: one to four indicators. */
export const kpiItemsField = z
    .array(kpiItemSchema)
    .min(KPI_MIN_ITEMS, { error: "Додайте хоча б один показник" })
    .max(KPI_MAX_ITEMS, { error: `Не більше ${KPI_MAX_ITEMS} показників` })
    .describe(`Показники, від ${KPI_MIN_ITEMS} до ${KPI_MAX_ITEMS}.`);

/** Top-level fields of the kpi input as the MCP tool shape of insert_kpi. */
export const kpiFields = { items: kpiItemsField };

export const kpiSpecSchema = z.object(kpiFields);

export type KpiSpecInput = z.infer<typeof kpiSpecSchema>;

/** Human-readable first problem of a kpi spec, e.g. for validate_content. Null when the spec is usable. */
export function kpiProblem(source: unknown): string | null {
    const result = kpiSpecSchema.safeParse(source);
    if (result.success) return null;
    const issue = result.error.issues[0];
    const where = issue.path.length ? `${issue.path.join(".")}: ` : "";
    return `${where}${issue.message}`;
}

/** The ```kpi fence for a validated spec. Keys follow the editor's order; optional keys are left out when empty. */
export function kpiFence(spec: KpiSpecInput): string {
    const items = spec.items.map((item) => {
        const ordered: Record<string, string> = { label: item.label, value: item.value };
        if (item.unit) ordered.unit = item.unit;
        if (item.delta) ordered.delta = item.delta;
        if (item.trend) ordered.trend = item.trend;
        if (item.goodWhen) ordered.goodWhen = item.goodWhen;
        if (item.caption) ordered.caption = item.caption;
        return ordered;
    });
    return `\`\`\`${KPI_FENCE_LANG}\n${JSON.stringify({ items }, null, 2)}\n\`\`\``;
}
