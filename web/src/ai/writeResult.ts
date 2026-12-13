/*
 * Whether the streamed result of a write action may replace the selection or be inserted below it. Kept apart from the
 * menu so the rule can be tested without the editor. A cut-off answer (the model ran out of output tokens) is incomplete,
 * so it is never ready.
 */

export interface WriteResultState {
    streaming: boolean;
    error: string | null;
    result: string;
    /** The done event said the answer stopped at the output limit. */
    truncated: boolean;
}

export function writeResultReady(job: WriteResultState): boolean {
    return !job.streaming && !job.error && job.result.trim().length > 0 && !job.truncated;
}

/** The block fields that hold a chart or kpi spec, a Mermaid source or a TeX source. Keyed by type, so a Map (no prototype keys). */
const SOURCE_FIELDS = new Map<string, string>([
    ["chart", "spec"],
    ["kpi", "spec"],
    ["mermaid", "source"],
    ["math", "source"],
]);

/** A block as the write menu sees it: the parts that the source check reads. Editor blocks and parsed blocks both fit. */
export interface SourceCheckBlock {
    type?: string;
    props?: { readonly [key: string]: unknown };
    children?: readonly SourceCheckBlock[];
}

/** One key per chart, mermaid or math block in the trees, nested blocks included. The source is compared without outer space. */
function sourceKeys(blocks: readonly SourceCheckBlock[]): string[] {
    const keys: string[] = [];
    const visit = (block: SourceCheckBlock) => {
        const field = block.type !== undefined ? SOURCE_FIELDS.get(block.type) : undefined;
        if (block.type !== undefined && field !== undefined) {
            const source = block.props?.[field];
            const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n").trim() : "";
            keys.push(`${block.type}\n${text}`);
        }
        block.children?.forEach(visit);
    };
    blocks.forEach(visit);
    return keys;
}

/**
 * Whether a replacement keeps every chart, mermaid and math source of the blocks it replaces, with the same text.
 * Замінити removes those blocks, so a rewrite that drops or changes one would lose a diagram, a chart or a formula.
 * Extra source blocks in the replacement are fine; text is not compared.
 */
export function keepsSourceBlocks(replaced: readonly SourceCheckBlock[], replacement: readonly SourceCheckBlock[]): boolean {
    const available = new Map<string, number>();
    for (const key of sourceKeys(replacement)) available.set(key, (available.get(key) ?? 0) + 1);
    for (const key of sourceKeys(replaced)) {
        const left = available.get(key) ?? 0;
        if (left === 0) return false;
        available.set(key, left - 1);
    }
    return true;
}
