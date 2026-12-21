/**
 * Section and block edits on a Markdown string. Pure: each function takes the current content and returns the new
 * content (or throws AppError 400/404 with a Ukrainian message). Lines outside the touched range are copied unchanged,
 * so the other sections stay byte-identical.
 */
import type { DiffLine } from "../contract.js";
import { lineDiffAsync, lineDiffCapped } from "../text-ops.js";
import { badRequest } from "../types.js";
import { detailsDepthChange } from "./collapsible.js";
import { FenceTracker, findHeading, hasHeading, scanDocument, splitLines, trimBlankLines, bodyLines, type ScannedDocument, type Heading } from "./markdown-scan.js";

export type Placement = "before" | "after";

/** Largest text one find_replace may produce: the 1 MB budget of a single request (content_guide, "Ліміти"). */
export const FIND_REPLACE_MAX_CHARS = 1024 * 1024;

type OpenBlock = "fence" | "details";

/**
 * What the lines leave open: a code fence, or collapsible blocks whose <details> and </details> do not pair up. Same
 * rules as scanDocument, so a piece and the page agree.
 */
function leftOpen(lines: readonly string[]): OpenBlock | null {
    const fences = new FenceTracker();
    let depth = 0;
    for (const line of lines) if (fences.step(line) === "text") depth += detailsDepthChange(line);
    if (fences.inside) return "fence";
    return depth === 0 ? null : "details";
}

const OPEN_BLOCK: Record<OpenBlock, string> = {
    fence: "Блок коду не закрито: немає рядка ``` після нього. Без закриття наступні розділи сховаються від пошуку.",
    details: "Згортку не закрито або закрито зайвий раз: кожному <details> потрібен свій </details>. Без пари наступні розділи сховаються в згортку.",
};

function assertBodyWellFormed(body: string): void {
    if (hasHeading(body)) {
        throw badRequest("Вміст розділу не може містити заголовків (#). Щоб додати підрозділ, використайте insert_section.");
    }
    const open = leftOpen(splitLines(body));
    if (open) throw badRequest(OPEN_BLOCK[open]);
}

function cleanHeading(text: string): string {
    const clean = text.replace(/[\r\n]+/g, " ").trim();
    if (!clean) throw badRequest("Заголовок не може бути порожнім");
    return clean;
}

/** The heading line and its direct body, as the agent reads and replaces it. */
export function readSection(md: string, ref: string): { heading: Heading; text: string } {
    const scan = scanDocument(md);
    const heading = findHeading(scan.headings, ref);
    const text = [scan.lines[heading.line], "", ...bodyLines(scan, heading)].join("\n").trimEnd();
    return { heading, text };
}

/**
 * Replaces the direct body of a section (everything under the heading up to the next heading of any level). The heading
 * stays unless `newHeading` is given. Subsections are not touched; they are separate sections.
 */
export function replaceSectionBody(md: string, ref: string, body: string, newHeading?: string): string {
    assertBodyWellFormed(body);
    const scan: ScannedDocument = scanDocument(md);
    const heading = findHeading(scan.headings, ref);
    const { lines } = scan;
    const text = trimBlankLines(splitLines(body));
    const hasNext = heading.bodyEnd < lines.length;
    const middle = text.length ? ["", ...text, ...(hasNext ? [""] : [])] : hasNext ? [""] : [];
    const headingLine = newHeading === undefined ? lines[heading.line] : `${"#".repeat(heading.level)} ${cleanHeading(newHeading)}`;
    return [...lines.slice(0, heading.line), headingLine, ...middle, ...lines.slice(heading.bodyEnd)].join("\n");
}

/**
 * Adds a block of lines before or after an anchor section (after includes its subsections), or at the end when there is no
 * anchor. A block that leaves a code fence or a collapsible block open is refused, and so is an end-of-page insert onto a
 * page that already ends inside one: either would hide the headings that follow.
 */
export function insertBlock(md: string, anchor: string | undefined, where: Placement, block: readonly string[]): string {
    const lines = splitLines(md);
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    let index = lines.length;
    if (anchor !== undefined) {
        const heading = findHeading(scanDocument(lines.join("\n")).headings, anchor);
        index = where === "before" ? heading.line : heading.subtreeEnd;
    }
    // A heading is never inside a fence or a collapsible block, so only an end-of-page insert can land in an open one.
    const pageOpen = leftOpen(lines.slice(0, index));
    if (pageOpen === "fence") {
        throw badRequest("Сторінка закінчується незакритим блоком коду: вміст у кінець не додано, бо він потрапив би в блок. Спершу закрийте блок рядком ```.");
    }
    if (pageOpen === "details") {
        throw badRequest("Сторінка закінчується незакритою згорткою: вміст у кінець не додано, бо він потрапив би в неї. Спершу закрийте її рядком </details>.");
    }
    const blockOpen = leftOpen(block);
    if (blockOpen) throw badRequest(OPEN_BLOCK[blockOpen]);
    const out = lines.slice(0, index);
    if (index > 0 && out[index - 1].trim() !== "") out.push("");
    out.push(...block);
    if (index < lines.length && lines[index].trim() !== "") out.push("");
    out.push(...lines.slice(index));
    return out.join("\n");
}

export function insertSection(
    md: string,
    opts: { anchor?: string; where: Placement; level?: number; heading: string; body: string },
): string {
    assertBodyWellFormed(opts.body);
    let level = opts.level ?? 2;
    if (opts.level === undefined && opts.anchor !== undefined) {
        level = findHeading(scanDocument(md).headings, opts.anchor).level;
    }
    const block = [`${"#".repeat(level)} ${cleanHeading(opts.heading)}`];
    const body = trimBlankLines(splitLines(opts.body));
    if (body.length) block.push("", ...body);
    return insertBlock(md, opts.anchor, opts.where, block);
}

