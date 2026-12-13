/*
 * Wire types of the settings contract (docs/settings.md) and the resolved client settings the UI reads.
 */

export type SettingType =
    | "boolean"
    | "integer"
    | "number"
    | "string"
    | "text"
    | "select"
    | "multiselect"
    | "list"
    | "secret"
    | "color"
    | "timezone"
    | "time";

export type SettingSource = "db" | "env" | "default";

export interface SettingOption {
    value: string;
    label: string;
    description?: string;
}

/** One registry entry as returned by GET /api/admin/settings. Optional members degrade gracefully. */
export interface SettingField {
    key: string;
    type: SettingType;
    label: string;
    help?: string;
    default?: unknown;
    value?: unknown;
    source?: SettingSource;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    maxLength?: number;
    placeholder?: string;
    options?: SettingOption[];
    /** True for a secret. Its state is sent flat on the field: `set`, `hint` and `unreadable` (server FieldView). */
    secret?: boolean;
    set?: boolean;
    hint?: string | null;
    /** Stored, but this instance cannot read it (its key does not fit, or the key file is damaged). */
    unreadable?: boolean;
    scope?: "public" | "client" | "admin";
}

export interface SettingSection {
    id: string;
    title: string;
    icon?: string;
    description?: string;
    fields: SettingField[];
}

export interface AdminSettings {
    sections: SettingSection[];
}

/** Values sent to PATCH /api/admin/settings. `null` resets a field (or clears a secret). */
export type SettingsPatch = Record<string, unknown>;

export type TestKind = "ai" | "smtp" | "telegram" | "webhook";

export interface TestResult {
    ok: boolean;
    message: string;
}

export type Density = "comfortable" | "compact";
export type ColorSchemeChoice = "auto" | "light" | "dark";
export type RadiusChoice = "sm" | "md" | "lg";
export type AiFeature = "featurePalette" | "featurePanel" | "featurePage" | "featureEditor" | "featureProposals";
/** Dictation engine: the server's OpenAI or local transcription, or the browser's own recognizer. */
export type VoiceProvider = "openai" | "local" | "browser";

/** Typed settings the UI reads, with every value validated and defaulted. */
export interface ResolvedSettings {
    general: {
        workspaceName: string;
        tagline: string;
        supportContact: string;
        language: string;
        timezone: string;
        dateFormat: string;
        weekStart: string;
    };
    appearance: {
        accent: string;
        colorScheme: ColorSchemeChoice;
        density: Density;
        radius: RadiusChoice;
        fontScale: number;
        readingWidth: number;
        sidebarWidth: number;
        showSpaceIcons: boolean;
        showSidebarCounts: boolean;
        showToc: boolean;
        showChildPages: boolean;
        showBreadcrumbs: boolean;
        loginHeadline: string;
        loginLead: string;
        loginShowFeatures: boolean;
    };
    ai: {
        enabled: boolean;
        featurePalette: boolean;
        featurePanel: boolean;
        featurePage: boolean;
        featureEditor: boolean;
        featureProposals: boolean;
    };
    voice: {
        enabled: boolean;
        provider: VoiceProvider;
        language: string;
        maxSeconds: number;
        /** Ask the server to turn dictated speech into tidy Markdown (lists, headings). */
        aiPolish: boolean;
    };
    /** Google Drive import and link cards (docs/google.md). Values mirror the server registry's google section. */
    google: {
        enabled: boolean;
        clientId: string;
        apiKey: string;
        appId: string;
        hostedDomain: string;
        allowFolderImport: boolean;
        maxFilesPerImport: number;
    };
}
