/*
 * Import of folders, Docs and files into a space. Three steps in one dialog: the selection is scanned (counts while it
 * runs), the tree is shown with what will be imported, then the import runs with a line per item: ✓ done, ⚠ with the
 * reason, or skipped. Cancel stops the items not yet started; the summary links every page that was created.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Progress, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck, IconFileText, IconFolder, IconPaperclip, IconTable } from "@tabler/icons-react";
import type { GoogleConfig } from "./config";
import { describeGoogleError } from "./errors";
import { pluralUk } from "../format";
import {
    countPlan,
    createRunner,
    flattenPlan,
    runPlan,
    scanSelection,
    type CreatedPage,
    type PlanKind,
    type PlanNode,
    type RowState,
} from "./batch";
import type { PickedFile } from "./picker";
import type { ImportRequest } from "./requests";
import { SCOPE_DRIVE_FILE } from "./token";
import type { Run } from "./limiter";
import { batchCloseControls, type BatchPhase } from "./batchClose";

type BatchRequest = Extract<ImportRequest, { kind: "space" }>;

export interface BatchImportDialogProps {
    request: BatchRequest;
    files: PickedFile[];
    config: GoogleConfig;
    getToken: (scopes: readonly string[]) => Promise<string>;
    onFinished: () => void;
    onClose: () => void;
}

type Phase = BatchPhase;

const EMPTY_ROW: RowState = { status: "pending", detail: null, link: null };

const KIND_LABELS: Record<PlanKind, string> = {
    folder: "Папка",
    doc: "Документ",
    file: "Файл",
    skip: "Пропущено",
};

function KindIcon({ kind }: { kind: PlanKind }) {
    const size = 16;
    if (kind === "folder") return <IconFolder size={size} stroke={1.6} />;
    if (kind === "doc") return <IconFileText size={size} stroke={1.6} />;
    if (kind === "file") return <IconPaperclip size={size} stroke={1.6} />;
    return <IconTable size={size} stroke={1.6} />;
}

/** One line of the tree or the progress list. In preview it shows the kind; during the run, the status. */
function PlanLine({ node, state, running }: { node: PlanNode; state: RowState | undefined; running: boolean }) {
    const row = state ?? EMPTY_ROW;
    return (
        <div className="google-tree-row" style={{ paddingLeft: 8 + node.depth * 18 }}>
            <span className="google-tree-icon" aria-hidden="true">
                <KindIcon kind={node.kind} />
            </span>
            <span className="google-tree-name" title={node.name}>
                {node.name}
            </span>
            <span className="google-tree-status">
                {!running && (
                    <Text size="xs" c={node.kind === "skip" ? "var(--app-text-faint)" : "var(--app-text-muted)"}>
                        {node.kind === "skip" ? node.reason : KIND_LABELS[node.kind]}
                    </Text>
                )}
                {running && <RowStatus state={row} />}
            </span>
            {running && row.link && (
                <Anchor component={Link} to={row.link} size="xs" className="google-tree-link">
                    Відкрити
                </Anchor>
            )}
        </div>
    );
}

function RowStatus({ state }: { state: RowState }) {
    if (state.status === "running") {
        return (
            <Group gap={6} wrap="nowrap">
                <Loader size={12} />
                <Text size="xs" c="var(--app-text-muted)">
                    Імпортуємо
                </Text>
            </Group>
        );
    }
    if (state.status === "done") {
        return (
            <Group gap={6} wrap="nowrap">
                <IconCircleCheck size={14} color="var(--mantine-color-green-7)" />
                <Text size="xs" c="var(--app-text-muted)">
                    {state.detail ?? "Готово"}
                </Text>
            </Group>
        );
    }
    if (state.status === "warn") {
        return (
            <Group gap={6} wrap="nowrap">
                <IconAlertTriangle size={14} color="var(--mantine-color-orange-7)" />
                <Text size="xs" c="orange.7">
                    {state.detail}
                </Text>
            </Group>
        );
    }
    if (state.status === "skipped") {
        return (
            <Text size="xs" c="var(--app-text-faint)">
                Пропущено{state.detail ? ` · ${state.detail}` : ""}
            </Text>
        );
    }
    return (
        <Text size="xs" c="var(--app-text-faint)">
            Очікує
        </Text>
    );
}

