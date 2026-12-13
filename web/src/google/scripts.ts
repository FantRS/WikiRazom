/*
 * Loads the two Google scripts on first use. They are added as script tags from Google's own hosts only, which is what
 * the page's CSP allows when google.enabled is on. Each script is loaded once; a failed load can be tried again.
 */
import { GoogleError } from "./errors";
import { googleWindow, type GisOauth2, type PickerNamespace } from "./types";

const IDENTITY_SCRIPT = "https://accounts.google.com/gsi/client";
const API_SCRIPT = "https://apis.google.com/js/api.js";
/** How long the Picker module may take to arrive before the import reports the service as unavailable. */
const PICKER_TIMEOUT_MS = 15_000;

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
    const known = loading.get(src);
    if (known) return known;
    const loaded = new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => {
            script.remove();
            loading.delete(src);
            reject(new GoogleError("network"));
        };
        document.head.appendChild(script);
    });
    loading.set(src, loaded);
    return loaded;
}

/** Google Identity Services: the token client that gives the app a short-lived access token. */
export async function loadIdentityServices(): Promise<GisOauth2> {
    await loadScript(IDENTITY_SCRIPT);
    const oauth2 = googleWindow().google?.accounts?.oauth2;
    if (!oauth2) throw new GoogleError("unavailable");
    return oauth2;
}

/** The Picker module, loaded through the API loader. */
export async function loadPickerApi(): Promise<PickerNamespace> {
    await loadScript(API_SCRIPT);
    const loader = googleWindow().gapi;
    if (!loader) throw new GoogleError("unavailable");
    await new Promise<void>((resolve, reject) => {
        loader.load("picker", {
            callback: () => resolve(),
            onerror: () => reject(new GoogleError("unavailable")),
            ontimeout: () => reject(new GoogleError("unavailable")),
            timeout: PICKER_TIMEOUT_MS,
        });
    });
    const picker = googleWindow().google?.picker;
    if (!picker) throw new GoogleError("unavailable");
    return picker;
}
