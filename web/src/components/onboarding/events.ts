// Entry points of the onboarding. The first-login run, the help page and the palette all start it the same way: a window
// event that OnboardingHost listens to. Any screen can start it without importing the host.

export const ONBOARDING_EVENT = "wrz:onboarding";

/** "slides": the six-slide dialog. "tour": the spotlight over the real interface. */
export type OnboardingMode = "slides" | "tour";

/**
 * "auto" is the first-login run: it records the flag when it ends. "manual" is a re-run from the help page or the palette,
 * which never changes the flag.
 */
export type OnboardingOrigin = "auto" | "manual";

export interface OnboardingRequest {
    mode: OnboardingMode;
    origin: OnboardingOrigin;
    /** Slide to open first (the slides mode only). */
    slide?: number;
}

export function startOnboarding(mode: OnboardingMode = "slides", origin: OnboardingOrigin = "manual", slide?: number): void {
    window.dispatchEvent(new CustomEvent<OnboardingRequest>(ONBOARDING_EVENT, { detail: { mode, origin, slide } }));
}
