/*
 * Key indicators: the JSON body of a ```kpi fence in Markdown and the `spec` prop of the kpi block.
 * Pure (no React, no Mantine) so the Markdown bridge and the server tests share it.
 *
 * Each item is one large number with an optional unit, a change with a trend arrow (delta, trend) and a short note.
 * goodWhen says which way the metric should move: a fall in costs reads green when goodWhen is "down".
 * A spec that breaks a rule is reported in Ukrainian by parseKpiSpec; it is never thrown.
 */

export const KPI_MIN_ITEMS = 1;
export const KPI_MAX_ITEMS = 4;
/** Length limits of the text fields, in characters. */
export const KPI_LIMITS = { label: 60, value: 24, unit: 12, delta: 24, caption: 100 } as const;

export const KPI_TRENDS = ["up", "down", "flat"] as const;
export type KpiTrend = (typeof KPI_TRENDS)[number];

export const KPI_GOOD_WHEN = ["up", "down"] as const;
export type KpiGoodWhen = (typeof KPI_GOOD_WHEN)[number];

export interface KpiItem {
    label: string;
    value: string;
    unit?: string;
    delta?: string;
    trend?: KpiTrend;
    /** The direction that is good for the metric. Default "up". */
    goodWhen?: KpiGoodWhen;
    caption?: string;
}

export interface KpiSpec {
    items: KpiItem[];
}

export type KpiParseResult = { ok: true; spec: KpiSpec } | { ok: false; error: string };

/** Green when the trend goes the good way, red when it goes the other way, grey when there is no direction. */
export type KpiTone = "good" | "bad" | "neutral";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

type TextField = { ok: true; value: string | undefined } | { ok: false; error: string };

/** The field names as the editor and the errors show them. */
const FIELD_NAMES: Record<keyof typeof KPI_LIMITS, string> = {
    label: "назва",
    value: "значення",
    unit: "одиниця",
    delta: "зміна",
    caption: "примітка",
};

/** The required fields as the message asks for them: "вкажіть назву" (accusative). */
const ASK_FOR: Partial<Record<keyof typeof KPI_LIMITS, string>> = { label: "назву", value: "значення" };

/** A text field: trimmed, optional fields may be absent or empty. Numbers are accepted and written as text. */
function readText(entry: Record<string, unknown>, key: keyof typeof KPI_LIMITS, required: boolean, at: string): TextField {
    const name = FIELD_NAMES[key];
    const raw = entry[key];
    const missing = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    if (missing) return required ? { ok: false, error: `${at}: вкажіть ${ASK_FOR[key] ?? name}` } : { ok: true, value: undefined };
    if (typeof raw !== "string" && !(typeof raw === "number" && Number.isFinite(raw))) {
        return { ok: false, error: `${at}: ${name} має бути текстом` };
    }
    const value = String(raw).trim();
    if (value.length > KPI_LIMITS[key]) return { ok: false, error: `${at}: ${name} — не більше ${KPI_LIMITS[key]} символів` };
    return { ok: true, value };
}

/** Parses and validates a kpi spec. Returns a message in Ukrainian when the source is not usable. */
export function parseKpiSpec(source: string): KpiParseResult {
    let raw: unknown;
    try {
        raw = JSON.parse(source);
    } catch (error) {
        return { ok: false, error: `Некоректний JSON: ${error instanceof Error ? error.message : "помилка розбору"}` };
    }
    if (!isRecord(raw)) return { ok: false, error: "Блок пошкоджено: очікується об'єкт зі списком показників" };
    if (!Array.isArray(raw.items)) return { ok: false, error: "Блок пошкоджено: поле «показники» має бути списком" };
    if (raw.items.length < KPI_MIN_ITEMS) return { ok: false, error: "Додайте хоча б один показник" };
    if (raw.items.length > KPI_MAX_ITEMS) return { ok: false, error: `Не більше ${KPI_MAX_ITEMS} показників` };

    const items: KpiItem[] = [];
    for (const [index, entry] of raw.items.entries()) {
        const at = `Показник ${index + 1}`;
        if (!isRecord(entry)) return { ok: false, error: `${at} має бути об'єктом` };
        const fields = {
            label: readText(entry, "label", true, at),
            value: readText(entry, "value", true, at),
            unit: readText(entry, "unit", false, at),
            delta: readText(entry, "delta", false, at),
            caption: readText(entry, "caption", false, at),
        };
        for (const field of Object.values(fields)) if (!field.ok) return { ok: false, error: field.error };
        // An empty string counts as "not set", the same as a missing key.
        const trend = entry.trend === "" ? undefined : entry.trend;
        if (trend !== undefined && trend !== null && !(KPI_TRENDS as readonly unknown[]).includes(trend)) {
            return { ok: false, error: `${at}: тренд має бути «зростання», «спадання» або «без змін»` };
        }
        const goodWhen = entry.goodWhen === "" ? undefined : entry.goodWhen;
        if (goodWhen !== undefined && goodWhen !== null && !(KPI_GOOD_WHEN as readonly unknown[]).includes(goodWhen)) {
            return { ok: false, error: `${at}: добре, коли має бути «зростання» або «спадання»` };
        }
        const text = (field: TextField) => (field.ok ? field.value : undefined);
        items.push({
            label: text(fields.label)!,
            value: text(fields.value)!,
            ...(text(fields.unit) !== undefined ? { unit: text(fields.unit) } : {}),
            ...(text(fields.delta) !== undefined ? { delta: text(fields.delta) } : {}),
            ...(trend !== undefined && trend !== null ? { trend: trend as KpiTrend } : {}),
            ...(goodWhen !== undefined && goodWhen !== null ? { goodWhen: goodWhen as KpiGoodWhen } : {}),
            ...(text(fields.caption) !== undefined ? { caption: text(fields.caption) } : {}),
        });
    }
    return { ok: true, spec: { items } };
}

/** One item with its keys in a fixed order and the optional keys left out when unset. */
function orderedItem(item: KpiItem): Record<string, string> {
    const out: Record<string, string> = { label: item.label, value: item.value };
    if (item.unit) out.unit = item.unit;
    if (item.delta) out.delta = item.delta;
    if (item.trend) out.trend = item.trend;
    if (item.goodWhen) out.goodWhen = item.goodWhen;
    if (item.caption) out.caption = item.caption;
    return out;
}

/** Pretty JSON for the editor and for new blocks. */
export function serializeKpiSpec(spec: KpiSpec): string {
    return JSON.stringify({ items: spec.items.map(orderedItem) }, null, 2);
}

/** Sample figures in Ukrainian, used when the block is inserted from the slash menu or the toolbar. */
export function sampleKpiSpec(): KpiSpec {
    return {
        items: [
            { label: "Нових клієнтів", value: "128", delta: "+12 %", trend: "up", goodWhen: "up", caption: "за місяць" },
            { label: "Час відповіді", value: "4,2", unit: "год", delta: "−0,8 год", trend: "down", goodWhen: "down", caption: "середній за тиждень" },
            { label: "Витрати", value: "1,24", unit: "млн грн", delta: "+3 %", trend: "up", goodWhen: "down", caption: "проти плану" },
        ],
    };
}

/** The colour of a change: good when the trend runs in the direction the metric needs, grey when there is no trend. */
export function kpiTone(item: Pick<KpiItem, "trend" | "goodWhen">): KpiTone {
    if (!item.trend || item.trend === "flat") return "neutral";
    return item.trend === (item.goodWhen ?? "up") ? "good" : "bad";
}
