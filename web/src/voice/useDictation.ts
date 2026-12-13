/*
 * The dictation state machine behind VoiceButton: idle, starting the microphone, recording, transcribing. Providers
 * openai and local record here and send the audio to the server; browser uses the browser's recognizer. Reaching the
 * server's time limit stops the recording, transcribes what was said and says so in a toast.
 */
import { useEffect, useRef, useState } from "react";
import { notifications } from "@mantine/notifications";
import { notifyError } from "../notify";
import type { VoiceProvider } from "../settings/types";
import { isAbortError, MIC_MESSAGES, transcribeAudio, VoiceError } from "./client";
import { formatClock } from "./format";
import { speechRecognitionConstructor, useBrowserDictation } from "./useBrowserDictation";
import { useVoiceRecorder } from "./useVoiceRecorder";

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";

export interface DictationOptions {
    provider: VoiceProvider;
    language: string;
    maxSeconds: number;
    polish: boolean;
    context?: string;
    onText: (text: string, meta: { polished: boolean }) => void;
}

export interface Dictation {
    phase: DictationPhase;
    /** Whole seconds recorded so far. */
    elapsed: number;
    /** Input loudness 0..1 (recorder providers). */
    level: number;
    /** Text recognized so far (browser provider). */
    transcript: string;
    /** The chosen provider can run in this browser. */
    supported: boolean;
    /** Starts when idle, stops and transcribes when recording, does nothing otherwise. */
    toggle: () => void;
    /** Stops a recording and transcribes it. */
    finish: () => void;
    /** Drops the recording or aborts the transcription. */
    cancel: () => void;
}

/** How often the timer checks the clock (ms). */
const TIMER_MS = 250;

export function useDictation(options: DictationOptions): Dictation {
    const [phase, setPhaseState] = useState<DictationPhase>("idle");
    const [elapsed, setElapsed] = useState(0);
    const phaseRef = useRef<DictationPhase>("idle");
    // Reads through a function: after an early return TypeScript would narrow phaseRef.current and call later checks impossible.
    const readPhase = (): DictationPhase => phaseRef.current;
    const optionsRef = useRef(options);
    const timerRef = useRef<number | null>(null);
    const startedAtRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);
    // Counts starts and cancels. An await that resumes after a cancel (or a newer start) sees a different run and stops.
    const runRef = useRef(0);
    const recorder = useVoiceRecorder();
    const browser = useBrowserDictation({
        onError: (error) => {
            clearTimer();
            setPhase("idle");
            notifyError(error, "Диктування недоступне");
        },
        onEnded: () => {
            if (readPhase() === "recording") finish(false);
        },
    });

    useEffect(() => {
        optionsRef.current = options;
    });

    const setPhase = (next: DictationPhase) => {
        phaseRef.current = next;
        setPhaseState(next);
        if (next === "idle") setElapsed(0);
    };

    const clearTimer = () => {
        if (timerRef.current !== null) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
        }
    };

    /** Puts the text into the field. Silence is reported, not inserted. */
    const deliver = (text: string, polished: boolean) => {
        const value = text.trim();
        if (!value) {
            notifications.show({
                title: "Мовлення не розпізнано",
                message: "Спробуйте говорити ближче до мікрофона",
                color: "gray",
                autoClose: 4000,
                radius: "md",
                withBorder: true,
                closeButtonProps: { "aria-label": "Закрити повідомлення" },
            });
            return;
        }
        optionsRef.current.onText(value, { polished });
    };

    const startTimer = () => {
        clearTimer();
        startedAtRef.current = Date.now();
        setElapsed(0);
        timerRef.current = window.setInterval(() => {
            const limit = optionsRef.current.maxSeconds;
            const seconds = Math.floor((Date.now() - startedAtRef.current) / 1000);
            if (seconds >= limit) {
                finish(true);
                return;
            }
            setElapsed(seconds);
        }, TIMER_MS);
    };

    /** Stops the recording and transcribes it. `auto` is the server-limit stop, which tells the user why. */
    const finish = async (auto: boolean) => {
        if (readPhase() !== "recording") return;
        const run = runRef.current;
        clearTimer();
        setPhase("transcribing");
        const current = optionsRef.current;
        if (auto) {
            notifications.show({
                title: "Досягнуто ліміт запису",
                message: `Запис зупинено на ${formatClock(current.maxSeconds)}. Розпізнаємо мовлення`,
                color: "brand",
                autoClose: 5000,
                radius: "md",
                withBorder: true,
                closeButtonProps: { "aria-label": "Закрити повідомлення" },
            });
        }

        try {
            if (current.provider === "browser") {
                const text = await browser.stop();
                if (run !== runRef.current || readPhase() !== "transcribing") return;
                setPhase("idle");
                deliver(text, false);
                return;
            }

            const audio = await recorder.stop();
            if (run !== runRef.current || readPhase() !== "transcribing") return;
            if (audio.size === 0) throw new VoiceError("empty", MIC_MESSAGES.empty);

            const controller = new AbortController();
            abortRef.current = controller;
            const result = await transcribeAudio(
                audio,
                { language: current.language, context: current.context, polish: current.polish },
                controller.signal,
            );
            abortRef.current = null;
            if (run !== runRef.current || readPhase() !== "transcribing") return;
            setPhase("idle");
            deliver(result.text, result.polished);
        } catch (error) {
            abortRef.current = null;
            // A cancelled dictation (cancel() already moved on) is not an error to report.
            if (run !== runRef.current || readPhase() !== "transcribing" || isAbortError(error)) return;
            setPhase("idle");
            notifyError(error, "Не вдалося розпізнати мовлення");
        }
    };

    const start = async () => {
        if (readPhase() !== "idle") return;
        const run = ++runRef.current;
        const current = optionsRef.current;

        if (current.provider === "browser") {
            try {
                browser.start(current.language);
            } catch (error) {
                notifyError(error, "Диктування недоступне");
                return;
            }
            startTimer();
            setPhase("recording");
            return;
        }

        setPhase("starting");
        try {
            const started = await recorder.start();
            if (run !== runRef.current || readPhase() !== "starting") return;
            if (!started) {
                setPhase("idle");
                return;
            }
            startTimer();
            setPhase("recording");
        } catch (error) {
            if (run === runRef.current && readPhase() === "starting") setPhase("idle");
            notifyError(error, "Диктування недоступне");
        }
    };

    const cancel = () => {
        if (readPhase() === "idle") return;
        runRef.current++;
        clearTimer();
        abortRef.current?.abort();
        abortRef.current = null;
        if (optionsRef.current.provider === "browser") browser.cancel();
        else recorder.cancel();
        setPhase("idle");
    };

    // Leaving the component ends whatever is running and releases the microphone. `cancel` only touches refs and
    // stable functions, so the copy from the first render is the right one to call here.
    useEffect(
        () => () => {
            cancel();
        },
        [],
    );

    const toggle = () => {
        if (readPhase() === "idle") void start();
        else if (readPhase() === "recording") void finish(false);
    };

    return {
        phase,
        elapsed,
        level: recorder.level,
        transcript: browser.transcript,
        supported: options.provider !== "browser" || speechRecognitionConstructor() !== null,
        toggle,
        finish: () => void finish(false),
        cancel,
    };
}
