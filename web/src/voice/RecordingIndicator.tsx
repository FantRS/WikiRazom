/*
 * The compact pill that replaces the microphone button while dictating: a red dot with a soft pulse, the timer, five level
 * bars (or the live text from the browser recognizer), a check to stop and transcribe, and an x to cancel.
 */
import type { Ref } from "react";
import { ActionIcon, Loader, Tooltip } from "@mantine/core";
import { IconCheck, IconX } from "@tabler/icons-react";
import { formatClock } from "./format";

export type ActivePhase = "starting" | "recording" | "transcribing";

export interface RecordingIndicatorProps {
    phase: ActivePhase;
    /** Whole seconds recorded so far. */
    elapsed: number;
    /** The server's limit in seconds, shown after the timer so the automatic stop is predictable. */
    limit: number;
    /** Input loudness 0..1. */
    level: number;
    /** Text recognized so far by the browser recognizer. */
    transcript: string;
    browser: boolean;
    onStop: () => void;
    onCancel: () => void;
    /** The pill group, focused while there is no button to focus (starting, transcribing). */
    pillRef?: Ref<HTMLSpanElement>;
    /** The stop button, focused once recording starts. */
    stopRef?: Ref<HTMLButtonElement>;
}

/** Relative heights of the five level bars: the centre bar is the tallest. */
const BAR_WEIGHTS = [0.55, 0.8, 1, 0.8, 0.55];
/** Bars never shrink to nothing, so the meter stays visible in silence. */
const MIN_BAR = 0.12;
/** Characters of the live text shown in the pill; the rest scrolls out to the left. */
const LIVE_TAIL = 60;

function liveTail(transcript: string): string {
    const value = transcript.trim();
    if (!value) return "Слухаю…";
    return value.length > LIVE_TAIL ? `…${value.slice(-LIVE_TAIL)}` : value;
}

function LevelMeter({ level }: { level: number }) {
    return (
        <span className="voice-meter" aria-hidden="true">
            {BAR_WEIGHTS.map((weight, index) => (
                <span key={index} className="voice-bar" style={{ transform: `scaleY(${Math.max(MIN_BAR, Math.min(1, level * weight))})` }} />
            ))}
        </span>
    );
}

export function RecordingIndicator({
    phase,
    elapsed,
    limit,
    level,
    transcript,
    browser,
    onStop,
    onCancel,
    pillRef,
    stopRef,
}: RecordingIndicatorProps) {
    // tabIndex -1 makes the group focusable from script (see focusTarget.ts) without putting it in the Tab order.
    // data-mantine-stop-propagation: a Mantine drawer closes on Esc from its window listener unless the focused element
    // carries this attribute; Esc from the pill should cancel the dictation (VoiceButton), not close the AI drawer.
    return (
        <span
            ref={pillRef}
            tabIndex={-1}
            className={`voice-pill is-${phase}`}
            role="group"
            aria-label="Диктування"
            data-mantine-stop-propagation="true"
        >
            {phase === "transcribing" ? (
                <>
                    <Loader size={14} />
                    <span className="voice-text" aria-live="polite">
                        Розпізнаємо…
                    </span>
                </>
            ) : phase === "starting" ? (
                <>
                    <span className="voice-dot" aria-hidden="true" />
                    <span className="voice-text">Запускаємо мікрофон…</span>
                </>
            ) : (
                <>
                    <span className="voice-dot is-live" aria-hidden="true" />
                    <span className="voice-time">
                        {formatClock(elapsed)}
                        <span className="voice-limit"> / {formatClock(limit)}</span>
                    </span>
                    {/* The region stays mounted for the whole recording, so each change of the recognized text is announced. */}
                    {browser ? (
                        <span className="voice-text voice-live" aria-live="polite">
                            {liveTail(transcript)}
                        </span>
                    ) : (
                        <LevelMeter level={level} />
                    )}
                    <Tooltip label="Зупинити й розпізнати" openDelay={300}>
                        <ActionIcon
                            ref={stopRef}
                            size={24}
                            radius="xl"
                            variant="filled"
                            color="brand"
                            aria-label="Зупинити й розпізнати"
                            data-mantine-stop-propagation="true"
                            onClick={onStop}
                        >
                            <IconCheck size={14} stroke={2.2} />
                        </ActionIcon>
                    </Tooltip>
                </>
            )}
            <Tooltip label="Скасувати (Esc)" openDelay={300}>
                <ActionIcon
                    size={24}
                    variant="subtle"
                    color="gray"
                    aria-label="Скасувати диктування"
                    data-mantine-stop-propagation="true"
                    onClick={onCancel}
                >
                    <IconX size={14} stroke={2} />
                </ActionIcon>
            </Tooltip>
        </span>
    );
}
