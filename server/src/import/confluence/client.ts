/**
 * Read-only client for the Confluence REST API v1: Server and Data Center 6.0+ (base https://host[/context]) and Cloud
 * (base https://site.atlassian.net/wiki). Requests share one concurrency limit, so the import never loads the source
 * wiki harder than configured; network errors, 429 (honouring Retry-After) and 5xx are retried with backoff.
 * Credentials go only to the base URL's origin: links from responses are checked before they are fetched, and fetch
 * drops the Authorization header when a download redirects elsewhere (Cloud serves files from its media host).
 */
import { setTimeout as delay } from "node:timers/promises";
import { readCapped } from "../../routes/attachments-from-url.js";
import { AppError } from "../../types.js";

export type ConfluenceAuth = { kind: "basic"; user: string; password: string } | { kind: "bearer"; token: string };

export interface ConfluenceClientOptions {
    baseUrl: string;
    auth?: ConfluenceAuth;
    /** Requests in flight at once. */
    concurrency?: number;
    /** Pauses before each retry; their count is the number of retries. */
    retryDelaysMs?: readonly number[];
    timeoutMs?: number;
    /** Page size of listings. */
    pageSize?: number;
    sleep?: (ms: number) => Promise<void>;
}

export interface CfVersion {
    number: number;
    when?: string;
    by?: CfUser;
}

export interface CfUser {
    type?: string;
    username?: string;
    userKey?: string;
    accountId?: string;
    displayName?: string;
    email?: string;
}

export interface CfSpace {
    id: number;
    key: string;
    name: string;
    type?: string;
    description?: { plain?: { value: string } };
    homepage?: { id: string };
}

export interface CfLinks {
    webui?: string;
    download?: string;
}

/** A page as listings return it: enough to build the tree and decide what to fetch. */
export interface CfPageSummary {
    id: string;
    type: string;
    status: string;
    title: string;
    space?: { key: string };
    version?: CfVersion;
    ancestors?: { id: string; title: string }[];
    extensions?: { position?: number | string };
    _links?: CfLinks;
}

export interface CfPage extends CfPageSummary {
    body?: { storage?: { value: string } };
    metadata?: { labels?: { results: { prefix?: string; name: string }[] } };
    history?: { createdDate?: string; createdBy?: CfUser };
}

export interface CfAttachment {
    id: string;
    title: string;
    version?: CfVersion;
    metadata?: { mediaType?: string };
    extensions?: { mediaType?: string; fileSize?: number };
    _links?: CfLinks;
}

export interface CfRestrictions {
    user?: { results: CfUser[] };
    group?: { results: { name: string }[] };
}

/** Page restrictions by operation ("read", "update"). */
export type CfPageRestrictions = Record<string, { restrictions?: CfRestrictions } | undefined>;

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown; retry: boolean; afterMs?: number };

/** Consumes a successful response; `cancel` aborts the transfer even while the body is being read. */
type Reader<T> = (response: Response, signal: AbortSignal, cancel: () => void) => Promise<T>;

interface CfPaged<T> {
    results: T[];
    _links?: { next?: string };
}

export class ConfluenceError extends Error {
    constructor(
        readonly status: number,
        readonly path: string,
        detail: string,
    ) {
        super(`Confluence ${status} ${path}: ${detail}`);
        this.name = "ConfluenceError";
    }
}

const PAGE_EXPAND = "body.storage,version,ancestors,space,metadata.labels,history";
const LIST_EXPAND = "version,ancestors,space";
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 60_000;

export class ConfluenceClient {
    private readonly origin: string;
    /** Path of the base URL without the trailing slash: "" for a root install, "/wiki" on Cloud. */
    private readonly basePath: string;
    private readonly limit: Semaphore;
    private readonly retryDelays: readonly number[];
    private readonly timeoutMs: number;
    private readonly pageSize: number;
    private readonly sleep: (ms: number) => Promise<void>;

