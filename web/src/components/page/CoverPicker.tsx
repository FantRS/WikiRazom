import { cloneElement, type MouseEvent, type ReactElement } from "react";
import { Button, Popover } from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import { COVER_LABELS, COVER_PRESETS, coverClass, isCoverKey } from "../../covers";

interface CoverPickerProps {
    opened: boolean;
    onOpenChange: (opened: boolean) => void;
    /** The current cover key, or '' for none. */
    value: string;
    /** Called with a preset key, or '' to remove the cover. */
    onPick: (key: string) => void;
    /** The button that opens the picker. Its own onClick still runs. */
    children: ReactElement<{ onClick?: (event: MouseEvent<HTMLElement>) => void }>;
}

/** Popover with the twelve presets in a 4 by 3 grid, each drawn as its own picture. */
export function CoverPicker({ opened, onOpenChange, value, onPick, children }: CoverPickerProps) {
    const target = cloneElement(children, {
        onClick: (event: MouseEvent<HTMLElement>) => {
            children.props.onClick?.(event);
            onOpenChange(!opened);
        },
    });
    const pick = (key: string) => {
        onPick(key);
        onOpenChange(false);
    };
    return (
        <Popover opened={opened} onChange={onOpenChange} position="bottom-start" shadow="md" trapFocus returnFocus>
            <Popover.Target>{target}</Popover.Target>
            <Popover.Dropdown className="cover-picker" aria-label="Вибір обкладинки">
                <div role="group" aria-label="Обкладинки" className="cover-picker-grid">
                    {COVER_PRESETS.map((key) => (
                        <button
                            key={key}
                            type="button"
                            className={`cover-option ${coverClass(key)}`}
                            aria-label={COVER_LABELS[key]}
                            title={COVER_LABELS[key]}
                            aria-pressed={value === key}
                            onClick={() => pick(key)}
                        />
                    ))}
                </div>
                {isCoverKey(value) && (
                    <div className="cover-picker-foot">
                        <Button variant="subtle" color="gray" size="xs" leftSection={<IconX size={14} stroke={1.8} aria-hidden />} onClick={() => pick("")}>
                            Прибрати обкладинку
                        </Button>
                    </div>
                )}
            </Popover.Dropdown>
        </Popover>
    );
}
