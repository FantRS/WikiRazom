import type { Dispatch, RefObject, SetStateAction } from "react";
import { ActionIcon, Button, Textarea } from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import { notifyError } from "../../../notify";
import { appendDictation, dictationReady, useVoiceStatus, VoiceButton } from "../../../voice";
import { QUOTE_MAX, type PickedQuote } from "../commentAnchor";
import { finishSending, startSending, type CommentDraft } from "./commentDraft";

const MAX_LENGTH = 5000;
const CUT_TITLE = `Цитату скорочено до ${QUOTE_MAX} символів`;

interface CommentComposerProps {
    /** The unsent comment. The page screen owns it, so it survives the composer unmounting (see commentDraft.ts). */
    draft: CommentDraft;
    onDraftChange: Dispatch<SetStateAction<CommentDraft>>;
    /** Sends the trimmed text. The text is cleared when the promise resolves, unless the reader typed more meanwhile. */
    onSubmit: (text: string) => Promise<void>;
    /** Focus target for the comments icon in the top bar (the rail composer). */
    inputRef?: RefObject<HTMLTextAreaElement | null>;
    /** The quote the comment will be attached to, set by a selection in the article. */
    anchor?: PickedQuote | null;
    onRemoveAnchor?: () => void;
}

/**
 * Composer at the top of the comments panel: grows with the text, Ctrl+Enter sends, the send button appears once there is
 * text. A quote from a selection shows above the field, and its × detaches the comment from the text. A quote that was cut
 * to QUOTE_MAX characters ends with an ellipsis; the server keeps the cut text.
 */
export function CommentComposer({ draft, onDraftChange, onSubmit, inputRef, anchor, onRemoveAnchor }: CommentComposerProps) {
    const voice = useVoiceStatus();
    const micReady = dictationReady(voice);
    const text = draft.text.trim();
    const busy = draft.sending;

    const send = async () => {
        if (!text || busy) return;
        onDraftChange((current) => startSending(current));
        let ok = false;
        try {
            await onSubmit(text);
            ok = true;
        } catch (error) {
            notifyError(error, "Не вдалося додати коментар");
        } finally {
            onDraftChange((current) => finishSending(current, text, ok));
        }
    };

    return (
        <div className="comment-composer">
            {anchor && (
                <div className="comment-composer-quote" title={anchor.truncated ? CUT_TITLE : undefined}>
                    <p className="comment-composer-quote-text">{`«${anchor.anchor.quote}${anchor.truncated ? "…" : ""}»`}</p>
                    {onRemoveAnchor && (
                        <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Прибрати цитату" onClick={onRemoveAnchor}>
                            <IconX size={14} stroke={1.8} aria-hidden />
                        </ActionIcon>
                    )}
                </div>
            )}
            <Textarea
                ref={inputRef}
                placeholder="Напишіть коментар…"
                aria-label="Текст коментаря"
                value={draft.text}
                onChange={(event) => {
                    const value = event.currentTarget.value;
                    onDraftChange((current) => ({ ...current, text: value }));
                }}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void send();
                    }
                }}
                autosize
                minRows={1}
                maxRows={8}
                maxLength={MAX_LENGTH}
                size="sm"
                rightSection={
                    micReady ? (
                        <VoiceButton
                            size={24}
                            className="comment-voice"
                            onText={(spoken) =>
                                onDraftChange((current) => ({ ...current, text: appendDictation(current.text, spoken, MAX_LENGTH) }))
                            }
                        />
                    ) : undefined
                }
                rightSectionWidth={micReady ? 34 : undefined}
                rightSectionPointerEvents="all"
                rightSectionProps={{ className: "comment-voice-section" }}
            />
            {text && (
                <div className="comment-composer-actions">
                    <span className="comment-composer-hint">Ctrl + Enter</span>
                    <Button size="xs" variant="light" onClick={() => void send()} loading={busy}>
                        Надіслати
                    </Button>
                </div>
            )}
        </div>
    );
}
