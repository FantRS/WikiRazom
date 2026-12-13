/*
 * Diagram block (```mermaid): the rendered diagram, a full-screen view with zoom, and the source editor modal with a
 * live preview and a template gallery. A diagram that does not parse shows its source and the parser's message.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { useEffect, useRef, useState } from "react";
import { Button, Group, Modal, SimpleGrid, Skeleton, Stack, Text, Textarea, UnstyledButton, useComputedColorScheme } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconAlertTriangle, IconArrowsMaximize, IconPencil } from "@tabler/icons-react";
import { DEFAULT_MERMAID_SOURCE, MERMAID_TEMPLATES } from "./mermaidTemplates";
import { describeMermaidError, renderMermaid } from "./mermaidRender";
import { renderSanitized } from "./sanitize";
import { DiagramViewport } from "./DiagramViewport";

type PreviewState = { status: "loading" } | { status: "ready"; svg: string } | { status: "error"; message: string };

/** Renders a diagram source and keeps the last successful result while the next one renders. */
function useMermaid(source: string, dark: boolean): PreviewState {
    const [state, setState] = useState<PreviewState>({ status: "loading" });
    useEffect(() => {
        let cancelled = false;
        if (!source.trim()) {
            setState({ status: "error", message: "Порожня діаграма: введіть код Mermaid" });
            return;
        }
        setState((current) => (current.status === "ready" ? current : { status: "loading" }));
        renderMermaid(source, dark)
            .then((svg) => {
                if (!cancelled) setState({ status: "ready", svg });
            })
            .catch((error: unknown) => {
                if (!cancelled) setState({ status: "error", message: describeMermaidError(error) });
            });
        return () => {
            cancelled = true;
        };
    }, [source, dark]);
    return state;
}

function DiagramError({ source, message }: { source: string; message: string }) {
    return (
        <div className="editor-diagram-error" role="alert">
            <Group gap={8} wrap="nowrap" align="flex-start">
                <IconAlertTriangle size={18} className="editor-diagram-error-icon" />
                <Stack gap={4} miw={0}>
                    <Text size="sm" fw={600}>
                        Не вдалося побудувати діаграму
                    </Text>
                    <Text size="xs" c="var(--app-text-muted)" className="editor-diagram-error-message">
                        {message}
                    </Text>
                </Stack>
            </Group>
            <pre className="editor-diagram-source">{source}</pre>
        </div>
    );
}

/**
 * Hands the diagram its natural drawing width (the viewBox width, in px). CSS then keeps the drawing at that size and
 * centres it, inside a box that is at least 640px wide; the SVG is never stretched to fill the card.
 */
function fitDiagram(stage: HTMLElement): void {
    const svg = stage.querySelector("svg");
    if (!svg) return;
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    const parts = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
    const width = parts.length === 4 ? parts[2] : NaN;
    if (Number.isFinite(width) && width > 0) svg.style.setProperty("--diagram-width", `${Math.round(width)}px`);
}

/** The rendered diagram or its error. Used by the block, the full-screen view and the editor's preview. */
export function MermaidPreview({ source }: { source: string }) {
    const scheme = useComputedColorScheme("light");
    const state = useMermaid(source, scheme === "dark");
    const stageRef = useRef<HTMLDivElement>(null);

    // The SVG is sanitised by DOMPurify and inserted as a DOM fragment (see sanitize.ts); Mermaid runs in strict mode too.
    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        if (state.status === "ready") {
            renderSanitized(stage, state.svg, "svg");
            fitDiagram(stage);
        } else stage.replaceChildren();
    }, [state]);

    if (state.status === "error") return <DiagramError source={source} message={state.message} />;
    return (
        <>
            {state.status === "loading" && <Skeleton height={160} radius="md" aria-label="Діаграма завантажується" />}
            <div ref={stageRef} className="editor-diagram-svg" hidden={state.status !== "ready"} />
        </>
    );
}

/** Full-screen view of a diagram: pan and zoom surface, opened from the block's "Розгорнути" button. */
function DiagramFullscreen({ source, opened, onClose }: { source: string; opened: boolean; onClose: () => void }) {
    return (
        <Modal opened={opened} onClose={onClose} title="Діаграма" size="100%" fullScreen>
            {opened && (
                <DiagramViewport label="Діаграма: перетягніть, щоб пересунути, колесо миші для масштабу">
                    <MermaidPreview source={source} />
                </DiagramViewport>
            )}
        </Modal>
    );
}

export interface MermaidBlockViewProps {
    source: string;
    onEdit: () => void;
}

