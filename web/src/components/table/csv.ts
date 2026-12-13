import { parseNumberText } from "./readTableModel.js";

/** Field separator for Excel: Ukrainian and Russian locales use a comma as the decimal mark, so a comma would split numbers. */
const SEPARATOR = ";";

/** True when a spreadsheet would run the text as a formula: a formula sign, or a sign in front of something that is not a number. */
function startsLikeFormula(text: string): boolean {
    if (/^[=@\t\r]/.test(text)) return true;
    if (!/^[+-]/.test(text)) return false;
    // A lone sign is the mark of an empty cell, and a signed number ("-3 %", "+12") is data, not a formula.
    if (text.slice(1).trim() === "") return false;
    return parseNumberText(text) === null;
}

/**
 * The formula guard of every export (CSV, TSV, chart data): a text that a spreadsheet would run as a formula gets an
 * apostrophe in front, so it shows as text. Signed numbers and a lone "-" are left as they are.
 */
export function guardFormula(text: string): string {
    return startsLikeFormula(text) ? `'${text}` : text;
}

/** One CSV field: formula-safe, and quoted only when it contains a separator, quote or line break. */
export function csvField(value: unknown): string {
    const text = guardFormula(value === null || value === undefined ? "" : value instanceof Date ? value.toISOString() : String(value));
    return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV text with a UTF-8 byte-order mark, so Excel reads Cyrillic correctly. */
export function buildCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
    const lines: readonly (readonly unknown[])[] = [headers, ...rows];
    return `﻿${lines.map((line) => line.map(csvField).join(SEPARATOR)).join("\r\n")}`;
}

export function downloadCsv(fileName: string, content: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // The browser reads the object URL when the download starts; a URL freed at once can cancel it in some browsers.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** YYYY-MM-DD of the local calendar day, for file names. */
export function localDayStamp(date: Date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Export file name. A list that still has rows to load is marked "partial", so the file is not taken for the full list. */
export function csvFileName(base: string, day: string, partial: boolean): string {
    return `${base}${partial ? "-partial" : ""}-${day}.csv`;
}
