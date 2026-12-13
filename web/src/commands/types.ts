import type { Level } from "../api";

// Types of the command palette (Ctrl K). Data and rules only: no DOM, no React, so the rules can be tested without a browser.

/** A space as the palette needs it. The person's level on the space root decides what they may do there. */
export interface CommandSpace {
    id: string;
    key: string;
    name: string;
    level: Level;
}

/** A colour scheme choice, as Mantine stores it. */
export type SchemeChoice = "light" | "dark" | "auto";

/** Why the palette asks for a space: the picked space then opens the matching dialog. */
export type SpacePickPurpose = "create-page";

/** What a command may do. The palette wires these to the router, the dialogs, the theme and the session. */
export interface CommandActions {
    navigate: (to: string) => void;
    /** Opens the create-page dialog in the space; the new page goes to the space root. */
    createPage: (spaceId: string) => void;
    createSpace: () => void;
    /** Shows a list of spaces for the person to pick from; the palette stays open. */
    pickSpace: (purpose: SpacePickPurpose) => void;
    openShortcuts: () => void;
    openAi: () => void;
    setColorScheme: (scheme: SchemeChoice) => void;
    logout: () => void;
    /** Starts the first-login dialog again. A manual run never changes the "seen" flag. */
    startTour: () => void;
}

/** The state a command sees: where the person is, what they may do and the actions above. */
export interface CommandContext {
    /** Current pathname, for example "/p/<id>". */
    path: string;
    /** The space the person works in. Set on /s/ and /p/ routes only; null elsewhere. */
    space: CommandSpace | null;
    /** Spaces the person can read. Empty until the list has loaded. */
    spaces: CommandSpace[];
    isAdmin: boolean;
    /** WikiRazom AI can open: AI is on and the panel feature is on. */
    aiAvailable: boolean;
    colorScheme: SchemeChoice;
    actions: CommandActions;
}

/** "done" closes the palette; "stay" keeps it open because the command switched it to a picker. */
export type CommandOutcome = "done" | "stay";

export type CommandIcon =
    | "page"
    | "space"
    | "home"
    | "proposals"
    | "stale"
    | "ai"
    | "admin"
    | "sun"
    | "moon"
    | "system"
    | "keyboard"
    | "help"
    | "logout";

export interface PaletteCommand {
    id: string;
    /** Ukrainian label, shown in the palette. */
    label: string;
    /** Extra words that find the command: English and Ukrainian synonyms. */
    keywords: string[];
    icon: CommandIcon;
    /** Keys shown on the right of the row, for example ["G", "H"] for "g, then h". */
    shortcut?: string[];
    /** Shown in the "Дії" group on the empty palette. */
    featured?: boolean;
    /** Never highlighted by default; runs only after the person moved onto it (logout). */
    confirm?: boolean;
    visible: (ctx: CommandContext) => boolean;
    run: (ctx: CommandContext) => CommandOutcome;
}
