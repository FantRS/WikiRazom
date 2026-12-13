import { describe, expect, it } from "vitest";
import { leavesSettingsTab } from "../../web/src/components/admin/settings/leaveGuard.js";

// Which navigations hold unsaved settings (the router blocks them while the draft is dirty). Moves between the
// sections of the settings tab keep the draft; leaving the tab, or the admin page, does not.

const at = (pathname: string, search = "") => ({ pathname, search });

describe("leavesSettingsTab: unsaved settings are held when the admin leaves the tab", () => {
    it("does not hold moves between sections of the settings tab", () => {
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/admin", "?tab=settings&section=ai"))).toBe(false);
        expect(leavesSettingsTab(at("/admin", "?tab=settings&section=ai"), at("/admin", "?tab=settings&section=security"))).toBe(false);
    });

    it("does not hold a navigation to the same place", () => {
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/admin", "?tab=settings"))).toBe(false);
    });

    it("holds a switch to another admin tab, including the default users tab", () => {
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/admin", "?tab=audit"))).toBe(true);
        expect(leavesSettingsTab(at("/admin", "?tab=settings&section=ai"), at("/admin"))).toBe(true);
    });

    it("holds leaving the admin page for any other page: home, the palette, shortcuts, Back", () => {
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/"))).toBe(true);
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/p/page-1"))).toBe(true);
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/s/ops"))).toBe(true);
        expect(leavesSettingsTab(at("/admin", "?tab=settings"), at("/login"))).toBe(true);
    });
});
