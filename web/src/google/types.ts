/*
 * Minimal typings of the two Google scripts the app loads at runtime: Identity Services (token client) and the API loader
 * with Picker. Only the members the integration calls. The scripts come from Google's own hosts (see scripts.ts).
 */

export interface GisTokenResponse {
    access_token?: string;
    expires_in?: number | string;
    error?: string;
    error_description?: string;
    scope?: string;
}

export interface GisTokenError {
    type: string;
}

export interface GisTokenClient {
    requestAccessToken: (overrides?: { prompt?: string }) => void;
}

export interface GisOauth2 {
    initTokenClient: (config: {
        client_id: string;
        scope: string;
        hosted_domain?: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (error: GisTokenError) => void;
    }) => GisTokenClient;
}

export interface PickerDocument {
    id: string;
    name: string;
    mimeType: string;
    url?: string;
}

export interface PickerResponse {
    action: string;
    docs?: PickerDocument[];
}

export interface PickerDocsView {
    setMimeTypes: (mimeTypes: string) => PickerDocsView;
    setSelectFolderEnabled: (enabled: boolean) => PickerDocsView;
}

export interface PickerBuilderInstance {
    addView: (view: PickerDocsView) => PickerBuilderInstance;
    setOAuthToken: (token: string) => PickerBuilderInstance;
    setDeveloperKey: (key: string) => PickerBuilderInstance;
    setAppId: (appId: string) => PickerBuilderInstance;
    setLocale: (locale: string) => PickerBuilderInstance;
    setOrigin: (origin: string) => PickerBuilderInstance;
    setTitle: (title: string) => PickerBuilderInstance;
    enableFeature: (feature: string) => PickerBuilderInstance;
    setCallback: (callback: (data: PickerResponse) => void) => PickerBuilderInstance;
    build: () => { setVisible: (visible: boolean) => void };
}

export interface PickerNamespace {
    PickerBuilder: new () => PickerBuilderInstance;
    DocsView: new (viewId?: string) => PickerDocsView;
    ViewId: { DOCUMENTS: string; SPREADSHEETS: string; FOLDERS: string; DOCS: string };
    Feature: { MULTISELECT_ENABLED: string };
}

export interface GapiLoader {
    load: (
        api: string,
        options: { callback: () => void; onerror?: () => void; ontimeout?: () => void; timeout?: number },
    ) => void;
}

export interface GoogleGlobal {
    accounts?: { oauth2?: GisOauth2 };
    picker?: PickerNamespace;
}

interface GoogleWindow {
    google?: GoogleGlobal;
    gapi?: GapiLoader;
}

/** The loaded scripts attach to window; this is the only place that reads them. */
export function googleWindow(): GoogleWindow {
    return window as unknown as GoogleWindow;
}
