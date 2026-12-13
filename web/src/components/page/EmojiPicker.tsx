import { cloneElement, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from "react";
import { Button, Popover, TextInput } from "@mantine/core";
import { IconSearch, IconX } from "@tabler/icons-react";
import { EMOJI_CATEGORIES, frequentEntries, searchEmoji, type EmojiEntry } from "./emojiData";

interface EmojiPickerProps {
    /** Open state belongs to the caller, so a pick can close the picker. */
    opened: boolean;
    onOpenChange: (opened: boolean) => void;
    /** The current icon, or '' for none. */
    value: string;
    onPick: (emoji: string) => void;
    /** Offered only while there is an icon to remove. */
    onRemove?: () => void;
    /** The button that opens the picker. Its own onClick still runs. */
    children: ReactElement<{ onClick?: (event: MouseEvent<HTMLElement>) => void }>;
}

const FREQUENT = frequentEntries();
const GRID_COLUMNS = 8;

/** Popover with an emoji grid: categories, a search by name and keywords, and a way to remove the icon. */
export function EmojiPicker({ opened, onOpenChange, value, onPick, onRemove, children }: EmojiPickerProps) {
    const target = cloneElement(children, {
        onClick: (event: MouseEvent<HTMLElement>) => {
            children.props.onClick?.(event);
            onOpenChange(!opened);
        },
    });
    return (
        <Popover opened={opened} onChange={onOpenChange} position="bottom-start" shadow="md" trapFocus returnFocus>
            <Popover.Target>{target}</Popover.Target>
            <Popover.Dropdown className="emoji-picker" aria-label="Вибір іконки">
                <EmojiPanel
                    value={value}
                    onPick={(emoji) => {
                        onPick(emoji);
                        onOpenChange(false);
                    }}
                    onRemove={
                        onRemove
                            ? () => {
                                  onRemove();
                                  onOpenChange(false);
                              }
                            : undefined
                    }
                />
            </Popover.Dropdown>
        </Popover>
    );
}

interface EmojiPanelProps {
    value: string;
    onPick: (emoji: string) => void;
    onRemove?: () => void;
}

function EmojiPanel({ value, onPick, onRemove }: EmojiPanelProps) {
    const [query, setQuery] = useState("");
    const [tab, setTab] = useState(0);
    const searching = query.trim() !== "";
    const category = EMOJI_CATEGORIES[tab];
    const entries: readonly EmojiEntry[] = searching ? searchEmoji(query) : category.key === "frequent" ? FREQUENT : category.entries;
    const groupLabel = searching ? "Результати пошуку" : category.label;

    return (
        <>
            <TextInput
                type="search"
                size="xs"
                placeholder="Пошук: книга, кіт, ракета"
                aria-label="Пошук емодзі"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                leftSection={<IconSearch size={14} stroke={1.8} aria-hidden />}
                data-autofocus
            />
            {!searching && (
                <div role="tablist" aria-label="Категорії емодзі" className="emoji-picker-cats">
                    {EMOJI_CATEGORIES.map((item, index) => (
                        <button
                            key={item.key}
                            type="button"
                            role="tab"
                            className="emoji-cat"
                            aria-selected={index === tab}
                            aria-label={item.label}
                            title={item.label}
                            onClick={() => setTab(index)}
                        >
                            <span aria-hidden>{item.tab}</span>
                        </button>
                    ))}
                </div>
            )}
            <div role="group" aria-label={groupLabel} className="emoji-picker-grid" onKeyDown={moveWithArrows}>
                {entries.length === 0 ? (
                    <div className="emoji-picker-empty">Нічого не знайдено</div>
                ) : (
                    entries.map(([emoji, name]) => (
                        <button
                            key={emoji}
                            type="button"
                            className="emoji-cell"
                            aria-label={name}
                            title={name}
                            aria-pressed={emoji === value}
                            onClick={() => onPick(emoji)}
                        >
                            <span aria-hidden>{emoji}</span>
                        </button>
                    ))
                )}
            </div>
            {onRemove && value !== "" && (
                <div className="emoji-picker-foot">
                    <Button variant="subtle" color="gray" size="xs" leftSection={<IconX size={14} stroke={1.8} aria-hidden />} onClick={onRemove}>
                        Прибрати іконку
                    </Button>
                </div>
            )}
        </>
    );
}

/** Arrow keys move the focus over the grid; Tab still leaves it in the normal order. */
function moveWithArrows(event: KeyboardEvent<HTMLDivElement>): void {
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: GRID_COLUMNS, ArrowUp: -GRID_COLUMNS };
    const delta = step[event.key];
    if (delta === undefined) return;
    const cells = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".emoji-cell"));
    const index = cells.indexOf(document.activeElement as HTMLButtonElement);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= cells.length) return;
    event.preventDefault();
    cells[next].focus();
}
