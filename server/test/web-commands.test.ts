import { describe, expect, it } from "vitest";
import { defaultRowIndex, enterMayRun } from "../../web/src/components/paletteSearch.js";
import { buildCommands, featuredCommands, spaceCommands } from "../../web/src/commands/registry.js";
import { swapLayout } from "../../web/src/commands/layout.js";
import { isCommandQuery, normalizeText, searchCommands } from "../../web/src/commands/search.js";
import type { CommandContext, CommandSpace } from "../../web/src/commands/types.js";

// The command registry of the command palette (web/src/commands). Its rules are pure functions, so they are tested here
// directly: matching, ranking, rights, routes, and what Enter may run. Nothing here needs a browser.

const spaces: CommandSpace[] = [
    { id: "space-instr", key: "instr", name: "Інструкції", level: "edit" },
    { id: "space-conf", key: "conf", name: "Конфіденційне", level: "read" },
];

/** A context with recording actions. `calls` lists what the commands asked for, in order. */
function harness(overrides: Partial<CommandContext> = {}) {
    const calls: string[] = [];
    const ctx: CommandContext = {
        path: "/",
        space: null,
        spaces,
        isAdmin: false,
        aiAvailable: false,
        colorScheme: "light",
        actions: {
            navigate: (to) => calls.push(`navigate ${to}`),
            createPage: (id) => calls.push(`createPage ${id}`),
            createSpace: () => calls.push("createSpace"),
            pickSpace: (purpose) => calls.push(`pickSpace ${purpose}`),
            openShortcuts: () => calls.push("openShortcuts"),
            openAi: () => calls.push("openAi"),
            setColorScheme: (scheme) => calls.push(`scheme ${scheme}`),
            logout: () => calls.push("logout"),
            startTour: () => calls.push("startTour"),
        },
        ...overrides,
    };
    return { ctx, calls };
}

const commands = buildCommands(spaces);
const adminCtx = () => harness({ isAdmin: true, aiAvailable: true }).ctx;
const userCtx = () => harness().ctx;
const idsOf = (matches: { command: { id: string } }[]) => matches.map((match) => match.command.id);

describe("swapLayout: a query typed on the other keyboard layout is turned into the right letters", () => {
    it("maps Latin keys to Ukrainian letters and back", () => {
        expect(swapLayout("ntvf")).toBe("тема");
        expect(swapLayout("тема")).toBe("ntvf");
        expect(swapLayout("gjier")).toBe("пошук");
    });

    it("keeps digits, spaces and unknown symbols", () => {
        expect(swapLayout("ntvf 2")).toBe("тема 2");
        expect(swapLayout(swapLayout("сторінка 42"))).toBe("сторінка 42");
    });
});

describe("isCommandQuery and normalizeText: the > prefix and the comparison form", () => {
    it("recognises the prefix, with or without spaces around it", () => {
        expect(isCommandQuery(">тем")).toBe(true);
        expect(isCommandQuery("  > тема")).toBe(true);
        expect(isCommandQuery("тема")).toBe(false);
    });

    it("normalises case and spacing", () => {
        expect(normalizeText("  Створити   СТОРІНКУ ")).toBe("створити сторінку");
    });
});

