/** The part of a router location that the leave guard reads. */
export interface LeaveLocation {
    pathname: string;
    search: string;
}

/**
 * True when a navigation takes the admin page away from the settings tab, so unsaved settings would be lost. Moves
 * between sections of the same tab (the `section` param) keep the draft and are never guarded.
 */
export function leavesSettingsTab(from: LeaveLocation, to: LeaveLocation): boolean {
    if (from.pathname !== to.pathname) return true;
    return new URLSearchParams(from.search).get("tab") !== new URLSearchParams(to.search).get("tab");
}
