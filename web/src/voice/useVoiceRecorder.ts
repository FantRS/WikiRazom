/*
 * Microphone capture for the recorder providers (openai, local). One capture owns the media stream, the MediaRecorder,
 * the AudioContext and the level meter. Stop, cancel and unmount release all of them, so the browser's microphone
 * indicator goes off with the recording.
 */
import { useEffect, useState } from "react";
import { MIC_MESSAGES, VoiceError } from "./client";

/** Preferred containers, best first: Chrome and Firefox record Opus in WebM or Ogg, Safari records MP4. */
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

/** The first container the browser can record, or undefined to let the browser choose. */
export function pickMimeType(isSupported: (type: string) => boolean): string | undefined {
    return MIME_TYPES.find((type) => isSupported(type));
}

/** Ukrainian error for a getUserMedia failure, by the DOMException name. */
export function microphoneError(error: unknown): VoiceError {
    const name = (error as { name?: unknown } | null)?.name;
    switch (name) {
        case "NotAllowedError":
        case "SecurityError":
            return new VoiceError("permission", MIC_MESSAGES.permission);
        case "NotFoundError":
        case "OverconstrainedError":
            return new VoiceError("no-device", MIC_MESSAGES.noDevice);
        case "NotReadableError":
        case "AbortError":
            return new VoiceError("busy", MIC_MESSAGES.busy);
        default:
            return new VoiceError("microphone", "Не вдалося увімкнути мікрофон");
    }
}

/** Loudness of one block of samples on a 0..1 scale: -60 dBFS (silence) maps to 0, 0 dBFS to 1. */
export function levelOf(samples: Float32Array): number {
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    if (rms < 1e-5) return 0;
    return Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 60));
}

/** A loud sample shows at once; the bars then fall back gradually instead of flickering. */
const LEVEL_DECAY = 0.82;
/** The meter reports only changes of at least this size, so React re-renders per visible change, not per frame. */
const LEVEL_STEP = 0.02;

export interface VoiceCapture {
    /** Asks for the microphone and starts recording. Resolves false when cancelled while the permission prompt was open. */
    start(): Promise<boolean>;
    /** Stops recording and resolves with the audio. */
    stop(): Promise<Blob>;
    /** Stops and throws the audio away. Safe at any time. */
    cancel(): void;
}

/** Plain capture object, so the browser resources are owned in one place and released in one place. */
export function createCapture(onLevel: (level: number) => void): VoiceCapture {
    let phase: "idle" | "starting" | "recording" = "idle";
    /** Bumped by cancel(): a start that finishes after it ends without a stream. */
    let generation = 0;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let chunks: Blob[] = [];
    let context: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let frame = 0;

    /** Stops every track and the audio context, and clears the level. Safe to call any number of times. */
    const release = () => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        stream?.getTracks().forEach((track) => track.stop());
        stream = null;
        if (context) void context.close().catch(() => undefined);
        context = null;
        analyser = null;
        recorder = null;
        chunks = [];
        phase = "idle";
        onLevel(0);
    };

    /** Connects the microphone to an analyser and runs the level loop. Without an AudioContext the bars stay flat. */
    const meter = (media: MediaStream) => {
        const AudioContextClass = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextClass) return;
        try {
            const ctx = new AudioContextClass();
            const node = ctx.createAnalyser();
            node.fftSize = 1024;
            ctx.createMediaStreamSource(media).connect(node);
            context = ctx;
            analyser = node;
            if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
        } catch {
            context = null;
            analyser = null;
            return;
        }

        const samples = new Float32Array(1024);
        let level = 0;
        let reported = 0;
        const tick = () => {
            const current = analyser;
            if (!current) return;
            current.getFloatTimeDomainData(samples);
            level = Math.max(levelOf(samples), level * LEVEL_DECAY);
            if (Math.abs(level - reported) >= LEVEL_STEP) {
                reported = level;
                onLevel(level);
            }
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
    };

    return {
        async start() {
            if (phase !== "idle") return phase === "recording";
            if (!window.isSecureContext) throw new VoiceError("insecure", MIC_MESSAGES.insecure);
            const media = navigator.mediaDevices;
            if (!media?.getUserMedia || typeof MediaRecorder === "undefined") throw new VoiceError("unsupported", MIC_MESSAGES.unsupported);

            phase = "starting";
            const run = ++generation;
            let granted: MediaStream;
            try {
                granted = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
            } catch (error) {
                if (run !== generation) return false;
                phase = "idle";
                throw microphoneError(error);
            }
            if (run !== generation) {
                granted.getTracks().forEach((track) => track.stop());
                return false;
            }

            stream = granted;
            try {
                const mimeType = pickMimeType((type) => MediaRecorder.isTypeSupported(type));
                const started = new MediaRecorder(granted, mimeType ? { mimeType } : undefined);
                started.ondataavailable = (event) => {
                    if (event.data.size > 0) chunks.push(event.data);
                };
                started.start();
                recorder = started;
            } catch {
                release();
                throw new VoiceError("unsupported", MIC_MESSAGES.unsupported);
            }
            meter(granted);
            phase = "recording";
            return true;
        },

        stop() {
            const active = recorder;
            if (!active) return Promise.resolve(new Blob([], { type: "audio/webm" }));
            return new Promise<Blob>((resolve) => {
                const finish = () => {
                    const blob = new Blob(chunks, { type: active.mimeType || "audio/webm" });
                    release();
                    resolve(blob);
                };
                if (active.state === "inactive") {
                    finish();
                    return;
                }
                active.onstop = finish;
                active.stop();
            });
        },

        cancel() {
            generation++;
            const active = recorder;
            if (active) {
                active.ondataavailable = null;
                active.onstop = null;
                if (active.state !== "inactive") active.stop();
            }
            release();
        },
    };
}

export interface VoiceRecorder {
    /** Input loudness 0..1 for the level bars. */
    level: number;
    start: () => Promise<boolean>;
    stop: () => Promise<Blob>;
    cancel: () => void;
}

/** Microphone capture for one component. Releases the microphone on unmount, even while recording. */
export function useVoiceRecorder(): VoiceRecorder {
    const [level, setLevel] = useState(0);
    const [capture] = useState(() => createCapture(setLevel));

    useEffect(() => () => capture.cancel(), [capture]);

    return { level, start: () => capture.start(), stop: () => capture.stop(), cancel: () => capture.cancel() };
}
