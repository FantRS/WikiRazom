/**
 * The unsent comment of a page: its text and whether a send is in flight. The page screen owns it, not the composer:
 * below 1200px the composer lives in a drawer that unmounts its content on close, and the rail composer unmounts when the
 * page leaves view mode. Pure rules here, so they can be tested without a browser.
 */

export interface CommentDraft {
    text: string;
    /** A send is in flight. Kept with the text, so a reopened composer does not send the same comment twice. */
    sending: boolean;
}

export const EMPTY_COMMENT_DRAFT: CommentDraft = { text: "", sending: false };

/** The draft when a send starts: the text stays until the send succeeds. */
export function startSending(draft: CommentDraft): CommentDraft {
    return { ...draft, sending: true };
}

/**
 * The draft when a send ends. `sent` is the trimmed text that was sent. The text is removed only when the send succeeded
 * and the reader has not typed anything new meanwhile; a failed send keeps the text so it can be sent again.
 */
export function finishSending(draft: CommentDraft, sent: string, ok: boolean): CommentDraft {
    const cleared = ok && draft.text.trim() === sent;
    return { text: cleared ? "" : draft.text, sending: false };
}
