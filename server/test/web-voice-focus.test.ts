/**
 * Keyboard focus in the dictation control (web/src/voice). The mic button and the pill are different elements, so each
 * phase change removes the one that held focus. The hand-over rules are checked directly (focusTarget.ts); the wiring in
 * the components is checked against the sources, since the browser is not available here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { focusTargetAfterPhase } from "../../web/src/voice/focusTarget.js";

function webSource(path: string): string {
    return readFileSync(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url)), "utf8");
}

const PHASES = ["idle", "starting", "recording", "transcribing"] as const;
const SPOTS = ["lost", "pill", "control", "outside"] as const;

describe("focus after a phase change: only when focus was inside the control", () => {
    it.each(PHASES)("leaves focus alone in %s when it was never inside the control", (phase) => {
        for (const spot of SPOTS) {
            expect(focusTargetAfterPhase(phase, false, spot)).toBeNull();
        }
    });
});

describe("focus hand-over through one dictation", () => {
    it("moves focus from the removed mic button onto the pill when the microphone starts", () => {
        // The group takes focus: Esc and Ctrl+Shift+Space still reach the host, and Enter cannot cancel by accident.
        expect(focusTargetAfterPhase("starting", true, "lost")).toBe("pill");
    });

    it("keeps focus on the group while the microphone starts, when it already holds focus there", () => {
        expect(focusTargetAfterPhase("starting", true, "pill")).toBeNull();
    });

    it("moves focus to the stop button once recording starts", () => {
        expect(focusTargetAfterPhase("recording", true, "pill")).toBe("stop");
        // The browser provider has no starting phase: the mic button is removed straight into recording.
        expect(focusTargetAfterPhase("recording", true, "lost")).toBe("stop");
    });

    it("moves focus to the group when the stop button goes away during transcription", () => {
        expect(focusTargetAfterPhase("transcribing", true, "lost")).toBe("pill");
        expect(focusTargetAfterPhase("transcribing", true, "pill")).toBeNull();
    });

    it("returns focus to the microphone when dictation ends (cancelled, failed or delivered)", () => {
        expect(focusTargetAfterPhase("idle", true, "lost")).toBe("trigger");
    });

    it("does not move focus the person put on another control, or on something else on the page", () => {
        // For example Tab from the stop button to the cancel button.
        expect(focusTargetAfterPhase("recording", true, "control")).toBeNull();
        expect(focusTargetAfterPhase("transcribing", true, "control")).toBeNull();
        expect(focusTargetAfterPhase("recording", true, "outside")).toBeNull();
    });
});

describe("wiring: VoiceButton moves focus with the control", () => {
    const button = webSource("voice/VoiceButton.tsx");

    it("decides the target with focusTargetAfterPhase on each phase change", () => {
        expect(button).toMatch(/focusTargetAfterPhase\(dictation\.phase, focusInsideRef\.current, spot\)/);
        expect(button).toMatch(/\}, \[enabled, dictation\.phase\]\);/);
    });

    it("gives the mic button, the pill and the stop button refs the focus effect can reach", () => {
        expect(button).toMatch(/<ActionIcon\s+ref=\{triggerRef\}/);
        expect(button).toMatch(/pillRef=\{pillRef\}/);
        expect(button).toMatch(/stopRef=\{stopRef\}/);
    });

    it("tracks where focus is with focusin on the document, not with blur", () => {
        expect(button).toMatch(/document\.addEventListener\("focusin", onFocusIn\)/);
        expect(button).not.toMatch(/onBlur/);
    });
});

describe("wiring: the pill takes focus from script and announces the browser transcript", () => {
    const pill = webSource("voice/RecordingIndicator.tsx");

    it("makes the group focusable from script but keeps it out of the Tab order", () => {
        expect(pill).toMatch(/<span\s+ref=\{pillRef\}\s+tabIndex=\{-1\}/);
    });

    it("keeps the browser transcript in a polite live region", () => {
        expect(pill).toMatch(/<span className="voice-text voice-live" aria-live="polite">/);
    });

    it("opts the pill's controls out of the AI drawer's Esc handler, so Esc cancels the dictation", () => {
        expect(pill.match(/data-mantine-stop-propagation="true"/g)).toHaveLength(3);
    });
});