describe("searchCommands: matching, ranking and the empty query", () => {
    it("returns nothing for an empty query, and every visible command for a bare >", () => {
        expect(searchCommands("", commands, adminCtx())).toEqual([]);
        expect(searchCommands("   ", commands, adminCtx())).toEqual([]);
        const all = searchCommands(">", commands, adminCtx());
        expect(all.length).toBe(commands.filter((command) => command.visible(adminCtx())).length);
    });

    it("finds a Ukrainian command by its label prefix, as a strong match", () => {
        const [first] = searchCommands("створ", commands, adminCtx());
        expect(first?.command.id).toBe("create-page");
        expect(first?.weak).toBe(false);
        expect(idsOf(searchCommands("створ", commands, adminCtx()))).toContain("create-space");
    });

    it("finds an English synonym by its keyword prefix", () => {
        const [first] = searchCommands("create", commands, adminCtx());
        expect(first?.command.id).toBe("create-page");
        expect(first?.weak).toBe(false);
    });

    it("matches a multi-word English keyword as a phrase", () => {
        const [first] = searchCommands("dark mode", commands, adminCtx());
        expect(first?.command.id).toBe("theme-dark");
        expect(first?.weak).toBe(false);
    });

    it("ranks a label prefix above a word inside a label", () => {
        const matches = searchCommands("перейти", commands, adminCtx());
        const firstNavigation = matches.findIndex((match) => match.command.label.startsWith("Перейти"));
        const firstSpaceRow = matches.findIndex((match) => match.command.id.startsWith("space:"));
        expect(firstNavigation).toBeGreaterThanOrEqual(0);
        expect(firstSpaceRow).toBeGreaterThan(firstNavigation);
    });

    it("keeps the registry order between equal matches", () => {
        // "створити" starts both "Створити сторінку" and "Створити простір": the page command is listed first.
        expect(idsOf(searchCommands("створити", commands, adminCtx())).slice(0, 2)).toEqual(["create-page", "create-space"]);
    });

    it("marks a loose letter-in-order match as weak, so Enter does not run it by default", () => {
        const match = searchCommands("стрн", commands, userCtx()).find((item) => item.command.id === "create-page");
        expect(match).toBeDefined();
        expect(match?.weak).toBe(true);
    });

    it("finds the theme commands of the wrong layout, weak, and never the one that is already active", () => {
        // "ntvf" is "тема" typed on the Latin layout. The light scheme is active, so "світла" is not offered.
        const matches = searchCommands("ntvf", commands, userCtx());
        expect(idsOf(matches)).toContain("theme-dark");
        expect(idsOf(matches)).not.toContain("theme-light");
        expect(matches.every((match) => match.weak)).toBe(true);
    });

    it("finds the theme commands by their Ukrainian keyword, as strong matches", () => {
        const match = searchCommands("тема", commands, userCtx()).find((item) => item.command.id === "theme-dark");
        expect(match).toBeDefined();
        expect(match?.weak).toBe(false);
    });

    it("lists only commands for a > query, and nothing when no command matches", () => {
        const themed = searchCommands(">тем", commands, userCtx());
        expect(themed.length).toBeGreaterThan(0);
        expect(themed.every((match) => match.command.id.startsWith("theme-"))).toBe(true);
        expect(searchCommands(">зовсім-інше", commands, userCtx())).toEqual([]);
    });
});

describe("rights and routes: a command offers only what the person may do here", () => {
    it("keeps the admin commands away from a regular user", () => {
        expect(idsOf(searchCommands("адмін", commands, userCtx()))).not.toContain("go-admin");
        expect(idsOf(searchCommands("адмін", commands, adminCtx()))).toContain("go-admin");
        expect(idsOf(searchCommands("створити простір", commands, userCtx()))).not.toContain("create-space");
        expect(idsOf(searchCommands("створити простір", commands, adminCtx()))).toContain("create-space");
    });

    it("offers the AI command only when the AI panel is on", () => {
        expect(idsOf(searchCommands("асистент", commands, userCtx()))).not.toContain("go-ai");
        expect(idsOf(searchCommands("асистент", commands, adminCtx()))).toContain("go-ai");
    });

    it("hides a navigation command for the page the person is already on", () => {
        expect(idsOf(searchCommands("пропозиції", commands, harness({ path: "/proposals" }).ctx))).not.toContain("go-proposals");
        expect(idsOf(searchCommands("пропозиції", commands, harness({ path: "/proposals/abc" }).ctx))).not.toContain("go-proposals");
        expect(idsOf(searchCommands("головна", commands, harness({ path: "/" }).ctx))).not.toContain("go-home");
        expect(idsOf(searchCommands("головна", commands, harness({ path: "/p/1" }).ctx))).toContain("go-home");
    });

    it("creates a page directly only where the person may edit", () => {
        const editHere = harness({ space: { ...spaces[0] } }).ctx;
        const readHere = harness({ space: { ...spaces[1] } }).ctx;
        expect(idsOf(searchCommands("створити сторінку", commands, editHere))).toContain("create-page");
        expect(idsOf(searchCommands("створити сторінку", commands, readHere))).not.toContain("create-page");
        // Without a space in view, the command stays when at least one space allows editing.
        expect(idsOf(searchCommands("створити сторінку", commands, harness({ spaces: [spaces[1]] }).ctx))).not.toContain("create-page");
    });
});

