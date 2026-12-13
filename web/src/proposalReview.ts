import { ApiError, type Level, type ProposalDto } from "./api.js";

/** The proposal fields that decide which page or space the reviewer's level is read from. */
export type ReviewTarget = Pick<ProposalDto, "kind" | "pageId" | "parentId" | "spaceId">;

/** The two lookups a review level comes from. The api object satisfies it; tests pass a stub. */
export interface LevelSource {
    getPage(id: string): Promise<{ level: Level }>;
    getSpace(idOrKey: string): Promise<{ level: Level }>;
}

/**
 * The server answers 404 for a target the user cannot read and 403 when the level is too low, so both mean "no level".
 * Any other failure (network, 5xx, timeout) is not evidence of a missing right.
 */
export function isNoAccessError(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/**
 * Level the user has on the proposal's target: the page for edits, the parent page for new pages under one, otherwise
 * the space. A no-access answer resolves to "none". Any other failure rejects, so the caller can show it and retry
 * instead of treating an outage as a missing right.
 *
 * A workspace admin gets "admin" when the target page is gone: the server keeps such a proposal for admins only, so the
 * 404 is not a missing right (levelOfProposal in server/src/services.ts).
 */
export async function reviewLevel(proposal: ReviewTarget, source: LevelSource, isAdmin = false): Promise<Level> {
    try {
        if (proposal.kind === "edit" && proposal.pageId) return (await source.getPage(proposal.pageId)).level;
        if (proposal.parentId) return (await source.getPage(proposal.parentId)).level;
        return (await source.getSpace(proposal.spaceId)).level;
    } catch (error) {
        if (isAdmin && error instanceof ApiError && error.status === 404) return "admin";
        if (isNoAccessError(error)) return "none";
        throw error;
    }
}

/** The target was deleted after the proposal was made: accepting cannot succeed, only rejecting can (server code page_gone). */
export function isTargetGone(error: unknown): boolean {
    return error instanceof ApiError && error.status === 409 && error.code === "page_gone";
}

/** Verdict of the merge check of an open edit proposal: it applies cleanly, it conflicts, or the check did not finish. */
export type MergeVerdict = "clean" | "conflict" | "unknown";

/**
 * The verdict to show, or null when there is none. The server sends mergeState; an older server sends only the boolean,
 * where true is clean and false a conflict.
 */
export function mergeVerdict(proposal: Pick<ProposalDto, "mergeState" | "mergeable">): MergeVerdict | null {
    if (proposal.mergeState) return proposal.mergeState;
    if (proposal.mergeable === true) return "clean";
    if (proposal.mergeable === false) return "conflict";
    return null;
}

/**
 * How accepting an open proposal is offered. After a conflict the accept is forced, which replaces the page text. After
 * an unfinished check the reviewer confirms first, because the same forced accept may replace other people's edits.
 */
export type AcceptOffer = "plain" | "forceConflict" | "confirmUnknown";

export function acceptOffer(verdict: MergeVerdict | null): AcceptOffer {
    if (verdict === "conflict") return "forceConflict";
    if (verdict === "unknown") return "confirmUnknown";
    return "plain";
}

/** Outdated = an open edit proposal whose page moved on since the proposal was based on it. Closed proposals are not. */
export function isOutdated(proposal: Pick<ProposalDto, "kind" | "status" | "baseVersion" | "currentVersion">): boolean {
    return (
        proposal.status === "open" &&
        proposal.kind === "edit" &&
        proposal.currentVersion !== null &&
        proposal.currentVersion !== proposal.baseVersion
    );
}
