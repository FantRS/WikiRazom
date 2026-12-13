import { useMemo, useState } from "react";
import { Box, Text } from "@mantine/core";
import type { DiffLine } from "../api";
import { pluralUk } from "../format";

interface DiffViewProps {
    lines: DiffLine[];
    /** Hide unchanged lines and show only additions and removals. */
    onlyChanges?: boolean;
}

const SIGNS: Record<DiffLine["op"], string> = { add: "+", del: "−", same: " " };

/** Unchanged lines kept around every change. */
const CONTEXT_LINES = 2;
/** Runs of unchanged lines longer than this are folded behind a clickable row. */
const FOLD_THRESHOLD = 5;

type Row = { kind: "line"; key: number; line: DiffLine } | { kind: "fold"; start: number; count: number };

/**
 * Turns the diff into visible rows. Long unchanged runs keep CONTEXT_LINES next to changes and fold the middle,
 * unless the run (identified by its start index) has been expanded.
 */
function buildRows(lines: DiffLine[], expanded: ReadonlySet<number>): Row[] {
    const rows: Row[] = [];
    const pushLine = (index: number) => rows.push({ kind: "line", key: index, line: lines[index] });

    let index = 0;
    while (index < lines.length) {
        if (lines[index].op !== "same") {
            pushLine(index);
            index += 1;
            continue;
        }
        let end = index;
        while (end < lines.length && lines[end].op === "same") end += 1;

        const length = end - index;
        const head = index > 0 ? CONTEXT_LINES : 0;
        const tail = end < lines.length ? CONTEXT_LINES : 0;
        if (length > FOLD_THRESHOLD && !expanded.has(index)) {
            for (let i = index; i < index + head; i += 1) pushLine(i);
            rows.push({ kind: "fold", start: index, count: length - head - tail });
            for (let i = end - tail; i < end; i += 1) pushLine(i);
        } else {
            for (let i = index; i < end; i += 1) pushLine(i);
        }
        index = end;
    }
    return rows;
}

function onlyChangedRows(lines: DiffLine[]): Row[] {
    return lines.flatMap((line, index) => (line.op === "same" ? [] : [{ kind: "line" as const, key: index, line }]));
}

/**
 * Old and new line numbers per diff line. A removed line has no new number and an added line has no old one,
 * so the gutters read like a classic side-by-side diff.
 */
function lineNumbers(lines: DiffLine[]): { oldNo: (number | null)[]; newNo: (number | null)[] } {
    const oldNo: (number | null)[] = [];
    const newNo: (number | null)[] = [];
    let oldCount = 0;
    let newCount = 0;
    for (const line of lines) {
        if (line.op !== "add") {
            oldCount += 1;
            oldNo.push(oldCount);
        } else {
            oldNo.push(null);
        }
        if (line.op !== "del") {
            newCount += 1;
            newNo.push(newCount);
        } else {
            newNo.push(null);
        }
    }
    return { oldNo, newNo };
}

const NO_EXPANDED: ReadonlySet<number> = new Set<number>();

export function DiffView({ lines, onlyChanges = false }: DiffViewProps) {
    // Expanded folds belong to one specific diff; a new `lines` array resets them.
    const [expandedState, setExpandedState] = useState<{ source: DiffLine[]; starts: Set<number> }>(() => ({
        source: lines,
        starts: new Set(),
    }));
    const expanded = expandedState.source === lines ? expandedState.starts : NO_EXPANDED;
    const numbers = useMemo(() => lineNumbers(lines), [lines]);

    if (lines.length === 0) {
        return (
            <Text size="sm" c="var(--app-text-muted)">
                Немає відмінностей
            </Text>
        );
    }
    if (onlyChanges && !lines.some((line) => line.op !== "same")) {
        return (
            <Text size="sm" c="var(--app-text-muted)">
                Змін немає
            </Text>
        );
    }

    const rows = onlyChanges ? onlyChangedRows(lines) : buildRows(lines, expanded);
    const expand = (start: number) =>
        setExpandedState({ source: lines, starts: new Set(expanded).add(start) });

    return (
        <Box className="diff-view" role="region" aria-label="Відмінності">
            {rows.map((row) =>
                row.kind === "fold" ? (
                    <button key={`fold-${row.start}`} type="button" className="diff-fold" onClick={() => expand(row.start)}>
                        … {row.count}{" "}
                        {pluralUk(row.count, "незмінений рядок", "незмінені рядки", "незмінених рядків")}
                    </button>
                ) : (
                    <div key={`line-${row.key}`} className={`diff-line diff-${row.line.op}`}>
                        <span className="diff-gutter" aria-hidden>
                            {numbers.oldNo[row.key] ?? ""}
                        </span>
                        <span className="diff-gutter" aria-hidden>
                            {numbers.newNo[row.key] ?? ""}
                        </span>
                        <span className="diff-sign">
                            {SIGNS[row.line.op]}
                        </span>
                        <span className="diff-text">{row.line.text}</span>
                    </div>
                ),
            )}
        </Box>
    );
}
