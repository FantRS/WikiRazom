/*
 * Key indicators as cards: a large figure with its unit, the change with a trend arrow in the colour of its tone, and a
 * short note. The block in the document and the live preview of its editor draw the same cards.
 */
import { IconArrowDownRight, IconArrowUpRight, IconMinus } from "@tabler/icons-react";
import { kpiTone, type KpiItem, type KpiSpec } from "./kpiSpec";

const TREND_ICONS = { up: IconArrowUpRight, down: IconArrowDownRight, flat: IconMinus } as const;

/** The tone in words, for a reader who does not see the colour; on paper the words stay visible. */
const TONE_WORDS = { good: "краще", bad: "гірше" } as const;

function KpiCard({ item }: { item: KpiItem }) {
    const Trend = item.trend ? TREND_ICONS[item.trend] : null;
    const tone = kpiTone(item);
    return (
        <div className="kpi-card">
            <div className="kpi-label">{item.label}</div>
            <div className="kpi-figure">
                <span className="kpi-value">{item.value}</span>
                {item.unit && <span className="kpi-unit">{item.unit}</span>}
            </div>
            {item.delta && (
                <div className="kpi-delta" data-tone={tone}>
                    {Trend && <Trend size={16} stroke={1.8} aria-hidden />}
                    <span>{item.delta}</span>
                    {tone !== "neutral" && <span className="sr-only kpi-tone-word">{TONE_WORDS[tone]}</span>}
                </div>
            )}
            {item.caption && <div className="kpi-caption">{item.caption}</div>}
        </div>
    );
}

export function KpiView({ spec }: { spec: KpiSpec }) {
    return (
        <div className="kpi-grid" role="group" aria-label="Ключові показники">
            {spec.items.map((item, index) => (
                <KpiCard key={index} item={item} />
            ))}
        </div>
    );
}
