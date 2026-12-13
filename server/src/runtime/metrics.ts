/** In-memory runtime metrics for /api/admin/metrics: event-loop delay, per-route latency histograms, in-flight limits. */
import { monitorEventLoopDelay } from "node:perf_hooks";

type IntervalHistogram = ReturnType<typeof monitorEventLoopDelay>;

/** Upper bounds of the latency buckets in milliseconds. Percentiles report the bucket's upper bound (an estimate). */
const BUCKETS_MS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 30_000];

class RouteHistogram {
    count = 0;
    errors = 0;
    totalMs = 0;
    maxMs = 0;
    private readonly buckets = new Array<number>(BUCKETS_MS.length + 1).fill(0);

    record(ms: number, status: number): void {
        this.count++;
        if (status >= 500) this.errors++;
        this.totalMs += ms;
        if (ms > this.maxMs) this.maxMs = ms;
        const index = BUCKETS_MS.findIndex((bound) => ms <= bound);
        this.buckets[index === -1 ? BUCKETS_MS.length : index]++;
    }

    percentile(p: number): number {
        if (this.count === 0) return 0;
        const target = Math.ceil((p / 100) * this.count);
        let seen = 0;
        for (let i = 0; i < this.buckets.length; i++) {
            seen += this.buckets[i];
            if (seen >= target) return i < BUCKETS_MS.length ? BUCKETS_MS[i] : this.maxMs;
        }
        return this.maxMs;
    }
}

export interface RouteSnapshot {
    route: string;
    count: number;
    errors5xx: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
}

export class RuntimeMetrics {
    private readonly routes = new Map<string, RouteHistogram>();
    private readonly loop: IntervalHistogram;
    private readonly startedAt = Date.now();

    constructor() {
        this.loop = monitorEventLoopDelay({ resolution: 10 });
        this.loop.enable();
    }

    record(route: string, status: number, ms: number): void {
        let histogram = this.routes.get(route);
        if (!histogram) {
            histogram = new RouteHistogram();
            this.routes.set(route, histogram);
        }
        histogram.record(ms, status);
    }

    eventLoop(): { p50Ms: number; p99Ms: number; maxMs: number; meanMs: number } {
        const toMs = (ns: number): number => Math.round((ns / 1e6) * 100) / 100;
        const empty = this.loop.count === 0;
        return {
            p50Ms: empty ? 0 : toMs(this.loop.percentile(50)),
            p99Ms: empty ? 0 : toMs(this.loop.percentile(99)),
            maxMs: empty ? 0 : toMs(this.loop.max),
            meanMs: empty ? 0 : toMs(this.loop.mean),
        };
    }

    routeSnapshots(): RouteSnapshot[] {
        return [...this.routes.entries()]
            .map(([route, h]) => ({
                route,
                count: h.count,
                errors5xx: h.errors,
                meanMs: h.count ? Math.round((h.totalMs / h.count) * 10) / 10 : 0,
                p50Ms: h.percentile(50),
                p95Ms: h.percentile(95),
                p99Ms: h.percentile(99),
                maxMs: Math.round(h.maxMs),
            }))
            .sort((a, b) => b.count - a.count);
    }

    uptimeSeconds(): number {
        return Math.round((Date.now() - this.startedAt) / 1000);
    }

    close(): void {
        this.loop.disable();
    }
}

/** Fixed-capacity token bucket per key. Used for per-actor limits on expensive endpoints, uploads and agent writes. */
export class TokenBuckets {
    private readonly state = new Map<string, { tokens: number; at: number }>();

    constructor(
        readonly capacity: number,
        private readonly perMinute: number,
    ) {}

    /**
     * Takes `cost` tokens at once, or none: a request that costs several calls is charged all or nothing.
     * When there are too few, returns the seconds until they have refilled. A cost above the capacity is never paid.
     */
    take(key: string, now = Date.now(), cost = 1): { ok: true } | { ok: false; retryAfterSec: number } {
        const entry = this.state.get(key) ?? { tokens: this.capacity, at: now };
        const refilled = Math.min(this.capacity, entry.tokens + ((now - entry.at) / 60_000) * this.perMinute);
        if (refilled < cost) {
            this.state.set(key, { tokens: refilled, at: now });
            return { ok: false, retryAfterSec: Math.max(1, Math.ceil(((cost - refilled) * 60) / this.perMinute)) };
        }
        this.state.set(key, { tokens: refilled - cost, at: now });
        if (this.state.size > 10_000) this.prune(now);
        return { ok: true };
    }

    private prune(now: number): void {
        for (const [key, entry] of this.state) {
            if (now - entry.at > 120_000) this.state.delete(key);
        }
    }
}

/**
 * Caps how many operations one key runs at once, and makes a caller over the cap wait its turn: it is served when a slot
 * frees up, in arrival order, and refused (null) only when none frees up within maxWaitMs. For a burst that the client
 * does not pace itself (several pictures pasted at once), this serves every request in turn instead of refusing some.
 */
export class WaitingLimiter {
    private readonly counts = new Map<string, number>();
    private readonly lines = new Map<string, Array<(slot: boolean) => void>>();

    constructor(
        readonly max: number,
        private readonly maxWaitMs: number,
    ) {}

    /** Resolves with the release function of a slot for `key`, or with null after maxWaitMs without one. */
    acquire(key: string): Promise<(() => void) | null> {
        const current = this.counts.get(key) ?? 0;
        const waiting = this.lines.get(key)?.length ?? 0;
        // Callers already in line go first, so a newcomer never overtakes them.
        if (current < this.max && waiting === 0) {
            this.counts.set(key, current + 1);
            return Promise.resolve(this.releaser(key));
        }
        return new Promise((resolve) => {
            const line = this.lines.get(key) ?? [];
            this.lines.set(key, line);
            const turn = (slot: boolean): void => {
                clearTimeout(timer);
                resolve(slot ? this.releaser(key) : null);
            };
            const timer = setTimeout(() => {
                const index = line.indexOf(turn);
                if (index !== -1) line.splice(index, 1);
                if (line.length === 0 && this.lines.get(key) === line) this.lines.delete(key);
                resolve(null);
            }, this.maxWaitMs);
            line.push(turn);
        });
    }

    private releaser(key: string): () => void {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const line = this.lines.get(key);
            const next = line?.shift();
            if (line && line.length === 0) this.lines.delete(key);
            if (next) {
                // The slot passes straight to the next caller in line; the count does not change.
                next(true);
                return;
            }
            const current = this.counts.get(key) ?? 0;
            if (current <= 1) this.counts.delete(key);
            else this.counts.set(key, current - 1);
        };
    }

    total(): number {
        let sum = 0;
        for (const n of this.counts.values()) sum += n;
        return sum;
    }
}

/** Caps how many requests one agent token may have in flight at once, so 40 agents cannot starve 200 employees. */
export class InFlightLimiter {
    private readonly counts = new Map<string, number>();

    constructor(readonly max: number) {}

    tryAcquire(key: string): boolean {
        const current = this.counts.get(key) ?? 0;
        if (current >= this.max) return false;
        this.counts.set(key, current + 1);
        return true;
    }

    release(key: string): void {
        const current = this.counts.get(key) ?? 0;
        if (current <= 1) this.counts.delete(key);
        else this.counts.set(key, current - 1);
    }

    total(): number {
        let sum = 0;
        for (const n of this.counts.values()) sum += n;
        return sum;
    }
}
