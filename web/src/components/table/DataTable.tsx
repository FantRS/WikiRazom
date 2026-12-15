import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Checkbox, Popover, SegmentedControl, Stack, Text, TextInput } from "@mantine/core";
import {
    IconArrowDown,
    IconArrowUp,
    IconArrowsSort,
    IconChevronDown,
    IconChevronRight,
    IconColumns3,
    IconDownload,
    IconSearch,
} from "@tabler/icons-react";
import { useTable, type RowData } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { describeError } from "../../format";
import { notifySuccess, notifyWarning } from "../../notify";
import { EmptyState, ErrorAlert, LoadingLines, Surface } from "../Common";
import { buildCsv, csvFileName, downloadCsv, localDayStamp } from "./csv";
import { DATA_TABLE_ACTIONS_COLUMN, dataTableFeatures, type DataTableColumnDef, type DataTableFeatures } from "./features";
import { shouldAutoLoadMore } from "./paging";

export type DataTableDensity = "comfortable" | "compact";

const ROW_HEIGHT: Record<DataTableDensity, number> = { comfortable: 44, compact: 36 };
const DENSITY_OPTIONS = [
    { value: "comfortable", label: "Звичайна" },
    { value: "compact", label: "Щільна" },
];
const EXPANDER_WIDTH = 36;
const ACTIONS_WIDTH = 56;
const DATA_TRACK_MIN = 120;

/** The subset of a TanStack column that the layout and header code read. */
interface ColumnLike {
    id: string;
    columnDef: { header?: unknown };
    getSize: () => number;
}

export interface DataTableProps<TData extends RowData> {
    /** Accessible name of the table. */
    label: string;
    data: readonly TData[];
    /** Rows known to the caller, when `data` is only a part of them (paged). Defaults to `data.length`. */
    total?: number;
    columns: DataTableColumnDef<TData>[];
    /** Must be a stable function (module scope), otherwise row models are rebuilt on every render. */
    getRowId: (row: TData) => string;
    /** Rows drawn muted, e.g. disabled accounts. */
    isRowMuted?: (row: TData) => boolean;
    initialSorting?: ReadonlyArray<{ id: string; desc: boolean }>;
    /** Columns hidden on first render, keyed by column id. */
    initialColumnVisibility?: Record<string, boolean>;

    loading?: boolean;
    error?: unknown;
    errorTitle?: string;
    emptyTitle: string;
    emptyDescription?: ReactNode;
    /** Title when a search matches nothing. The default is neutral: the table may list agents or rows, not people. */
    noResultsTitle?: string;

    /** When set, a search field filters the rows across every searchable column. */
    searchPlaceholder?: string;
    searchLabel?: string;
    /** Extra filter controls, shown on the left of the toolbar after the search field. */
    filters?: ReactNode;
    /** Page action, shown on the right of the toolbar. */
    actions?: ReactNode;
    /** When set, a "Експорт CSV" button exports the visible rows under this file name. */
    exportFileName?: string;
    /** The value a column exports for a row. Default: the column's value. A table whose sort key differs from its text sets it. */
    exportValue?: (row: TData, columnId: string) => unknown;

    /** Rows that can open a detail area. Omit `renderDetail` to disable expansion. */
    canExpand?: (row: TData) => boolean;
    renderDetail?: (row: TData) => ReactNode;

    /** Only the rows on screen are rendered. Use for long lists. */
    virtualize?: boolean;
    hasMore?: boolean;
    loadingMore?: boolean;
    /** The last request for more rows failed. Auto-loading pauses until the user retries through `onLoadMore`. */
    loadMoreError?: unknown;
    onLoadMore?: () => void;

    maxHeight?: string;
    /** Cells wrap their text and the row grows with it, instead of a fixed row height. Used for tables from pages. */
    wrapCells?: boolean;
}

function headerLabel(column: ColumnLike): string {
    const { header } = column.columnDef;
    return typeof header === "string" ? header : column.id;
}

