/*
 * WikiRazom AI drawer, plus the provider and hook that open it from anywhere.
 * The provider keeps one AiPanel mounted for the whole app, so chat history survives closing the drawer.
 * Modes: "wiki" asks the whole wiki (optionally one space); "page" works on one page (quick actions and a question).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ActionIcon, Button, Drawer, Select, SegmentedControl, Text, Textarea, Tooltip } from "@mantine/core";
import {
    IconArrowUp,
    IconBulb,
    IconChecklist,
    IconClockExclamation,
    IconFolder,
    IconListDetails,
    IconMessageQuestion,
    IconPlayerStop,
    IconSparkles,
} from "@tabler/icons-react";
import { api } from "../api";
import { useMe } from "../components/AuthContext";
import { EmptyState, LoadingLines } from "../components/Common";
import { useAsync } from "../hooks";
import { FadeIn } from "../motion/FadeIn";
import { AiAnswer } from "./AiAnswer";
import { AI_QUESTION_MAX, describeAiError, streamAi, type AiHistoryItem, type AiPageAction, type AiSource } from "./client";
import { runEndPatch } from "./runOutcome";
import { AI_ADMIN_OFF_HINT, useAiStatus } from "./useAiStatus";
import { appendDictation, VoiceButton } from "../voice";

export interface AiPageRef {
    id: string;
    title: string;
}

/** Quick actions on a page. The free-form question is a separate path. */
export type PageQuickAction = Exclude<AiPageAction, "question">;

export type AiPanelMode = "wiki" | "page";

/** A request from outside the drawer. A new id means a new request; the same id is never sent twice. */
export type AiPanelRequest = { id: number; kind: "wiki"; question: string } | { id: number; kind: "page"; page: AiPageRef; action: PageQuickAction };

interface AiRequest {
    path: string;
    body: unknown;
}

interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    text: string;
    sources: AiSource[];
    streaming: boolean;
    /** The user pressed Stop after some text arrived: the text is incomplete. */
    stoppedEarly: boolean;
    error: string | null;
    model: string | null;
    /** Kept on assistant messages so "Повторити" can send the same request again. */
    request: AiRequest | null;
}

const QUICK_ACTIONS: { action: PageQuickAction; label: string; icon: ReactNode }[] = [
    { action: "summary", label: "Підсумок", icon: <IconListDetails size={14} /> },
    { action: "explain", label: "Пояснити", icon: <IconBulb size={14} /> },
    { action: "actions", label: "Чек-лист дій", icon: <IconChecklist size={14} /> },
    { action: "outdated", label: "Що застаріло?", icon: <IconClockExclamation size={14} /> },
];

const WIKI_STARTERS = [
    "Які процеси описані для нових співробітників?",
    "Де знайти шаблони документів?",
    "Що змінилося в базі знань останнім часом?",
    "Які рішення ухвалено щодо продуктів?",
];

function quickLabel(action: AiPageAction): string {
    return QUICK_ACTIONS.find((item) => item.action === action)?.label ?? "Запитання";
}

/* ------------------------------------------------------------------ provider and hook */

export interface AiPanelContextValue {
    /** Opens the drawer in wiki mode. A question, if given, is sent at once. */
    openWiki: (question?: string) => void;
    /** Opens the drawer in page mode. A quick action, if given, runs at once. */
    openPage: (page: AiPageRef, action?: PageQuickAction) => void;
}

const AiPanelContext = createContext<AiPanelContextValue | null>(null);

interface PanelState {
    opened: boolean;
    mode: AiPanelMode;
    page: AiPageRef | null;
    request: AiPanelRequest | null;
}

/** Wrap the signed-in app (inside AuthProvider). Renders the drawer once. */
export function AiPanelProvider({ children }: { children: ReactNode }) {
    const [state, setState] = useState<PanelState>({ opened: false, mode: "wiki", page: null, request: null });
    const requestSeq = useRef(0);

    const openWiki = useCallback((question?: string) => {
        const text = question?.trim();
        const id = ++requestSeq.current;
        setState((prev) => ({
            ...prev,
            opened: true,
            mode: "wiki",
            request: text ? { id, kind: "wiki", question: text } : prev.request,
        }));
    }, []);

    const openPage = useCallback((page: AiPageRef, action?: PageQuickAction) => {
        const id = ++requestSeq.current;
        setState((prev) => ({
            ...prev,
            opened: true,
            mode: "page",
            page,
            request: action ? { id, kind: "page", page, action } : prev.request,
        }));
    }, []);

    const close = useCallback(() => setState((prev) => ({ ...prev, opened: false })), []);
    const setMode = useCallback((mode: AiPanelMode) => setState((prev) => ({ ...prev, mode })), []);

    const value = useMemo<AiPanelContextValue>(() => ({ openWiki, openPage }), [openWiki, openPage]);

    return (
        <AiPanelContext.Provider value={value}>
            {children}
            <AiPanel
                opened={state.opened}
                onClose={close}
                mode={state.mode}
                onModeChange={setMode}
                page={state.page}
                request={state.request}
            />
        </AiPanelContext.Provider>
    );
}

