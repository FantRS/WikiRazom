/*
 * Code block: BlockNote's own codeBlock node (same type, same Markdown fences) with the wiki's node view. The view adds
 * a header strip (language on the left, a copy button on the right) around the stock <pre><code>. Highlighting is the
 * editor extension from @blocknote/code-block: it reads the `highlight` meta of this spec, so it stays on.
 *
 * Plain TypeScript with DOM calls only (no React): ProseMirror owns the code text, and the header is outside contentDOM.
 */
import {
    createBlockSpec,
    createCodeBlockConfig,
    createExtension,
    createPreCode,
    parsePreCode,
    parsePreCodeContent,
    type BlockNoteEditor,
} from "@blocknote/core";
import { notifyError, notifySuccess } from "../notify";

type AnyEditor = BlockNoteEditor<any, any, any>;

/** Languages the editor offers. Highlighting goes to Shiki, which resolves the same names and aliases. */
export const CODE_LANGUAGES: readonly { id: string; name: string; aliases?: readonly string[] }[] = [
    { id: "text", name: "Текст", aliases: ["plaintext", "plain", "txt"] },
    { id: "javascript", name: "JavaScript", aliases: ["js"] },
    { id: "typescript", name: "TypeScript", aliases: ["ts"] },
    { id: "json", name: "JSON" },
    { id: "bash", name: "Bash", aliases: ["sh", "shell", "shellscript", "zsh"] },
    { id: "sql", name: "SQL" },
    { id: "python", name: "Python", aliases: ["py"] },
    { id: "go", name: "Go", aliases: ["golang"] },
    { id: "java", name: "Java" },
    { id: "yaml", name: "YAML", aliases: ["yml"] },
    { id: "markdown", name: "Markdown", aliases: ["md"] },
    { id: "html", name: "HTML" },
    { id: "css", name: "CSS" },
];

/**
 * The canonical id of a language name or alias ("ts" -> "typescript"). Unknown names are kept as they are, so a fence
 * with a language the list does not know still round-trips unchanged; an empty name is plain text.
 */
export function resolveLanguage(value: string | undefined): string {
    const wanted = (value ?? "").trim();
    if (!wanted) return "text";
    const lower = wanted.toLowerCase();
    const match = CODE_LANGUAGES.find((language) => language.id === lower || language.aliases?.includes(lower));
    return match ? match.id : wanted;
}

/** Display name of a language id; unknown ids are shown as they are. */
export function languageName(id: string): string {
    return CODE_LANGUAGES.find((language) => language.id === id)?.name ?? id;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const COPY_PATHS = [
    "M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z",
    "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1",
];
const CHECK_PATHS = ["M5 12l5 5l10 -10"];
const COPIED_MS = 1600;

/** A 16px outline icon (Tabler geometry) built with DOM calls. */
function outlineIcon(paths: readonly string[]): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const d of paths) {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
    }
    return svg;
}

/** Copies text; falls back to a hidden textarea where the async clipboard API is refused. */
async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
    }
}

/** Keys and pointer events that the header handles itself: ProseMirror must not treat them as typing or selection. */
const HEADER_EVENTS = ["keydown", "keyup", "keypress", "beforeinput", "input", "mousedown", "mouseup", "click", "dragstart", "paste", "cut", "copy"] as const;

interface CodeBlockNode {
    id: string;
    props: { language?: string };
}

/** The header's language control: a select while editing, the name otherwise. */
function languageControl(block: CodeBlockNode, editor: AnyEditor): { element: HTMLElement; sync: (id: string) => void } {
    if (!editor.isEditable) {
        const label = document.createElement("span");
        label.className = "editor-code-lang";
        label.textContent = languageName(resolveLanguage(block.props.language));
        return {
            element: label,
            sync: (id) => {
                label.textContent = languageName(id);
            },
        };
    }

    const select = document.createElement("select");
    select.className = "editor-code-select";
    select.setAttribute("aria-label", "Мова коду");
    for (const language of CODE_LANGUAGES) {
        const option = document.createElement("option");
        option.value = language.id;
        option.textContent = language.name;
        select.appendChild(option);
    }
    // A language the list does not know (from Markdown) is shown under its own name, so nothing is silently replaced.
    const show = (id: string) => {
        select.querySelectorAll("option[data-extra]").forEach((option) => option.remove());
        if (!CODE_LANGUAGES.some((language) => language.id === id)) {
            const extra = document.createElement("option");
            extra.value = id;
            extra.textContent = id;
            extra.setAttribute("data-extra", "");
            select.appendChild(extra);
        }
        select.value = id;
    };
    show(resolveLanguage(block.props.language));
    select.addEventListener("change", () => {
        if (editor.isEditable) editor.updateBlock(block.id, { props: { language: select.value } });
    });
    return { element: select, sync: show };
}

