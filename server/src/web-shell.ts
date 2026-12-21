/**
 * The SPA shell (index.html) the server answers page requests with. It comes from the local build when the server
 * serves the site itself, or from the web container's internal address when nginx serves the files (docker-compose.yml):
 * either way the server adds the headers and link cards that depend on the workspace settings.
 */
import { readFile, stat } from "node:fs/promises";

export interface WebShell {
    read(): Promise<string>;
}

/** index.html of a local build, kept in memory. A new build (new mtime or size) is read on the next request. */
export class FileShell implements WebShell {
    private stamp = "";
    private html = "";

    constructor(private readonly file: string) {}

    async read(): Promise<string> {
        const info = await stat(this.file);
        const stamp = `${info.mtimeMs}:${info.size}`;
        if (stamp !== this.stamp) {
            this.html = await readFile(this.file, "utf8");
            this.stamp = stamp;
        }
        return this.html;
    }
}

export interface RemoteShellOptions {
    /** How long a fetched copy is used before it is revalidated. */
    maxAgeMs?: number;
    timeoutMs?: number;
}

/**
 * index.html served by the web container. Revalidated with its ETag at most once per maxAgeMs, so a redeployed site shows
 * without a server restart; while the web container is unreachable, the last copy keeps answering.
 */
export class RemoteShell implements WebShell {
    private html?: string;
    private etag?: string;
    private checkedAt = 0;
    private pending?: Promise<string>;
    private readonly maxAgeMs: number;
    private readonly timeoutMs: number;

    constructor(
        private readonly url: string,
        options: RemoteShellOptions = {},
    ) {
        this.maxAgeMs = options.maxAgeMs ?? 2_000;
        this.timeoutMs = options.timeoutMs ?? 5_000;
    }

    read(): Promise<string> {
        if (this.html !== undefined && Date.now() - this.checkedAt < this.maxAgeMs) return Promise.resolve(this.html);
        // Concurrent requests share one fetch.
        this.pending ??= this.fetch().finally(() => {
            this.pending = undefined;
        });
        return this.pending;
    }

    private async fetch(): Promise<string> {
        try {
            const response = await fetch(this.url, {
                headers: this.etag ? { "If-None-Match": this.etag } : {},
                signal: AbortSignal.timeout(this.timeoutMs),
            });
            if (response.status === 304 && this.html !== undefined) {
                this.checkedAt = Date.now();
                return this.html;
            }
            if (!response.ok) throw new Error(`index.html: HTTP ${response.status} від ${this.url}`);
            this.html = await response.text();
            this.etag = response.headers.get("etag") ?? undefined;
            this.checkedAt = Date.now();
            return this.html;
        } catch (err) {
            if (this.html !== undefined) return this.html;
            throw err;
        }
    }
}
