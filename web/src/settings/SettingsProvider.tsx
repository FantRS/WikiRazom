import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DEFAULT_SETTINGS, flattenPayload, resolveSettings } from "./model";
import { loadClientPayload, SETTINGS_STALE_EVENT } from "./api";
import type { AiFeature, ResolvedSettings } from "./types";

export type SettingsStatus = "loading" | "ready" | "error";

interface SettingsContextValue {
    settings: ResolvedSettings;
    status: SettingsStatus;
    /** Reloads the settings, e.g. after an admin saved them or after sign-in. Never rejects. */
    refresh: () => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue>({
    settings: DEFAULT_SETTINGS,
    status: "loading",
    refresh: async () => undefined,
});

/** Loads the client settings (or the public subset) and keeps them in context. Safe defaults until they arrive. */
export type Prefs = {language?: "uk" | "en"; density?: "comfortable" | "compact"};
export const PrefContext = createContext({language:"uk",density:"comfortable",choose:(_next:Prefs)=>{}});
export const usePreferences = () => useContext(PrefContext);
export function useText(){
    const {language}=usePreferences();
    return (uk:string,en:string)=>language==="en"?en:uk;
}
export function SettingsProvider({ children }: { children: ReactNode }) {
    const [raw, setRaw] = useState<Record<string, unknown> | null>(null);
    const [status, setStatus] = useState<SettingsStatus>("loading");
    const requestId = useRef(0);

    const refresh = useCallback(async () => {
        const id = ++requestId.current;
        try {
            const flat = flattenPayload(await loadClientPayload());
            if (id === requestId.current) {
                setRaw(flat);
                setStatus("ready");
            }
        } catch {
            if (id === requestId.current) setStatus((previous) => (previous === "ready" ? "ready" : "error"));
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    // A request refused for a feature or configuration reason asks for a fresh snapshot (see markSettingsStale).
    useEffect(() => {
        const onStale = () => void refresh();
        window.addEventListener(SETTINGS_STALE_EVENT, onStale);
        return () => window.removeEventListener(SETTINGS_STALE_EVENT, onStale);
    }, [refresh]);

    const settings = useMemo(() => resolveSettings(raw), [raw]);
    const value = useMemo<SettingsContextValue>(() => ({ settings, status, refresh }), [settings, status, refresh]);

    return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
    return useContext(SettingsContext);
}

/** True when the master AI switch and the given AI feature flag are both on. Call it unconditionally (hook rules). */
export function useAiFeature(feature: AiFeature): boolean {
    const { settings } = useSettings();
    return settings.ai.enabled && settings.ai[feature];
}
