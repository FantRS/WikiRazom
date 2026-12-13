/*
 * Settings of the Google Drive integration (the `google` section of the settings, see docs/google.md). Read defensively:
 * a missing section or a malformed value turns the integration off or falls back to the default, and never breaks a page.
 */
import { useMemo } from "react";
import { useSettings } from "../settings/SettingsProvider";

export interface GoogleConfig {
    /** The admin switch. False hides every Google entry point and link card. */
    enabled: boolean;
    /** Every value the sign-in and the Picker need is set. */
    configured: boolean;
    /** Labels of the missing values, for the admin's hint. */
    missing: string[];
    clientId: string;
    apiKey: string;
    appId: string;
    hostedDomain: string;
    allowFolderImport: boolean;
    maxFilesPerImport: number;
}

export const DEFAULT_MAX_FILES = 100;
const MAX_FILES_LIMIT = 500;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The google section of a settings object, with every value checked. Anything that is not a valid value is the default. */
export function readGoogleConfig(settings: unknown): GoogleConfig {
    const section: Record<string, unknown> = isRecord(settings) && isRecord(settings.google) ? settings.google : {};
    const clientId = text(section.clientId);
    const apiKey = text(section.apiKey);
    const appId = text(section.appId);

    const missing: string[] = [];
    if (!clientId) missing.push("ідентифікатор клієнта OAuth");
    if (!apiKey) missing.push("ключ API");
    if (!appId) missing.push("номер проєкту (App ID)");

    const rawMax = section.maxFilesPerImport;
    const maxFiles = typeof rawMax === "number" && Number.isFinite(rawMax) ? Math.round(rawMax) : DEFAULT_MAX_FILES;

    return {
        enabled: section.enabled === true,
        configured: missing.length === 0,
        missing,
        clientId,
        apiKey,
        appId,
        hostedDomain: text(section.hostedDomain),
        allowFolderImport: section.allowFolderImport !== false,
        maxFilesPerImport: Math.min(MAX_FILES_LIMIT, Math.max(1, maxFiles)),
    };
}

/** The Google configuration of the signed-in client. Call it unconditionally (hook rules). */
export function useGoogleConfig(): GoogleConfig {
    const { settings } = useSettings();
    return useMemo(() => readGoogleConfig(settings), [settings]);
}

/**
 * Whether the entry points show. A switched-on but unconfigured integration still shows to admins, who get the hint on
 * click; other users never see an entry that cannot work.
 */
export function googleEntryVisible(config: GoogleConfig, isAdmin: boolean): boolean {
    return config.enabled && (config.configured || isAdmin);
}
