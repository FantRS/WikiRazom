/*
 * The expanded view of a table from a page: a full-screen modal with the table as a DataTable. Columns sort by their kind
 * (number, date or text) and empty cells go last; search covers every column; the header stays on top while the rows
 * scroll. Sorting and search live in the modal only, the page document is not touched.
 */
import { useMemo } from "react";
import { Modal } from "@mantine/core";
import { createDataTableColumnHelper, type DataTableColumnDef } from "./features";
import { DataTable } from "./DataTable";
import { buildReadTable, compareCells, isEmptyCell, TABLE_SEARCH_MIN_ROWS, type ReadTable } from "./readTableModel";

/** One body row of the modal: its position in the table, and its cell texts. */
interface ReadRow {
    index: number;
    cells: string[];
}

/** Stable row id for DataTable (module scope, so the row models are not rebuilt on every render). */
const rowId = (row: ReadRow) => String(row.index);

/** Column id of a table column. The export reads the cell texts back by this id. */
const columnIdOf = (column: number) => `c${column}`;

function columnsOf(model: ReadTable): DataTableColumnDef<ReadRow>[] {
    const h = createDataTableColumnHelper<ReadRow>();
    return model.headers.map((header, column) => {
        const kind = model.kinds[column];
        // Blank cells and dash marks have no sort value, so they sort last. The dash is still drawn and exported.
        return h.accessor((row) => (isEmptyCell(row.cells[column] ?? "") ? undefined : row.cells[column]), {
            id: columnIdOf(column),
            header,
            sortUndefined: "last",
            sortFn: (rowA, rowB, columnId) => compareCells(kind, String(rowA.getValue(columnId)), String(rowB.getValue(columnId))),
            cell: ({ row }) => row.original.cells[column] ?? "",
            enableGlobalFilter: true,
            enableHiding: false,
        });
    });
}

export interface ReadTableSource {
    /** Cell texts row by row, in the order the table shows them when it is expanded. */
    matrix: string[][];
    /** Leading rows made of header cells. */
    headerCount: number;
}

export interface ReadTableModalProps {
    /** The table to show, or null while the modal is closed. */
    source: ReadTableSource | null;
    /** Modal title, and the accessible name of the table. */
    title: string;
    /** File name for the CSV export, without the extension. The date is added by the table. */
    exportName: string;
    onClose: () => void;
}

export function ReadTableModal({ source, title, exportName, onClose }: ReadTableModalProps) {
    const model = useMemo(() => (source ? buildReadTable(source.matrix, source.headerCount) : null), [source]);
    const data = useMemo(() => (model ? model.rows.map((cells, index) => ({ index, cells })) : []), [model]);
    const columns = useMemo(() => (model ? columnsOf(model) : []), [model]);

    return (
        <Modal
            opened={source !== null}
            onClose={onClose}
            fullScreen
            title={title}
            padding="md"
            closeButtonProps={{ "aria-label": "Закрити таблицю" }}
            className="read-table-modal"
        >
            {model && (
                <DataTable<ReadRow>
                    label={title}
                    data={data}
                    columns={columns}
                    getRowId={rowId}
                    emptyTitle="Таблиця порожня"
                    emptyDescription="На сторінці немає рядків даних."
                    searchPlaceholder={data.length >= TABLE_SEARCH_MIN_ROWS ? "Пошук у таблиці" : undefined}
                    searchLabel="Пошук у таблиці"
                    exportFileName={exportName}
                    // The file holds the cell texts as they are, the same file the page's CSV export writes.
                    exportValue={(row, columnId) => row.cells[Number(columnId.slice(1))] ?? ""}
                    wrapCells
                    maxHeight="calc(100dvh - 180px)"
                />
            )}
        </Modal>
    );
}
