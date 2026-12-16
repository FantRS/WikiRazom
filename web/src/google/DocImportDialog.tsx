/*
 * Import of Google Docs. In page mode a document becomes a new page: its title, space and parent are chosen before the
 * page is created. In insert mode the content goes into the open editor at the cursor. Either way the document is shown
 * read-only first. Several documents go one after another, each with its own preview.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Checkbox, Group, Loader, Modal, Select, Stack, Text, TextInput } from "@mantine/core";
import { api, type SpaceDto, type TreeNode } from "../api";
import { RichEditor } from "../components/RichEditor";
import { atLeast } from "../levels";
import { notifyError, notifySuccess } from "../notify";
import { clipTitle, convertGoogleDoc, sourceNote, withNote, type ConvertedDoc } from "./docs";
import { describeGoogleError } from "./errors";
import { docUrl } from "./links";
import { insertBlocksAtCursor, markdownBlocks } from "./insert";
import { createLimiter, IMPORT_CONCURRENCY } from "./limiter";
import { notifyWarning } from "./feedback";
import type { PickedFile } from "./picker";
import type { ImportRequest } from "./requests";
import { rehostImages } from "./rehost";
import { SCOPE_DRIVE_FILE } from "./token";

type DocRequest = Extract<ImportRequest, { kind: "doc-page" | "doc-insert" }>;

export interface DocImportDialogProps {
    request: DocRequest;
    files: PickedFile[];
    getToken: (scopes: readonly string[]) => Promise<string>;
    onFinished: () => void;
    onClose: () => void;
}

interface ParentOption {
    id: string;
    title: string;
    depth: number;
}

/** Value of the "top level" choice in the parent select (Mantine selects take strings). */
const TOP_LEVEL = "";

/** The pages of a space as an indented list, in the order of the tree. */
export function flattenTree(nodes: TreeNode[]): ParentOption[] {
    const children = new Map<string | null, TreeNode[]>();
    for (const node of nodes) {
        const siblings = children.get(node.parentId) ?? [];
        siblings.push(node);
        children.set(node.parentId, siblings);
    }
    const out: ParentOption[] = [];
    const walk = (parent: string | null, depth: number) => {
        const siblings = [...(children.get(parent) ?? [])].sort((a, b) => a.position - b.position);
        for (const node of siblings) {
            out.push({ id: node.id, title: node.title || "Без назви", depth });
            walk(node.id, depth + 1);
        }
    };
    walk(null, 0);
    return out;
}

function limitWarning(count: number): string {
    return `Зображень не перенесено: ${count}. Вони лишилися посиланнями на Google.`;
}