describe("running commands: each one asks the palette for exactly its action", () => {
    const byId = (id: string) => {
        const command = commands.find((item) => item.id === id);
        if (!command) throw new Error(`no command ${id}`);
        return command;
    };

    it("creates a page in the space in view, and asks for a space when none is in view", () => {
        const inSpace = harness({ space: { ...spaces[0] } });
        expect(byId("create-page").run(inSpace.ctx)).toBe("done");
        expect(inSpace.calls).toEqual(["createPage space-instr"]);

        const noSpace = harness();
        expect(byId("create-page").run(noSpace.ctx)).toBe("stay");
        expect(noSpace.calls).toEqual(["pickSpace create-page"]);
    });

    it("switches the theme to the chosen scheme", () => {
        const { ctx, calls } = harness();
        expect(byId("theme-dark").run(ctx)).toBe("done");
        expect(byId("theme-auto").run(ctx)).toBe("done");
        expect(calls).toEqual(["scheme dark", "scheme auto"]);
    });

    it("opens a space page by its key", () => {
        const { ctx, calls } = harness();
        const [instr] = spaceCommands(spaces);
        expect(instr?.label).toBe("Простір «Інструкції»");
        expect(instr?.run(ctx)).toBe("done");
        expect(calls).toEqual(["navigate /s/instr"]);
    });

    it("opens the keyboard help and the AI panel", () => {
        const { ctx, calls } = harness();
        expect(byId("shortcuts").run(ctx)).toBe("done");
        expect(byId("go-ai").run(harness({ aiAvailable: true }).ctx)).toBe("done");
        expect(calls).toEqual(["openShortcuts"]);
    });
});

describe("logout: never the default highlight, and Enter runs it only after the person moved onto it", () => {
    it("is a confirm command, so a single logout match is highlighted but not run by Enter", () => {
        const matches = searchCommands("вийти", commands, userCtx());
        expect(matches[0]?.command.id).toBe("logout");
        const rows = matches.map((match) => ({ command: true, weak: match.weak, confirm: match.command.confirm }));
        const index = defaultRowIndex(rows);
        expect(enterMayRun(rows[index], false, false)).toBe(false);
        expect(enterMayRun(rows[index], true, false)).toBe(true);
    });

    it("never takes the default highlight over another row", () => {
        expect(defaultRowIndex([{ confirm: true }, { weak: true }])).toBe(1);
        expect(defaultRowIndex([{ command: true, confirm: true }, {}])).toBe(1);
    });
});

describe("defaultRowIndex and enterMayRun: a strong row is the default, commands never wait for the page search", () => {
    it("prefers a page result over a weak command", () => {
        expect(defaultRowIndex([{ command: true, weak: true }, {}])).toBe(1);
    });

    it("takes a command matched by its start", () => {
        expect(defaultRowIndex([{ command: true }, {}])).toBe(0);
    });

    it("lets a command run while the page search is pending", () => {
        expect(enterMayRun({ command: true }, false, true)).toBe(true);
    });

    it("keeps a page row waiting while the search is pending", () => {
        expect(enterMayRun({}, false, true)).toBe(false);
    });
});

describe("featuredCommands: the empty palette's Дії group", () => {
    it("lists three to six commands the person may run, and never the admin ones for a regular user", () => {
        const user = featuredCommands(commands, userCtx());
        expect(user.length).toBeGreaterThanOrEqual(3);
        expect(user.length).toBeLessThanOrEqual(6);
        expect(user.map((command) => command.id)).not.toContain("create-space");

        const admin = featuredCommands(commands, adminCtx());
        expect(admin.map((command) => command.id)).toContain("create-space");
        expect(featuredCommands(commands, adminCtx(), 2)).toHaveLength(2);
    });
});
