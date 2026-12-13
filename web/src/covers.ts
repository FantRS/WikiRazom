/**
 * Cover presets of pages and spaces. The keys are the ones the server stores (server/src/content/covers.ts): same list,
 * same order, and a test keeps them equal. The pictures are CSS classes `cover-<key>` in styles/covers.css; light and dark
 * themes share each definition and differ only in tokens.
 */
export const COVER_PRESETS = ["iris", "dusk", "ocean", "mint", "sunset", "rose", "graphite", "sand", "aurora", "grid", "dots", "waves"] as const;

export type CoverKey = (typeof COVER_PRESETS)[number];

export const COVER_LABELS: Record<CoverKey, string> = {
    iris: "Ірис",
    dusk: "Присмерк",
    ocean: "Океан",
    mint: "М'ята",
    sunset: "Захід",
    rose: "Троянда",
    graphite: "Графіт",
    sand: "Пісок",
    aurora: "Аврора",
    grid: "Сітка",
    dots: "Крапки",
    waves: "Хвилі",
};

export const isCoverKey = (value: unknown): value is CoverKey => typeof value === "string" && (COVER_PRESETS as readonly string[]).includes(value);

/** The CSS class that paints a preset. An unknown or empty key paints nothing. */
export const coverClass = (key: string): string => (isCoverKey(key) ? `cover-${key}` : "");
