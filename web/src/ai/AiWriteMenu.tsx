/*
 * "✦ AI" menu for the editor toolbar. Acts on the selected blocks, else on the block at the cursor ("Продовжити" uses
 * the whole page). The rewrite streams into a preview; the document changes only after Замінити or Вставити нижче.
 * Empty page: "Згенерувати чернетку" from a short prompt.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Collapse, Group, Menu, Modal, Stack, Textarea } from "@mantine/core";
import {
    IconCircleCheck,
    IconFileText,
    IconLanguage,
    IconMessageCog,
    IconRefresh,
    IconSparkles,
    IconTextDecrease,
    IconTextIncrease,
    IconTextPlus,
} from "@tabler/icons-react";
import type { Block, BlockNoteEditor, PartialBlock } from "@blocknote/core";
import { useMe } from "../components/AuthContext";
import { LoadingLines } from "../components/Common";
import { fromMarkdown, toMarkdown } from "../editor/markdown";
import { notifyError } from "../notify";
import { AI_QUESTION_MAX, AI_WRITE_TEXT_MAX, describeAiError, isAbortError, streamAi, type AiWriteAction } from "./client";
import { SafeMarkdown } from "./SafeMarkdown";
import { AI_ADMIN_OFF_HINT, useAiStatus } from "./useAiStatus";
import { keepsSourceBlocks, writeResultReady } from "./writeResult";

// The host editor's schema is not known here, so the block types stay open.
type Editor = BlockNoteEditor<any, any, any>;
type AnyBlock = Block<any, any, any>;

export interface AiWriteMenuProps {
    editor: Editor;
    /** Sent as context so the model knows what the page is about. */
    pageTitle?: string;
}

interface WriteJob {
    action: AiWriteAction;
    instruction?: string;
    /** Top-level blocks that Замінити removes. */
    targetIds: string[];
    /** Block after which Вставити нижче inserts. */
    anchorId: string | undefined;
    /** Markdown that was sent to the model. */
    original: string;
    result: string;
    streaming: boolean;
    error: string | null;
    /** The model ran out of output tokens: the result is incomplete and cannot be applied. */
    truncated: boolean;
    /** When the answer is complete: its replacement keeps every chart, mermaid and math source of the selection. */
    sourcesKept: boolean;
}

/** Shown in the menu and on a refused send. The limit is the server's, so the number comes from the shared constant. */
const LIMIT_NUMBER = AI_WRITE_TEXT_MAX.toLocaleString("uk-UA");
const TOO_LONG_SELECTION = `Виділений текст понад ${LIMIT_NUMBER} символів. Виділіть менший фрагмент`;
const TOO_LONG_PAGE = `Сторінка понад ${LIMIT_NUMBER} символів, тож «Продовжити текст» недоступне`;

const TEXT_ACTIONS: { action: AiWriteAction; label: string; icon: ReactNode }[] = [
    { action: "improve", label: "Покращити", icon: <IconSparkles size={16} /> },
    { action: "shorten", label: "Скоротити", icon: <IconTextDecrease size={16} /> },
    { action: "expand", label: "Розширити", icon: <IconTextIncrease size={16} /> },
    { action: "fix", label: "Виправити помилки", icon: <IconCircleCheck size={16} /> },
    { action: "translate_en", label: "Перекласти англійською", icon: <IconLanguage size={16} /> },
    { action: "translate_uk", label: "Перекласти українською", icon: <IconLanguage size={16} /> },
    { action: "continue", label: "Продовжити текст", icon: <IconTextPlus size={16} /> },
    { action: "custom", label: "Власна інструкція…", icon: <IconMessageCog size={16} /> },
];

const JOB_TITLES: Record<AiWriteAction, string> = {
    improve: "Покращений текст",
    shorten: "Скорочений текст",
    expand: "Розширений текст",
    fix: "Виправлений текст",
    translate_en: "Переклад англійською",
    translate_uk: "Переклад українською",
    continue: "Продовження",
    draft: "Чернетка",
    custom: "Результат за інструкцією",
};

function containsBlock(block: AnyBlock, ids: Set<string>): boolean {
    return ids.has(block.id) || (block.children ?? []).some((child: AnyBlock) => containsBlock(child, ids));
}

