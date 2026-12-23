import { useText } from "../settings/SettingsProvider";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { Alert, Box, Button, Group, Stack, Textarea, TextInput } from "@mantine/core";
import { IconGitPullRequest } from "@tabler/icons-react";
import type { PageDto } from "../api";
import { clearDraft, draftCopies, newDraftSession, writeDraft, type DraftCopy } from "../editor/drafts";
import { canUploadFiles, offeredDraft, submittedText } from "../editor/pageEditRules";
import { useMe } from "./AuthContext";
import { RichEditor, type RichEditorHandle } from "./RichEditor";

export interface PageEditValues {
    baseVersion: number;
    title: string;
    contentMd: string;
    message: string;
}

interface PageEditFormProps {
    page: PageDto;
    /** "edit" saves a new version; "propose" submits a proposal for review. */
    mode: "edit" | "propose";
    busy: boolean;
    onCancel: () => void;
    /** Resolves to true when the server saved the change. The local draft is removed only then. */
    onSubmit: (values: PageEditValues) => Promise<boolean>;
}

function formatDraftTime(savedAt: string): string {
    return new Date(savedAt).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function PageEditForm({ page, mode, busy, onCancel, onSubmit }: PageEditFormProps) {
    const ui=useText();
    // Drafts belong to the signed-in account (see editor/drafts.ts), so every draft call is keyed by it.
    const userId = useMe().id;
    const [title, setTitle] = useState(page.title);
    const [contentMd, setContentMd] = useState(page.contentMd);
    const [message, setMessage] = useState("");
    const [session] = useState(newDraftSession);
    const [copies, setCopies] = useState(() => draftCopies(userId, page.id).flatMap(({ session, draft }) => {
        const offer = offeredDraft(draft, page);
        return offer ? [{ ...offer, session }] : [];
    }));
    const [restored, setRestored] = useState<DraftCopy | null>(null);
    // Version the text in the form was written against. It is the page's version, unless a draft from an older version was restored.
    const [textVersion, setTextVersion] = useState(page.version);
    const [draftStatus, setDraftStatus] = useState<"typing" | "saved" | "failed" | null>(null);
    const [editorReady, setEditorReady] = useState(false);
    const markEditorReady = useCallback(() => setEditorReady(true), []);
    const submitting = useRef(false);
    const editorRef = useRef<RichEditorHandle>(null);
    const isProposal = mode === "propose";
    // A found draft must be restored or discarded first: saving over it would remove it without the user seeing it.
    const pending = copies.length > 0;

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (busy || submitting.current || pending || textVersion !== page.version) return;
        // Nothing is sent before the editor has loaded; the stored body is never used in its place.
        const values = submittedText(title, message, editorRef.current?.getMarkdown());
        if (!values) return;
        // The text is kept on this device while the request is in flight, so a failed or interrupted save loses nothing.
        writeDraft(userId, page.id, {
            title: values.title,
            markdown: values.contentMd,
            savedAt: new Date().toISOString(),
            baseVersion: textVersion,
        }, session);
        submitting.current = true;
        void onSubmit({ ...values, baseVersion: textVersion }).then((saved) => {
            if (saved) {
                clearDraft(userId, page.id, session);
                if (restored) clearDraft(userId, page.id, restored.session, restored.draft);
            } else submitting.current = false;
        });
    };

    const restore = (draft: DraftCopy) => {
        setTitle(draft.draft.title);
        setContentMd(draft.draft.markdown);
        setTextVersion(draft.draft.baseVersion);
        setRestored(draft);
        setCopies([]);
    };

    const discard = (copy: DraftCopy) => {
        clearDraft(userId, page.id, copy.session, copy.draft);
        setCopies((list) => list.filter((item) => item.session !== copy.session));
    };

    const textIsOld = textVersion !== page.version;

    return (
        <form onSubmit={submit} className="page-edit" onKeyDownCapture={(event) => {
            if (!(event.ctrlKey || event.metaKey) || event.code !== "KeyS" || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (!isProposal && !event.repeat && !event.nativeEvent.isComposing && editorReady && !textIsOld && !pending && !busy && title.trim()) {
                event.currentTarget.requestSubmit();
            }
        }}>
            <div className="page-edit-toolbar">
                <span className={`page-edit-status${busy ? " is-busy" : ""}`} role="status" data-draft={draftStatus} aria-live="polite">
                    {busy ? (mode === "propose" ? ui("Надсилаємо…","Sending…") : ui("Зберігаємо…","Saving…")) : draftStatus === "failed" ? ui("Чернетку не збережено","Draft not saved")
                        : draftStatus === "saved" ? "Чернетка на пристрої"
                        : mode === "propose" ? "Пропозиція змін" : "Редагування"}
                </span>
                <div className="page-edit-actions">
                    <Button variant="default" size="sm" onClick={onCancel} disabled={busy}>
                        {ui("Скасувати","Cancel")}</Button>
                    <Button type="submit" title={isProposal ? undefined : ui("Зберегти (Ctrl+S / ⌘S)","Save (Ctrl+S / ⌘S)")} aria-keyshortcuts={isProposal ? undefined : "Control+s Meta+s"} size="sm" loading={busy} disabled={!title.trim() || !editorReady || pending || textIsOld}>
                        {isProposal ? ui("Надіслати пропозицію","Submit suggestion") : ui("Зберегти","Save")}
                    </Button>
                </div>
            </div>

            <Stack gap="lg">
                {isProposal && (
                    <Alert variant="light" color="brand" icon={<IconGitPullRequest size={18} />}>
                        Ви пропонуєте зміну. Сторінку буде оновлено лише після розгляду пропозиції.
                    </Alert>
                )}

                {copies.map((draft) => (
                    <Alert key={draft.session} variant="light" color="brand" title="Знайдено незбережену чернетку">
                        <Stack gap={8}>
                            <span>{draft.draft.title} — {draft.draft.markdown.slice(0, 120)}</span>
                            <span>
                                {draft.stale
                                    ? `Чернетку збережено ${formatDraftTime(draft.draft.savedAt)} на цьому пристрої, але її написано для версії ${draft.draft.baseVersion}, а сторінка вже має версію ${page.version}. Відновити її?`
                                    : `Чернетку збережено ${formatDraftTime(draft.draft.savedAt)} на цьому пристрої. Відновити її?`}
                            </span>
                            <Group gap={8}>
                                <Button type="button" size="xs" onClick={() => restore(draft)}>
                                    Відновити
                                </Button>
                                <Button type="button" size="xs" variant="default" onClick={() => discard(draft)}>
                                    Відхилити
                                </Button>
                            </Group>
                        </Stack>
                    </Alert>
                ))}
                {pending && (
                    <Button type="button" variant="subtle" onClick={() => setCopies([])}>
                        {ui("Редагувати поточну версію, зберігши інші чернетки", "Edit the current version and keep other drafts")}
                    </Button>
                )}

                {textIsOld && (
                    <Alert variant="light" color="orange" title="Текст із застарілої версії">
                        Текст відновлено з чернетки для версії {textVersion}, а сторінка вже має версію {page.version}. Перевірте поточний текст нижче. Щоб зберегти зміни, спершу перенесіть потрібні фрагменти в редактор і підтвердьте узгодження.
                        <details>
                            <summary>Переглянути поточну версію</summary>
                            <strong>{page.title}</strong>
                            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{page.contentMd}</pre>
                            <Button type="button" disabled={busy} onClick={() => setTextVersion(page.version)}>
                                Узгоджено з версією {page.version}
                            </Button>
                        </details>
                    </Alert>
                )}

                <Textarea
                    readOnly={busy || pending}
                    autosize
                    minRows={1}
                    maxRows={6}
                    onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        event.currentTarget.form?.querySelector<HTMLElement>(".bn-editor[contenteditable=true]")?.focus();
                    }}
                    className="page-title-input"
                    value={title}
                    onChange={(event) => { setTitle(event.currentTarget.value.replace(/[\r\n]+/g, " ")); setDraftStatus("typing"); }}
                    placeholder={ui("Назва сторінки","Page title")}
                    aria-label={ui("Назва сторінки","Page title")}
                    required
                    maxLength={300}
                    size="lg"
                    data-autofocus
                />

                <Box className="page-body" inert={busy || pending}>
                    <RichEditor
                        ref={editorRef}
                        submittingRef={submitting}
                        draftSession={session}
                        locked={busy || pending}
                        markdown={contentMd}
                        editable
                        pageId={page.id}
                        allowUploads={canUploadFiles(mode)}
                        onReady={markEditorReady}
                        onDraftStatus={setDraftStatus}
                        spaceId={page.spaceId}
                        // No autosave while a draft waits for a decision: typing must not overwrite it.
                        baseVersion={pending ? undefined : textVersion}
                        pageTitle={title}
                        /* The title field shows the saved title, so a leading heading with that text is not repeated in the body. */
                        omitLeadingTitle={page.title}
                    />
                </Box>

                <TextInput
                    readOnly={busy}
                    label={isProposal ? ui("Обґрунтування","Reason") : ui("Коментар до зміни","Change summary")}
                    placeholder={isProposal ? ui("Чому варто внести цю зміну","Why this change is needed") : ui("Що саме змінено","What changed")}
                    value={message}
                    onChange={(event) => setMessage(event.currentTarget.value)}
                    maxLength={500}
                />
            </Stack>
        </form>
    );
}