/**
 * The diagram in the document: centred, at most 520 px high, and at least 640 px wide (it scrolls sideways on narrow
 * screens). "Розгорнути" opens it full screen; edit mode also has the edit button, shown on hover.
 */
export function MermaidBlockView({ source, onEdit }: MermaidBlockViewProps) {
    const [fullscreen, setFullscreen] = useState(false);
    return (
        <div className="editor-block editor-diagram-block" contentEditable={false}>
            <div className="editor-diagram-stage">
                <MermaidPreview source={source} />
            </div>
            <div className="editor-diagram-foot">
                <Button variant="default" size="xs" leftSection={<IconArrowsMaximize size={14} />} onClick={() => setFullscreen(true)}>
                    Розгорнути
                </Button>
            </div>
            <div className="editor-block-tools">
                <Button className="editor-block-edit" variant="default" size="xs" leftSection={<IconPencil size={14} />} onClick={onEdit}>
                    Редагувати діаграму
                </Button>
            </div>
            <DiagramFullscreen source={source} opened={fullscreen} onClose={() => setFullscreen(false)} />
        </div>
    );
}

/** Templates that replace the code in the editor. The first one matches the default of a new diagram. */
function TemplateGallery({ onPick }: { onPick: (source: string) => void }) {
    return (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing={8} aria-label="Шаблони діаграм">
            {MERMAID_TEMPLATES.map((template) => (
                <UnstyledButton key={template.id} className="editor-template" onClick={() => onPick(template.source)}>
                    <Text size="sm" fw={600}>
                        {template.title}
                    </Text>
                    <Text size="xs" c="var(--app-text-faint)">
                        {template.kind}
                    </Text>
                </UnstyledButton>
            ))}
        </SimpleGrid>
    );
}

export interface MermaidEditorProps {
    opened: boolean;
    source: string;
    onClose: () => void;
    onSave: (source: string) => void;
}

/** Modal with the code of a diagram, a live preview and the template gallery. */
export function MermaidEditor({ opened, source, onClose, onSave }: MermaidEditorProps) {
    return (
        <Modal opened={opened} onClose={onClose} title="Редагування діаграми" size="xl" centered>
            {opened && <MermaidEditorForm initial={source || DEFAULT_MERMAID_SOURCE} onClose={onClose} onSave={onSave} />}
        </Modal>
    );
}

function MermaidEditorForm({ initial, onClose, onSave }: { initial: string; onClose: () => void; onSave: (source: string) => void }) {
    const [code, setCode] = useState(initial);
    const [debounced] = useDebouncedValue(code, 300);
    const trimmed = code.trim();

    return (
        <Stack gap="md">
            <TemplateGallery onPick={setCode} />
            <div className="editor-mermaid-form">
                <div className="editor-mermaid-code">
                    <Textarea
                        label="Код діаграми (Mermaid)"
                        value={code}
                        onChange={(event) => setCode(event.currentTarget.value)}
                        autosize
                        minRows={12}
                        maxRows={24}
                        spellCheck={false}
                        classNames={{ input: "editor-code-input" }}
                        styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)", fontSize: 13 } }}
                    />
                </div>
                <div className="editor-mermaid-preview">
                    <Text component="div" size="sm" fw={600} mb={8}>
                        Попередній перегляд
                    </Text>
                    <div className="editor-mermaid-preview-frame">
                        {trimmed === debounced.trim() ? <MermaidPreview source={debounced} /> : <Skeleton height={120} radius="md" />}
                    </div>
                </div>
            </div>
            <Group justify="flex-end" gap={8}>
                <Button variant="default" onClick={onClose}>
                    Скасувати
                </Button>
                <Button onClick={() => onSave(code.trim() ? code : DEFAULT_MERMAID_SOURCE)} disabled={!trimmed}>
                    Зберегти діаграму
                </Button>
            </Group>
        </Stack>
    );
}

export interface MermaidBlockNodeProps {
    block: { id: string; props: { source: string } };
    editor: BlockNoteEditor<any, any, any>;
}

/** Diagram block node: the view plus the source editor modal, which opens from the block's edit button. */
export function MermaidBlockNode({ block, editor }: MermaidBlockNodeProps) {
    const [editing, setEditing] = useState(false);
    return (
        <>
            <MermaidBlockView source={block.props.source} onEdit={() => setEditing(true)} />
            <MermaidEditor
                opened={editing}
                source={block.props.source}
                onClose={() => setEditing(false)}
                onSave={(source) => {
                    editor.updateBlock(block.id, { props: { source } });
                    setEditing(false);
                }}
            />
        </>
    );
}
