/**
 * Markdown builders for the rich blocks the editor renders: mermaid and math fences, GitHub callouts, pipe tables and
 * checklists. Pure. Each builder returns Markdown text; the caller decides where it goes.
 */
import { badRequest } from "../types.js";
import { isFenceLine } from "./markdown-scan.js";

export const MERMAID_MAX_BYTES = 20 * 1024;
export const MATH_MAX_CHARS = 10_000;

/** Diagram keywords Mermaid starts a source with. The first meaningful line must begin with one of them. */
export const MERMAID_TYPES = [
    "flowchart",
    "graph",
    "sequenceDiagram",
    "gantt",
    "mindmap",
    "timeline",
    "erDiagram",
    "classDiagram",
    "stateDiagram",
    "stateDiagram-v2",
    "pie",
    "journey",
    "gitGraph",
    "quadrantChart",
    "requirementDiagram",
    "C4Context",
    "C4Container",
    "C4Component",
    "C4Dynamic",
    "C4Deployment",
    "sankey-beta",
    "xychart-beta",
    "block-beta",
    "architecture-beta",
] as const;

/** Problems with a mermaid source, in Ukrainian. Empty when the source can be stored. */
export function mermaidProblems(source: string): string[] {
    const problems: string[] = [];
    const bytes = Buffer.byteLength(source, "utf8");
    if (bytes > MERMAID_MAX_BYTES) problems.push(`Діаграма завелика: ${bytes} байт, ліміт ${MERMAID_MAX_BYTES}`);
    // A fence line inside the source would close the ```mermaid block early and leave the rest of the page inside a new one.
    if (source.split("\n").some(isFenceLine)) problems.push("Діаграма не може містити рядків-огорож (```)");
    const first = source
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line !== "" && !line.startsWith("%%"));
    if (!first) {
        problems.push("Джерело діаграми порожнє");
        return problems;
    }
    const keyword = first.split(/\s+/)[0];
    if (!(MERMAID_TYPES as readonly string[]).includes(keyword)) {
        problems.push(`Невідомий тип діаграми «${keyword}» у першому рядку; очікується, наприклад, flowchart, sequenceDiagram, gantt, mindmap, timeline, erDiagram`);
    }
    return problems;
}

/** Problems with a TeX source: length, nested fences and balanced braces (escaped \{ and \} do not count). */
export function mathProblems(tex: string): string[] {
    const problems: string[] = [];
    if (!tex.trim()) problems.push("Формула порожня");
    if (tex.length > MATH_MAX_CHARS) problems.push(`Формула завелика: ${tex.length} символів, ліміт ${MATH_MAX_CHARS}`);
    if (tex.split("\n").some(isFenceLine)) problems.push("Формула не може містити рядків-огорож (```)");
    let depth = 0;
    for (let i = 0; i < tex.length; i++) {
        if (tex[i] === "\\") {
            i++;
            continue;
        }
        if (tex[i] === "{") depth++;
        else if (tex[i] === "}") depth--;
        if (depth < 0) break;
    }
    if (depth !== 0) problems.push("Незбалансовані фігурні дужки {}");
    return problems;
}

/** A fenced code block whose fence is longer than any backtick run in the source, so the source cannot close it. */
export function codeFence(language: string, source: string): string {
    const longest = Math.max(0, ...(source.match(/`+/g) ?? []).map((run) => run.length));
    const marks = "`".repeat(Math.max(3, longest + 1));
    return `${marks}${language}\n${source.replace(/\n+$/, "")}\n${marks}`;
}

export function mermaidFence(source: string): string {
    const problems = mermaidProblems(source);
    if (problems.length) throw badRequest(problems.join("; "));
    return codeFence("mermaid", source.trim());
}

export function mathFence(tex: string): string {
    const problems = mathProblems(tex);
    if (problems.length) throw badRequest(problems.join("; "));
    return codeFence("math", tex.trim());
}

export const CALLOUT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;

/** A GitHub-style callout: "> [!TYPE]" then every body line quoted. An optional title becomes the first bold line. */
export function calloutBlock(kind: (typeof CALLOUT_KINDS)[number], body: string, title?: string): string {
    const lines = body.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
    if (title !== undefined && title.trim()) {
        lines.unshift(`**${title.replace(/[\r\n]+/g, " ").trim()}**`, "");
    }
    const quoted = lines.map((line) => (line.trim() === "" ? ">" : `> ${line.replace(/\s+$/, "")}`));
    return [`> [!${kind.toUpperCase()}]`, ...quoted].join("\n");
}

export type ColumnAlign = "left" | "center" | "right";

const escapeCell = (value: string): string => value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();

/** A GFM pipe table. Pipes inside cells are escaped; every row must have as many cells as there are headers. */
export function tableBlock(headers: readonly string[], rows: readonly (readonly string[])[], align?: readonly ColumnAlign[]): string {
    if (!headers.length) throw badRequest("Таблиця має мати хоча б один заголовок");
    rows.forEach((row, index) => {
        if (row.length !== headers.length) {
            throw badRequest(`Рядок ${index + 1} має ${row.length} клітинок, а заголовків ${headers.length}`);
        }
    });
    const marker = (column: number): string => {
        switch (align?.[column]) {
            case "center":
                return ":---:";
            case "right":
                return "---:";
            case "left":
                return ":---";
            default:
                return "---";
        }
    };
    const line = (cells: readonly string[]): string => `| ${cells.map(escapeCell).join(" | ")} |`;
    return [line(headers), `| ${headers.map((_, i) => marker(i)).join(" | ")} |`, ...rows.map(line)].join("\n");
}

export interface ChecklistItem {
    text: string;
    checked?: boolean;
}

/** A task list: "- [ ] text" or "- [x] text". Line breaks inside an item are folded into spaces. */
export function checklistBlock(items: readonly ChecklistItem[]): string {
    if (!items.length) throw badRequest("Список порожній");
    return items
        .map((item) => `- [${item.checked ? "x" : " "}] ${item.text.replace(/\s*[\r\n]+\s*/g, " ").trim()}`)
        .join("\n");
}
