import { swapLayout } from "./layout";
import type { CommandContext, PaletteCommand } from "./types";

// Matching for the palette's commands. Pure functions: the palette calls them, the tests call them.

/** A query that starts with this character shows commands only. */
export const COMMAND_PREFIX = ">";

// Match tiers, strongest first. A tier below PREFIX is a weak match: the row is listed, but Enter does not run it
// until the person moves onto it, so a loose guess never starts an action by accident.
const PREFIX = 4; // the text, or a keyword, starts with the query
const WORD = 3; // a word inside the text starts with the query
const SUBSTRING = 2; // the query appears inside a word
const LOOSE = 1; // the letters of the query appear in order (skipped or mistyped letters)
const NONE = 0;

/** A query typed on the other keyboard layout ranks below the same query typed on the right one. */
const LAYOUT_PENALTY = 1;

/** A command matched by a query. Higher score is better; equal scores keep the registry order. */
export interface CommandMatch {
    command: PaletteCommand;
    score: number;
    weak: boolean;
}

/** Lower case, single spaces: the form every comparison uses. */
export function normalizeText(text: string): string {
    return text.toLocaleLowerCase("uk").replace(/\s+/g, " ").trim();
}

/** True when the query asks for commands only, as in "> тема". */
export function isCommandQuery(query: string): boolean {
    return query.trimStart().startsWith(COMMAND_PREFIX);
}

/** The query without the ">" prefix, normalised. */
function queryText(query: string): string {
    const trimmed = query.trimStart();
    const body = trimmed.startsWith(COMMAND_PREFIX) ? trimmed.slice(COMMAND_PREFIX.length) : trimmed;
    return normalizeText(body);
}

/** Every character of `needle` appears in `haystack`, in order. */
function isSubsequence(needle: string, haystack: string): boolean {
    let at = 0;
    for (const char of haystack) {
        if (char === needle[at]) at++;
        if (at === needle.length) return true;
    }
    return needle.length === 0;
}

/** How well one word of the query matches the text. */
function tokenTier(token: string, text: string): number {
    if (text.startsWith(token)) return PREFIX;
    if (text.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(token))) return WORD;
    if (text.includes(token)) return SUBSTRING;
    // Subsequence matching needs a few letters; two-letter queries would match almost everything.
    if (token.length >= 3 && isSubsequence(token, text)) return LOOSE;
    return NONE;
}

/** How well the whole query matches the text. Every word must match; the phrase is as strong as its weakest word. */
function phraseTier(query: string, text: string): number {
    if (!query) return NONE;
    if (text.startsWith(query)) return PREFIX;
    let tier = PREFIX;
    for (const token of query.split(" ")) {
        const next = tokenTier(token, text);
        if (next === NONE) return NONE;
        tier = Math.min(tier, next);
    }
    return tier;
}

/** Score and weakness of one command for one spelling of the query, or null when nothing matches. */
function scoreFor(needle: string, penalty: number, command: PaletteCommand): { score: number; weak: boolean } | null {
    const labelTier = phraseTier(needle, normalizeText(command.label));
    let keywordTier = NONE;
    for (const keyword of command.keywords) {
        keywordTier = Math.max(keywordTier, phraseTier(needle, normalizeText(keyword)));
    }
    const tier = Math.max(labelTier, keywordTier);
    const effective = tier - penalty;
    if (tier === NONE || effective <= NONE) return null;
    // A label match beats a keyword match of the same tier.
    return { score: effective + (labelTier === tier ? 0.5 : 0), weak: effective < PREFIX };
}

/**
 * Commands the person may run that match the query, best first. A query starting with ">" lists every visible command
 * when nothing follows the prefix. Without a query there are no matches: the palette shows its own default groups.
 */
export function searchCommands(query: string, commands: readonly PaletteCommand[], ctx: CommandContext): CommandMatch[] {
    const visible = commands.filter((command) => command.visible(ctx));
    const text = queryText(query);
    if (!text) {
        return isCommandQuery(query) ? visible.map((command) => ({ command, score: PREFIX, weak: false })) : [];
    }

    // The same letters on the other layout are a second spelling, counted with a penalty.
    const swapped = swapLayout(text);
    const spellings: { needle: string; penalty: number }[] = [{ needle: text, penalty: 0 }];
    if (swapped !== text) spellings.push({ needle: swapped, penalty: LAYOUT_PENALTY });

    const matches: CommandMatch[] = [];
    for (const command of visible) {
        let best: { score: number; weak: boolean } | null = null;
        for (const { needle, penalty } of spellings) {
            const found = scoreFor(needle, penalty, command);
            if (found && (best === null || found.score > best.score)) best = found;
        }
        if (best) matches.push({ command, ...best });
    }
    // Array.prototype.sort is stable: equal scores keep the order of the registry.
    return matches.sort((a, b) => b.score - a.score);
}
