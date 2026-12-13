/*
 * Callout block (GitHub-style alert): a coloured box with an icon and a type switcher. The text is ordinary inline
 * content, so it is edited like a paragraph. The type is stored as the block prop `type`.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { Menu, UnstyledButton } from "@mantine/core";
import { IconAlertSquareRounded, IconAlertTriangle, IconBulb, IconChevronDown, IconFlame, IconInfoCircle } from "@tabler/icons-react";
import { CALLOUT_TYPES, type CalloutType } from "./markdown-core";

type AnyEditor = BlockNoteEditor<any, any, any>;

export const CALLOUT_META: Record<CalloutType, { label: string; Icon: typeof IconInfoCircle }> = {
    note: { label: "Примітка", Icon: IconInfoCircle },
    tip: { label: "Порада", Icon: IconBulb },
    important: { label: "Важливо", Icon: IconAlertSquareRounded },
    warning: { label: "Попередження", Icon: IconAlertTriangle },
    caution: { label: "Обережно", Icon: IconFlame },
};

export interface CalloutBlockNodeProps {
    block: { id: string; props: { type: CalloutType } };
    editor: AnyEditor;
    contentRef: (node: HTMLElement | null) => void;
}

export function CalloutBlockNode({ block, editor, contentRef }: CalloutBlockNodeProps) {
    const type: CalloutType = (CALLOUT_TYPES as readonly string[]).includes(block.props.type) ? block.props.type : "note";
    const { label, Icon } = CALLOUT_META[type];
    const editable = editor.isEditable;

    return (
        <div className={`editor-callout is-${type}`} data-callout-type={type}>
            <div className="editor-callout-head" contentEditable={false}>
                <Icon size={18} stroke={1.8} className="editor-callout-icon" aria-hidden="true" />
                {editable ? (
                    <Menu position="bottom-start" shadow="md" withinPortal>
                        <Menu.Target>
                            <UnstyledButton className="editor-callout-type" aria-label={`Тип: ${label}. Змінити тип`}>
                                {label}
                                <IconChevronDown size={14} aria-hidden="true" />
                            </UnstyledButton>
                        </Menu.Target>
                        <Menu.Dropdown>
                            {CALLOUT_TYPES.map((item) => {
                                const entry = CALLOUT_META[item];
                                const ItemIcon = entry.Icon;
                                return (
                                    <Menu.Item
                                        key={item}
                                        leftSection={<ItemIcon size={16} />}
                                        onClick={() => editor.updateBlock(block.id, { props: { type: item } })}
                                    >
                                        {entry.label}
                                    </Menu.Item>
                                );
                            })}
                        </Menu.Dropdown>
                    </Menu>
                ) : (
                    <span className="editor-callout-type is-static">{label}</span>
                )}
            </div>
            <div className="editor-callout-body" ref={contentRef} />
        </div>
    );
}
