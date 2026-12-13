import type { Level, Me, ProposalSummaryDto } from "../../api";

/** Greeting for the time of day. No name: a Ukrainian vocative cannot be built reliably for every name. */
export function greetingFor(date: Date): string {
    const hour = date.getHours();
    if (hour < 12) return "Доброго ранку";
    if (hour < 18) return "Добрий день";
    return "Доброго вечора";
}

/** An edit or admin level on a space: its members may review proposals there. */
export function canEdit(level: Level | undefined): boolean {
    return level === "edit" || level === "admin";
}

/** Whether the viewer may review proposals at all: an admin, or an edit-level member of some space. */
export function canReviewSomewhere(isAdmin: boolean, spaces: readonly { level: Level }[] | undefined): boolean {
    return isAdmin || (spaces?.some((space) => canEdit(space.level)) ?? false);
}

/** A proposal the viewer may review: an admin's or an edit-level member's, and never their own (self-approval is refused). */
export function canReview(proposal: ProposalSummaryDto, me: Pick<Me, "id" | "isAdmin">, levels: ReadonlyMap<string, Level>): boolean {
    if (proposal.author.type === "user" && proposal.author.id === me.id) return false;
    return me.isAdmin || canEdit(levels.get(proposal.spaceId));
}

/** A personal list block is drawn only when it has rows: a list still loading, or an empty one, keeps the page still. */
export function hasRows(state: { data: readonly unknown[] | undefined }): boolean {
    return state.data !== undefined && state.data.length > 0;
}

/** The proposals block: only for those who may review, and only once its list or its error is known. */
export function showProposalsBlock(canReviewAny: boolean, loaded: boolean, failed: boolean): boolean {
    return canReviewAny && (loaded || failed);
}
