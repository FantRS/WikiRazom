/**
 * The first-login dialog and the tour (web/src/components/onboarding): the rules that decide when they open, where the tip
 * goes, which steps are shown, and what the slides say. Pure functions only, so nothing here needs a browser.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startWhenClear } from "../../web/src/components/onboarding/startWhenClear.js";
import { buildCommands } from "../../web/src/commands/registry.js";
import type { CommandContext } from "../../web/src/commands/types.js";
import { ONBOARDING_EVENT } from "../../web/src/components/onboarding/events.js";
import { SLIDES } from "../../web/src/components/onboarding/slides.js";
import { isOnScreen, placeTip, unionBox, type Box } from "../../web/src/components/onboarding/tourPlacement.js";
import { OPEN_DIALOG_SELECTOR, shouldAutoStart } from "../../web/src/components/onboarding/tourRules.js";
import { DESKTOP_TOUR, MOBILE_TOUR, stepsWithTargets } from "../../web/src/components/onboarding/tourSteps.js";

const box = (top: number, left: number, width: number, height: number): Box => ({ top, left, width, height });
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 812 };

describe("shouldAutoStart: the first-login dialog opens once, on the home page, for people who have not seen it", () => {
    const base = { tourSeen: false, pathname: "/", alreadyStarted: false };

    it("opens for a person whose flag is false on the home page", () => {
        expect(shouldAutoStart(base)).toBe(true);
    });

    it("stays closed once the flag is true", () => {
        expect(shouldAutoStart({ ...base, tourSeen: true })).toBe(false);
    });

    it("stays closed on an older server that does not send the flag (undefined is not false)", () => {
        expect(shouldAutoStart({ ...base, tourSeen: undefined })).toBe(false);
    });

    it("дозволяє автозапуск після створення простору лише для нового користувача", () => {
        const setup = { ...base, pathname: "/s/team", search: "?welcome=1" };
        expect(shouldAutoStart(setup)).toBe(true);
        expect(shouldAutoStart({ ...setup, tourSeen: true })).toBe(false);
        expect(shouldAutoStart({ ...setup, tourSeen: undefined })).toBe(false);
        expect(shouldAutoStart({ ...setup, alreadyStarted: true })).toBe(false);
        expect(shouldAutoStart({ ...setup, pathname: "/s/team/page" })).toBe(false);
        expect(shouldAutoStart({ ...setup, pathname: "/help" })).toBe(false);
    });

    it("не відкривається за звичайними посиланнями на інші сторінки", () => {
        expect(shouldAutoStart({ ...base, pathname: "/login" })).toBe(false);
        expect(shouldAutoStart({ ...base, pathname: "/s/instr" })).toBe(false);
        expect(shouldAutoStart({ ...base, pathname: "/help" })).toBe(false);
    });

    it("never repeats in the same page session after it has been offered", () => {
        expect(shouldAutoStart({ ...base, alreadyStarted: true })).toBe(false);
    });

    it("names the open dialog selector the host waits for", () => {
        expect(OPEN_DIALOG_SELECTOR).toBe('[aria-modal="true"]');
    });
});

describe("startWhenClear", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("відкриває інструкцію синхронно без таймера", () => {
        vi.stubGlobal("document", { querySelector: () => null });
        const start = vi.fn();
        startWhenClear(start);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("чекає закриття останнього діалогу і відписується при скасуванні або показі", () => {
        let blocked = true;
        let notify: (() => void) | undefined;
        const observe = vi.fn();
        vi.stubGlobal("document", { body: {}, querySelector: () => blocked ? {} : null });
        vi.stubGlobal("MutationObserver", class {
            constructor(callback: () => void) { notify = callback; }
            observe = observe;
            disconnect() { notify = undefined; }
        });
        const start = vi.fn();
        const cancel = startWhenClear(start);
        expect(observe).toHaveBeenCalledWith(document.body, {
            subtree: true, childList: true, attributeFilter: ["aria-modal"],
        });
        cancel();
        expect(notify).toBeUndefined();
        startWhenClear(start);
        notify?.();
        expect(start).not.toHaveBeenCalled();
        blocked = false;
        notify?.();
        expect(start).toHaveBeenCalledTimes(1);
        expect(notify).toBeUndefined();
    });
});

describe("placeTip: the tip goes beside its target, inside the window", () => {
    const tip = { width: 320, height: 200 };

    it("uses the first preferred side that fits, and centres the tip on the target's other axis", () => {
        const target = box(300, 12, 247, 123);
        const placed = placeTip(target, tip, DESKTOP, ["right", "bottom", "top"]);
        expect(placed.side).toBe("right");
        expect(placed.left).toBe(12 + 247 + 12);
        expect(placed.top).toBeCloseTo(300 + 123 / 2 - 200 / 2);
    });

    it("falls back to the next side when the first does not fit", () => {
        // No room on the right (1272 + 320 is past the window), so the tip goes under the target.
        const placed = placeTip(box(100, 1000, 260, 40), tip, DESKTOP, ["right", "bottom"]);
        expect(placed.side).toBe("bottom");
        expect(placed.top).toBe(100 + 40 + 12);
    });

    it("slides a bottom or top tip sideways to keep it on screen", () => {
        const placed = placeTip(box(100, 1200, 60, 40), tip, DESKTOP, ["bottom"]);
        expect(placed.side).toBe("bottom");
        expect(placed.left).toBe(1280 - 320 - 12);
    });

    it("places a tip above the bottom bar of a phone when there is no room below", () => {
        const bar = box(755, 281, 94, 57);
        const placed = placeTip(bar, { width: 320, height: 190 }, PHONE, ["top"]);
        expect(placed.side).toBe("top");
        expect(placed.top).toBe(755 - 12 - 190);
        expect(placed.left).toBe(375 - 320 - 12);
    });

    it("keeps the tip on screen even when no side fits", () => {
        const placed = placeTip(box(50, 50, 40, 40), tip, { width: 200, height: 150 }, ["right", "left"]);
        expect(placed.left).toBeGreaterThanOrEqual(12);
        expect(placed.top).toBeGreaterThanOrEqual(12);
    });

    it("tries every side when no preference is given", () => {
        const placed = placeTip(box(400, 500, 100, 40), tip, DESKTOP);
        expect(placed.side).toBe("bottom");
    });
});

describe("unionBox and isOnScreen: what the frame covers and whether a target counts", () => {
    it("joins several boxes into the smallest one that holds them all", () => {
        expect(unionBox([box(10, 10, 100, 20), box(40, 60, 50, 10)])).toEqual({ top: 10, left: 10, width: 100, height: 40 });
        expect(unionBox([])).toBeNull();
    });

    it("counts a box that overlaps the window, and not one pushed off the edge or empty", () => {
        expect(isOnScreen(box(100, 100, 50, 50), DESKTOP)).toBe(true);
        // A sidebar pushed off the left edge (right edge at -5) is not on screen; one that still shows a sliver is.
        expect(isOnScreen(box(100, -355, 350, 34), DESKTOP)).toBe(false);
        expect(isOnScreen(box(100, -340, 350, 34), DESKTOP)).toBe(true);
        expect(isOnScreen(box(100, 100, 0, 50), DESKTOP)).toBe(false);
        expect(isOnScreen(box(900, 100, 50, 50), DESKTOP)).toBe(false);
    });
});

describe("tour steps: the targets exist in the components, and missing ones are skipped", () => {
    const ALL_TOUR_TARGETS = [...DESKTOP_TOUR, ...MOBILE_TOUR].flatMap((step) => step.targets);
    const TARGET_NAMES = [
        "spaces", "search", "search-header", "proposals", "stale", "favorites", "user-menu", "new-page",
        "nav-spaces", "nav-search", "nav-favorites",
    ];

    it("points only at data-tour keys that the components set", () => {
        const sources = [
            "components/Sidebar.tsx", "components/AppLayout.tsx", "components/MobileNav.tsx", "pages/SpacePage.tsx",
        ].map((file) => readFileSync(fileURLToPath(new URL(`../../web/src/${file}`, import.meta.url)), "utf8"));
        const present = sources.join("\n");
        for (const selector of ALL_TOUR_TARGETS) {
            const key = /data-tour="([^"]+)"/.exec(selector)?.[1];
            expect(key, selector).toBeDefined();
            expect(TARGET_NAMES, selector).toContain(key);
            // Sidebar passes the key as a prop (tour="…") to NavItem, which renders it as data-tour; the other files set it directly.
            expect(present, `data-tour="${key}" in components`).toMatch(new RegExp(`tour="${key}"`));
        }
    });

    it("keeps step ids unique and every step with at least one target and one side", () => {
        for (const steps of [DESKTOP_TOUR, MOBILE_TOUR]) {
            const ids = steps.map((step) => step.id);
            expect(new Set(ids).size).toBe(ids.length);
            for (const step of steps) {
                expect(step.targets.length).toBeGreaterThan(0);
                expect(step.sides.length).toBeGreaterThan(0);
            }
        }
    });

    it("on a desktop it covers the sidebar steps, with the space page's new-page step last", () => {
        expect(DESKTOP_TOUR.map((step) => step.id)).toEqual(["spaces", "search", "review", "favorites", "user-menu", "new-page"]);
        expect(DESKTOP_TOUR.find((step) => step.id === "review")?.targets).toHaveLength(2);
    });

    it("on a phone it uses the bottom bar only, with no sidebar selector", () => {
        expect(MOBILE_TOUR.map((step) => step.id)).toEqual(["spaces", "search", "favorites", "new-page"]);
        for (const step of MOBILE_TOUR) {
            expect(step.targets.every((selector) => /nav-|new-page/.test(selector)), step.id).toBe(true);
        }
    });

    it("drops steps whose targets are absent (no favourites yet, no edit right, not on a space page)", () => {
        const present = (selector: string) => selector.includes("spaces") || selector.includes("user-menu");
        expect(stepsWithTargets(DESKTOP_TOUR, present).map((step) => step.id)).toEqual(["spaces", "user-menu"]);
        expect(stepsWithTargets(DESKTOP_TOUR, () => false)).toEqual([]);
    });

    it("keeps a step when any one of its targets is present (the header search counts for the search step)", () => {
        const search = stepsWithTargets(DESKTOP_TOUR, (selector) => selector.includes("search-header"));
        expect(search.map((step) => step.id)).toEqual(["search"]);
    });
});

describe("slides: six slides, short, in the house tone", () => {
    it("has six slides with a title and two paragraphs each, and a distinct illustration", () => {
        expect(SLIDES).toHaveLength(6);
        expect(new Set(SLIDES.map((slide) => slide.art)).size).toBe(6);
        for (const slide of SLIDES) {
            expect(slide.title.length).toBeGreaterThan(0);
            expect(slide.text).toHaveLength(2);
        }
    });

    it("names the real keys and the real terms, and uses no exclamation marks", () => {
        const all = SLIDES.map((slide) => [slide.title, ...slide.text].join(" ")).join(" ");
        expect(all).toContain("Ctrl K");
        expect(all).toContain("Ctrl Alt M");
        expect(all).toContain("Чи була сторінка корисною?");
        expect(all).toContain("Запропонувати зміну");
        expect(all).not.toContain("!");
    });
});

describe("the entry point and the palette wiring", () => {
    it("uses one window event name for every entry point", () => {
        expect(ONBOARDING_EVENT).toBe("wrz:onboarding");
    });

    const calls: string[] = [];
    const ctx = (path: string): CommandContext =>
        ({
            path,
            space: null,
            spaces: [],
            isAdmin: false,
            aiAvailable: false,
            colorScheme: "light",
            actions: {
                navigate: (to: string) => calls.push(`navigate ${to}`),
                createPage: () => undefined,
                createSpace: () => undefined,
                pickSpace: () => undefined,
                openShortcuts: () => undefined,
                openAi: () => undefined,
                setColorScheme: () => undefined,
                logout: () => undefined,
                startTour: () => calls.push("startTour"),
            },
        }) as CommandContext;

    it("offers «Пройти екскурсію» everywhere and it starts the tour", () => {
        const command = buildCommands([]).find((item) => item.id === "start-tour");
        expect(command?.label).toBe("Пройти екскурсію");
        expect(command?.visible(ctx("/"))).toBe(true);
        expect(command?.run(ctx("/"))).toBe("done");
        expect(calls.at(-1)).toBe("startTour");
    });

    it("offers «Перейти: Інструкція» everywhere except on the help page itself", () => {
        const command = buildCommands([]).find((item) => item.id === "go-help");
        expect(command?.label).toBe("Перейти: Інструкція");
        expect(command?.visible(ctx("/"))).toBe(true);
        expect(command?.visible(ctx("/help"))).toBe(false);
        command?.run(ctx("/"));
        expect(calls.at(-1)).toBe("navigate /help");
    });
});

describe("design rules of the new files", () => {
    const root = fileURLToPath(new URL("../../web/src/", import.meta.url));
    const onboardingDir = join(root, "components", "onboarding");
    const files = [
        ...readdirSync(onboardingDir).map((name) => join(onboardingDir, name)),
        join(root, "pages", "HelpPage.tsx"),
        join(root, "styles", "onboarding.css"),
    ];

    it("uses tokens, never a hex colour", () => {
        for (const file of files) {
            const text = readFileSync(file, "utf8");
            expect(text, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        }
    });

    it("keeps browser storage out of the new files (the flag lives on the server)", () => {
        for (const file of files) {
            expect(readFileSync(file, "utf8"), file).not.toMatch(/localStorage|sessionStorage/);
        }
    });
});
