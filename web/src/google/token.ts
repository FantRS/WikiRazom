/*
 * Google access tokens for the import. They live in memory only: a reload signs in again, and nothing is written to any
 * browser storage or sent to our server. One token per scope set is requested from Google Identity Services and reused
 * until it expires (a minute early counts as expired). After the first consent of the page, later requests are silent.
 */
import type { GoogleConfig } from "./config";
import { GoogleError, type GoogleErrorCode } from "./errors";
import { loadIdentityServices } from "./scripts";
import type { GisTokenError, GisTokenResponse, GisTokenClient } from "./types";

/** Only the files the user picks in the Picker. */
export const SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
/** Read the values of a Sheet; requested only when a range of a Sheet is imported. */
export const SCOPE_SHEETS_READ = "https://www.googleapis.com/auth/spreadsheets.readonly";

const EXPIRY_MARGIN_MS = 60_000;
const DEFAULT_LIFETIME_S = 3600;

interface Grant {
    scopes: readonly string[];
    token: string;
    expiresAt: number;
}

interface Waiter {
    resolve: (token: string) => void;
    reject: (error: GoogleError) => void;
}

interface Channel {
    client: GisTokenClient;
    waiter: { current: Waiter | null };
}

/** The client id and the domain the grants belong to; a change of either drops everything. */
let identity = "";
let grants: Grant[] = [];
const channels = new Map<string, Channel>();
const running = new Map<string, Promise<string>>();

/** A valid access token for the scopes: the cached one, or a new one from Google. Never rejects with anything but GoogleError. */
export async function getAccessToken(config: GoogleConfig, scopes: readonly string[], options: { interactive: boolean }): Promise<string> {
    const wanted = [...new Set(scopes)].sort();
    const next = `${config.clientId}|${config.hostedDomain}`;
    if (next !== identity) {
        identity = next;
        grants = [];
        channels.clear();
        running.clear();
    }

    const cached = grants.find((grant) => grant.expiresAt > Date.now() && wanted.every((scope) => grant.scopes.includes(scope)));
    if (cached) return cached.token;

    const key = wanted.join(" ");
    const pending = running.get(key);
    if (pending) return pending;

    const request = requestToken(config, wanted, key, options.interactive).finally(() => {
        running.delete(key);
    });
    running.set(key, request);
    return request;
}

/** Forgets a token Google has refused, so the next call asks again. */
export function invalidateToken(token: string): void {
    grants = grants.filter((grant) => grant.token !== token);
}

async function requestToken(config: GoogleConfig, scopes: string[], key: string, interactive: boolean): Promise<string> {
    const signedIn = grants.length > 0;
    // A silent refresh needs an earlier consent; without one, only a click may open Google's window.
    if (!interactive && !signedIn) throw new GoogleError("reauth");

    const channel = await channelFor(config, scopes, key);
    // Google shows its consent window once per page; later requests are silent when the user has consented before.
    const prompt = signedIn ? "" : "consent";
    return new Promise<string>((resolve, reject) => {
        channel.waiter.current = { resolve, reject };
        try {
            channel.client.requestAccessToken({ prompt });
        } catch {
            channel.waiter.current = null;
            reject(new GoogleError("blocked"));
        }
    });
}

async function channelFor(config: GoogleConfig, scopes: string[], key: string): Promise<Channel> {
    const existing = channels.get(key);
    if (existing) return existing;

    const oauth2 = await loadIdentityServices();
    const waiter: { current: Waiter | null } = { current: null };
    const client = oauth2.initTokenClient({
        client_id: config.clientId,
        scope: scopes.join(" "),
        ...(config.hostedDomain ? { hosted_domain: config.hostedDomain } : {}),
        callback: (response) => settle(waiter, scopes, response),
        error_callback: (error) => fail(waiter, error),
    });
    const channel: Channel = { client, waiter };
    channels.set(key, channel);
    return channel;
}

function settle(waiter: { current: Waiter | null }, scopes: string[], response: GisTokenResponse): void {
    const current = waiter.current;
    waiter.current = null;
    if (!current) return;
    if (response.error || !response.access_token) {
        current.reject(new GoogleError(response.error === "access_denied" ? "denied" : "reauth"));
        return;
    }
    const lifetime = Number(response.expires_in);
    const seconds = Number.isFinite(lifetime) && lifetime > 0 ? lifetime : DEFAULT_LIFETIME_S;
    const grant: Grant = { scopes, token: response.access_token, expiresAt: Date.now() + seconds * 1000 - EXPIRY_MARGIN_MS };
    const label = scopes.join(" ");
    grants = [...grants.filter((item) => item.scopes.join(" ") !== label), grant];
    current.resolve(grant.token);
}

function fail(waiter: { current: Waiter | null }, error: GisTokenError | undefined): void {
    const current = waiter.current;
    waiter.current = null;
    if (!current) return;
    const type = error?.type ?? "";
    const code: GoogleErrorCode = type === "popup_closed" ? "cancelled" : type === "popup_failed_to_open" ? "blocked" : "reauth";
    current.reject(new GoogleError(code));
}
