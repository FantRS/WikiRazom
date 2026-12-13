import {
    columnFilteringFeature,
    columnSizingFeature,
    columnVisibilityFeature,
    createColumnHelper,
    createFilteredRowModel,
    createSortedRowModel,
    globalFilteringFeature,
    rowSortingFeature,
    tableFeatures,
    type ColumnDef,
    type RowData,
} from "@tanstack/react-table";

/**
 * Feature set shared by every admin DataTable. Built once at module scope because TanStack needs stable features.
 * Global filtering builds on column filtering, and each row-model slot follows the feature it needs.
 */
export const dataTableFeatures = tableFeatures({
    columnFilteringFeature,
    globalFilteringFeature,
    rowSortingFeature,
    columnVisibilityFeature,
    columnSizingFeature,
    filteredRowModel: createFilteredRowModel(),
    sortedRowModel: createSortedRowModel(),
});

export type DataTableFeatures = typeof dataTableFeatures;

/** Column definition for DataTable rows of type TData. */
export type DataTableColumnDef<TData extends RowData> = ColumnDef<DataTableFeatures, TData, any>;

/** Column helper bound to the shared feature set, so accessor value types are inferred per row type. */
export function createDataTableColumnHelper<TData extends RowData>() {
    return createColumnHelper<DataTableFeatures, TData>();
}

/** Id of the row-actions column. It is never hidden and never exported to CSV. */
export const DATA_TABLE_ACTIONS_COLUMN = "actions";
