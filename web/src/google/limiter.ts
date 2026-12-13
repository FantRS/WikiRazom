/*
 * Concurrency limit for the calls to Google and to the server. Every network task of an import goes through one limiter,
 * so no more than `concurrency` of them run at once; the others wait in order.
 */

/** Runs a task when a slot is free. */
export type Run = <T>(task: () => Promise<T>) => Promise<T>;

export function createLimiter(concurrency: number): Run {
    let active = 0;
    const queue: (() => void)[] = [];

    const next = () => {
        if (active >= concurrency) return;
        const start = queue.shift();
        if (!start) return;
        active += 1;
        start();
    };

    return <T>(task: () => Promise<T>) =>
        new Promise<T>((resolve, reject) => {
            queue.push(() => {
                Promise.resolve()
                    .then(task)
                    .then(resolve, reject)
                    .finally(() => {
                        active -= 1;
                        next();
                    });
            });
            next();
        });
}

/** How many Google and server calls an import runs at once. */
export const IMPORT_CONCURRENCY = 3;
