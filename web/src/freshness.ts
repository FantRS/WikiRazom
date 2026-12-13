import { daysFromNow, formatDate, isValidDate, pluralUk } from "./format.js";

/** The subset of a page (or tree node) that decides its freshness. */
export interface FreshnessInput {
    stale: boolean;
    reviewIntervalDays?: number | null;
    verifiedAt?: string | null;
    reviewDueAt?: string | null;
}

export interface Freshness {
    tone: "green" | "red" | "gray";
    label: string;
    /** Extra detail shown on hover, e.g. the review deadline. */
    tooltip?: string;
}

/**
 * Single source of truth for the freshness badge (page header, page tree, Актуалізація).
 *  - overdue (stale)                        -> red   "Прострочено N днів"
 *  - verified and not overdue               -> green "Перевірено <дата>"
 *  - interval set, never verified, not due  -> gray   "Ще не перевірено" (not urgent: the deadline has not passed)
 *  - no review interval                     -> null (no badge)
 */
export function getFreshness(page: FreshnessInput): Freshness | null {
    if (page.stale) {
        // A missing or unparsable due date gives the generic label instead of "NaN днів".
        if (!page.reviewDueAt || !isValidDate(page.reviewDueAt)) {
            return { tone: "red", label: "Прострочено", tooltip: "Термін перегляду минув" };
        }
        const days = Math.max(1, daysFromNow(page.reviewDueAt));
        return {
            tone: "red",
            label: `Прострочено ${days} ${pluralUk(days, "день", "дні", "днів")}`,
            tooltip: `Термін перегляду: ${formatDate(page.reviewDueAt)}`,
        };
    }
    if (page.reviewIntervalDays == null) return null;
    if (page.verifiedAt) {
        return { tone: "green", label: `Перевірено ${formatDate(page.verifiedAt)}` };
    }
    const tooltip = page.reviewDueAt && isValidDate(page.reviewDueAt) ? `Перевірте до ${formatDate(page.reviewDueAt)}` : undefined;
    return tooltip ? { tone: "gray", label: "Ще не перевірено", tooltip } : { tone: "gray", label: "Ще не перевірено" };
}
