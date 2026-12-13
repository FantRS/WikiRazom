/*
 * Safe Markdown for AI answers. Builds React nodes only (no innerHTML), so model output cannot inject markup.
 * Links: http(s) and same-app paths ("/...") only; anything else is shown as plain text. Citation markers [n] become
 * chips. Tolerates half-written input while streaming: an unclosed fence, bold or link stays plain text until it closes.
 */
import { Fragment, useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";

export interface SafeMarkdownProps {
    text: string;
    /** Shows a blinking caret at the end of the text (while the answer streams). */
    caret?: boolean;
    /** Called with n when a [n] chip is clicked. Without it the chips are shown disabled. */
    onCitation?: (n: number) => void;
    /** Called when an in-app link is followed, so a host (for example the command palette) can close itself. */
    onNavigate?: () => void;
}

interface RenderContext {
    onCitation?: (n: number) => void;
    onNavigate?: () => void;
}

interface ListItem {
    /** null for a plain item; true or false for a task item. */
    checked: boolean | null;
    children: Block[];
}

type Block =
    | { kind: "heading"; level: number; text: string }
    | { kind: "paragraph"; lines: string[] }
    | { kind: "code"; lang: string; code: string }
    | { kind: "quote"; children: Block[] }
    | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
    | { kind: "rule" };

interface ListMarker {
    ordered: boolean;
    start: number;
    indent: number;
    text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const TASK = /^\[( |x|X)\]\s+(.*)$/;

/**
 * Inline tokens, in alternation order: code, link, citation, bold, italic, bare URL. Lookarounds keep snake_case and
 * arithmetic like 2*3*4 from turning into emphasis.
 */
const INLINE_SOURCE = [
    "`([^`\\n]+)`",
    "\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)",
    "\\[(\\d{1,3})\\]",
    "\\*\\*([^\\n]+?)\\*\\*",
    "__([^\\n]+?)__",
    "(?<![\\w*])\\*(?!\\s)([^*\\n]+?)(?<!\\s)\\*(?![\\w*])",
    "(?<![\\w_])_(?!\\s)([^_\\n]+?)(?<!\\s)_(?![\\w_])",
    "(https?:\\/\\/[^\\s<>()\\[\\]]+[^\\s<>()\\[\\].,;:!?\"'])",
].join("|");

/** Returns the href when it is safe to render as a link, otherwise null. */
function safeHref(href: string): string | null {
    const value = href.trim();
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) return value;
    return null;
}

function indentOf(line: string): number {
    return line.length - line.trimStart().length;
}

function stripSpaces(line: string, count: number): string {
    let index = 0;
    while (index < count && line[index] === " ") index += 1;
    return line.slice(index);
}

function matchMarker(line: string): ListMarker | null {
    const bullet = BULLET.exec(line);
    if (bullet) return { ordered: false, start: 1, indent: bullet[1].length, text: bullet[2] };
    const numbered = NUMBERED.exec(line);
    if (numbered) return { ordered: true, start: Number(numbered[2]), indent: numbered[1].length, text: numbered[3] };
    return null;
}

function startsBlock(line: string): boolean {
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || matchMarker(line) !== null;
}

function isFenceClose(line: string, marker: string): boolean {
    const trimmed = line.trim();
    return trimmed.length >= marker.length && trimmed[0] === marker[0] && /^(`+|~+)$/.test(trimmed);
}

function nextFilled(rows: string[], from: number): string | undefined {
    for (let index = from; index < rows.length; index += 1) {
        if (rows[index].trim()) return rows[index];
    }
    return undefined;
}

/**
 * Reads a list starting at `start`. Items of the same kind and indent start a new item; indented lines belong to the
 * current item (nested lists, extra paragraphs); a non-indented line right after an item continues its text.
 */
function parseList(rows: string[], start: number, first: ListMarker): { block: Block; next: number } {
    const base = first.indent;
    const isSameList = (row: string) => {
        const marker = matchMarker(row);
        return marker !== null && marker.ordered === first.ordered && marker.indent <= base + 1;
    };

    const raw: { checked: boolean | null; lines: string[] }[] = [];
    let index = start;
    let previousBlank = false;

    while (index < rows.length) {
        const row = rows[index];
        const marker = matchMarker(row);

        if (isSameList(row) && marker) {
            const task = TASK.exec(marker.text);
            raw.push({ checked: task ? task[1].toLowerCase() === "x" : null, lines: [task ? task[2] : marker.text] });
            previousBlank = false;
            index += 1;
            continue;
        }

        if (!row.trim()) {
            const after = nextFilled(rows, index + 1);
            if (after === undefined || !(indentOf(after) > base || isSameList(after))) break;
            raw[raw.length - 1].lines.push("");
            previousBlank = true;
            index += 1;
            continue;
        }

        if (indentOf(row) > base) {
            raw[raw.length - 1].lines.push(stripSpaces(row, base + 2));
            previousBlank = false;
            index += 1;
            continue;
        }

        if (!marker && !previousBlank) {
            raw[raw.length - 1].lines.push(row.trim());
            index += 1;
            continue;
        }

        break;
    }

    const items: ListItem[] = raw.map((item) => ({ checked: item.checked, children: parseBlocks(item.lines.join("\n")) }));
    return { block: { kind: "list", ordered: first.ordered, start: first.start, items }, next: index };
}

/** Block-level parser. Never throws; malformed or unfinished input becomes ordinary paragraphs. */
function parseBlocks(source: string): Block[] {
    const rows = source.replace(/\r\n?/g, "\n").split("\n");
    const blocks: Block[] = [];
    let index = 0;

    while (index < rows.length) {
        const line = rows[index];

        if (!line.trim()) {
            index += 1;
            continue;
        }

        const fence = FENCE.exec(line);
        if (fence) {
            const marker = fence[1];
            const code: string[] = [];
            index += 1;
            while (index < rows.length && !isFenceClose(rows[index], marker)) {
                code.push(rows[index]);
                index += 1;
            }
            index += 1; // the closing fence; past the end while the answer is still streaming
            blocks.push({ kind: "code", lang: fence[2] ?? "", code: code.join("\n") });
            continue;
        }

        const heading = HEADING.exec(line);
        if (heading) {
            blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
            index += 1;
            continue;
        }

        if (RULE.test(line)) {
            blocks.push({ kind: "rule" });
            index += 1;
            continue;
        }

        if (QUOTE.test(line)) {
            const inner: string[] = [];
            while (index < rows.length) {
                const quote = QUOTE.exec(rows[index]);
                if (!quote) break;
                inner.push(quote[1]);
                index += 1;
            }
            blocks.push({ kind: "quote", children: parseBlocks(inner.join("\n")) });
            continue;
        }

        const marker = matchMarker(line);
        if (marker) {
            const list = parseList(rows, index, marker);
            blocks.push(list.block);
            index = list.next;
            continue;
        }

        const paragraph: string[] = [line.trim()];
        index += 1;
        while (index < rows.length && rows[index].trim() && !startsBlock(rows[index])) {
            paragraph.push(rows[index].trim());
            index += 1;
        }
        blocks.push({ kind: "paragraph", lines: paragraph });
    }

    return blocks;
}

function renderLink(label: string, href: string, key: string, context: RenderContext): ReactNode {
    const target = safeHref(href);
    if (!target) return <Fragment key={key}>{label}</Fragment>;
    if (target.startsWith("/")) {
        return (
            <Link key={key} to={target} className="ai-md-link" onClick={context.onNavigate}>
                {label}
            </Link>
        );
    }
    return (
        <a key={key} href={target} target="_blank" rel="noopener noreferrer" className="ai-md-link">
            {label}
        </a>
    );
}

function renderCitation(n: number, key: string, context: RenderContext): ReactNode {
    const { onCitation } = context;
    return (
        <button
            key={key}
            type="button"
            className="ai-cite"
            onClick={onCitation ? () => onCitation(n) : undefined}
            disabled={!onCitation}
            aria-label={`Джерело ${n}`}
            title={`Джерело ${n}`}
        >
            {n}
        </button>
    );
}

/** Inline parser: splits text into plain strings and React elements. Unmatched markers stay as text. */
function renderInline(text: string, context: RenderContext, key: string): ReactNode[] {
    const nodes: ReactNode[] = [];
    const pattern = new RegExp(INLINE_SOURCE, "g");
    let cursor = 0;
    let count = 0;

    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match.index > cursor) nodes.push(text.slice(cursor, match.index));

        const id = `${key}-${count}`;
        count += 1;
        const groups: (string | undefined)[] = Array.from(match);
        const [whole = "", code, label, href, cite, boldStar, boldUnder, italicStar, italicUnder, url] = groups;

        if (code !== undefined) {
            nodes.push(
                <code key={id} className="ai-md-inline-code">
                    {code}
                </code>,
            );
        } else if (label !== undefined) {
            nodes.push(renderLink(label, href ?? "", id, context));
        } else if (cite !== undefined) {
            nodes.push(renderCitation(Number(cite), id, context));
        } else if (boldStar !== undefined || boldUnder !== undefined) {
            nodes.push(<strong key={id}>{renderInline(boldStar ?? boldUnder ?? "", context, id)}</strong>);
        } else if (italicStar !== undefined || italicUnder !== undefined) {
            nodes.push(<em key={id}>{renderInline(italicStar ?? italicUnder ?? "", context, id)}</em>);
        } else if (url !== undefined) {
            nodes.push(renderLink(url, url, id, context));
        } else {
            nodes.push(whole);
        }

        cursor = match.index + whole.length;
    }

    if (cursor < text.length) nodes.push(text.slice(cursor));
    return nodes;
}

function renderBlock(block: Block, context: RenderContext, key: string, trailing?: ReactNode): ReactNode {
    switch (block.kind) {
        case "heading": {
            const Tag = block.level <= 2 ? "h3" : "h4";
            return (
                <Tag key={key} className="ai-md-heading">
                    {renderInline(block.text, context, key)}
                </Tag>
            );
        }
        case "paragraph":
            return (
                <p key={key} className="ai-md-p">
                    {block.lines.map((line, index) => (
                        <Fragment key={index}>
                            {index > 0 && <br />}
                            {renderInline(line, context, `${key}-${index}`)}
                        </Fragment>
                    ))}
                    {trailing}
                </p>
            );
        case "code":
            return (
                <div key={key} className="ai-md-code">
                    {block.lang && <div className="ai-md-code-lang">{block.lang}</div>}
                    <pre>
                        <code>{block.code}</code>
                    </pre>
                </div>
            );
        case "quote":
            return (
                <blockquote key={key} className="ai-md-quote">
                    {renderBlocks(block.children, context, `${key}-q`)}
                </blockquote>
            );
        case "list": {
            const isTask = block.items.some((item) => item.checked !== null);
            const className = `ai-md-list${isTask ? " is-task" : ""}`;
            const items = block.items.map((item, index) => (
                <li key={index} className={item.checked === null ? undefined : "ai-md-task"}>
                    {item.checked !== null && (
                        <input
                            type="checkbox"
                            className="ai-md-check"
                            checked={item.checked}
                            readOnly
                            disabled
                            aria-label={item.checked ? "Виконано" : "Не виконано"}
                        />
                    )}
                    {renderBlocks(item.children, context, `${key}-${index}`)}
                </li>
            ));
            return block.ordered ? (
                <ol key={key} className={className} start={block.start}>
                    {items}
                </ol>
            ) : (
                <ul key={key} className={className}>
                    {items}
                </ul>
            );
        }
        case "rule":
            return <hr key={key} className="ai-md-rule" />;
    }
}

function renderBlocks(blocks: Block[], context: RenderContext, prefix: string, trailing?: ReactNode): ReactNode[] {
    return blocks.map((block, index) =>
        renderBlock(block, context, `${prefix}${index}`, index === blocks.length - 1 ? trailing : undefined),
    );
}

export function SafeMarkdown({ text, caret = false, onCitation, onNavigate }: SafeMarkdownProps) {
    const blocks = useMemo(() => parseBlocks(text), [text]);
    const context: RenderContext = { onCitation, onNavigate };
    const caretNode = caret ? <span className="ai-caret" aria-hidden="true" /> : null;
    // The caret sits at the end of a trailing paragraph; after a code block or list it gets its own line.
    const caretInParagraph = blocks[blocks.length - 1]?.kind === "paragraph";

    return (
        <div className="ai-md">
            {renderBlocks(blocks, context, "b", caretInParagraph ? caretNode : undefined)}
            {caretNode && !caretInParagraph && caretNode}
        </div>
    );
}
