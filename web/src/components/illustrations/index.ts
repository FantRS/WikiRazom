import type { ComponentType } from "react";
import { AllCaughtUpIllustration } from "./AllCaughtUpIllustration";
import { EmptySpaceIllustration } from "./EmptySpaceIllustration";
import { ErrorIllustration } from "./ErrorIllustration";
import { NoAccessIllustration } from "./NoAccessIllustration";
import { NoCommentsIllustration } from "./NoCommentsIllustration";
import { NoFavoritesIllustration } from "./NoFavoritesIllustration";
import { NoProposalsIllustration } from "./NoProposalsIllustration";
import { NoResultsIllustration } from "./NoResultsIllustration";
import { NotFoundIllustration } from "./NotFoundIllustration";
import { WelcomeIllustration } from "./WelcomeIllustration";
import type { IllustrationProps } from "./shared";

export { AllCaughtUpIllustration } from "./AllCaughtUpIllustration";
export { EmptySpaceIllustration } from "./EmptySpaceIllustration";
export { ErrorIllustration } from "./ErrorIllustration";
export { NoAccessIllustration } from "./NoAccessIllustration";
export { NoCommentsIllustration } from "./NoCommentsIllustration";
export { NoFavoritesIllustration } from "./NoFavoritesIllustration";
export { NoProposalsIllustration } from "./NoProposalsIllustration";
export { NoResultsIllustration } from "./NoResultsIllustration";
export { NotFoundIllustration } from "./NotFoundIllustration";
export { WelcomeIllustration } from "./WelcomeIllustration";
export type { IllustrationProps } from "./shared";

/** Every illustration by a stable kebab-case key, for the catalog and for review sheets. */
export const ILLUSTRATIONS: Record<string, ComponentType<IllustrationProps>> = {
    "not-found": NotFoundIllustration,
    welcome: WelcomeIllustration,
    "no-favorites": NoFavoritesIllustration,
    "no-proposals": NoProposalsIllustration,
    "empty-space": EmptySpaceIllustration,
    "no-results": NoResultsIllustration,
    "no-comments": NoCommentsIllustration,
    "all-caught-up": AllCaughtUpIllustration,
    error: ErrorIllustration,
    "no-access": NoAccessIllustration,
};
