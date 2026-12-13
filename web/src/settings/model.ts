/*
 * Defaults and resolution of the client settings. Every read is type-checked, so a missing or malformed value
 * falls back to the documented default instead of breaking the UI.
 */
import type { ResolvedSettings } from "./types";

/** Palette names accepted for the accent colour (theme palette names, `brand` first). */
export const ACCENT_NAMES = ["brand", "blue", "indigo", "violet", "grape", "pink", "red", "orange", "yellow", "green", "teal", "cyan"] as const;

/** Dictation engines (voice.provider). */
export const VOICE_PROVIDERS = ["openai", "local", "browser"] as const;

/** Flat defaults for the fields that reach the browser (scope public or client), keyed as in docs/settings.md. */
const DEFAULTS: Record<string, string | number | boolean> = {
    "general.workspaceName": "WikiRazom",
    "general.tagline": "База знань команди",
    "general.supportContact": "",
    "general.language": "uk",
    "general.timezone": "Europe/Kyiv",
    "general.dateFormat": "long",
    "general.weekStart": "monday",
    "appearance.accent": "brand",
    "appearance.colorScheme": "auto",
    "appearance.density": "comfortable",
    "appearance.radius": "md",
    "appearance.fontScale": 100,
    "appearance.readingWidth": 760,
    "appearance.sidebarWidth": 272,
    "appearance.showSpaceIcons": true,
    "appearance.showSidebarCounts": true,
    "appearance.showToc": true,
    "appearance.showChildPages": true,
    "appearance.showBreadcrumbs": true,
    "appearance.loginHeadline": "Одна вікі для всієї команди",
    "appearance.loginLead": "Запишіть, як працює команда. Колеги знайдуть інструкцію через пошук, а ви зможете перевірити правки перед публікацією.",
    "appearance.loginShowFeatures": true,
    "ai.enabled": true,
    "ai.featurePalette": true,
    "ai.featurePanel": true,
    "ai.featurePage": true,
    "ai.featureEditor": true,
    "ai.featureProposals": true,
    "voice.enabled": true,
    "voice.provider": "openai",
    "voice.language": "uk",
    "voice.maxSeconds": 300,
    "voice.aiPolish": false,
    "google.enabled": false,
    "google.clientId": "",
    "google.apiKey": "",
    "google.appId": "",
    "google.hostedDomain": "",
    "google.allowFolderImport": true,
    "google.maxFilesPerImport": 100,
};

/**
 * The switches that turn AI and dictation on. DEFAULTS say on (docs/settings.md), but a snapshot that lacks them (not
 * loaded yet, signed out, or a failed request) keeps them off, so a feature the admin turned off never appears because
 * its value was missing. The server enforces the same switches on every request.
 */
const OFF_WITHOUT_SNAPSHOT: ReadonlySet<string> = new Set([
    "ai.enabled",
    "ai.featurePalette",
    "ai.featurePanel",
    "ai.featurePage",
    "ai.featureEditor",
    "ai.featureProposals",
    "voice.enabled",
]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * Turns any of the payload shapes into a flat `key -> value` map:
 * a `{ sections }` registry (fields carry `value`), a `{ values }` object, a nested object or a flat map with dotted keys.
 */
export function flattenPayload(payload: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!isRecord(payload)) return out;

    if (Array.isArray(payload.sections)) {
        for (const section of payload.sections) {
            if (!isRecord(section) || !Array.isArray(section.fields)) continue;
            for (const field of section.fields) {
                if (isRecord(field) && isString(field.key)) out[field.key] = field.value ?? field.default;
            }
        }
        return out;
    }

    collect(isRecord(payload.values) ? payload.values : payload, "", out);
    return out;
}

function collect(source: Record<string, unknown>, prefix: string, out: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(source)) {
        const path = `${prefix}${key}`;
        if (isRecord(value)) collect(value, `${path}.`, out);
        else out[path] = value;
    }
}

/** Resolves the typed settings. `raw` may be null (not loaded yet) or partial. */
export function resolveSettings(raw: Record<string, unknown> | null): ResolvedSettings {
    const read = <T extends string | number | boolean>(key: string, check: (value: unknown) => value is T): T => {
        const value = raw?.[key];
        if (check(value)) return value;
        return (OFF_WITHOUT_SNAPSHOT.has(key) ? false : DEFAULTS[key]) as T;
    };
    const text = (key: string) => read(key, isString);
    const flag = (key: string) => read(key, isBoolean);
    const choice = <T extends string>(key: string, options: readonly T[]): T =>
        read<T>(key, (value): value is T => isString(value) && (options as readonly string[]).includes(value));
    const integer = (key: string, min: number, max: number): number => {
        const value = read<number>(key, isNumber);
        return Math.min(max, Math.max(min, Math.round(value)));
    };

    return {
        general: {
            workspaceName: text("general.workspaceName"),
            tagline: text("general.tagline"),
            supportContact: text("general.supportContact"),
            language: choice("general.language", ["uk", "en"]),
            timezone: text("general.timezone"),
            dateFormat: choice("general.dateFormat", ["long", "short", "iso"]),
            weekStart: choice("general.weekStart", ["monday", "sunday"]),
        },
        appearance: {
            accent: choice("appearance.accent", ACCENT_NAMES),
            colorScheme: choice("appearance.colorScheme", ["auto", "light", "dark"] as const),
            density: choice("appearance.density", ["comfortable", "compact"] as const),
            radius: choice("appearance.radius", ["sm", "md", "lg"] as const),
            fontScale: integer("appearance.fontScale", 90, 120),
            readingWidth: integer("appearance.readingWidth", 640, 1000),
            sidebarWidth: integer("appearance.sidebarWidth", 232, 360),
            showSpaceIcons: flag("appearance.showSpaceIcons"),
            showSidebarCounts: flag("appearance.showSidebarCounts"),
            showToc: flag("appearance.showToc"),
            showChildPages: flag("appearance.showChildPages"),
            showBreadcrumbs: flag("appearance.showBreadcrumbs"),
            loginHeadline: text("appearance.loginHeadline"),
            loginLead: text("appearance.loginLead"),
            loginShowFeatures: flag("appearance.loginShowFeatures"),
        },
        ai: {
            enabled: flag("ai.enabled"),
            featurePalette: flag("ai.featurePalette"),
            featurePanel: flag("ai.featurePanel"),
            featurePage: flag("ai.featurePage"),
            featureEditor: flag("ai.featureEditor"),
            featureProposals: flag("ai.featureProposals"),
        },
        voice: {
            enabled: flag("voice.enabled"),
            provider: choice("voice.provider", VOICE_PROVIDERS),
            language: text("voice.language"),
            maxSeconds: integer("voice.maxSeconds", 10, 900),
            aiPolish: flag("voice.aiPolish"),
        },
        google: {
            enabled: flag("google.enabled"),
            clientId: text("google.clientId"),
            apiKey: text("google.apiKey"),
            appId: text("google.appId"),
            hostedDomain: text("google.hostedDomain"),
            allowFolderImport: flag("google.allowFolderImport"),
            maxFilesPerImport: integer("google.maxFilesPerImport", 1, 500),
        },
    };
}

export const DEFAULT_SETTINGS: ResolvedSettings = resolveSettings(null);