export function BatchImportDialog({ request, files, config, getToken, onFinished, onClose }: BatchImportDialogProps) {
    const [phase, setPhase] = useState<Phase>("scan");
    const [seen, setSeen] = useState(0);
    const [plan, setPlan] = useState<PlanNode[]>([]);
    const [overLimit, setOverLimit] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [rows, setRows] = useState<Record<string, RowState>>({});
    const [pages, setPages] = useState<CreatedPage[]>([]);
    const [attachments, setAttachments] = useState(0);
    const [stopping, setStopping] = useState(false);

    const token = useRef<string | null>(null);
    const runner = useRef<Run | null>(null);
    const cancelled = useRef(false);

    // A dialog that goes away (the host closed it, or the shell unmounted) stops the run as Cancel does: no page is created
    // for a dialog nobody sees. The flag is cleared on each mount, since StrictMode runs the effects twice in development.
    useEffect(() => {
        cancelled.current = false;
        return () => {
            cancelled.current = true;
        };
    }, []);

    const flat = useMemo(() => flattenPlan(plan), [plan]);
    const counts = useMemo(() => countPlan(plan), [plan]);
    const importable = counts.folders + counts.docs + counts.files;

    // Scan: lists the folders of the selection. Nothing is written yet.
    useEffect(() => {
        let alive = true;
        const cancel = () => cancelled.current;
        (async () => {
            try {
                const accessToken = await getToken([SCOPE_DRIVE_FILE]);
                token.current = accessToken;
                runner.current = createRunner(cancel);
                const result = await scanSelection(files, {
                    token: accessToken,
                    allowFolders: config.allowFolderImport,
                    maxItems: config.maxFilesPerImport,
                    run: runner.current,
                    onFound: (count) => {
                        if (alive) setSeen(count);
                    },
                });
                if (!alive) return;
                setPlan(result.roots);
                setOverLimit(result.overLimit);
                setPhase("preview");
            } catch (reason) {
                if (!alive) return;
                setError(describeGoogleError(reason));
                setPhase("error");
            }
        })();
        return () => {
            alive = false;
        };
    }, []);

    const start = async () => {
        if (!token.current || !runner.current) return;
        const initial: Record<string, RowState> = {};
        for (const node of flat) {
            initial[node.key] = node.kind === "skip" ? { status: "skipped", detail: node.reason, link: null } : EMPTY_ROW;
        }
        setRows(initial);
        setPhase("run");
        await runPlan(plan, {
            token: token.current,
            spaceId: request.spaceId,
            run: runner.current,
            isCancelled: () => cancelled.current,
            onRow: (key, state) => setRows((previous) => ({ ...previous, [key]: { ...(previous[key] ?? EMPTY_ROW), ...state } })),
            onPage: (page) => setPages((previous) => [...previous, page]),
            onAttachment: () => setAttachments((count) => count + 1),
        });
        setPhase("done");
        onFinished();
    };

    const stop = () => {
        cancelled.current = true;
        setStopping(true);
    };

    const statusCounts = useMemo(() => {
        const result = { done: 0, warn: 0, skipped: 0 };
        for (const node of flat) {
            const status = rows[node.key]?.status;
            if (status === "done") result.done += 1;
            else if (status === "warn") result.warn += 1;
            else if (status === "skipped") result.skipped += 1;
        }
        return result;
    }, [flat, rows]);

    const finished = statusCounts.done + statusCounts.warn + statusCounts.skipped;
    const percent = flat.length > 0 ? Math.round((finished / flat.length) * 100) : 0;
    const wasStopped = stopping && phase === "done";
    const closing = batchCloseControls(phase);

    return (
        <Modal
            opened
            onClose={onClose}
            title="Імпорт з Google Drive"
            size="lg"
            centered
            withCloseButton={closing.closeButton}
            closeOnClickOutside={closing.clickOutside}
            closeOnEscape={closing.escape}
        >
            <Stack gap="md">
                {phase === "scan" && (
                    <Group gap="sm">
                        <Loader size="sm" />
                        <Text size="sm" c="var(--app-text-muted)">
                            Переглядаємо вміст: знайдено {seen} {pluralUk(seen, "елемент", "елементи", "елементів")}
                        </Text>
                    </Group>
                )}

                {phase === "error" && (
                    <Alert color="red" variant="light" title="Не вдалося переглянути вибране">
                        {error}
                    </Alert>
                )}

                {phase === "preview" && (
                    <>
                        <Group gap="xs">
                            <Badge variant="light" color="gray">
                                Папок: {counts.folders}
                            </Badge>
                            <Badge variant="light" color="gray">
                                Документів: {counts.docs}
                            </Badge>
                            <Badge variant="light" color="gray">
                                Файлів: {counts.files}
                            </Badge>
                            <Badge variant="light" color="gray">
                                Пропущено: {counts.skipped}
                            </Badge>
                        </Group>
                        {overLimit > 0 && (
                            <Alert color="yellow" variant="light">
                                Ліміт {config.maxFilesPerImport} за один імпорт: {overLimit} пропущено. Решту можна імпортувати частинами.
                            </Alert>
                        )}
                        {importable === 0 && <Alert color="gray" variant="light">Немає чого імпортувати з вибраного</Alert>}
                    </>
                )}

                {(phase === "preview" || phase === "run" || phase === "done") && flat.length > 0 && (
                    <div className="google-tree" role="list" aria-label="Елементи імпорту">
                        {flat.map((node) => (
                            <PlanLine key={node.key} node={node} state={rows[node.key]} running={phase !== "preview"} />
                        ))}
                    </div>
                )}

                {(phase === "run" || phase === "done") && (
                    <Stack gap={6}>
                        <Progress value={percent} animated={phase === "run"} aria-label="Хід імпорту" />
                        <Text size="xs" c="var(--app-text-muted)">
                            Оброблено {finished} з {flat.length}
                        </Text>
                    </Stack>
                )}

                {phase === "done" && (
                    <Stack gap="xs" className="google-summary">
                        <Text fw={650} size="sm">
                            {wasStopped ? "Імпорт зупинено" : "Імпорт завершено"}
                        </Text>
                        <Text size="sm" c="var(--app-text-muted)">
                            Створено сторінок: {pages.length} · Вкладень: {attachments} · З помилками: {statusCounts.warn} · Пропущено:{" "}
                            {statusCounts.skipped}
                        </Text>
                        {pages.length > 0 && (
                            <div className="google-summary-links">
                                {pages.map((page) => (
                                    <Anchor key={page.id} component={Link} to={`/p/${page.id}`} size="sm">
                                        {page.title}
                                    </Anchor>
                                ))}
                            </div>
                        )}
                    </Stack>
                )}

                <Group justify="flex-end" gap="sm">
                    {phase === "scan" && (
                        <Button variant="default" onClick={onClose}>
                            Скасувати
                        </Button>
                    )}
                    {phase === "preview" && (
                        <>
                            <Button variant="default" onClick={onClose}>
                                Скасувати
                            </Button>
                            <Button onClick={() => void start()} disabled={importable === 0}>
                                Почати імпорт
                            </Button>
                        </>
                    )}
                    {phase === "run" && (
                        <Button variant="default" onClick={stop} disabled={stopping}>
                            {stopping ? "Зупиняємо" : "Скасувати імпорт"}
                        </Button>
                    )}
                    {(phase === "done" || phase === "error") && (
                        <Button variant="default" onClick={onClose}>
                            Закрити
                        </Button>
                    )}
                </Group>
            </Stack>
        </Modal>
    );
}