    constructor(private readonly options: ConfluenceClientOptions) {
        const base = new URL(options.baseUrl);
        if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error(`Адреса Confluence має бути http(s): ${options.baseUrl}`);
        this.origin = base.origin;
        this.basePath = base.pathname.replace(/\/+$/, "");
        this.limit = new Semaphore(Math.max(1, options.concurrency ?? 4));
        this.retryDelays = options.retryDelaysMs ?? [1_000, 4_000, 15_000];
        this.timeoutMs = options.timeoutMs ?? 60_000;
        this.pageSize = options.pageSize ?? 100;
        this.sleep = options.sleep ?? ((ms) => delay(ms));
    }

    /** Absolute address of a path or link from a response (relative to the base URL), refused if it leaves the origin. */
    url(pathOrLink: string): URL {
        const absolute = /^https?:\/\//i.test(pathOrLink);
        const inBase = !absolute && this.basePath && pathOrLink.startsWith(`${this.basePath}/`);
        const url = new URL(absolute ? pathOrLink : `${this.origin}${inBase ? "" : this.basePath}${pathOrLink}`);
        if (url.origin !== this.origin) throw new ConfluenceError(0, pathOrLink, "посилання веде за межі адреси Confluence");
        return url;
    }

    /** Address of a page in the Confluence web UI. */
    webUrl(link: string | undefined): string {
        return link ? this.url(link).href : "";
    }

    space(key: string): Promise<CfSpace> {
        return this.json(`/rest/api/space/${encodeURIComponent(key)}?expand=description.plain,homepage`);
    }

    /** Current pages of a space, parents not guaranteed before children. */
    spacePages(spaceKey: string): AsyncIterable<CfPageSummary> {
        return this.paged(`/rest/api/content?${query({ spaceKey, type: "page", status: "current", expand: LIST_EXPAND })}`);
    }

    search(cql: string): AsyncIterable<CfPageSummary> {
        return this.paged(`/rest/api/content/search?${query({ cql, expand: LIST_EXPAND })}`);
    }

    page(id: string): Promise<CfPage> {
        return this.json(`/rest/api/content/${encodeURIComponent(id)}?expand=${PAGE_EXPAND}`);
    }

    attachments(pageId: string): AsyncIterable<CfAttachment> {
        return this.paged(`/rest/api/content/${encodeURIComponent(pageId)}/child/attachment?expand=version`);
    }

    /** A user by key (Server/DC), account id (Cloud) or user name; undefined when Confluence does not know them. */
    async user(ref: { userKey?: string; username?: string; accountId?: string }): Promise<CfUser | undefined> {
        const by: [string, string] | undefined = ref.accountId ? ["accountId", ref.accountId] : ref.userKey ? ["key", ref.userKey] : ref.username ? ["username", ref.username] : undefined;
        if (!by) return undefined;
        try {
            return await this.json<CfUser>(`/rest/api/user?${query(Object.fromEntries([by]))}`);
        } catch (error) {
            if (error instanceof ConfluenceError && error.status === 404) return undefined;
            throw error;
        }
    }

    restrictions(pageId: string): Promise<CfPageRestrictions> {
        return this.json(`/rest/api/content/${encodeURIComponent(pageId)}/restriction/byOperation?expand=restrictions.user,restrictions.group`);
    }

    /** The file of an attachment, refused with 413 above `maxBytes`. */
    async download(attachment: CfAttachment, maxBytes: number): Promise<Buffer> {
        const link = attachment._links?.download;
        if (!link) throw new ConfluenceError(0, attachment.title, "немає посилання на файл");
        return this.request(this.url(link), (response, signal, cancel) =>
            readCapped({ status: response.status, headers: headersOf(response), body: bodyOf(response), destroy: cancel }, maxBytes, signal),
        );
    }

