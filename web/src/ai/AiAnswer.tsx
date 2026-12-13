/*
 * One AI answer: streamed Markdown with a caret, the sources it cites, actions and the standing "check it yourself"
 * note. Shared by the drawer, the editor review, the proposal review and the command palette.
 */
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Alert, Button, Group, Text } from "@mantine/core";
import { IconAlertCircle, IconCheck, IconCopy, IconRefresh } from "@tabler/icons-react";
import { notifyError } from "../notify";
import { FadeIn } from "../motion/FadeIn";
import type { AiSource } from "./client";
import { SafeMarkdown } from "./SafeMarkdown";
import { STOPPED_MESSAGE } from "./runOutcome";

export interface AiAnswerProps {
    text: string;
    /** True while the answer streams: shows the caret and hides the actions. */
    streaming?: boolean;
    /** The user stopped the answer; the text is incomplete. Shown under the text once the answer is done. */
    stoppedEarly?: boolean;
    sources?: AiSource[];
    /** Message of a failed request; shown as an error block under the text. */
    error?: string | null;
    /** Model name, shown small. */
    model?: string | null;
    /** Re-runs the request. Offered once the answer is complete or failed. */
    onRetry?: () => void;
    /** Called after a link or source is followed, so a host such as the command palette can close itself. */
    onNavigate?: () => void;
    /** Compact layout for narrow hosts: smaller spacing, no footnote. */
    compact?: boolean;
}

export function AiAnswer({
    text,
    streaming = false,
    stoppedEarly = false,
    sources = [],
    error = null,
    model = null,
    onRetry,
    onNavigate,
    compact = false,
}: AiAnswerProps) {
    const navigate = useNavigate();
    const [copied, setCopied] = useState(false);
    const hasText = text.trim().length > 0;
    const done = !streaming;

    useEffect(() => {
        if (!copied) return;
        const timer = window.setTimeout(() => setCopied(false), 1600);
        return () => window.clearTimeout(timer);
    }, [copied]);

    /** A [n] chip opens the page of source n. */
    const openSource = (n: number) => {
        const source = sources.find((item) => item.n === n);
        if (!source) return;
        navigate(`/p/${source.pageId}`);
        onNavigate?.();
    };

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
        } catch (reason: unknown) {
            notifyError(reason, "Не вдалося скопіювати");
        }
    };

    return (
        <section className={`ai-answer${compact ? " is-compact" : ""}`} aria-busy={streaming}>
            {hasText && (
                <div className="ai-answer-body">
                    <SafeMarkdown text={text} caret={streaming} onCitation={openSource} onNavigate={onNavigate} />
                </div>
            )}

            {done && stoppedEarly && (
                <Text className="ai-stopped" size="xs" c="var(--app-text-muted)">
                    {STOPPED_MESSAGE}
                </Text>
            )}

            {streaming && !hasText && !error && (
                <div className="ai-answer-pending" role="status">
                    <Text size="sm" c="var(--app-text-muted)">
                        Формуємо відповідь
                    </Text>
                    <span className="ai-caret" aria-hidden="true" />
                </div>
            )}

            {error && (
                <FadeIn>
                    <Alert color="red" variant="light" radius="md" icon={<IconAlertCircle size={16} />} className="ai-answer-error" role="alert">
                        {error}
                    </Alert>
                </FadeIn>
            )}

            {sources.length > 0 && (
                <FadeIn>
                    <div className="ai-sources" aria-label="Джерела відповіді">
                        <span className="ai-sources-label">Джерела</span>
                        {sources.map((source) => (
                            <Link
                                key={`${source.n}-${source.pageId}`}
                                to={`/p/${source.pageId}`}
                                className="ai-source"
                                title={source.title}
                                onClick={onNavigate}
                            >
                                <span className="ai-source-n">{source.n}</span>
                                <span className="ai-source-title">{source.title || "Без назви"}</span>
                                {source.spaceKey && <span className="ai-source-space">{source.spaceKey}</span>}
                            </Link>
                        ))}
                    </div>
                </FadeIn>
            )}

            {done && (hasText || onRetry) && (
                <Group className="ai-answer-actions" gap="xs" justify="space-between" wrap="nowrap">
                    <Group gap={4} wrap="wrap">
                        {hasText && (
                            <Button
                                variant="subtle"
                                color="gray"
                                size="xs"
                                leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                                onClick={copy}
                            >
                                {copied ? "Скопійовано" : "Копіювати"}
                            </Button>
                        )}
                        {onRetry && (
                            <Button variant="subtle" color="gray" size="xs" leftSection={<IconRefresh size={14} />} onClick={onRetry}>
                                Повторити
                            </Button>
                        )}
                    </Group>
                    {model && (
                        <Text size="xs" c="var(--app-text-faint)" truncate maw={180}>
                            {model}
                        </Text>
                    )}
                </Group>
            )}

            {done && hasText && (
                <Text className="ai-footnote" size="xs" c="var(--app-text-faint)">
                    Відповідь згенерована AI — перевіряйте важливе
                </Text>
            )}
        </section>
    );
}
