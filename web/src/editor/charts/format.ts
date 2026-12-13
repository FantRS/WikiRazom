/*
 * Number formats of the charts. The compact one labels the axes ("12,5 тис."); the full one (formatNumber in chartModel.ts)
 * writes the tooltips and the data table ("12 500,5"). Pure, so the rules are tested without a browser.
 */

const COMPACT_UNITS = [
    { divisor: 1e3, suffix: "тис." },
    { divisor: 1e6, suffix: "млн" },
    { divisor: 1e9, suffix: "млрд" },
] as const;

const formatters = new Map<string, Intl.NumberFormat>();

/** Cached formatter: digits follow the locale (separators), the suffix words are Ukrainian for every locale. */
function digitsFormat(locale: string, fractionDigits: number): Intl.NumberFormat {
    const key = `${locale}|${fractionDigits}`;
    let format = formatters.get(key);
    if (!format) {
        format = new Intl.NumberFormat(locale, { maximumFractionDigits: fractionDigits });
        formatters.set(key, format);
    }
    return format;
}

function roundTo(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

/**
 * A number in the shortest form for an axis: "999", "1 тис.", "12,5 тис.", "1,2 млн", "3,4 млрд". Under a thousand it keeps
 * up to two decimals. From a thousand on, a unit gets one decimal below 100 and none above. A value that rounds up to
 * 1 000 of a unit moves to the next unit, so 999 999 reads "1 млн". Beyond billions the count of billions keeps growing.
 * NaN and the infinities give "—", the same as formatNumber.
 */
export function formatCompactNumber(value: number, locale = "uk-UA"): string {
    if (!Number.isFinite(value)) return "—";
    const abs = Math.abs(value);
    // -1 is "no unit" (under a thousand); otherwise the index of the largest unit that fits.
    let index = -1;
    for (let candidate = 0; candidate < COMPACT_UNITS.length; candidate += 1) {
        if (abs >= COMPACT_UNITS[candidate].divisor) index = candidate;
    }
    let scaled = index < 0 ? abs : abs / COMPACT_UNITS[index].divisor;
    let digits = index < 0 ? 2 : scaled < 100 ? 1 : 0;
    // Rounding can reach 1 000 of the current unit (999.996 of a thousand, 999 999 thousand): step up one unit.
    while (index < COMPACT_UNITS.length - 1 && roundTo(scaled, digits) >= 1000) {
        index += 1;
        scaled = abs / COMPACT_UNITS[index].divisor;
        digits = scaled < 100 ? 1 : 0;
    }
    const rounded = roundTo(scaled, digits);
    const text = digitsFormat(locale, digits).format(rounded);
    const sign = value < 0 && rounded !== 0 ? "-" : "";
    return index < 0 ? `${sign}${text}` : `${sign}${text} ${COMPACT_UNITS[index].suffix}`;
}