function widthOf(column: ColumnLike): number {
    return column.id === DATA_TABLE_ACTIONS_COLUMN ? ACTIONS_WIDTH : column.getSize();
}

/**
 * Data columns shrink with the card down to DATA_TRACK_MIN before the table scrolls sideways. The first data column
 * (the row's name or title) keeps its full size, so it never truncates to initials. Using the full size as the minimum
 * for every column pushed the actions column outside a 1280 px card.
 */
function minWidthOf(column: ColumnLike, primary: boolean): number {
    if (column.id === DATA_TABLE_ACTIONS_COLUMN) return ACTIONS_WIDTH;
    return primary ? column.getSize() : Math.min(column.getSize(), DATA_TRACK_MIN);
}

/** Actions keep a fixed track; data columns take their share of the free width, scaled from their size. */
function trackOf(column: ColumnLike, primary: boolean): string {
    if (column.id === DATA_TABLE_ACTIONS_COLUMN) return `${ACTIONS_WIDTH}px`;
    return `minmax(${minWidthOf(column, primary)}px, ${widthOf(column)}fr)`;
}

function SortIcon({ sorted }: { sorted: false | "asc" | "desc" }) {
    if (sorted === "asc") return <IconArrowUp size={14} stroke={1.8} aria-hidden />;
    if (sorted === "desc") return <IconArrowDown size={14} stroke={1.8} aria-hidden />;
    return <IconArrowsSort size={14} stroke={1.8} aria-hidden />;
}

/**
 * Admin table on TanStack Table v9: sorting, global search, column visibility, density, CSV export,
 * sticky header, keyboard rows, optional virtualization with "load more" for long lists.
 * Rendered as a grid with ARIA table roles so rows can be virtualized and the columns can scroll sideways.
 */
