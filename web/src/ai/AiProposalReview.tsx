/*
 * "AI-огляд змін" card for a proposal: one streamed review of the diff (base against proposed). The review is advice;
 * the decision stays with the reviewer.
 */
import { useEffect, useRef, useState } from "react";
import { Button, Text } from "@mantine/core";
import { IconSparkles } from "@tabler/icons-react";
import { Surface } from "../components/Common";
import { AiAnswer } from "./AiAnswer";
import { describeAiError, streamAi } from "./client";
import { useAiStatus } from "./useAiStatus";

export interface AiProposalReviewProps {
    proposalId: string;
}

interface ReviewState {
    started: boolean;
    text: string;
    streaming: boolean;
    error: string | null;
    model: string | null;
}

const IDLE: ReviewState = { started: false, text: "", streaming: false, error: null, model: null };

export function AiProposalReview({ proposalId }: AiProposalReviewProps) {
    const status = useAiStatus();
    const [review, setReview] = useState<ReviewState>(IDLE);
    const controllerRef = useRef<AbortController | null>(null);

    // A different proposal starts with no review; the old stream is stopped.
    useEffect(() => {
        controllerRef.current?.abort();
        controllerRef.current = null;
        setReview(IDLE);
    }, [proposalId]);

    useEffect(() => () => controllerRef.current?.abort(), []);

    const analyze = () => {
        if (!status.enabled || review.streaming) return;
        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        const live = () => !controller.signal.aborted;
        let text = "";

        setReview({ started: true, text: "", streaming: true, error: null, model: null });

        streamAi(
            `/ai/proposal/${encodeURIComponent(proposalId)}`,
            {},
            {
                onDelta: (delta) => {
                    if (!live()) return;
                    text += delta;
                    setReview((prev) => ({ ...prev, text }));
                },
                onDone: (done) => {
                    if (live()) setReview((prev) => ({ ...prev, streaming: false, model: done.model || null }));
                },
                onError: (message) => {
                    if (live()) setReview((prev) => ({ ...prev, streaming: false, error: message }));
                },
            },
            controller.signal,
        ).catch((error: unknown) => {
            if (live()) setReview((prev) => ({ ...prev, streaming: false, error: describeAiError(error) }));
        });
    };

    const action = status.enabled ? (
        <Button className="ai-button" size="xs" leftSection={<IconSparkles size={14} />} loading={review.streaming} onClick={analyze}>
            {review.started ? "Проаналізувати знову" : "Проаналізувати"}
        </Button>
    ) : undefined;

    return (
        <Surface title="AI-огляд змін" action={action}>
            {!status.enabled && !status.loading ? (
                <Text size="sm" c="var(--app-text-muted)">
                    {status.failed ? "Не вдалося перевірити AI." : "AI вимкнено. Огляд недоступний."}
                </Text>
            ) : !review.started ? (
                <Text size="sm" c="var(--app-text-muted)">
                    AI порівняє базову версію з пропозицією, покаже ризики й суперечності та запропонує рішення. Остаточне рішення
                    за рецензентом.
                </Text>
            ) : (
                <AiAnswer
                    text={review.text}
                    streaming={review.streaming}
                    error={review.error}
                    model={review.model}
                    onRetry={review.streaming ? undefined : analyze}
                />
            )}
        </Surface>
    );
}