export function DocImportDialog({ request, files, getToken, onFinished, onClose }: DocImportDialogProps) {
    const navigate = useNavigate();
    const insertMode = request.kind === "doc-insert";

    const [index, setIndex] = useState(0);
    const [phase, setPhase] = useState<"loading" | "ready" | "error" | "working">("loading");
    const [loaded, setLoaded] = useState<ConvertedDoc | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [title, setTitle] = useState("");
    const [note, setNote] = useState(true);
    const [spaces, setSpaces] = useState<SpaceDto[]>([]);
    const [spaceId, setSpaceId] = useState(request.kind === "doc-page" ? request.spaceId : "");
    const [parentId, setParentId] = useState<string | null>(request.kind === "doc-page" ? request.parentId : null);
    const [parents, setParents] = useState<ParentOption[]>([]);
    const [created, setCreated] = useState<{ id: string; title: string }[]>([]);

    const file = files[index];
    const fileLink = file.url ?? docUrl(file.id);
    const body = loaded ? withNote(loaded.markdown, note ? sourceNote(file.name, fileLink) : null) : "";

    // The document of the current step: converted once, then shown.
    useEffect(() => {
        let alive = true;
        setPhase("loading");
        setLoaded(null);
        setLoadError(null);
        setTitle(file.name);
        getToken([SCOPE_DRIVE_FILE])
            .then((token) => convertGoogleDoc(token, file))
            .then(
                (result) => {
                    if (!alive) return;
                    setLoaded(result);
                    setPhase("ready");
                },
                (error: unknown) => {
                    if (!alive) return;
                    setLoadError(describeGoogleError(error));
                    setPhase("error");
                },
            );
        return () => {
            alive = false;
        };
    }, [index]);

    // The spaces the user can create pages in.
    useEffect(() => {
        if (insertMode) return;
        let alive = true;
        api.listSpaces().then(
            (list) => {
                if (!alive) return;
                const writable = list.filter((space) => atLeast(space.level, "edit"));
                setSpaces(writable);
                setSpaceId((current) => (writable.some((space) => space.id === current) ? current : (writable[0]?.id ?? "")));
            },
            (error: unknown) => {
                if (alive) notifyError(error, "Не вдалося завантажити простори");
            },
        );
        return () => {
            alive = false;
        };
    }, [insertMode]);

    // The pages of the chosen space, for the parent select.
    useEffect(() => {
        if (insertMode || !spaceId) return;
        let alive = true;
        api.getTree(spaceId).then(
            (nodes) => {
                if (!alive) return;
                const options = flattenTree(nodes);
                setParents(options);
                setParentId((current) => (current === null || options.some((option) => option.id === current) ? current : null));
            },
            (error: unknown) => {
                if (!alive) return;
                setParents([]);
                notifyError(error, "Не вдалося завантажити сторінки простору");
            },
        );
        return () => {
            alive = false;
        };
    }, [insertMode, spaceId]);

    /** Moves on to the next document, or closes the dialog after the last one. */
    const advance = (done: { id: string; title: string }[]) => {
        if (index + 1 < files.length) {
            setCreated(done);
            setIndex(index + 1);
            return;
        }
        onFinished();
        onClose();
        if (insertMode) return;
        if (done.length === 1) navigate(`/p/${done[0].id}`);
        else if (done.length > 1) notifySuccess(`Створено сторінок: ${done.length}`, "Імпорт з Google Drive");
    };

    const createPage = async () => {
        if (!loaded || insertMode) return;
        const pageTitle = clipTitle(title);
        setPhase("working");
        try {
            const page = await api.createPage({ spaceId, parentId, title: pageTitle, contentMd: body });
            // The pictures are copied after the page exists, then the page points to the copies.
            if (loaded.images.length > 0) {
                const hosted = await rehostImages(page.id, body, loaded.images, createLimiter(IMPORT_CONCURRENCY));
                if (hosted.markdown !== body) {
                    await api.updatePage(page.id, { baseVersion: page.version, contentMd: hosted.markdown });
                }
                if (hosted.failed.length > 0) notifyWarning(limitWarning(hosted.failed.length));
            }
            advance([...created, { id: page.id, title: pageTitle }]);
        } catch (error) {
            notifyError(error, "Не вдалося створити сторінку");
            setPhase("ready");
        }
    };

    const insertDocument = async () => {
        if (!loaded || request.kind !== "doc-insert") return;
        setPhase("working");
        try {
            let markdown = body;
            if (loaded.images.length > 0) {
                if (request.pageId) {
                    const hosted = await rehostImages(request.pageId, markdown, loaded.images, createLimiter(IMPORT_CONCURRENCY));
                    markdown = hosted.markdown;
                    if (hosted.failed.length > 0) notifyWarning(limitWarning(hosted.failed.length));
                } else {
                    notifyWarning("Зображення лишилися посиланнями на Google: сторінку ще не збережено", "Зображення не перенесено");
                }
            }
            insertBlocksAtCursor(request.editor, markdownBlocks(request.editor, markdown));
            notifySuccess(`Вставлено документ «${file.name}»`, "Google Drive");
            advance(created);
        } catch (error) {
            notifyError(error, "Не вдалося вставити документ");
            setPhase("ready");
        }
    };

    const busy = phase === "working";
    const isEmpty = loaded !== null && loaded.markdown.trim() === "";
    const parentOptions = [{ value: TOP_LEVEL, label: "Верхній рівень" }, ...parents.map((option) => ({ value: option.id, label: `${"  ".repeat(option.depth)}${option.title}` }))];

    return (
        <Modal
            opened
            onClose={onClose}
            title={insertMode ? "Документ з Google Drive" : "Імпорт документа з Google Drive"}
            size="xl"
            centered
            closeOnClickOutside={!busy}
            withCloseButton={!busy} closeOnEscape={!busy}
        >
            <Stack gap="md">
                {files.length > 1 && (
                    <Text size="sm" c="var(--app-text-muted)">
                        Документ {index + 1} з {files.length}
                    </Text>
                )}

                {phase === "loading" && (
                    <Group gap="sm">
                        <Loader size="sm" />
                        <Text size="sm" c="var(--app-text-muted)">
                            Завантажуємо документ
                        </Text>
                    </Group>
                )}
                {phase === "error" && (
                    <Alert color="red" variant="light" title="Не вдалося відкрити документ">
                        {loadError}
                    </Alert>
                )}
                {loaded?.via === "html" && (
                    <Alert color="gray" variant="light">
                        Документ перенесено через HTML: деякі оформлення могли не зберегтися.
                    </Alert>
                )}

                {!insertMode && (
                    <>
                        <TextInput
                            label="Назва сторінки"
                            value={title}
                            onChange={(event) => setTitle(event.currentTarget.value)}
                            maxLength={300}
                            disabled={busy}
                            required
                        />
                        <Group grow align="flex-start">
                            <Select
                                label="Простір"
                                data={spaces.map((space) => ({ value: space.id, label: space.name }))}
                                value={spaceId || null}
                                onChange={(value) => {
                                    if (!value) return;
                                    setSpaceId(value);
                                    setParentId(null);
                                }}
                                placeholder={spaces.length === 0 ? "Немає просторів для нової сторінки" : "Оберіть простір"}
                                allowDeselect={false}
                                disabled={busy || spaces.length === 0}
                            />
                            <Select
                                label="Батьківська сторінка"
                                data={parentOptions}
                                value={parentId ?? TOP_LEVEL}
                                onChange={(value) => setParentId(value ? value : null)}
                                allowDeselect={false}
                                searchable
                                disabled={busy || !spaceId}
                            />
                        </Group>
                    </>
                )}

                <Checkbox
                    label="Додати примітку про джерело"
                    description="Перший рядок: посилання на документ у Google Drive"
                    checked={note}
                    onChange={(event) => setNote(event.currentTarget.checked)}
                    disabled={busy}
                />

                <div>
                    <Text size="sm" fw={600} mb={6}>
                        Попередній перегляд
                    </Text>
                    <div className="google-preview">
                        {loaded && !isEmpty && <RichEditor key={`${index}:${note}`} markdown={body} editable={false} />}
                        {isEmpty && (
                            <Text size="sm" c="var(--app-text-muted)" p="md">
                                Документ порожній
                            </Text>
                        )}
                    </div>
                </div>

                <Group justify="space-between" wrap="wrap" gap="sm">
                    {files.length > 1 ? (
                        <Button variant="subtle" color="gray" onClick={() => advance(created)} disabled={busy}>
                            Пропустити
                        </Button>
                    ) : (
                        <span />
                    )}
                    <Group gap="sm">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button
                            onClick={() => void (insertMode ? insertDocument() : createPage())}
                            loading={busy}
                            disabled={phase !== "ready" || (!insertMode && (title.trim() === "" || spaceId === ""))}
                        >
                            {insertMode ? "Вставити в текст" : "Створити сторінку"}
                        </Button>
                    </Group>
                </Group>
            </Stack>
        </Modal>
    );
}