export function DataTable<TData extends RowData>({
    label,
    data,
    total,
    columns,
    getRowId,
    isRowMuted,
    initialSorting,
    initialColumnVisibility,
    loading = false,
    error,
    errorTitle = "Не вдалося завантажити дані",
    emptyTitle,
    emptyDescription,
    noResultsTitle = "Нічого не знайдено",
    searchPlaceholder,
    searchLabel,
    filters,
    actions,
    exportFileName,
    exportValue,
    canExpand,
    renderDetail,
    virtualize = false,
    hasMore = false,
    loadingMore = false,
    loadMoreError,
    onLoadMore,
    maxHeight = "min(70vh, 640px)",
    wrapCells = false,
}: DataTableProps<TData>) {
    const [density, setDensity] = useState<DataTableDensity>("comfortable");
    const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
    const [activeIndex, setActiveIndex] = useState(0);
    const scrollRef = useRef<HTMLDivElement>(null);

    const table = useTable<DataTableFeatures, TData>({
        features: dataTableFeatures,
        columns,
        data,
        getRowId,
        initialState: {
            sorting: (initialSorting ?? []).map((sort) => ({ id: sort.id, desc: sort.desc })),
            columnVisibility: initialColumnVisibility ?? {},
        },
        // Sorting, search and visibility survive when `data` grows (paging) or is refreshed.
        autoResetAll: false,
    });

    const rows = table.getRowModel().rows;
    // The roving tab stop stays on a real row even after the list shrinks.
    const focusIndex = Math.min(activeIndex, Math.max(rows.length - 1, 0));
    const visibleColumns = table.getVisibleLeafColumns();
    const hideableColumns = table.getAllLeafColumns().filter((column) => column.getCanHide());
    const search = String(table.state.globalFilter ?? "");
    const rowHeight = ROW_HEIGHT[density];
    const primaryColumnId = visibleColumns.find((column) => column.id !== DATA_TABLE_ACTIONS_COLUMN)?.id;
    const gridTemplate = [
        ...(renderDetail ? [`${EXPANDER_WIDTH}px`] : []),
        ...visibleColumns.map((column) => trackOf(column, column.id === primaryColumnId)),
    ].join(" ");
    const tableMinWidth =
        (renderDetail ? EXPANDER_WIDTH : 0) +
        visibleColumns.reduce((sum, column) => sum + minWidthOf(column, column.id === primaryColumnId), 0);

    const virtualizer = useVirtualizer({
        count: virtualize ? rows.length : 0,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => rowHeight,
        overscan: 8,
        getItemKey: (index) => rows[index]?.id ?? index,
    });

    const items = virtualize
        ? virtualizer.getVirtualItems().flatMap((item) => {
              const row = rows[item.index];
              return row ? [{ index: item.index, start: item.start, row }] : [];
          })
        : rows.map((row, index) => ({ index, start: 0, row }));

    const hasData = data.length > 0;
    const stateError = error !== undefined && !hasData;
    const stateLoading = loading && !hasData;
    const lastIndex = items.length > 0 ? items[items.length - 1].index : -1;

    // Infinite list: fetch the next page when the user scrolls near the end of a list that actually scrolls.
    // A failed page pauses this effect, so a failing request is not repeated in a loop; the footer retry resumes it.
    useEffect(() => {
        if (!onLoadMore) return;
        const element = scrollRef.current;
        const scrollable = element !== null && element.scrollHeight > element.clientHeight;
        if (
            shouldAutoLoadMore({
                virtualize,
                hasMore,
                loadingMore,
                loadFailed: loadMoreError !== undefined,
                scrollable,
                rowCount: rows.length,
                lastIndex,
            })
        ) {
            onLoadMore();
        }
    }, [virtualize, hasMore, loadingMore, loadMoreError, onLoadMore, lastIndex, rows.length]);

    const toggleExpanded = (id: string) =>
        setExpandedIds((previous) => {
            const next = new Set(previous);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    const focusRow = (index: number) => {
        if (rows.length === 0) return;
        const next = Math.min(Math.max(index, 0), rows.length - 1);
        setActiveIndex(next);
        if (virtualize) virtualizer.scrollToIndex(next);
        window.requestAnimationFrame(() => {
            scrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${next}"]`)?.focus();
        });
    };

    const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
        const row = rows[index];
        if (!row) return;
        switch (event.key) {
            case "ArrowDown":
                event.preventDefault();
                focusRow(index + 1);
                break;
            case "ArrowUp":
                event.preventDefault();
                focusRow(index - 1);
                break;
            case "Home":
                event.preventDefault();
                focusRow(0);
                break;
            case "End":
                event.preventDefault();
                focusRow(rows.length - 1);
                break;
            case "Enter":
            case " ": {
                const expandable = renderDetail !== undefined && (canExpand ? canExpand(row.original) : true);
                if (expandable) {
                    event.preventDefault();
                    toggleExpanded(row.id);
                }
                break;
            }
            default:
                break;
        }
    };

    const exportCsv = () => {
        if (exportFileName === undefined) return;
        const exported = visibleColumns.filter((column) => column.id !== DATA_TABLE_ACTIONS_COLUMN);
        const lines = rows.map((row) => exported.map((column) => (exportValue ? exportValue(row.original, column.id) : row.getValue(column.id))));
        // While more rows can be loaded, the export holds only the loaded part, so it is named and announced as partial.
        const partial = hasMore;
        downloadCsv(csvFileName(exportFileName, localDayStamp(), partial), buildCsv(exported.map(headerLabel), lines));
        if (partial) {
            notifyWarning(
                `Рядків: ${lines.length} з ${total ?? data.length}+. Щоб експортувати все, спершу завантажте решту.`,
                "Частковий CSV",
            );
        } else {
            notifySuccess(`Рядків: ${lines.length}`, "CSV готово");
        }
    };

    let content: ReactNode;
    if (stateError) {
        content = (
            <div className="dt-state">
                <ErrorAlert error={error} title={errorTitle} />
            </div>
        );
    } else if (stateLoading) {
        content = (
            <div className="dt-state">
                <LoadingLines rows={4} />
            </div>
        );
    } else if (!hasData) {
        content = <EmptyState title={emptyTitle} description={emptyDescription} />;
    } else if (rows.length === 0) {
        content = <EmptyState title={noResultsTitle} description="Змініть запит пошуку." />;
    } else {
        content = (
            <div ref={scrollRef} className="dt-scroll" style={{ maxHeight }}>
                <div
                    role="table"
                    aria-label={label}
                    aria-rowcount={rows.length + 1}
                    aria-colcount={visibleColumns.length + (renderDetail ? 1 : 0)}
                    className="dt-table"
                    style={{ minWidth: tableMinWidth }}
                >
                    <div role="rowgroup" className="dt-head">
                        <div role="row" className="dt-row dt-row-head" style={{ gridTemplateColumns: gridTemplate }}>
                            {renderDetail && <div role="columnheader" className="dt-th" aria-hidden />}
                            {visibleColumns.map((column) => {
                                const sorted = column.getIsSorted();
                                const toggle = column.getToggleSortingHandler();
                                const title = headerLabel(column);
                                if (column.id === DATA_TABLE_ACTIONS_COLUMN) {
                                    return (
                                        <div key={column.id} role="columnheader" className="dt-th is-actions">
                                            <span className="dt-sr-only">{title}</span>
                                        </div>
                                    );
                                }
                                return (
                                    <div
                                        key={column.id}
                                        role="columnheader"
                                        className="dt-th"
                                        aria-sort={
                                            toggle
                                                ? sorted === "asc"
                                                    ? "ascending"
                                                    : sorted === "desc"
                                                      ? "descending"
                                                      : "none"
                                                : undefined
                                        }
                                    >
                                        {toggle ? (
                                            <button
                                                type="button"
                                                className="dt-sort"
                                                onClick={toggle}
                                                data-sorted={sorted || undefined}
                                            >
                                                <span className="dt-th-label">{title}</span>
                                                <span className="dt-sort-icon">
                                                    <SortIcon sorted={sorted} />
                                                </span>
                                            </button>
                                        ) : (
                                            <span className="dt-th-label">{title}</span>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div
                        role="rowgroup"
                        className={`dt-body${virtualize ? " is-virtual" : ""}`}
                        style={virtualize ? { height: virtualizer.getTotalSize() } : undefined}
                    >
                        {items.map(({ index, start, row }) => {
                            const original = row.original;
                            const expandable = renderDetail !== undefined && (canExpand ? canExpand(original) : true);
                            const isOpen = expandable && expandedIds.has(row.id);
                            const muted = isRowMuted?.(original) ?? false;
                            const rowClass = [
                                "dt-row",
                                expandable && "is-expandable",
                                isOpen && "is-open",
                                muted && "is-muted",
                                wrapCells && "is-wrap",
                            ]
                                .filter(Boolean)
                                .join(" ");
                            return (
                                <div
                                    key={row.id}
                                    role="none"
                                    ref={virtualize ? virtualizer.measureElement : undefined}
                                    data-index={index}
                                    className="dt-item"
                                    style={virtualize ? { transform: `translateY(${start}px)` } : undefined}
                                >
                                    <div
                                        role="row"
                                        tabIndex={index === focusIndex ? 0 : -1}
                                        data-row-index={index}
                                        aria-expanded={expandable ? isOpen : undefined}
                                        className={rowClass}
                                        style={{
                                            gridTemplateColumns: gridTemplate,
                                            ...(wrapCells ? { minHeight: rowHeight } : { height: rowHeight }),
                                        }}
                                        onFocus={() => setActiveIndex(index)}
                                        onClick={expandable ? () => toggleExpanded(row.id) : undefined}
                                        onKeyDown={(event) => handleRowKeyDown(event, index)}
                                    >
                                        {renderDetail && (
                                            <div role="cell" className="dt-cell dt-expander" aria-hidden>
                                                {expandable &&
                                                    (isOpen ? (
                                                        <IconChevronDown size={16} stroke={1.8} />
                                                    ) : (
                                                        <IconChevronRight size={16} stroke={1.8} />
                                                    ))}
                                            </div>
                                        )}
                                        {row.getVisibleCells().map((cell) => (
                                            <div
                                                key={cell.id}
                                                data-label={headerLabel(cell.column)}
                                                role="cell"
                                                className={`dt-cell${cell.column.id === DATA_TABLE_ACTIONS_COLUMN ? " is-actions" : ""}`}
                                            >
                                                {cell.column.columnDef.cell ? (
                                                    <table.FlexRender cell={cell} />
                                                ) : (
                                                    String(cell.getValue() ?? "")
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                    {isOpen && renderDetail && <div className="dt-detail">{renderDetail(original)}</div>}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        );
    }

    const showFooter = !stateError && !stateLoading && (hasData || hasMore);

    return (
        <div className="dt" data-density={density}>
            <div className="dt-toolbar">
                <div className="dt-toolbar-main">
                    {searchPlaceholder !== undefined && (
                        <TextInput
                            className="dt-search"
                            size="sm"
                            value={search}
                            onChange={(event) => table.setGlobalFilter(event.currentTarget.value)}
                            placeholder={searchPlaceholder}
                            aria-label={searchLabel ?? searchPlaceholder}
                            leftSection={<IconSearch size={15} aria-hidden />}
                        />
                    )}
                    {filters}
                </div>
                <div className="dt-toolbar-end">
                    <SegmentedControl
                        size="xs"
                        value={density}
                        onChange={(value) => setDensity(value as DataTableDensity)}
                        data={DENSITY_OPTIONS}
                        aria-label="Щільність рядків"
                    />
                    {hideableColumns.length > 0 && (
                        <Popover position="bottom-end" width={240} shadow="md" radius="md" withinPortal>
                            <Popover.Target>
                                <Button variant="default" size="sm" leftSection={<IconColumns3 size={16} stroke={1.8} />}>
                                    Колонки
                                </Button>
                            </Popover.Target>
                            <Popover.Dropdown>
                                <Text size="xs" fw={600} c="var(--app-text-muted)" mb={10}>
                                    Видимі колонки
                                </Text>
                                <Stack gap={10}>
                                    {hideableColumns.map((column) => {
                                        const visible = column.getIsVisible();
                                        return (
                                            <Checkbox
                                                key={column.id}
                                                size="sm"
                                                label={headerLabel(column)}
                                                checked={visible}
                                                disabled={visible && visibleColumns.length <= 1}
                                                onChange={(event) => column.toggleVisibility(event.currentTarget.checked)}
                                            />
                                        );
                                    })}
                                </Stack>
                            </Popover.Dropdown>
                        </Popover>
                    )}
                    {exportFileName !== undefined && (
                        <Button
                            variant="default"
                            size="sm"
                            leftSection={<IconDownload size={16} stroke={1.8} />}
                            onClick={exportCsv}
                            disabled={!hasData}
                        >
                            Експорт CSV
                        </Button>
                    )}
                    {/* The primary action of the table goes last, at the far right, after the view controls. */}
                    {actions}
                </div>
            </div>

            <Surface flush className="admin-surface dt-surface">
                {content}
                {showFooter && (
                    <div className="dt-footer">
                        {hasData && (
                            <Text size="sm" c="var(--app-text-faint)" className="dt-count" aria-live="polite">
                                Показано {rows.length} з {total ?? data.length}
                                {hasMore ? "+" : ""}
                            </Text>
                        )}
                        {hasMore && loadMoreError !== undefined && (
                            <Text size="sm" c="red" role="alert">
                                Не вдалося завантажити ще рядки: {describeError(loadMoreError)}
                            </Text>
                        )}
                        {hasMore && onLoadMore && (
                            <Button variant="default" size="sm" loading={loadingMore} onClick={onLoadMore}>
                                {loadMoreError !== undefined ? "Повторити" : "Показати ще"}
                            </Button>
                        )}
                    </div>
                )}
            </Surface>
        </div>
    );
}
