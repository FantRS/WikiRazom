import type { Level } from "../../server/src/types";

/** Ordered from least to most privileged. Mirrors LEVELS in server/src/types.ts. */
export const LEVEL_ORDER: readonly Level[] = ["none", "read", "comment", "propose", "edit", "admin"];

export const LEVEL_LABELS: Record<Level, string> = {
    none: "Заборонено",
    read: "Читання",
    comment: "Коментування",
    propose: "Пропозиції",
    edit: "Редагування",
    admin: "Адміністрування",
};

/** Levels an agent token may be capped at (MaxLevel in the token form). */
export const TOKEN_MAX_LEVELS: readonly Level[] = ["read", "comment", "propose", "edit"];

export function levelRank(level: Level): number {
    return LEVEL_ORDER.indexOf(level);
}

export function atLeast(have: Level, need: Level): boolean {
    return levelRank(have) >= levelRank(need);
}

export function levelSelectData(levels: readonly Level[]): { value: Level; label: string }[] {
    return levels.map((value) => ({ value, label: LEVEL_LABELS[value] }));
}
