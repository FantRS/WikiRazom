/*
 * Applies the client settings to the look of the app: Mantine theme (accent, radius), colour scheme default,
 * and CSS variables on :root / <html> (font scale, density, reading and sidebar widths, accent tokens).
 */
import { useCallback, useState, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import { MantineProvider, useMantineColorScheme, type MantineColorSchemeManager } from "@mantine/core";
import { theme as baseTheme } from "../theme";
import { useSettings, PrefContext, type Prefs } from "./SettingsProvider";
import type { ColorSchemeChoice, RadiusChoice, ResolvedSettings } from "./types";

type Appearance = ResolvedSettings["appearance"];

/** Mantine's radius scale per setting; `md` is the base theme's own scale. */
const RADIUS_SCALES: Record<RadiusChoice, Record<"xs" | "sm" | "md" | "lg" | "xl", string>> = {
    sm: { xs: "2px", sm: "4px", md: "6px", lg: "8px", xl: "12px" },
    md: { xs: "4px", sm: "6px", md: "8px", lg: "12px", xl: "16px" },
    lg: { xs: "6px", sm: "8px", md: "12px", lg: "16px", xl: "24px" },
};

/** The brand accent keeps the hand-tuned tokens in styles.css; other accents derive them from the palette. */
const ACCENT_TOKENS: Record<string, (accent: string) => string> = {
    "--app-accent": (accent) => `var(--mantine-color-${accent}-filled)`,
    "--app-accent-soft": (accent) => `var(--mantine-color-${accent}-light)`,
    "--app-on-accent": (accent) => `var(--mantine-color-${accent}-contrast)`,
    "--app-active": (accent) => `var(--mantine-color-${accent}-light)`,
    "--app-active-text": (accent) => `var(--mantine-color-${accent}-light-color)`,
    "--app-focus": (accent) => `0 0 0 2px var(--mantine-color-${accent}-filled)`,
    "--app-gradient": (accent) => `linear-gradient(135deg, var(--mantine-color-${accent}-5) 0%, var(--mantine-color-${accent}-7) 100%)`,
};

function buildTheme(accent: string, radius: RadiusChoice) {
    return {
        ...baseTheme,
        primaryColor: accent,
        defaultRadius: radius,
        radius: { ...baseTheme.radius, ...RADIUS_SCALES[radius] },
    };
}

/** Writes the settings as CSS variables and attributes on the document root. */
function applyRootSettings(appearance: Appearance): void {
    const root = document.documentElement;
    const scale = appearance.fontScale / 100;

    root.dataset.density = appearance.density;
    // Mantine multiplies every rem value by --mantine-scale, so this scales the whole UI text and spacing.
    root.style.setProperty("--mantine-scale", String(scale));
    root.style.setProperty("--app-font-scale", String(scale));
    root.style.setProperty("--app-reading-width", `${appearance.readingWidth}px`);
    root.style.setProperty("--app-sidebar-width", `${appearance.sidebarWidth}px`);

    for (const [name, value] of Object.entries(ACCENT_TOKENS)) {
        if (appearance.accent === "brand") root.style.removeProperty(name);
        else root.style.setProperty(name, value(appearance.accent));
    }
}

/**
 * Colour scheme manager: the same localStorage key Mantine uses for a user's own choice, plus a flag that lets the
 * admin default be applied without being stored as the user's choice.
 */
const SCHEME_KEY = "mantine-color-scheme-value";
const SCHEMES = ["light", "dark", "auto"];
let applyingDefault = false;
let storageListener: ((event: StorageEvent) => void) | null = null;

const isScheme = (value: unknown): value is "light" | "dark" | "auto" => typeof value === "string" && SCHEMES.includes(value);

const schemeManager: MantineColorSchemeManager = {
    get: (defaultValue) => {
        try {
            const stored = window.localStorage.getItem(SCHEME_KEY);
            return isScheme(stored) ? stored : defaultValue;
        } catch {
            return defaultValue;
        }
    },
    set: (value) => {
        if (applyingDefault) return;
        try {
            window.localStorage.setItem(SCHEME_KEY, value);
        } catch {
            // Storage is blocked: the choice lasts for this page view only.
        }
    },
    subscribe: (onUpdate) => {
        storageListener = (event) => {
            if (event.storageArea === window.localStorage && event.key === SCHEME_KEY && isScheme(event.newValue)) onUpdate(event.newValue);
        };
        window.addEventListener("storage", storageListener);
    },
    unsubscribe: () => {
        if (storageListener) window.removeEventListener("storage", storageListener);
        storageListener = null;
    },
    clear: () => {
        try {
            window.localStorage.removeItem(SCHEME_KEY);
        } catch {
            // Nothing stored, nothing to clear.
        }
    },
};

function hasOwnChoice(): boolean {
    try {
        return window.localStorage.getItem(SCHEME_KEY) !== null;
    } catch {
        return false;
    }
}

/** Uses the admin default for users who never picked a theme themselves. */
function SchemeSync({ value, ready }: { value: ColorSchemeChoice; ready: boolean }) {
    const { setColorScheme } = useMantineColorScheme();
    useEffect(() => {
        if (!ready || hasOwnChoice()) return;
        applyingDefault = true;
        try {
            setColorScheme(value);
        } finally {
            applyingDefault = false;
        }
    }, [value, ready, setColorScheme]);
    return null;
}

const prefKey = "wrz.ui.v1";
function readPrefs(): Prefs {
    try {
        const p=JSON.parse(localStorage.getItem(prefKey) || "{}");
        return { language: ["uk","en"].includes(p.language)?p.language:undefined, density:["compact","comfortable"].includes(p.density)?p.density:undefined };
    } catch {return {};}
}

export function ThemeBridge({ children }: { children: ReactNode }) {
    const { settings, status } = useSettings();
    const { appearance } = settings;
    const [prefs,setPrefs]=useState(readPrefs);
    const choose=useCallback((next:Prefs)=>{
        const value=Object.keys(next).length?{...prefs,...next}:{};
        setPrefs(value);
        try {localStorage.setItem(prefKey,JSON.stringify({language:value.language,density:value.density}));} catch { /* Без сховища діє до оновлення вікна. */ }
    },[prefs]);
    const language=prefs.language ?? settings.general.language;
    const density=prefs.density ?? settings.appearance.density;
    useLayoutEffect(()=>{
        document.documentElement.lang=language;
        try{localStorage.setItem("wrz.lang",language);}catch{}
    },[language]);

    const { accent, radius, colorScheme } = appearance;

    const theme = useMemo(() => buildTheme(accent, radius), [accent, radius]);

    useLayoutEffect(() => {
        applyRootSettings(appearance);
        document.documentElement.dataset.density=density;
    }, [appearance,density]);

    return (
        <MantineProvider theme={theme} defaultColorScheme={colorScheme} colorSchemeManager={schemeManager}>
            <SchemeSync value={colorScheme} ready={status === "ready"} />
            <PrefContext.Provider value={{language,density,choose}}>{children}</PrefContext.Provider>
        </MantineProvider>
    );
}
