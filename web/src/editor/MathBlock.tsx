/*
 * Formula block (```math): a display formula rendered by KaTeX, with its TeX source in an inline editor in edit mode.
 * KaTeX and its stylesheet load the first time a formula is shown.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Skeleton, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { renderSanitized } from "./sanitize";

export const DEFAULT_MATH_SOURCE = "\\int_0^1 x^2\\,dx = \\frac{1}{3}";

type KatexModule = typeof import("katex").default;

let katexLoader: Promise<KatexModule> | null = null;

/** Loads KaTeX and its CSS once. The CSS is imported lazily, so the editor bundle does not carry it. */
function loadKatex(): Promise<KatexModule> {
    if (!katexLoader) {
        katexLoader = Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([module]) => module.default);
        katexLoader.catch(() => {
            katexLoader = null;
        });
    }
    return katexLoader;
}

/** Events a textarea inside a block must not pass on: the editor would otherwise treat them as its own typing. */
const EDITOR_EVENTS = [
    "keydown",
    "keyup",
    "keypress",
    "beforeinput",
    "input",
    "paste",
    "cut",
    "copy",
    "compositionstart",
    "compositionupdate",
    "compositionend",
    "mousedown",
    "mouseup",
    "click",
    "dragstart",
] as const;

/** Keeps the editor from handling the keys typed in a textarea nested in a block (native listeners, so it runs first). */
function useIsolatedEvents(ref: RefObject<HTMLElement | null>) {
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        const stop = (event: Event) => event.stopPropagation();
        for (const type of EDITOR_EVENTS) element.addEventListener(type, stop);
        return () => {
            for (const type of EDITOR_EVENTS) element.removeEventListener(type, stop);
        };
    }, [ref]);
}

type Rendered = { status: "loading" } | { status: "ready"; html: string } | { status: "error"; message: string };

/** The formula as HTML. Invalid TeX is shown in red by KaTeX itself (throwOnError is off); trust stays off. */
export function useFormula(source: string): Rendered {
    const [state, setState] = useState<Rendered>({ status: "loading" });
    useEffect(() => {
        let cancelled = false;
        loadKatex()
            .then((katex) => {
                if (cancelled) return;
                if (!source.trim()) {
                    setState({ status: "ready", html: "" });
                    return;
                }
                const html = katex.renderToString(source, { displayMode: true, throwOnError: false, trust: false });
                setState({ status: "ready", html });
            })
            .catch((error: unknown) => {
                if (!cancelled) setState({ status: "error", message: error instanceof Error ? error.message : "Не вдалося завантажити формули" });
            });
        return () => {
            cancelled = true;
        };
    }, [source]);
    return state;
}

function FormulaPreview({ source }: { source: string }) {
    const debounced = useDebouncedValue(source, 120)[0];
    const state = useFormula(debounced);
    const renderRef = useRef<HTMLDivElement>(null);

    // KaTeX output is sanitised by DOMPurify and inserted as a DOM fragment (see sanitize.ts).
    useEffect(() => {
        const element = renderRef.current;
        if (!element) return;
        if (state.status === "ready") renderSanitized(element, state.html, "katex");
        else element.replaceChildren();
    }, [state, debounced]);

    if (state.status === "loading") return <Skeleton height={48} radius="md" />;
    if (state.status === "error") return <Text size="sm" c="red">{state.message}</Text>;
    if (!debounced.trim()) return <Text size="sm" c="var(--app-text-faint)">Порожня формула: введіть вираз TeX</Text>;
    return <div ref={renderRef} className="editor-math-render" />;
}

export interface MathBlockViewProps {
    source: string;
    /** Set in edit mode; without it the block is read-only and the source is not shown. */
    onChange?: (source: string) => void;
}

export function MathBlockView({ source, onChange }: MathBlockViewProps) {
    const [draft, setDraft] = useState(source);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    useIsolatedEvents(textareaRef);

    // Undo or a change from elsewhere replaces the stored source; the textarea follows it.
    useEffect(() => {
        setDraft(source);
    }, [source]);

    return (
        <div className="editor-block editor-math-block" contentEditable={false}>
            <div className="editor-math-stage">
                <FormulaPreview source={draft} />
            </div>
            {onChange && (
                <div className="editor-math-source">
                    <span className="editor-math-caption" aria-hidden="true">
                        Формула
                    </span>
                    <label className="editor-math-label">
                        <span className="editor-visually-hidden">Формула у TeX</span>
                        <textarea
                            ref={textareaRef}
                            className="editor-math-input"
                            value={draft}
                            spellCheck={false}
                            rows={Math.min(6, Math.max(1, draft.split("\n").length))}
                            placeholder="TeX, наприклад: \frac{a}{b} або \sum_{i=1}^{n} i"
                            onChange={(event) => {
                                setDraft(event.currentTarget.value);
                                onChange(event.currentTarget.value);
                            }}
                        />
                    </label>
                </div>
            )}
        </div>
    );
}

export interface MathBlockNodeProps {
    block: { id: string; props: { source: string } };
    editor: BlockNoteEditor<any, any, any>;
}

/** Formula block node: read-only in read mode; in edit mode the TeX source is editable below the rendered formula. */
export function MathBlockNode({ block, editor }: MathBlockNodeProps) {
    const editable = editor.isEditable;
    return (
        <MathBlockView
            source={block.props.source}
            onChange={editable ? (source) => editor.updateBlock(block.id, { props: { source } }) : undefined}
        />
    );
}
