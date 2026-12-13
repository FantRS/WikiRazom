/**
 * What `AsyncState.setData` accepts: a whole new value, or an updater that receives the latest loaded value.
 * The updater form lets responses that arrive out of order each change only their own item.
 */
export type DataUpdate<T> = T | ((latest: T) => T);

/**
 * Resolves a `setData` argument against the loaded value. An updater runs on the latest value. Before the first load
 * there is nothing to change, so an updater leaves the state unloaded and is not called.
 */
export function resolveDataUpdate<T>(current: T | undefined, update: DataUpdate<T>): T | undefined {
    if (typeof update !== "function") return update;
    return current === undefined ? undefined : (update as (latest: T) => T)(current);
}