/** Opens the AI drawer: openWiki(question?) or openPage(page, action?). Must be used inside AiPanelProvider. */
export function useAiPanel(): AiPanelContextValue {
    const value = useContext(AiPanelContext);
    if (!value) throw new Error("useAiPanel must be used inside AiPanelProvider");
    return value;
}

/* ------------------------------------------------------------------ drawer */

export interface AiPanelProps {
    opened: boolean;
    onClose: () => void;
    mode: AiPanelMode;
    onModeChange: (mode: AiPanelMode) => void;
    /** The page in page mode; without it the drawer only offers wiki mode. */
    page: AiPageRef | null;
    request: AiPanelRequest | null;
}

export function AiPanel({ opened, onClose, mode, onModeChange, page, request }: AiPanelProps) {
    const me = useMe();
    const status = useAiStatus();
    const spaces = useAsync(opened ? () => api.listSpaces() : null, [opened]);

    const [scope, setScope] = useState("all");
    const [chats, setChats] = useState<Record<string, ChatMessage[]>>({});
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const controllerRef = useRef<AbortController | null>(null);
    const idRef = useRef(0);
    const handledRequest = useRef(0);
    const endRef = useRef<HTMLDivElement | null>(null);

    const activePage = mode === "page" ? page : null;
    const scopeKey = activePage ? `page:${activePage.id}` : "wiki";
    const messages = chats[scopeKey] ?? [];
    const enabled = status.enabled;
    const canSend = enabled && !busy;

    useEffect(() => () => controllerRef.current?.abort(), []);

    useEffect(() => {
        endRef.current?.scrollIntoView?.({ block: "end" });
    }, [messages]);

    const nextId = () => {
        idRef.current += 1;
        return `m${idRef.current}`;
    };

    const patchMessage = (key: string, id: string, patch: Partial<ChatMessage>) => {
        setChats((prev) => ({
            ...prev,
            [key]: (prev[key] ?? []).map((item) => (item.id === id ? { ...item, ...patch } : item)),
        }));
    };

    /** Streams one request into the assistant message `id` of chat `key`. A newer run replaces the older one. */
    const run = (key: string, id: string, request: AiRequest) => {
        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        const live = () => !controller.signal.aborted;
        let received = "";
        let settled = false;
        setBusy(true);

        streamAi(
            request.path,
            request.body,
            {
                onSources: (sources) => {
                    if (live()) patchMessage(key, id, { sources });
                },
                onDelta: (delta) => {
                    if (!live()) return;
                    received += delta;
                    patchMessage(key, id, { text: received });
                },
                onDone: (done) => {
                    settled = true;
                    if (live()) patchMessage(key, id, { streaming: false, model: done.model || null });
                },
                onError: (message) => {
                    settled = true;
                    if (live()) patchMessage(key, id, { streaming: false, error: message });
                },
            },
            controller.signal,
        )
            .catch((error: unknown) => {
                settled = true;
                if (live()) patchMessage(key, id, { streaming: false, error: describeAiError(error) });
            })
            .finally(() => {
                if (controllerRef.current === controller) {
                    controllerRef.current = null;
                    setBusy(false);
                }
                patchMessage(key, id, runEndPatch({ aborted: controller.signal.aborted, settled, text: received }));
            });
    };

    const sendWiki = (question: string, scopeValue: string) => {
        const history: AiHistoryItem[] = messages
            .filter((item) => !item.streaming && !item.error && item.text.trim())
            .slice(-10)
            .map((item) => ({ role: item.role, content: item.text }));
        const body = { question, spaceId: scopeValue === "all" ? undefined : scopeValue, history };
        const request: AiRequest = { path: "/ai/ask", body };
        const userId = nextId();
        const assistantId = nextId();

        setChats((prev) => ({
            ...prev,
            wiki: [
                ...(prev.wiki ?? []),
                { id: userId, role: "user", text: question, sources: [], streaming: false, stoppedEarly: false, error: null, model: null, request: null },
                { id: assistantId, role: "assistant", text: "", sources: [], streaming: true, stoppedEarly: false, error: null, model: null, request },
            ],
        }));
        run("wiki", assistantId, request);
    };

    const sendPage = (target: AiPageRef, action: AiPageAction, question?: string) => {
        const key = `page:${target.id}`;
        const body: { action: AiPageAction; question?: string } = question ? { action: "question", question } : { action };
        const request: AiRequest = { path: `/ai/page/${encodeURIComponent(target.id)}`, body };
        const userId = nextId();
        const assistantId = nextId();

        setChats((prev) => ({
            ...prev,
            [key]: [
                ...(prev[key] ?? []),
                {
                    id: userId,
                    role: "user",
                    text: question ?? quickLabel(action),
                    sources: [],
                    streaming: false,
                    stoppedEarly: false,
                    error: null,
                    model: null,
                    request: null,
                },
                { id: assistantId, role: "assistant", text: "", sources: [], streaming: true, stoppedEarly: false, error: null, model: null, request },
            ],
        }));
        run(key, assistantId, request);
    };

    // Requests from openWiki / openPage. The drawer may be closed: the answer is waiting when it opens.
    useEffect(() => {
        if (!request || !enabled || request.id === handledRequest.current) return;
        handledRequest.current = request.id;
        if (request.kind === "wiki") sendWiki(request.question, scope);
        else sendPage(request.page, request.action);
    }, [request, enabled]);

    const retry = (id: string, failed: AiRequest) => {
        if (busy || !enabled) return;
        patchMessage(scopeKey, id, { streaming: true, text: "", sources: [], stoppedEarly: false, error: null });
        run(scopeKey, id, failed);
    };

    const submit = () => {
        const text = draft.trim();
        if (!canSend || !text || text.length > AI_QUESTION_MAX) return;
        setDraft("");
        if (activePage) sendPage(activePage, "question", text);
        else sendWiki(text, scope);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Escape" && event.currentTarget.value) {
            event.stopPropagation();
            event.currentTarget.blur();
            return;
        }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
        }
    };

    const scopeOptions = [
        { value: "all", label: "Усі простори" },
        ...(spaces.data ?? []).map((space) => ({ value: space.id, label: space.name })),
    ];

    const title = (
        <span className="ai-drawer-head">
            <span className="ai-brand-tile" aria-hidden="true">
                <IconSparkles size={16} stroke={1.8} />
            </span>
            <span className="ai-drawer-titles">
                <span className="ai-drawer-name">WikiRazom AI</span>
                <span className="ai-drawer-sub">{activePage ? activePage.title : "Уся вікі"}</span>
            </span>
        </span>
    );

    const tooLong = draft.trim().length > AI_QUESTION_MAX;

    const renderIntro = () => {
        if (activePage) {
            return (
                <EmptyState
                    icon={<IconSparkles size={22} stroke={1.7} />}
                    title="Працюйте зі сторінкою"
                    description="Оберіть швидку дію або поставте запитання про цю сторінку."
                />
            );
        }
        return (
            <>
                <EmptyState
                    icon={<IconSparkles size={22} stroke={1.7} />}
                    title="Запитайте про вікі"
                    description="Відповіді спираються лише на сторінки, які ви бачите, і завжди містять джерела."
                />
                <div className="ai-starters">
                    {WIKI_STARTERS.map((question) => (
                        <button key={question} type="button" className="ai-starter" disabled={!canSend} onClick={() => sendWiki(question, scope)}>
                            <span className="ai-starter-icon" aria-hidden>
                                <IconMessageQuestion size={16} stroke={1.7} />
                            </span>
                            <span className="ai-starter-text">{question}</span>
                        </button>
                    ))}
                </div>
            </>
        );
    };

    const renderDisabled = () => (
        <EmptyState
            icon={<IconSparkles size={22} stroke={1.7} />}
            title={status.failed ? "Не вдалося перевірити AI" : "AI-асистент вимкнено"}
            description={
                status.failed
                    ? "Оновіть сторінку й спробуйте ще раз."
                    : me.isAdmin
                      ? AI_ADMIN_OFF_HINT
                      : "Адміністратор ще не увімкнув AI-асистент."
            }
        />
    );

    return (
        <Drawer
            opened={opened}
            onClose={onClose}
            position="right"
            size={460}
            title={title}
            overlayProps={{ backgroundOpacity: 0.2, blur: 0 }}
            classNames={{ content: "ai-drawer", body: "ai-drawer-body" }}
        >
            <div className="ai-panel">
                <div className="ai-panel-toolbar">
                    {page && (
                        <SegmentedControl
                            size="xs"
                            value={activePage ? "page" : "wiki"}
                            onChange={(value) => onModeChange(value === "page" ? "page" : "wiki")}
                            data={[
                                { value: "page", label: "Ця сторінка" },
                                { value: "wiki", label: "Уся вікі" },
                            ]}
                        />
                    )}
                    {!activePage && (
                        <Select
                            size="xs"
                            aria-label="Простір для пошуку"
                            value={scope}
                            onChange={(value) => setScope(value ?? "all")}
                            data={scopeOptions}
                            allowDeselect={false}
                            leftSection={<IconFolder size={14} />}
                            className="ai-scope"
                        />
                    )}
                </div>

                <div className="ai-panel-body" role="log" aria-label="Повідомлення AI">
                    {status.loading ? (
                        <LoadingLines rows={3} />
                    ) : !enabled ? (
                        renderDisabled()
                    ) : messages.length === 0 ? (
                        renderIntro()
                    ) : (
                        messages.map((message) =>
                            message.role === "user" ? (
                                // Each message slides in once per page load; reopening the drawer shows it at rest.
                                <FadeIn key={message.id} enterKey={message.id} className="ai-bubble-user">
                                    {message.text}
                                </FadeIn>
                            ) : (
                                <FadeIn key={message.id} enterKey={message.id} className="ai-message">
                                    <AiAnswer
                                        text={message.text}
                                        streaming={message.streaming}
                                        stoppedEarly={message.stoppedEarly}
                                        sources={message.sources}
                                        error={message.error}
                                        model={message.model}
                                        onRetry={!message.streaming && message.request ? () => retry(message.id, message.request as AiRequest) : undefined}
                                    />
                                </FadeIn>
                            ),
                        )
                    )}
                    <div ref={endRef} />
                </div>

                {enabled && (
                    <div className="ai-panel-composer">
                        {activePage && (
                            <div className="ai-quick" role="group" aria-label="Швидкі дії">
                                {QUICK_ACTIONS.map((item) => (
                                    <Button
                                        key={item.action}
                                        variant="default"
                                        size="xs"
                                        radius="xl"
                                        leftSection={item.icon}
                                        disabled={!canSend}
                                        onClick={() => sendPage(activePage, item.action)}
                                    >
                                        {item.label}
                                    </Button>
                                ))}
                            </div>
                        )}
                        <div className="ai-composer">
                            <Textarea
                                className="ai-input"
                                value={draft}
                                onChange={(event) => setDraft(event.currentTarget.value)}
                                onKeyDown={onKeyDown}
                                placeholder={activePage ? "Запитайте про цю сторінку" : "Запитайте про вікі"}
                                aria-label="Запитання до AI"
                                autosize
                                minRows={1}
                                maxRows={6}
                                error={tooLong ? `Не більше ${AI_QUESTION_MAX} символів` : undefined}
                            />
                            <VoiceButton
                                size={34}
                                className="ai-voice"
                                context={activePage?.title}
                                onText={(spoken) => setDraft((previous) => appendDictation(previous, spoken, AI_QUESTION_MAX))}
                            />
                            {busy ? (
                                <Tooltip label="Зупинити відповідь">
                                    <ActionIcon
                                        size="lg"
                                        radius="md"
                                        className="ai-send is-stop"
                                        onClick={() => controllerRef.current?.abort()}
                                        aria-label="Зупинити відповідь"
                                    >
                                        <IconPlayerStop size={16} />
                                    </ActionIcon>
                                </Tooltip>
                            ) : (
                                <Tooltip label="Надіслати (Enter)">
                                    <ActionIcon
                                        size="lg"
                                        radius="md"
                                        className="ai-send"
                                        onClick={submit}
                                        disabled={!canSend || draft.trim().length === 0 || tooLong}
                                        aria-label="Надіслати запитання"
                                    >
                                        <IconArrowUp size={18} />
                                    </ActionIcon>
                                </Tooltip>
                            )}
                        </div>
                        <Text className="ai-composer-hint" size="xs" c="var(--app-text-faint)">
                            Enter — надіслати, Shift+Enter — новий рядок
                        </Text>
                    </div>
                )}
            </div>
        </Drawer>
    );
}
