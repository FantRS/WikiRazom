/*
 * Chart block node: the chart in the document, and in edit mode a "Редагувати графік" button that opens ChartEditor.
 * The spec is stored as the block prop `spec` (JSON text), the same text as the ```chart fence in Markdown.
 */
import { useMemo, useState } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { Button, Stack, Text } from "@mantine/core";
import { IconPencil } from "@tabler/icons-react";
import { parseChartSpec, sampleChartSpec, stringifyChartSpec } from "./chartSpec";
import { ChartView } from "./ChartView";
import { ChartEditor } from "./ChartEditor";

type AnyEditor = BlockNoteEditor<any, any, any>;

export interface ChartBlockNodeProps {
    block: { id: string; props: { spec: string } };
    editor: AnyEditor;
}

export function ChartBlockNode({ block, editor }: ChartBlockNodeProps) {
    const [editing, setEditing] = useState(false);
    const parsed = useMemo(() => parseChartSpec(block.props.spec), [block.props.spec]);

    return (
        <div className="editor-block editor-chart-block" contentEditable={false}>
            {/* In edit mode the top-right corner belongs to the "Редагувати графік" button, so the chart tools stay off. */}
            {parsed.ok ? (
                <ChartView spec={parsed.spec} tools={!editor.isEditable} />
            ) : (
                <div className="editor-diagram-error" role="alert">
                    <Stack gap={4}>
                        <Text size="sm" fw={600}>
                            Не вдалося побудувати графік
                        </Text>
                        <Text size="xs" c="var(--app-text-muted)">
                            {parsed.error}
                        </Text>
                    </Stack>
                    <pre className="editor-diagram-source">{block.props.spec}</pre>
                </div>
            )}
            {editor.isEditable && (
                <div className="editor-block-tools">
                    <Button className="editor-block-edit" variant="default" size="xs" leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>
                        Редагувати графік
                    </Button>
                </div>
            )}
            <ChartEditor
                opened={editing}
                spec={parsed.ok ? parsed.spec : sampleChartSpec()}
                onClose={() => setEditing(false)}
                onSave={(spec) => {
                    editor.updateBlock(block.id, { props: { spec: stringifyChartSpec(spec) } });
                    setEditing(false);
                }}
            />
        </div>
    );
}
