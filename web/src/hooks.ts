import { useCallback, useEffect, useRef, useState } from "react";
import { type DataUpdate, resolveDataUpdate } from "./asyncData";

export interface AsyncState<T> {
    data: T | undefined;
    error: unknown;
    loading: boolean;
    reload: () => void;
    /**
     * Replace the loaded value without refetching (e.g. after a mutation returned the new entity). An updater receives the
     * latest loaded value, so updates whose responses arrive out of order compose instead of overwriting each other.
     */
    setData: (update: DataUpdate<T>) => void;
}

/**
 * Runs `load` whenever `deps` change or `reload()` is called. Passing `null` as the loader keeps the hook idle.
 * Older responses are ignored, so fast navigation never shows stale data.
 * Previous data stays visible while a reload is in flight to avoid flicker.
 */
export function useAsync<T>(load: (() => Promise<T>) | null, deps: unknown[], options?: { clearOnError?: boolean }): AsyncState<T> {
    const [state, setState] = useState<{ data: T | undefined; error: unknown; loading: boolean }>({
        data: undefined,
        error: undefined,
        loading: load !== null,
    });
    const [version, setVersion] = useState(0);
    const requestId = useRef(0);
    // Whether there is a value to change: an updater passed to setData has nothing to work on before the first load.
    const loaded = useRef(false);

    useEffect(() => {
        const id = ++requestId.current;
        if (!load) {
            loaded.current = false;
            setState({ data: undefined, error: undefined, loading: false });
            return;
        }
        setState((prev) => ({ ...prev, error: undefined, loading: true }));
        load().then(
            (data) => {
                if (id === requestId.current) {
                    loaded.current = true;
                    setState({ data, error: undefined, loading: false });
                }
            },
            (error: unknown) => {
                if (id === requestId.current) setState((prev) => ({ data: options?.clearOnError ? undefined : prev.data, error, loading: false }));
            },
        );
        // The loader is intentionally re-created per deps change; callers list their own deps.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...deps, version]);

    const reload = useCallback(() => setVersion((v) => v + 1), []);
    const setData = useCallback((update: DataUpdate<T>) => {
        // Before the first load an updater changes nothing; the load in flight then stays and fills the list.
        if (typeof update === "function" && !loaded.current) return;
        // A response still on its way is older than this change: moving the request id on makes it drop out.
        requestId.current++;
        loaded.current = true;
        setState((prev) => ({ data: resolveDataUpdate(prev.data, update), error: undefined, loading: false }));
    }, []);

    return { data: state.data, error: state.error, loading: state.loading, reload, setData };
}
