import { useEffect, useId, useRef, useState } from "react";
import { Button, Skeleton, Textarea } from "@mantine/core";
import { IconThumbDown, IconThumbUp } from "@tabler/icons-react";
import { api, type FeedbackTotalsDto } from "../../api";
import { useAsync } from "../../hooks";
import { notifyError } from "../../notify";

/** The longest note the server keeps (FEEDBACK_NOTE_CHARS in server/src/page-feedback.ts). */
const NOTE_MAX = 500;

/** "choose": both answers. "answered": thanks. "note": a "no" with the field for what could be better. */
type View = "choose" | "answered" | "note";

/**
 * "Чи була сторінка корисною?" under an article. One answer per person. "Так" is saved at once. "Ні" is saved at once
 * too and opens a note field, and "Надіслати" saves the note. Editors also see the totals. Nothing is shown while the
 * answer cannot be loaded (for example before the endpoint is deployed): it is a convenience, so there is no alert.
 */
export function FeedbackBar({ pageId }: { pageId: string }) {
    const state = useAsync(() => api.pageFeedback(pageId), [pageId]);
    const [view, setView] = useState<View | null>(null);
    const [note, setNote] = useState("");
    // One save at a time: a second click waits, so answers cannot arrive out of order.
    const [busy, setBusy] = useState(false);
    const titleId = useId();
    // The button that had the focus goes away with its group when the view changes, and the focus would fall to the page.
    // The person's own action asks for the focus to move to the control that replaces it ("change": the way back to the
    // answers; "choose": the first answer).
    const changeRef = useRef<HTMLButtonElement>(null);
    const yesRef = useRef<HTMLButtonElement>(null);
    const [moveFocus, setMoveFocus] = useState<"change" | "choose" | null>(null);
    useEffect(() => {
        if (moveFocus === null) return;
        const target = moveFocus === "change" ? changeRef.current : yesRef.current;
        if (!target) return;
        target.focus();
        setMoveFocus(null);
    }, [moveFocus, view]);

    if (state.error) return null;
    const feedback = state.data;
    if (!feedback) return <Skeleton h={36} radius="md" />;

    const mine = feedback.mine;
    const current: View = view ?? (mine ? "answered" : "choose");
    const answered = current === "answered" && mine !== null;
    const yesPressed = mine?.helpful === true;
    const noPressed = mine?.helpful === false;

    /** Shows the new answer at once, then the saved one. A refused save puts the earlier state back. */
    const save = async (next: { helpful: boolean; comment: string }): Promise<boolean> => {
        const before = feedback;
        setBusy(true);
        state.setData({ ...before, mine: next });
        try {
            state.setData(await api.saveFeedback(pageId, next));
            return true;
        } catch (error) {
            state.setData(before);
            notifyError(error, "Не вдалося надіслати відгук");
            return false;
        } finally {
            setBusy(false);
        }
    };

    const chooseYes = async () => {
        setView("answered");
        setMoveFocus("change");
        await save({ helpful: true, comment: "" });
    };

    const chooseNo = async () => {
        // A repeated "Ні" keeps the note already written.
        const keep = mine?.helpful === false ? mine.comment : "";
        setNote(keep);
        setView("note");
        await save({ helpful: false, comment: keep });
    };

    const sendNote = async () => {
        if (await save({ helpful: false, comment: note.trim() })) {
            setView("answered");
            setMoveFocus("change");
        }
    };

    const skipNote = () => {
        setView("answered");
        setMoveFocus("change");
    };

    const changeAnswer = () => {
        setView("choose");
        setMoveFocus("choose");
    };

    return (
        <section className="feedback-bar" aria-labelledby={titleId}>
            <div className="feedback-head">
                <p id={titleId} className="feedback-question">
                    {answered ? "Дякуємо за відгук" : "Чи була сторінка корисною?"}
                </p>
                {feedback.summary && <FeedbackTotals totals={feedback.summary} />}
            </div>

            {answered ? (
                <>
                    {mine.comment && <p className="feedback-echo">{mine.comment}</p>}
                    <div className="feedback-actions">
                        <Button ref={changeRef} variant="subtle" color="gray" size="xs" px={0} onClick={changeAnswer}>
                            Змінити відповідь
                        </Button>
                    </div>
                </>
            ) : (
                <div className="feedback-actions" role="group" aria-label="Відповідь: так або ні">
                    <Button
                        ref={yesRef}
                        color="brand"
                        variant={yesPressed ? "light" : "default"}
                        size="sm"
                        aria-pressed={yesPressed}
                        leftSection={<IconThumbUp size={16} stroke={1.8} />}
                        disabled={busy}
                        onClick={() => void chooseYes()}
                    >
                        Так
                    </Button>
                    <Button
                        color="brand"
                        variant={noPressed ? "light" : "default"}
                        size="sm"
                        aria-pressed={noPressed}
                        leftSection={<IconThumbDown size={16} stroke={1.8} />}
                        disabled={busy}
                        onClick={() => void chooseNo()}
                    >
                        Ні
                    </Button>
                </div>
            )}

            {current === "note" && (
                <div className="feedback-note">
                    <Textarea
                        label="Що можна покращити?"
                        description="Необов'язково, до 500 символів"
                        value={note}
                        onChange={(event) => setNote(event.currentTarget.value)}
                        maxLength={NOTE_MAX}
                        autosize
                        minRows={2}
                        maxRows={6}
                    />
                    <div className="feedback-note-actions">
                        <Button variant="subtle" color="gray" size="sm" disabled={busy} onClick={skipNote}>
                            Пропустити
                        </Button>
                        <Button size="sm" loading={busy} onClick={() => void sendNote()}>
                            Надіслати
                        </Button>
                    </div>
                </div>
            )}
        </section>
    );
}

/** Totals for editors, the page owner and admins. The numbers are read by screen readers as one sentence. */
function FeedbackTotals({ totals }: { totals: FeedbackTotalsDto }) {
    return (
        <span
            className="feedback-totals"
            role="img"
            aria-label={`Так: ${totals.helpful}, ні: ${totals.notHelpful}`}
            title="Відповіді читачів, видно редакторам"
        >
            <span className="feedback-totals-item">
                <IconThumbUp size={13} stroke={1.8} aria-hidden />
                {totals.helpful}
            </span>
            <span className="feedback-totals-item">
                <IconThumbDown size={13} stroke={1.8} aria-hidden />
                {totals.notHelpful}
            </span>
        </span>
    );
}
