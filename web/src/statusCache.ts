/*
 * A session-wide cache of one status request, kept free of React so that it can be tested on its own. A successful
 * answer is kept until forget(); a failed request is not kept, so the next get() asks again. An answer that arrives after
 * forget() goes to its own caller but is not stored, so an old answer cannot replace a newer one.
 */
export interface StatusCache<T> {
    /** The kept answer, or null when none is kept (not loaded yet, or forgotten). */
    peek(): T | null;
    /** The kept answer, the request already in flight, or a new request. */
    get(): Promise<T>;
    /** Drops the kept answer and abandons any request in flight, so the next get() asks the server again. */
    forget(): void;
}

export function createStatusCache<T>(load: () => Promise<T>): StatusCache<T> {
    let kept: T | null = null;
    let pending: Promise<T> | null = null;

    return {
        peek: () => kept,
        get() {
            if (kept !== null) return Promise.resolve(kept);
            if (!pending) {
                const request: Promise<T> = load().then(
                    (value) => {
                        if (pending === request) {
                            kept = value;
                            pending = null;
                        }
                        return value;
                    },
                    (error: unknown) => {
                        if (pending === request) pending = null;
                        throw error;
                    },
                );
                pending = request;
            }
            return pending;
        },
        forget() {
            kept = null;
            pending = null;
        },
    };
}
