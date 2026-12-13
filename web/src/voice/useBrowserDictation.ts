/*
 * Browser speech recognition (Web Speech API) for the "browser" provider. Chrome and Edge send the audio to their own
 * recognition service, so the UI says so in the tooltip. Typed locally because the DOM typings omit this API.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MIC_MESSAGES, VoiceError } from "./client";

interface SpeechAlternative {
    readonly transcript: string;
}

interface SpeechResult {
    readonly isFinal: boolean;
    readonly length: number;
    readonly [index: number]: SpeechAlternative;
}

interface SpeechResultEvent extends Event {
    readonly results: { readonly length: number; readonly [index: number]: SpeechResult };
}

interface SpeechErrorEvent extends Event {
    readonly error: string;
}

interface SpeechRecognitionLike {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    maxAlternatives: number;
    onresult: ((event: SpeechResultEvent) => void) | null;
    onerror: ((event: SpeechErrorEvent) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
    abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

/** Milliseconds to wait for the browser's final result after stop(); after that the text so far is used. */
const STOP_TIMEOUT_MS = 2500;

const SPEECH_LANGUAGES: Record<string, string> = { uk: "uk-UA", en: "en-US", pl: "pl-PL", de: "de-DE" };

/**
 * Locale for the recognizer. The app's short codes become full locales; "auto" follows the browser's own language.
 */
export function toSpeechLanguage(language: string): string {
    if (language === "auto") return navigator.language || "uk-UA";
    return SPEECH_LANGUAGES[language] ?? language;
}

/** The recognizer class of this browser, or null when it has none (Firefox, most older browsers). */
export function speechRecognitionConstructor(): SpeechRecognitionConstructor | null {
    const scope = window as unknown as { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
    return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** Ukrainian error for a recognizer error code; null for the codes that are not failures (silence, our own abort). */
function speechError(code: string): VoiceError | null {
    switch (code) {
        case "no-speech":
        case "aborted":
            return null;
        case "not-allowed":
        case "service-not-allowed":
            return new VoiceError("permission", MIC_MESSAGES.permission);
        case "audio-capture":
            return new VoiceError("no-device", MIC_MESSAGES.noDevice);
        case "network":
            return new VoiceError("network", "Сервіс розпізнавання браузера недоступний. Перевірте з'єднання");
        case "language-not-supported":
            return new VoiceError("language", "Мова диктування не підтримується браузером");
        default:
            return new VoiceError("speech", "Не вдалося розпізнати мовлення");
    }
}

export interface BrowserDictationOptions {
    /** A failure that ends the session; the message is for the user. */
    onError: (error: VoiceError) => void;
    /** The recognizer stopped by itself (silence or a browser limit), not through stop(). */
    onEnded: () => void;
}

export interface BrowserDictation {
    /** Speech recognition exists in this browser. */
    supported: boolean;
    /** Everything recognized so far in the running session: final parts plus the live part. */
    transcript: string;
    /** Starts a session. Throws VoiceError when the browser cannot recognize speech here. */
    start: (language: string) => void;
    /** Ends the session and resolves with the final text. Never rejects. */
    stop: () => Promise<string>;
    /** Ends the session and drops the text. */
    cancel: () => void;
}

export function useBrowserDictation(options: BrowserDictationOptions): BrowserDictation {
    const [transcript, setTranscript] = useState("");
    const optionsRef = useRef(options);
    const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
    /** Final text of the session so far; the recognizer only appends to it. */
    const finalRef = useRef("");
    /** Called by the recognizer's end event while stop() waits for it. */
    const finishRef = useRef<(() => void) | null>(null);

    useEffect(() => {
        optionsRef.current = options;
    });

    const takeText = useCallback(() => {
        const text = finalRef.current.trim();
        finalRef.current = "";
        setTranscript("");
        return text;
    }, []);

    const cancel = useCallback(() => {
        const recognition = recognitionRef.current;
        recognitionRef.current = null;
        finishRef.current = null;
        if (recognition) {
            recognition.onresult = null;
            recognition.onerror = null;
            recognition.onend = null;
            try {
                recognition.abort();
            } catch {
                // Already stopped by the browser.
            }
        }
        finalRef.current = "";
        setTranscript("");
    }, []);

    const start = useCallback(
        (language: string) => {
            const Recognizer = speechRecognitionConstructor();
            if (!Recognizer) throw new VoiceError("unsupported", MIC_MESSAGES.browserUnsupported);
            if (!window.isSecureContext) throw new VoiceError("insecure", MIC_MESSAGES.insecure);

            cancel();
            const recognition = new Recognizer();
            recognition.lang = toSpeechLanguage(language);
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.maxAlternatives = 1;

            recognition.onresult = (event) => {
                let final = "";
                let pending = "";
                for (let index = 0; index < event.results.length; index++) {
                    const result = event.results[index];
                    const piece = result[0]?.transcript ?? "";
                    if (result.isFinal) final += piece;
                    else pending += piece;
                }
                finalRef.current = final;
                setTranscript(`${final}${pending}`.trim());
            };
            recognition.onerror = (event) => {
                const error = speechError(event.error);
                if (error) optionsRef.current.onError(error);
            };
            recognition.onend = () => {
                if (recognitionRef.current === recognition) recognitionRef.current = null;
                const finish = finishRef.current;
                finishRef.current = null;
                if (finish) finish();
                else optionsRef.current.onEnded();
            };

            recognitionRef.current = recognition;
            try {
                recognition.start();
            } catch {
                recognitionRef.current = null;
                throw new VoiceError("speech", "Не вдалося запустити розпізнавання мовлення");
            }
        },
        [cancel],
    );

    const stop = useCallback(
        () =>
            new Promise<string>((resolve) => {
                const recognition = recognitionRef.current;
                if (!recognition) {
                    resolve(takeText());
                    return;
                }
                const done = () => {
                    window.clearTimeout(timer);
                    finishRef.current = null;
                    resolve(takeText());
                };
                const timer = window.setTimeout(() => {
                    if (recognitionRef.current === recognition) recognitionRef.current = null;
                    try {
                        recognition.abort();
                    } catch {
                        // Nothing left to stop.
                    }
                    done();
                }, STOP_TIMEOUT_MS);
                finishRef.current = done;
                recognition.stop();
            }),
        [takeText],
    );

    // A session left running when the component goes away is dropped, so the microphone is released.
    useEffect(() => cancel, [cancel]);

    return { supported: speechRecognitionConstructor() !== null, transcript, start, stop, cancel };
}
