/*
 * A trailing debounce: the function runs once, `delayMs` after the last call. For work that follows typing, such as
 * counting the words of a long page. `cancel` drops a pending run, e.g. when the editor it belongs to is replaced.
 * Timers only: no React and no DOM object, so the server tests run it with fake timers.
 */

export interface DebouncedCall {
    /** Schedules the run. A call made while a run is pending moves that run to a later time. */
    call: () => void;
    /** Drops the pending run, if there is one. */
    cancel: () => void;
}

export function debouncedCall(run: () => void, delayMs: number): DebouncedCall {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cancel = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };

    return {
        call: () => {
            cancel();
            timer = setTimeout(() => {
                timer = null;
                run();
            }, delayMs);
        },
        cancel,
    };
}