/** Removes a section with its whole subtree. Returns the new content and how many headings went away. */
export function deleteSection(md: string, ref: string): { content: string; removed: number } {
    const scan = scanDocument(md);
    const heading = findHeading(scan.headings, ref);
    const removed = scan.headings.filter((h) => h.line >= heading.line && h.line < heading.subtreeEnd).length;
    const before = scan.lines.slice(0, heading.line);
    const after = scan.lines.slice(heading.subtreeEnd);
    if (before.length && after.length && before[before.length - 1].trim() === "" && after[0].trim() === "") after.shift();
    const out = [...before, ...after];
    while (out.length && out[out.length - 1].trim() === "") out.pop();
    return { content: out.join("\n"), removed };
}

export function appendToPage(md: string, body: string): string {
    const block = trimBlankLines(splitLines(body));
    if (!block.length) throw badRequest("Немає тексту для додавання");
    return insertBlock(md, undefined, "after", block);
}

/**
 * Literal, case-sensitive replace of every occurrence. `expected` guards against replacing more or fewer places than planned.
 * The result size is known from the count, so an oversized result is refused before it is built: a one-character find with a
 * long replacement would otherwise allocate hundreds of MB. A replacement that leaves a code fence or a collapsible block
 * open is refused too.
 */
export function findReplace(md: string, find: string, replace: string, expected?: number): { content: string; count: number } {
    if (!find) throw badRequest("Порожній фрагмент для пошуку");
    let count = 0;
    for (let at = md.indexOf(find); at !== -1; at = md.indexOf(find, at + find.length)) count++;
    if (count === 0) throw badRequest(`Фрагмент «${find.length > 80 ? `${find.slice(0, 80)}…` : find}» не знайдено`);
    if (expected !== undefined && expected !== count) {
        throw badRequest(`Очікувалось збігів: ${expected}, знайдено: ${count}. Нічого не змінено.`);
    }
    const size = md.length - count * find.length + count * replace.length;
    if (size > FIND_REPLACE_MAX_CHARS && size > md.length) {
        throw badRequest(`Заміна зробила б текст завеликим: ${size} символів, ліміт ${FIND_REPLACE_MAX_CHARS}. Звузьте фрагмент або скоротіть замінник. Нічого не змінено.`);
    }
    const content = md.split(find).join(replace);
    const open = leftOpen(splitLines(content));
    if (open && open !== leftOpen(splitLines(md))) {
        throw badRequest(open === "fence" ? "Заміна залишає незакритий блок коду (```). Нічого не змінено." : "Заміна розбиває згортку (<details> без </details> або навпаки). Нічого не змінено.");
    }
    return { content, count };
}

/**
 * One-line summary of a change for the tool result: changed line counts and the sections touched. The line diff runs
 * in-process with the library cap. Request paths use summarizeChangeAsync, which can move large diffs to a worker.
 */
export function summarizeChange(before: string, after: string): string {
    return describeChange(before, after, lineDiffCapped(before, after));
}

/** The same summary, with the line diff routed through text-ops (worker for large texts, same cap). Used by MCP edits. */
export async function summarizeChangeAsync(before: string, after: string): Promise<string> {
    return describeChange(before, after, await lineDiffAsync(before, after));
}

/** Lines of either version whose text the other version lacks: a linear estimate, used when the exact diff is refused. */
function changedLinesEstimate(before: string, after: string): number {
    const beforeLines = before.split("\n");
    const afterLines = after.split("\n");
    const inBefore = new Set(beforeLines);
    const inAfter = new Set(afterLines);
    let n = 0;
    for (const line of beforeLines) if (!inAfter.has(line)) n++;
    for (const line of afterLines) if (!inBefore.has(line)) n++;
    return n;
}

function describeChange(before: string, after: string, diff: DiffLine[] | null): string {
    const parts: string[] = [];
    if (diff) {
        let added = 0;
        let removed = 0;
        for (const line of diff) {
            if (line.op === "add") added++;
            else if (line.op === "del") removed++;
        }
        parts.push(`рядків +${added} −${removed}`);
    } else {
        // Too large for the exact diff within the cap: say so, instead of blocking the event loop for the rest of the diff.
        parts.push(`змінено ${changedLinesEstimate(before, after)} рядків (точний підсумок недоступний для великих змін)`);
    }
    const old = scanDocument(before);
    const next = scanDocument(after);
    const oldById = new Map(old.headings.map((h) => [h.id, h]));
    const nextIds = new Set(next.headings.map((h) => h.id));
    const changed: string[] = [];
    const introduced: string[] = [];
    for (const h of next.headings) {
        const prev = oldById.get(h.id);
        if (!prev) introduced.push(h.text);
        else if (bodyLines(old, prev).join("\n") !== bodyLines(next, h).join("\n") || old.lines[prev.line] !== next.lines[h.line]) {
            changed.push(h.text);
        }
    }
    const dropped = old.headings.filter((h) => !nextIds.has(h.id)).map((h) => h.text);
    const list = (names: string[]): string => {
        const shown = names.slice(0, 5).map((n) => `«${n}»`).join(", ");
        return names.length > 5 ? `${shown} і ще ${names.length - 5}` : shown;
    };
    if (changed.length) parts.push(`змінено розділи: ${list(changed)}`);
    if (introduced.length) parts.push(`додано: ${list(introduced)}`);
    if (dropped.length) parts.push(`видалено: ${list(dropped)}`);
    return `Зміни: ${parts.join("; ")}.`;
}