/** The copy button: icon only, a CSS tooltip, and a success state that lasts a moment. */
function copyButton(pre: HTMLElement): { element: HTMLButtonElement; dispose: () => void } {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "editor-code-copy";
    button.setAttribute("aria-label", "Копіювати код");
    button.setAttribute("data-tip", "Копіювати");
    button.appendChild(outlineIcon(COPY_PATHS));

    let timer = 0;
    const reset = () => {
        button.removeAttribute("data-copied");
        button.setAttribute("data-tip", "Копіювати");
        button.setAttribute("aria-label", "Копіювати код");
        button.replaceChildren(outlineIcon(COPY_PATHS));
    };
    // The selection in the document stays where it is while the button is pressed.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", async () => {
        const ok = await copyText(pre.textContent ?? "");
        if (!ok) {
            notifyError(new Error("Виділіть код мишею і скопіюйте його вручну"), "Не вдалося скопіювати");
            return;
        }
        window.clearTimeout(timer);
        button.setAttribute("data-copied", "true");
        button.setAttribute("data-tip", "Скопійовано");
        button.setAttribute("aria-label", "Скопійовано");
        button.replaceChildren(outlineIcon(CHECK_PATHS));
        timer = window.setTimeout(reset, COPIED_MS);
        notifySuccess("Код у буфері обміну", "Скопійовано");
    });
    return {
        element: button,
        dispose: () => window.clearTimeout(timer),
    };
}

function renderCodeBlock(block: CodeBlockNode, editor: AnyEditor) {
    const { dom: pre, contentDOM } = createPreCode(block as unknown as Parameters<typeof createPreCode>[0]);
    pre.classList.add("editor-code-pre");

    const wrapper = document.createElement("div");
    wrapper.className = "editor-code";

    const head = document.createElement("div");
    head.className = "editor-code-head";
    head.contentEditable = "false";
    for (const type of HEADER_EVENTS) head.addEventListener(type, (event) => event.stopPropagation());

    const language = languageControl(block, editor);
    const copy = copyButton(pre);
    head.append(language.element, copy.element);
    wrapper.append(head, pre);
    wrapper.dataset.language = resolveLanguage(block.props.language);

    return {
        dom: wrapper,
        contentDOM,
        // Mutations in the header are not document changes; only the code text is ProseMirror's business.
        ignoreMutation: (mutation: { type: string; target: Node }) => mutation.type !== "selection" && !contentDOM.contains(mutation.target),
        // Undo or a change from elsewhere: the header follows the node instead of being rebuilt.
        update: (node: { type: { name: string }; attrs: { language?: string } }) => {
            if (node.type.name !== "codeBlock") return false;
            const id = resolveLanguage(node.attrs.language);
            language.sync(id);
            wrapper.dataset.language = id;
            return true;
        },
        destroy: () => copy.dispose(),
    };
}

/** Editing keys of the code block: Tab indents, Enter adds a line (two empty lines leave the block), Shift+Enter leaves it. */
const codeBlockKeys = createExtension({
    key: "wikirazom-code-block-keys",
    keyboardShortcuts: {
        Delete: ({ editor }: { editor: AnyEditor }) =>
            editor.transact((tr) => {
                const { block } = editor.getTextCursorPosition();
                if (block.type !== "codeBlock") return false;
                const { $from } = tr.selection;
                if ($from.parent.textContent) return false;
                editor.removeBlocks([block]);
                return true;
            }),
        Tab: ({ editor }: { editor: AnyEditor }) =>
            editor.transact((tr) => {
                const { block } = editor.getTextCursorPosition();
                if (block.type !== "codeBlock") return false;
                tr.insertText("  ");
                return true;
            }),
        Enter: ({ editor }: { editor: AnyEditor }) =>
            editor.transact((tr) => {
                const { block, nextBlock } = editor.getTextCursorPosition();
                if (block.type !== "codeBlock") return false;
                const { $from } = tr.selection;
                const atEnd = $from.parentOffset === $from.parent.nodeSize - 2;
                if (atEnd && $from.parent.textContent.endsWith("\n\n")) {
                    tr.delete($from.pos - 2, $from.pos);
                    if (nextBlock) {
                        editor.setTextCursorPosition(nextBlock, "start");
                        return true;
                    }
                    const [inserted] = editor.insertBlocks([{ type: "paragraph" }], block, "after");
                    editor.setTextCursorPosition(inserted, "start");
                    return true;
                }
                tr.insertText("\n");
                return true;
            }),
        "Shift-Enter": ({ editor }: { editor: AnyEditor }) =>
            editor.transact(() => {
                const { block } = editor.getTextCursorPosition();
                if (block.type !== "codeBlock") return false;
                const [inserted] = editor.insertBlocks([{ type: "paragraph" }], block, "after");
                editor.setTextCursorPosition(inserted, "start");
                return true;
            }),
    },
    inputRules: [
        {
            find: /^```(.*?)\s$/,
            replace: ({ match }: { match: RegExpMatchArray }) => ({
                type: "codeBlock",
                props: { language: resolveLanguage(match[1]) },
                content: [],
            }),
        },
    ],
});

/** The codeBlock spec of the editor: stock config and Markdown behaviour, the wiki's node view. */
export const codeBlockSpec = createBlockSpec(
    createCodeBlockConfig({ defaultLanguage: "text" }),
    {
        meta: {
            code: true,
            defining: true,
            isolating: false,
            highlight: (block: { props: { language?: string } }) => block.props.language,
        },
        parse: parsePreCode,
        parseContent: (context: Parameters<typeof parsePreCodeContent>[0]) => parsePreCodeContent(context, "codeBlock"),
        render: (block: CodeBlockNode, editor: AnyEditor) => renderCodeBlock(block, editor),
        toExternalHTML: (block: Parameters<typeof createPreCode>[0]) => createPreCode(block),
    } as any,
    [codeBlockKeys],
);
