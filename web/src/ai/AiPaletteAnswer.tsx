/*
 * Compact streamed answer for the command palette's AI mode. The palette passes the question once the user presses
 * Enter (not on every keystroke), because each question counts against the hourly AI limit.
 */
import { useEffect, useState } from "react";
import { IconSparkles } from "@tabler/icons-react";
import { describeAiError, streamAi, type AiSource } from "./client";
import { AiAnswer } from "./AiAnswer";

export interface AiPaletteAnswerProps {
    /** The question to answer. An empty question shows nothing. */
    question: string;
    /** Limits the search to one space. */
    spaceId?: string;
    /** Called when a source is followed, so the palette can close. */
    onNavigate?: () => void;
}

interface PaletteState {
    text: string;
    sources: AiSource[];
    streaming: boolean;
    error: string | null;
    model: string | null;
}

const EMPTY: PaletteState = { text: "", sources: [], streaming: false, error: null, model: null };

export function AiPaletteAnswer({ question, spaceId, onNavigate }: AiPaletteAnswerProps) {
    const [state, setState] = useState<PaletteState>(EMPTY);
    const [attempt, setAttempt] = useState(0);
    const text = question.trim();

    useEffect(() => {
        if (!text) {
            setState(EMPTY);
            return;
        }
        const controller = new AbortController();
        const live = () => !controller.signal.aborted;
        let received = "";

        setState({ ...EMPTY, streaming: true });

        streamAi(
            "/ai/ask",
            { question: text, spaceId, history: [] },
            {
                onSources: (sources) => {
                    if (live()) setState((prev) => ({ ...prev, sources }));
                },
                onDelta: (delta) => {
                    if (!live()) return;
                    received += delta;
                    setState((prev) => ({ ...prev, text: received }));
                },
                onDone: (done) => {
                    if (live()) setState((prev) => ({ ...prev, streaming: false, model: done.model || null }));
                },
                onError: (message) => {
                    if (live()) setState((prev) => ({ ...prev, streaming: false, error: message }));
                },
            },
            controller.signal,
        ).catch((error: unknown) => {
            if (live()) setState((prev) => ({ ...prev, streaming: false, error: describeAiError(error) }));
        });

        return () => controller.abort();
    }, [text, spaceId, attempt]);

    if (!text) return null;

    return (
        <div className="ai-palette-answer">
            <div className="ai-palette-head">
                <span className="ai-brand-tile ai-brand-tile--sm" aria-hidden="true">
                    <IconSparkles size={13} stroke={1.8} />
                </span>
                <span className="ai-palette-label">Відповідь WikiRazom AI</span>
            </div>
            <AiAnswer
                text={state.text}
                streaming={state.streaming}
                sources={state.sources}
                error={state.error}
                model={state.model}
                onNavigate={onNavigate}
                onRetry={state.streaming ? undefined : () => setAttempt((value) => value + 1)}
                compact
            />
        </div>
    );
}
