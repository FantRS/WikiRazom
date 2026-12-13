/*
 * Where keyboard focus goes when the dictation control changes phase. The mic button and the pill are different elements,
 * and a phase change removes the one that holds focus: the browser then drops focus to the body, and the Esc and
 * Ctrl+Shift+Space handler (bound to the host) stops reaching the control. This picks the element that takes focus over.
 */
import type { DictationPhase } from "./useDictation";

/** The element that takes focus after a phase change: the mic button, the stop button, or the pill itself. */
export type FocusTarget = "trigger" | "stop" | "pill";

/**
 * Where focus is now: "lost" when the element that had it was removed (it fell to the body), "pill" on the pill group,
 * "control" on another button of the control, "outside" anywhere else on the page.
 */
export type FocusSpot = "lost" | "pill" | "control" | "outside";

/**
 * The element to focus after the phase changed, or null to leave focus alone. Focus moves only when it was inside the
 * control before the change and is now lost or on the pill group itself. A button the person moved to on purpose stays.
 */
export function focusTargetAfterPhase(phase: DictationPhase, wasInside: boolean, spot: FocusSpot): FocusTarget | null {
    if (!wasInside || spot === "outside" || spot === "control") return null;
    if (spot === "pill") return phase === "recording" ? "stop" : null;
    // Lost: the mic is back when dictation ends; the stop button takes over when recording starts (the browser provider
    // goes straight to recording); otherwise the pill group holds focus, so Esc still reaches the host and Enter cannot
    // trigger a button by accident.
    if (phase === "idle") return "trigger";
    return phase === "recording" ? "stop" : "pill";
}