/** Top-level blocks that hold the selection, or else the block with the cursor. */
function targetBlocks(editor: Editor): AnyBlock[] {
    const doc: AnyBlock[] = editor.document;
    const selected = editor.getSelection()?.blocks ?? [];
    const ids = selected.length > 0 ? new Set<string>(selected.map((block: AnyBlock) => block.id)) : new Set<string>([editor.getTextCursorPosition().block.id]);
    return doc.filter((block) => containsBlock(block, ids));
}

/**
 * Markdown from the model becomes blocks, with the wiki's chart, mermaid, math and callout blocks (the same parser as
 * the save path). An empty result still leaves one paragraph.
 */
function blocksFromMarkdown(editor: Editor, markdown: string): PartialBlock<any, any, any>[] {
    const parsed = fromMarkdown(editor, markdown) as PartialBlock<any, any, any>[];
    return parsed.length > 0 ? parsed : [{ type: "paragraph", content: [] }];
}

export function AiWriteMenu({ editor, pageTitle }: AiWriteMenuProps) {
    const me = useMe();
    const status = useAiStatus();
    const [job, setJob] = useState<WriteJob | null>(null);
    const [prompt, setPrompt] = useState<"custom" | "draft" | null>(null);
    const [instruction, setInstruction] = useState("");
    const [showOriginal, setShowOriginal] = useState(false);
    const [documentEmpty, setDocumentEmpty] = useState(false);
    /** Whether the selection, and whether the whole page, is longer than the server accepts (measured when the menu opens). */
    const [tooLong, setTooLong] = useState({ selection: false, page: false });
    const controllerRef = useRef<AbortController | null>(null);

    useEffect(() => () => controllerRef.current?.abort(), []);

    const buttonHint = status.enabled
        ? "AI-дії з текстом"
        : me.isAdmin
          ? AI_ADMIN_OFF_HINT
          : "AI вимкнено адміністратором";

    const closeJob = () => {
        controllerRef.current?.abort();
        controllerRef.current = null;
        setJob(null);
        setShowOriginal(false);
    };

    /** Starts a run: gathers the text, opens the preview and streams the rewrite into it. */
    const launch = (action: AiWriteAction, extra?: string) => {
        const doc: AnyBlock[] = editor.document;
        let blocks: AnyBlock[] = [];
        let text = "";

        // The text is the stored Markdown (toMarkdown), so chart, mermaid and math blocks reach the model with their source.
        if (action === "draft") {
            blocks = doc;
        } else if (action === "continue") {
            text = toMarkdown(editor, doc);
        } else {
            blocks = targetBlocks(editor);
            text = blocks.length > 0 ? toMarkdown(editor, blocks) : "";
        }

        if (action !== "draft" && text.trim() === "") {
            notifyError(new Error("Поставте курсор у блок із текстом або виділіть текст"), "Немає тексту для обробки");
            return;
        }
        if (action !== "draft" && text.length > AI_WRITE_TEXT_MAX) {
            notifyError(new Error(action === "continue" ? TOO_LONG_PAGE : TOO_LONG_SELECTION), "Текст занадто великий для AI");
            return;
        }

        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        const live = () => !controller.signal.aborted;
        let result = "";

        setShowOriginal(false);
        setJob({
            action,
            instruction: extra,
            targetIds: blocks.map((block) => block.id),
            anchorId: blocks.at(-1)?.id ?? doc.at(-1)?.id,
            original: text,
            result: "",
            streaming: true,
            error: null,
            truncated: false,
            sourcesKept: true,
        });

        const update = (patch: Partial<WriteJob>) => {
            if (live()) setJob((prev) => (prev ? { ...prev, ...patch } : prev));
        };

        streamAi(
            "/ai/write",
            { action, text, instruction: extra, pageTitle },
            {
                onDelta: (delta) => {
                    result += delta;
                    update({ result });
                },
                onDone: (done) => {
                    update(
                        result.trim()
                            ? {
                                  streaming: false,
                                  truncated: done.truncated,
                                  sourcesKept: keepsSourceBlocks(blocks, blocksFromMarkdown(editor, result)),
                              }
                            : { streaming: false, truncated: done.truncated, error: "AI не повернув текст. Спробуйте ще раз" },
                    );
                },
                onError: (message) => update({ streaming: false, error: message }),
            },
            controller.signal,
        )
            .catch((error: unknown) => {
                if (!isAbortError(error)) update({ streaming: false, error: describeAiError(error) });
            })
            .finally(() => {
                if (controllerRef.current === controller) controllerRef.current = null;
            });
    };

    /** Measured when the menu opens: an empty page offers a draft; a too long selection or page disables the actions. */
    const refreshEmpty = () => {
        const pageMarkdown = toMarkdown(editor, editor.document);
        setDocumentEmpty(pageMarkdown.trim() === "");
        const selectionMarkdown = toMarkdown(editor, targetBlocks(editor));
        setTooLong({ selection: selectionMarkdown.length > AI_WRITE_TEXT_MAX, page: pageMarkdown.length > AI_WRITE_TEXT_MAX });
    };

    const submitPrompt = () => {
        const text = instruction.trim();
        if (!prompt || !text) return;
        const action = prompt;
        setPrompt(null);
        setInstruction("");
        launch(action, text);
    };

    // A cut-off result is not ready, so Замінити and Вставити нижче stay disabled and their guards refuse it too.
    const ready = job !== null && writeResultReady(job);
    const canReplace = job !== null && job.action !== "continue" && job.targetIds.length > 0;
    // Замінити removes the selected blocks, so it also waits for a result that keeps their chart, mermaid and math sources.
    const replaceEnabled = ready && job !== null && job.sourcesKept;
    const canInsert = job !== null && job.action !== "draft" && job.anchorId !== undefined;

    const topLevelIds = () => new Set<string>(editor.document.map((block: AnyBlock) => block.id));

    const applyReplace = () => {
        if (!job || !replaceEnabled || !canReplace) return;
        const present = topLevelIds();
        if (!job.targetIds.every((id) => present.has(id))) {
            notifyError(new Error("Текст змінився, поки працював AI"), "Не вдалося замінити текст");
            return;
        }
        try {
            const replacement = blocksFromMarkdown(editor, job.result);
            // Checked against the blocks as they are now: a diagram edited while the answer streamed is not lost either.
            const selected: AnyBlock[] = editor.document.filter((block: AnyBlock) => job.targetIds.includes(block.id));
            if (!keepsSourceBlocks(selected, replacement)) {
                notifyError(new Error("Схема, графік або формула змінилися, поки працював AI"), "Не вдалося замінити текст");
                return;
            }
            editor.replaceBlocks(job.targetIds, replacement);
            closeJob();
        } catch (reason: unknown) {
            notifyError(reason, "Не вдалося замінити текст");
        }
    };

    const applyInsert = () => {
        if (!job || !ready || !canInsert || !job.anchorId) return;
        if (!topLevelIds().has(job.anchorId)) {
            notifyError(new Error("Текст змінився, поки працював AI"), "Не вдалося вставити текст");
            return;
        }
        try {
            editor.insertBlocks(blocksFromMarkdown(editor, job.result), job.anchorId, "after");
            closeJob();
        } catch (reason: unknown) {
            notifyError(reason, "Не вдалося вставити текст");
        }
    };

    return (
        <>
            <Menu position="bottom-end" width={260} shadow="lg" onOpen={refreshEmpty}>
                <Menu.Target>
                    <Button
                        className="ai-button"
                        variant="default"
                        size="xs"
                        h={30}
                        disabled={!status.enabled}
                        title={buttonHint}
                        aria-label="AI-дії з текстом"
                        leftSection={
                            <span className="ai-spark-tile" aria-hidden="true">
                                <IconSparkles size={10} stroke={2} />
                            </span>
                        }
                    >
                        AI
                    </Button>
                </Menu.Target>
                <Menu.Dropdown>
                    {documentEmpty ? (
                        <Menu.Item leftSection={<IconFileText size={16} />} onClick={() => setPrompt("draft")}>
                            Згенерувати чернетку…
                        </Menu.Item>
                    ) : (
                        <>
                            {tooLong.selection && <Menu.Label>{TOO_LONG_SELECTION}</Menu.Label>}
                            {tooLong.page && <Menu.Label>{TOO_LONG_PAGE}</Menu.Label>}
                            {TEXT_ACTIONS.map((item) => (
                                <Menu.Item
                                    key={item.action}
                                    leftSection={item.icon}
                                    disabled={item.action === "continue" ? tooLong.page : tooLong.selection}
                                    onClick={() => (item.action === "custom" ? setPrompt("custom") : launch(item.action))}
                                >
                                    {item.label}
                                </Menu.Item>
                            ))}
                        </>
                    )}
                </Menu.Dropdown>
            </Menu>

            <Modal
                opened={prompt !== null}
                onClose={() => setPrompt(null)}
                title={prompt === "draft" ? "Згенерувати чернетку" : "Власна інструкція"}
                size="md"
                centered
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        submitPrompt();
                    }}
                >
                    <Stack gap="md">
                        <Textarea
                            label="Інструкція"
                            description={prompt === "draft" ? "Про що має бути сторінка" : "Що зробити з текстом"}
                            placeholder={
                                prompt === "draft"
                                    ? "Наприклад: план онбордингу для нового менеджера на перший тиждень"
                                    : "Наприклад: зробити текст доброзичливішим і коротшим"
                            }
                            value={instruction}
                            onChange={(event) => setInstruction(event.currentTarget.value)}
                            autosize
                            minRows={3}
                            maxRows={8}
                            maxLength={AI_QUESTION_MAX}
                            data-autofocus
                            required
                        />
                        <Group justify="flex-end" gap="xs">
                            <Button variant="default" onClick={() => setPrompt(null)}>
                                Скасувати
                            </Button>
                            <Button type="submit" disabled={!instruction.trim()}>
                                {prompt === "draft" ? "Згенерувати" : "Виконати"}
                            </Button>
                        </Group>
                    </Stack>
                </form>
            </Modal>

            <Modal opened={job !== null} onClose={closeJob} title={job ? JOB_TITLES[job.action] : ""} size="lg" centered>
                {job && (
                    <Stack gap="md">
                        {job.error && (
                            <Alert color="red" variant="light" radius="md">
                                {job.error}
                            </Alert>
                        )}
                        {job.truncated && !job.streaming && (
                            <Alert color="yellow" variant="light" radius="md">
                                Відповідь обірвалася через ліміт довжини, тож вона неповна. Замінити або вставити її не можна:
                                виділіть менший фрагмент тексту і спробуйте ще раз.
                            </Alert>
                        )}
                        {canReplace && ready && !job.sourcesKept && (
                            <Alert color="yellow" variant="light" radius="md">
                                У виділеному тексті є схема, графік або формула, а відповідь AI їх не містить або змінила. Щоб вони не
                                зникли, Замінити вимкнено. Вставте відповідь нижче або змініть текст вручну.
                            </Alert>
                        )}

                        <div className="ai-write-result" aria-live="polite">
                            {job.result ? (
                                <SafeMarkdown text={job.result} caret={job.streaming} />
                            ) : job.streaming ? (
                                <LoadingLines rows={3} />
                            ) : null}
                        </div>

                        {job.original && (
                            <div>
                                <Button
                                    variant="subtle"
                                    color="gray"
                                    size="xs"
                                    onClick={() => setShowOriginal((value) => !value)}
                                    aria-expanded={showOriginal}
                                >
                                    {showOriginal ? "Сховати оригінал" : "Показати оригінал"}
                                </Button>
                                <Collapse expanded={showOriginal}>
                                    <div className="ai-write-original">
                                        <SafeMarkdown text={job.original} />
                                    </div>
                                </Collapse>
                            </div>
                        )}

                        <Group justify="flex-end" gap="xs" wrap="wrap">
                            <Button variant="default" onClick={closeJob}>
                                Скасувати
                            </Button>
                            <Button
                                variant="default"
                                leftSection={<IconRefresh size={16} />}
                                disabled={job.streaming}
                                onClick={() => launch(job.action, job.instruction)}
                            >
                                Повторити
                            </Button>
                            {canInsert && (
                                <Button variant="default" disabled={!ready} onClick={applyInsert}>
                                    Вставити нижче
                                </Button>
                            )}
                            {canReplace && (
                                <Button disabled={!replaceEnabled} onClick={applyReplace}>
                                    Замінити
                                </Button>
                            )}
                        </Group>
                    </Stack>
                )}
            </Modal>
        </>
    );
}
