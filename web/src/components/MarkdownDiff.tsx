import { useEffect, useMemo, useState } from "react";
import { Alert, Badge, Group, SegmentedControl, Stack, Switch, Text, useComputedColorScheme } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconInfoCircle } from "@tabler/icons-react";
import { DiffModeEnum, DiffView as GitDiffView } from "@git-diff-view/react";
import "@git-diff-view/react/styles/diff-view.css";
import "../styles/diff.css";
import type { DiffLine } from "../api";
import { pluralUk } from "../format";
import { useAsync } from "../hooks";
import { ErrorAlert, LoadingLines } from "./Common";
import { DiffView } from "./DiffView";
import { LARGE_DIFF_LINES, buildMarkdownDiff, isLargeDiff, withFinalBreak } from "./diff/diffModel";

type DiffMode = "split" | "unified";

const SPLIT_QUERY = "(min-width: 1100px)";

export interface MarkdownDiffProps {
    oldText: string;
    newText: string;
    /** Name of the old side in the caption, for example "v3". */
    oldLabel: string;
    /** Name of the new side in the caption, for example "Пропозиція". */
    newLabel: string;
    /** Server line diff, used instead of the inline view when the texts are larger than LARGE_DIFF_LINES. */
    loadFallback?: () => Promise<DiffLine[]>;
}

/**
 * Side-by-side or unified diff of two Markdown texts, in the style of a code review: split view on wide screens,
 * unified on phones, stats, wrapping, and a switch between changed hunks and the whole document.
 */
export function MarkdownDiff({ oldText, newText, oldLabel, newLabel, loadFallback }: MarkdownDiffProps) {
    const scheme = useComputedColorScheme("light");
    const wideInitially = typeof window !== "undefined" && window.matchMedia(SPLIT_QUERY).matches;
    const wide = useMediaQuery(SPLIT_QUERY, wideInitially, { getInitialValueInEffect: false });

    const [modeChoice, setModeChoice] = useState<DiffMode | null>(null);
    const mode: DiffMode = modeChoice ?? (wide ? "split" : "unified");
    const [wrap, setWrap] = useState(true);
    const [onlyChanges, setOnlyChanges] = useState(true);

    // Texts that differ only by the final line break are the same document.
    const identical = withFinalBreak(oldText) === withFinalBreak(newText);
    const large = useMemo(() => !identical && isLargeDiff(oldText, newText), [identical, oldText, newText]);

    // The diff view clears its diff file in an effect cleanup. A tab panel that is hidden (Mantine keeps panels in an
    // <Activity>) runs that cleanup but keeps this component's state, so the memoised model would come back empty and
    // the view would throw. Every cleanup moves `generation` on, which builds a model nobody has cleared for the next show.
    const [generation, setGeneration] = useState(0);
    useEffect(() => () => setGeneration((value) => value + 1), []);
    const model = useMemo(
        () => (identical || large ? null : buildMarkdownDiff(oldText, newText, oldLabel, newLabel)),
        [identical, large, oldText, newText, oldLabel, newLabel, generation],
    );
    const serverLines = useAsync(large && loadFallback ? loadFallback : null, [oldText, newText]);

    // Folds belong to the diff instance: collapse or expand the hunks of the layout on screen.
    useEffect(() => {
        if (!model) return;
        if (onlyChanges) model.file.onAllCollapse(mode);
        else model.file.onAllExpand(mode);
    }, [model, mode, onlyChanges]);

    if (identical) {
        return (
            <Text size="sm" c="var(--app-text-muted)">
                Відмінностей немає
            </Text>
        );
    }

    if (large) {
        return (
            <Stack gap="sm">
                <Alert color="yellow" variant="light" icon={<IconInfoCircle size={18} />}>
                    Сторінка завелика для повного порівняння, понад {LARGE_DIFF_LINES} рядків. Показано спрощене
                    порівняння рядків.
                </Alert>
                {loadFallback &&
                    (serverLines.error !== undefined ? (
                        // A failed comparison shows no rows: the last ones loaded belong to other versions.
                        <ErrorAlert error={serverLines.error} title="Не вдалося побудувати порівняння" />
                    ) : serverLines.data === undefined || serverLines.loading ? (
                        <LoadingLines rows={4} />
                    ) : (
                        <DiffView lines={serverLines.data} onlyChanges />
                    ))}
            </Stack>
        );
    }

    if (!model) return null;

    return (
        <Stack gap="sm">
            <div className="md-diff-toolbar">
                <Text size="xs" c="var(--app-text-faint)">
                    {oldLabel} → {newLabel}
                </Text>
                <Group gap={6} wrap="nowrap">
                    <Badge size="sm" variant="light" color="green">
                        +{model.added} {pluralUk(model.added, "рядок", "рядки", "рядків")}
                    </Badge>
                    <Badge size="sm" variant="light" color="red">
                        −{model.removed} {pluralUk(model.removed, "рядок", "рядки", "рядків")}
                    </Badge>
                </Group>
            </div>

            <div className="md-diff-toolbar">
                <Group gap="md" wrap="wrap">
                    <SegmentedControl
                        size="xs"
                        aria-label="Режим порівняння"
                        value={mode}
                        onChange={(value) => setModeChoice(value === "split" ? "split" : "unified")}
                        data={[
                            { label: "В один стовпець", value: "unified" },
                            { label: "Поруч", value: "split" },
                        ]}
                    />
                    <Switch
                        size="xs"
                        label="Переносити рядки"
                        checked={wrap}
                        onChange={(event) => setWrap(event.currentTarget.checked)}
                    />
                    <Switch
                        size="xs"
                        label="Лише зміни"
                        checked={onlyChanges}
                        onChange={(event) => setOnlyChanges(event.currentTarget.checked)}
                    />
                </Group>
            </div>

            <div className="md-diff">
                <div className="md-diff-scroll">
                    <GitDiffView
                        diffFile={model.file}
                        diffViewMode={mode === "split" ? DiffModeEnum.Split : DiffModeEnum.Unified}
                        diffViewWrap={wrap}
                        diffViewHighlight
                        diffViewTheme={scheme}
                        diffViewFontSize={13}
                    />
                </div>
            </div>
        </Stack>
    );
}
