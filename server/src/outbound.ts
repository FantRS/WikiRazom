/**
 * Outbound HTTP for webhooks and digest channels.
 *
 * A target that resolves to a private, loopback, link-local or otherwise non-public address is refused
 * unless WEBHOOK_ALLOW_PRIVATE=1. The check runs twice: before connecting (so a literal IP is refused
 * immediately) and inside the socket lookup (so a DNS answer that changes between the two steps does not help).
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { lookup as dnsLookupAsync } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const TARGET_REFUSED = "WEBHOOK_TARGET_REFUSED";

export class TargetRefusedError extends Error {
    readonly code = TARGET_REFUSED;

    constructor() {
        super("адреса у внутрішній мережі заборонена (WEBHOOK_ALLOW_PRIVATE=1, щоб дозволити)");
        this.name = "TargetRefusedError";
    }
}

export const isTargetRefused = (err: unknown): boolean =>
    err instanceof Error && (err as { code?: unknown }).code === TARGET_REFUSED;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);

function isPrivateV4(ip: string): boolean {
    const [a, b] = ip.split(".").map(Number);
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 || b === 168)) ||
        (a === 198 && (b === 18 || b === 19)) ||
        a >= 224
    );
}

/** Expands an IPv6 literal to eight 16-bit groups; an embedded dotted IPv4 tail becomes the last two groups. */
function expandIPv6(input: string): number[] | null {
    let s = input.split("%")[0].toLowerCase();
    let tail: number[] | null = null;
    const lastColon = s.lastIndexOf(":");
    const last = s.slice(lastColon + 1);
    if (last.includes(".")) {
        if (isIP(last) !== 4) return null;
        const p = last.split(".").map(Number);
        tail = [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
        s = `${s.slice(0, lastColon + 1)}0:0`;
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - rest.length).fill("0"), ...rest] : head;
    if (groups.length !== 8) return null;
    const nums = groups.map((g) => parseInt(g, 16));
    if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
    if (tail) {
        nums[6] = tail[0];
        nums[7] = tail[1];
    }
    return nums;
}

/**
 * True for any address a webhook must not reach by default. Unknown input counts as private.
 * Transition forms that carry an IPv4 address are judged by that embedded IPv4 (both dotted and hex spellings
 * parse to the same groups): IPv4-compatible, IPv4-mapped, SIIT ::ffff:0:a.b.c.d, NAT64 64:ff9b::/96 and 6to4 2002::/16.
 */
export function isPrivateAddress(address: string): boolean {
    const ip = address.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
    const version = isIP(ip);
    if (version === 4) return isPrivateV4(ip);
    if (version !== 6) return true;
    const g = expandIPv6(ip);
    if (!g) return true;
    const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
    const v4At = (i: number) => `${g[i] >> 8}.${g[i] & 255}.${g[i + 1] >> 8}.${g[i + 1] & 255}`;
    const embedded = v4At(6);
    if (zeros(0, 6)) return isPrivateV4(embedded); // ::, ::1 and deprecated IPv4-compatible ::a.b.c.d
    if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return isPrivateV4(embedded); // SIIT ::ffff:0:a.b.c.d
    if (zeros(0, 5) && g[5] === 0xffff) return isPrivateV4(embedded); // IPv4-mapped ::ffff:a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return isPrivateV4(embedded); // NAT64 64:ff9b::/96
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // NAT64 local-use 64:ff9b:1::/48 (RFC 8215)
    if (g[0] === 0x2002) return isPrivateV4(v4At(1)); // 6to4 2002::/16 carries the IPv4 in groups 1-2
    // Teredo 2001:0000::/32 (RFC 4380) carries the server IPv4 in groups 2-3 and the client IPv4 in groups 6-7,
    // XOR-ed with 0xffffffff, so a private address is hidden from a plain check. Webhooks have no use for Teredo
    // targets, so the whole prefix is refused rather than decoding both embedded addresses.
    if (g[0] === 0x2001 && g[1] === 0) return true;
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation prefix
    return false;
}

/** Throws TargetRefusedError for a private target; a DNS failure rejects with the resolver's error. */
export async function assertTargetUrl(url: URL, allowPrivate: boolean): Promise<void> {
    if (allowPrivate) return;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await dnsLookupAsync(host, { all: true, verbatim: true })).map((a) => a.address);
    if (addresses.some((address) => isPrivateAddress(address))) throw new TargetRefusedError();
}

/** Lookup used by the socket itself: every address the name resolves to must be public. */
function guardedLookup(allowPrivate: boolean) {
    return (
        hostname: string,
        options: unknown,
        callback: (err: Error | null, address?: string | LookupAddress[], family?: number) => void,
    ): void => {
        dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
            if (err) return callback(err);
            if (!allowPrivate && addresses.some((a) => isPrivateAddress(a.address))) return callback(new TargetRefusedError());
            const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
            if (wantsAll) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

export interface PostOptions {
    allowPrivate: boolean;
    timeoutMs: number;
}

export interface PostResult {
    ok: boolean;
    /** HTTP status, or null when no response arrived. */
    status: number | null;
    error: string | null;
    /** Whether a later attempt may succeed (network errors, 408, 429, 5xx). Refused targets and other 4xx are final. */
    retryable: boolean;
}

/** POSTs a JSON-ish body. Redirects are not followed; anything outside 2xx is a failure. */
export async function postBody(url: string, headers: Record<string, string>, body: string, opts: PostOptions): Promise<PostResult> {
    const target = new URL(url);
    try {
        await assertTargetUrl(target, opts.allowPrivate);
    } catch (err) {
        return { ok: false, status: null, error: messageOf(err), retryable: !isTargetRefused(err) };
    }
    const hostname = target.hostname.replace(/^\[|\]$/g, "");
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise<PostResult>((resolve) => {
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (result: PostResult): void => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(result);
        };
        const req = send(
            {
                method: "POST",
                hostname,
                port: target.port || undefined,
                path: `${target.pathname}${target.search}`,
                headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
                lookup: guardedLookup(opts.allowPrivate) as never,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                res.resume();
                res.on("end", () => {
                    if (status >= 200 && status < 300) finish({ ok: true, status, error: null, retryable: false });
                    else finish({ ok: false, status, error: `HTTP ${status}`, retryable: status >= 500 || status === 408 || status === 429 });
                });
                res.on("aborted", () => finish({ ok: false, status: null, error: "з'єднання перервано", retryable: true }));
            },
        );
        timer = setTimeout(() => req.destroy(new Error("час очікування вичерпано")), opts.timeoutMs);
        req.on("error", (err) => finish({ ok: false, status: null, error: messageOf(err), retryable: !isTargetRefused(err) }));
        req.end(body);
    });
}
