import "@mantine/dates/styles.css";
import "dayjs/locale/uk";
import type { ReactNode } from "react";
import { DatesProvider } from "@mantine/dates";

/** Ukrainian calendar with Monday as the first day. Wraps every date input in the admin console. */
const ADMIN_DATES_SETTINGS = { locale: "uk", firstDayOfWeek: 1 } as const;

export function AdminDatesProvider({ children }: { children: ReactNode }) {
    return <DatesProvider settings={ADMIN_DATES_SETTINGS}>{children}</DatesProvider>;
}

/** YYYY-MM-DD of a local calendar day. toISOString() would give the UTC day, one day behind for UTC+2/+3 before 03:00. */
export function localDateValue(date: Date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of the day `days` after `date` (negative values go back). */
export function addLocalDays(date: Date, days: number): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Inclusive bounds of a YYYY-MM-DD local day, as epoch milliseconds. Null when the value is not a date. */
export function localDayBounds(ymd: string): { start: number; end: number } | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    return {
        start: new Date(year, month, day).getTime(),
        end: new Date(year, month, day + 1).getTime() - 1,
    };
}
