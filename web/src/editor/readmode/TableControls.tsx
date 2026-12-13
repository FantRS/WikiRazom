import { ActionIcon, Tooltip } from "@mantine/core";
import { IconArrowDown, IconArrowsMaximize, IconArrowsSort, IconArrowUp, IconCopy, IconDownload } from "@tabler/icons-react";
import type { SortDirection } from "./tables";

interface TableToolbarProps {
    onCopy: () => void;
    onDownload: () => void;
    /** Opens the expanded view. Omitted for a table too short to need one. */
    onExpand?: () => void;
}

/** The tools of a table, on its top right edge. The host (the positioning) is in CSS; the buttons are here. */
export function TableToolbar({ onCopy, onDownload, onExpand }: TableToolbarProps) {
    return (
        <div className="readmode-table-tools-group" role="group" aria-label="Дії з таблицею">
            <Tooltip label="Копіювати як TSV для Excel або Google Таблиць" withArrow>
                <ActionIcon variant="subtle" color="gray" size="md" aria-label="Копіювати як TSV" onClick={onCopy}>
                    <IconCopy size={16} stroke={1.6} />
                </ActionIcon>
            </Tooltip>
            <Tooltip label="Завантажити CSV" withArrow>
                <ActionIcon variant="subtle" color="gray" size="md" aria-label="Завантажити CSV" onClick={onDownload}>
                    <IconDownload size={16} stroke={1.6} />
                </ActionIcon>
            </Tooltip>
            {onExpand && (
                <Tooltip label="Розгорнути з пошуком і сортуванням" withArrow>
                    <ActionIcon variant="subtle" color="gray" size="md" aria-label="Розгорнути таблицю" onClick={onExpand}>
                        <IconArrowsMaximize size={16} stroke={1.6} />
                    </ActionIcon>
                </Tooltip>
            )}
        </div>
    );
}

interface SortButtonProps {
    /** Header text of the column, for the label. */
    name: string;
    /** Direction of the sort on this column, or null when the table is not sorted by it. */
    direction: SortDirection | null;
    onClick: () => void;
}

/** Sort control of a header cell: none, then ascending, then descending, then back to the original order. */
export function SortButton({ name, direction, onClick }: SortButtonProps) {
    const column = name || "колонка";
    const label =
        direction === null
            ? `Сортувати за зростанням: ${column}`
            : direction === "asc"
              ? `Сортувати за спаданням: ${column}`
              : `Скинути сортування: ${column}`;
    const Icon = direction === null ? IconArrowsSort : direction === "asc" ? IconArrowUp : IconArrowDown;
    return (
        <Tooltip label={label} withArrow openDelay={300}>
            <ActionIcon
                size={20}
                radius="sm"
                variant={direction ? "light" : "subtle"}
                color={direction ? "brand" : "gray"}
                className="readmode-sort"
                data-sorted={direction ? "true" : undefined}
                aria-label={label}
                onClick={onClick}
            >
                <Icon size={13} stroke={direction ? 2 : 1.6} />
            </ActionIcon>
        </Tooltip>
    );
}
