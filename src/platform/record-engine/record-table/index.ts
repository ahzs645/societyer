// Public surface of the RecordTable module. Pages should only import from
// this file (or `../types`) — never reach into internal components/hooks.

export { RecordTable } from "./components/RecordTable";
export type { RecordTableCellRenderer } from "./components/RecordTable";
export { RecordTableScope } from "./components/RecordTableScope";
export { RecordTableToolbar } from "./components/RecordTableToolbar";
export { RecordTableViewToolbar } from "./components/RecordTableViewToolbar";
export { RecordTableFilterChips } from "./components/RecordTableFilterChips";
export { RecordTableFilterPopover } from "./components/RecordTableFilterPopover";
export { RecordTableSortPopover } from "./components/RecordTableSortPopover";
export { RecordTableBulkBar } from "./components/RecordTableBulkBar";
export type { BulkAction } from "./components/RecordTableBulkBar";
export { RecordTableEmpty } from "./components/RecordTableEmpty";
export { ObjectRecordTable } from "./components/ObjectRecordTable";
export { RecordTablePhoneCard } from "./components/RecordTablePhoneCard";
export { RECORD_TABLE_PAGE_SIZES, DEFAULT_RECORD_TABLE_PAGE_SIZE } from "./utils/viewDisplay";
export type { RecordTableDisplay } from "./utils/viewDisplay";
export type { RecordTableLoadingProgress } from "./state/recordTableStore";
export { staticRecordTable } from "./utils/staticRecordTable";
export { RecordListTable, RecordListTableMemory } from "./components/RecordListTable";
export { listTableMemoryKey, restoreListTableMemory } from "./utils/listTableMemory";
export { listViewFieldsHash } from "./utils/listViewState";
export type { StaticRecordTableDefinition } from "./components/RecordListTable";
export type { StaticFieldDefinition } from "./utils/staticRecordTable";
export type { RecordTableCardHelpers, RecordTableCardRecord, RecordTableCardRenderer } from "./components/RecordTableCardList";
export { recordPersonName, recordText, recordTitleText } from "./utils/recordTitle";

export { useObjectRecordTableData } from "./hooks/useHydratedView";
export { useFilteredRecords } from "./hooks/useFilteredRecords";
export { useRecordTableRowModel } from "./hooks/useRecordTableRowModel";
export { usePersistView } from "./hooks/usePersistView";

export {
  useRecordTableState,
  useRecordTableStoreHandle,
  useRecordTableIsDirty,
  computeIsDirty,
  useRecordTableIsViewEdited,
  computeIsViewEdited,
} from "./state/recordTableStore";

export { useRecordTableContextOrThrow } from "./contexts/RecordTableContext";
export { useRecordTableInlineEdit } from "./contexts/RecordTableInlineEditContext";
export type {
  RecordTableInlineEdit,
  RecordTableEditableColumn,
  RecordTableEditorKind,
  RecordTableCellEdit,
  InlineEditRecord,
} from "./contexts/RecordTableInlineEditContext";
export { RECORD_TABLE_GRID_SHORTCUTS } from "./utils/gridShortcuts";
export { useRecordTableRowContextOrThrow } from "./contexts/RecordTableRowContext";
export { formatCurrencyTotals, sumByCurrency } from "./utils/aggregateOperations";
export { TableDate } from "../record-field/components/display/DateFieldDisplay";