    private json<T>(path: string): Promise<T> {
        return this.request(this.url(path), async (response) => {
            // An SSO login page or a proxy answers 200 with HTML: that is a setup problem, not a passing failure.
            if (!/\bjson\b/i.test(response.headers.get("content-type") ?? "")) {
                await response.body?.cancel();
                throw new ConfluenceError(response.status, path, "відповідь не JSON: запит перехопила сторінка входу або проксі");
            }
            return (await response.json()) as T;
        });
    }

    private async *paged<T>(path: string): AsyncIterable<T> {
        let next: string | undefined = `${path}${path.includes("?") ? "&" : "?"}limit=${this.pageSize}`;
        while (next) {
            const page: CfPaged<T> = await this.json<CfPaged<T>>(next);
            yield* page.results;
            next = page._links?.next;
        }
    }

    /** One GET under the concurrency limit, retried on transient failures; `read` consumes the successful response. */
    private async request<T>(url: URL, read: Reader<T>): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            const outcome = await this.limit.run(() => this.attempt(url, read));
            if (outcome.ok) return outcome.value;
            if (!outcome.retry || attempt >= this.retryDelays.length) throw outcome.error;
            await this.sleep(outcome.afterMs ?? this.retryDelays[attempt]);
        }
    }

    private async attempt<T>(url: URL, read: Reader<T>): Promise<Attempt<T>> {
        const transfer = new AbortController();
        const signal = AbortSignal.any([transfer.signal, AbortSignal.timeout(this.timeoutMs)]);
        let response: Response;
        try {
            response = await fetch(url, { headers: this.headers(), signal });
        } catch (error) {
            return { ok: false, error, retry: true };
        }
        if (response.ok) {
            try {
                return { ok: true, value: await read(response, signal, () => transfer.abort()) };
            } catch (error) {
                // A body cut off by the network or the timeout is transient; a refusal such as 413 or a non-JSON answer is final.
                return { ok: false, error, retry: !(error instanceof AppError || error instanceof ConfluenceError) };
            }
        }
        await response.body?.cancel();
        const error = new ConfluenceError(response.status, url.pathname + url.search, failureHint(response.status));
        return { ok: false, error, retry: RETRY_STATUSES.has(response.status), afterMs: retryAfterMs(response) };
    }

    private headers(): Record<string, string> {
        const headers: Record<string, string> = { Accept: "application/json" };
        const auth = this.options.auth;
        if (auth?.kind === "basic") headers.Authorization = `Basic ${Buffer.from(`${auth.user}:${auth.password}`).toString("base64")}`;
        if (auth?.kind === "bearer") headers.Authorization = `Bearer ${auth.token}`;
        return headers;
    }
}

/** Limits how many tasks run at once; the rest wait in order. */
class Semaphore {
    private active = 0;
    private readonly waiting: (() => void)[] = [];

    constructor(private readonly size: number) {}

    async run<T>(task: () => Promise<T>): Promise<T> {
        // A released slot passes straight to the next waiter, so a newcomer cannot take it in between.
        if (this.active >= this.size) await new Promise<void>((resolve) => this.waiting.push(resolve));
        else this.active++;
        try {
            return await task();
        } finally {
            const next = this.waiting.shift();
            if (next) next();
            else this.active--;
        }
    }
}

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();

function failureHint(status: number): string {
    if (status === 401) return "невірний логін або токен";
    if (status === 403) return "обліковий запис не має доступу";
    if (status === 404) return "не знайдено або немає права перегляду";
    return "помилка сервера";
}

/** Retry-After in seconds or as an HTTP date, capped so a hostile value cannot stall the import. */
function retryAfterMs(response: Response): number | undefined {
    const value = response.headers.get("retry-after");
    if (!value) return undefined;
    const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    return Number.isFinite(ms) ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms)) : undefined;
}

const headersOf = (response: Response): Record<string, string> => Object.fromEntries(response.headers);

async function* bodyOf(response: Response): AsyncIterable<Uint8Array> {
    if (response.body) yield* response.body;
}
