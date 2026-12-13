import { useEffect } from "react";
import { api } from "../api";
import { useAsync } from "../hooks";

export interface SidebarCountsOptions {
    /** False while the setting hides the badges: nothing is requested then. */
    enabled: boolean;
    /** Bumped after any change to the page tree (save, verify, create, move, delete). */
    treeRev: number;
    /** Bumped after a proposal is created, accepted, rejected or withdrawn. */
    proposalRev: number;
}

/**
 * Badge counts of the sidebar's "Пропозиції" and "Актуалізація" entries. The server computes both by scanning the rows
 * it can see, so they are not refetched on every navigation. They refetch when the badges are switched on, when the tree
 * or a proposal changes, and when the tab comes back to the foreground, since overdue pages and other people's proposals
 * change without any action in this tab.
 */
export function useSidebarCounts({ enabled, treeRev, proposalRev }: SidebarCountsOptions) {
    const openProposals = useAsync(enabled ? () => api.countProposals({ status: "open" }) : null, [enabled, treeRev, proposalRev]);
    const stale = useAsync(enabled ? () => api.countStale() : null, [enabled, treeRev]);
    const reloadOpenProposals = openProposals.reload;
    const reloadStale = stale.reload;

    useEffect(() => {
        if (!enabled) return;
        const refreshOnForeground = () => {
            if (document.visibilityState !== "visible") return;
            reloadOpenProposals();
            reloadStale();
        };
        document.addEventListener("visibilitychange", refreshOnForeground);
        return () => document.removeEventListener("visibilitychange", refreshOnForeground);
    }, [enabled, reloadOpenProposals, reloadStale]);

    return { openProposals: openProposals.data, stale: stale.data };
}
