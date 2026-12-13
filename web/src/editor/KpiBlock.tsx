/*
 * Key indicators block node: the cards in the document, and in edit mode an "Редагувати показники" button that opens
 * KpiEditor. The spec is stored as the block prop `spec` (JSON text), the same text as the ```kpi fence in Markdown.
 */
import { useMemo, useState } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { Button, Stack, Text } from "@mantine/core";
import { IconPencil } from "@tabler/icons-react";
import { parseKpiSpec, serializeKpiSpec } from "./kpiSpec";
import { KpiView } from "./KpiView";
import { KpiEditor } from "./KpiEditor";

type AnyEditor = BlockNoteEditor<any, any, any>;

export interface KpiBlockNodeProps {
    block: { id: string; props: { spec: string } };
    editor: AnyEditor;
}

export function KpiBlockNode({ block, editor }: KpiBlockNodeProps) {
    const [editing, setEditing] = useState(false);
    const parsed = useMemo(() => parseKpiSpec(block.props.spec), [block.props.spec]);

    return (
        <div className="editor-block editor-kpi-block" contentEditable={false}>
            {parsed.ok ? (
                <KpiView spec={parsed.spec} />
            ) : (
                <div className="editor-diagram-error" role="alert">
                    <Stack gap={4}>
                        <Text size="sm" fw={600}>
                            Не вдалося показати ключові показники
                        </Text>
                        <Text size="xs" c="var(--app-text-muted)">
                            {parsed.error}
                        </Text>
                        {editor.isEditable && (
                            <Text size="xs" c="var(--app-text-muted)">
                                Редагування недоступне, поки блок не виправлено. Блок можна видалити.
                            </Text>
                        )}
                    </Stack>
                    {/* The raw text is shown for reading only: no sample figures are offered in its place. */}
                    <pre className="editor-diagram-source">{block.props.spec}</pre>
                </div>
            )}
            {/* A broken block has no editor: saving one would replace its content with figures nobody wrote. */}
            {parsed.ok && editor.isEditable && (
                <div className="editor-block-tools">
                    <Button className="editor-block-edit" variant="default" size="xs" leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>
                        Редагувати показники
                    </Button>
                </div>
            )}
            {parsed.ok && (
                <KpiEditor
                    opened={editing}
                    spec={parsed.spec}
                    onClose={() => setEditing(false)}
                    onSave={(spec) => {
                        editor.updateBlock(block.id, { props: { spec: serializeKpiSpec(spec) } });
                        setEditing(false);
                    }}
                />
            )}
        </div>
    );
}
