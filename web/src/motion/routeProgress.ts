import { completeNavigationProgress, resetNavigationProgress, startNavigationProgress } from "@mantine/nprogress";

/*
 * The top bar (NavigationProgress in main.tsx) runs from a route change until the new page has rendered. The flag
 * keeps a finish from doing anything when no navigation is running, such as the first render after a full load.
 */
let running = false;

/** A route change started: the bar starts moving. */
export function beginRouteProgress(): void {
    running = true;
    // Reset first: a bar still in its 100% hold from the previous navigation would otherwise stay full and never move.
    resetNavigationProgress();
    startNavigationProgress();
}

/** The new page rendered (its lazy chunk is ready): the bar jumps to 100% and hides. */
export function finishRouteProgress(): void {
    if (!running) return;
    running = false;
    completeNavigationProgress();
}

/** The route layout unmounted (sign-out, login redirect): the bar is cleared so it never keeps running. */
export function cancelRouteProgress(): void {
    running = false;
    resetNavigationProgress();
}
