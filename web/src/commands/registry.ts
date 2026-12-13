import { atLeast } from "../levels";
import type { CommandContext, CommandSpace, PaletteCommand } from "./types";

// The command registry of the palette: what the person can do from anywhere in the wiki.
// Visibility follows rights (admin, edit level) and the current route, so a command never offers what the page already is.

const canEdit = (space: CommandSpace) => atLeast(space.level, "edit");

/** True on the route itself or below it: "/proposals" covers "/proposals/<id>". */
function onRoute(ctx: CommandContext, prefix: string): boolean {
    return ctx.path === prefix || ctx.path.startsWith(`${prefix}/`);
}

const STATIC_COMMANDS: PaletteCommand[] = [
    {
        id: "create-page",
        label: "Створити сторінку",
        keywords: ["create page", "create new page", "new page", "add page", "нова сторінка", "додати сторінку"],
        icon: "page",
        featured: true,
        visible: (ctx) => (ctx.space ? canEdit(ctx.space) : ctx.spaces.some(canEdit)),
        run: (ctx) => {
            if (ctx.space) {
                ctx.actions.createPage(ctx.space.id);
                return "done";
            }
            // No space in view: the person picks the space first, the palette stays open for that.
            ctx.actions.pickSpace("create-page");
            return "stay";
        },
    },
    {
        id: "create-space",
        label: "Створити простір",
        keywords: ["create space", "new space", "простір", "новий простір"],
        icon: "space",
        featured: true,
        visible: (ctx) => ctx.isAdmin,
        run: (ctx) => {
            ctx.actions.createSpace();
            return "done";
        },
    },
    {
        id: "go-home",
        label: "Перейти: Головна",
        keywords: ["home", "start page", "головна", "початок"],
        icon: "home",
        shortcut: ["G", "H"],
        visible: (ctx) => ctx.path !== "/",
        run: (ctx) => {
            ctx.actions.navigate("/");
            return "done";
        },
    },
    {
        id: "go-proposals",
        label: "Перейти: Пропозиції",
        keywords: ["proposals", "review requests", "pull requests", "пропозиції", "на розгляд"],
        icon: "proposals",
        featured: true,
        visible: (ctx) => !onRoute(ctx, "/proposals"),
        run: (ctx) => {
            ctx.actions.navigate("/proposals");
            return "done";
        },
    },
    {
        id: "go-stale",
        label: "Перейти: Актуалізація",
        keywords: ["stale", "outdated", "review due", "актуалізація", "застарілі", "перевірити"],
        icon: "stale",
        featured: true,
        visible: (ctx) => !onRoute(ctx, "/stale"),
        run: (ctx) => {
            ctx.actions.navigate("/stale");
            return "done";
        },
    },
    {
        id: "go-ai",
        label: "Перейти: AI-асистент",
        keywords: ["ai", "assistant", "ask ai", "асистент", "запитати ai", "штучний інтелект"],
        icon: "ai",
        visible: (ctx) => ctx.aiAvailable,
        run: (ctx) => {
            ctx.actions.openAi();
            return "done";
        },
    },
    {
        id: "go-admin",
        label: "Перейти: Адміністрування",
        keywords: ["admin", "administration", "settings", "адмін", "налаштування"],
        icon: "admin",
        visible: (ctx) => ctx.isAdmin && !onRoute(ctx, "/admin"),
        run: (ctx) => {
            ctx.actions.navigate("/admin");
            return "done";
        },
    },
    {
        id: "theme-light",
        label: "Змінити тему: світла",
        keywords: ["light theme", "light mode", "theme", "світла тема", "тема", "день"],
        icon: "sun",
        visible: (ctx) => ctx.colorScheme !== "light",
        run: (ctx) => {
            ctx.actions.setColorScheme("light");
            return "done";
        },
    },
    {
        id: "theme-dark",
        label: "Змінити тему: темна",
        keywords: ["dark theme", "dark mode", "night", "темна тема", "тема", "ніч"],
        icon: "moon",
        visible: (ctx) => ctx.colorScheme !== "dark",
        run: (ctx) => {
            ctx.actions.setColorScheme("dark");
            return "done";
        },
    },
    {
        id: "theme-auto",
        label: "Змінити тему: як у системі",
        keywords: ["system theme", "system", "auto", "os theme", "тема", "як у системі"],
        icon: "system",
        visible: (ctx) => ctx.colorScheme !== "auto",
        run: (ctx) => {
            ctx.actions.setColorScheme("auto");
            return "done";
        },
    },
    {
        id: "shortcuts",
        label: "Комбінації клавіш",
        keywords: ["shortcuts", "keyboard", "hotkeys", "help", "клавіші", "скорочення", "довідка"],
        icon: "keyboard",
        shortcut: ["?"],
        featured: true,
        visible: () => true,
        run: (ctx) => {
            ctx.actions.openShortcuts();
            return "done";
        },
    },
    {
        id: "go-help",
        label: "Перейти: Інструкція",
        keywords: ["help", "guide", "instructions", "how to", "інструкція", "довідка", "як користуватися"],
        icon: "help",
        visible: (ctx) => !onRoute(ctx, "/help"),
        run: (ctx) => {
            ctx.actions.navigate("/help");
            return "done";
        },
    },
    {
        id: "start-tour",
        label: "Пройти екскурсію",
        keywords: ["tour", "onboarding", "welcome", "intro", "екскурсія", "знайомство", "вітання", "навчання"],
        icon: "help",
        visible: () => true,
        run: (ctx) => {
            ctx.actions.startTour();
            return "done";
        },
    },
    {
        id: "logout",
        label: "Вийти",
        keywords: ["sign out", "log out", "logout", "exit", "вихід", "вийти з акаунта"],
        icon: "logout",
        confirm: true,
        visible: () => true,
        run: (ctx) => {
            ctx.actions.logout();
            return "done";
        },
    },
];

/** One command per space the person can read: "Простір «Інструкції»" opens the space page. */
export function spaceCommands(spaces: readonly CommandSpace[]): PaletteCommand[] {
    return spaces.map((space) => ({
        id: `space:${space.id}`,
        label: `Простір «${space.name}»`,
        keywords: [space.key, "простір", "перейти в простір", "space", "go to space"],
        icon: "space",
        visible: () => true,
        run: (ctx) => {
            ctx.actions.navigate(`/s/${space.key}`);
            return "done";
        },
    }));
}

/** Every command the palette knows for the current spaces: the fixed ones, then one per space. */
export function buildCommands(spaces: readonly CommandSpace[]): PaletteCommand[] {
    return [...STATIC_COMMANDS, ...spaceCommands(spaces)];
}

/** The "Дії" group of the empty palette: the featured commands the person may run here, at most `limit`. */
export function featuredCommands(commands: readonly PaletteCommand[], ctx: CommandContext, limit = 6): PaletteCommand[] {
    return commands.filter((command) => command.featured && command.visible(ctx)).slice(0, limit);
}
