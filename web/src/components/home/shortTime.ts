// A no-break space keeps the number with its unit: "44 хв" must not wrap to "44" and "хв" on two lines.
const NBSP = "\u00a0";
const shortDate = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short" });
const shortDateYear = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short", year: "numeric" });

/**
 * Short relative time for dense rows and cards: "щойно", "5 хв", "2 год", "вчора", "12 жовт.", "3 січ 2025".
 * Missing or unparsable values give "—". Future times (clock skew) read as "щойно".
 */
export function formatShortTime(iso: string | null | undefined, now = new Date()): string {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";

    const minute = 60_000;
    const hour = 60 * minute;
    const diff = now.getTime() - date.getTime();
    if (diff < minute) return "щойно";
    if (diff < hour) return `${Math.floor(diff / minute)}${NBSP}хв`;
    if (diff < 24 * hour) return `${Math.floor(diff / hour)}${NBSP}год`;

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (date >= yesterdayStart && date < todayStart) return "вчора";
    const dated = date.getFullYear() === now.getFullYear() ? shortDate.format(date) : shortDateYear.format(date);
    return dated.replace(/\s/g, NBSP);
}
