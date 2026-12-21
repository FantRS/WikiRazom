/** Text the Confluence import writes into pages and revisions, in the workspace language (setting general.language). */
export type ImportLocale = "uk" | "en";

export interface ImportLabels {
    macroNotImported(name: string): string;
    original: string;
    /** Title of a collapsible block whose Confluence expand macro has none. */
    expand: string;
    sourceNote: string;
    revisionMessage: string;
}

export const IMPORT_LABELS: Readonly<Record<ImportLocale, ImportLabels>> = {
    uk: {
        macroNotImported: (name) => `Макрос «${name}» не перенесено з Confluence.`,
        original: "Оригінал",
        expand: "Розгорнути",
        sourceNote: "Імпортовано з Confluence",
        revisionMessage: "Імпорт з Confluence",
    },
    en: {
        macroNotImported: (name) => `The "${name}" macro was not imported from Confluence.`,
        original: "Original",
        expand: "Expand",
        sourceNote: "Imported from Confluence",
        revisionMessage: "Imported from Confluence",
    },
};

export const importLocale = (language: unknown): ImportLocale => (language === "en" ? "en" : "uk");
