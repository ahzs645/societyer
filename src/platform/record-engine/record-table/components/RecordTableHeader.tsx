import { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { useIsMobile } from "@/lib/useIsMobile";
import { useRecordTableState, useRecordTableStoreHandle } from "../state/recordTableStore";
import { RecordTableHeaderCell } from "./RecordTableHeaderCell";
import { useFilteredRecords } from "../hooks/useFilteredRecords";
import { useRecordTableColumns } from "../hooks/useRecordTableColumns";
import { useRecordTableContextOrThrow } from "../contexts/RecordTableContext";

/**
 * Header row. The selection checkbox reflects whether *all filtered rows*
 * are selected, and toggles them as a group.
 */
export function RecordTableHeader({
  selectable,
  hasRowActions = false,
  showDragHandle = false,
}: {
  selectable: boolean;
  hasRowActions?: boolean;
  showDragHandle?: boolean;
}) {
  const isMobile = useIsMobile();
  const selected = useRecordTableState((s) => s.selectedRecordIds);
  const handle = useRecordTableStoreHandle();
  const filtered = useFilteredRecords();
  const { objectMetadata } = useRecordTableContextOrThrow();
  const { columns: visibleColumns, identifierFieldName, collapsed } = useRecordTableColumns(objectMetadata.labelIdentifierFieldName);

  const allSelected = useMemo(() => {
    if (filtered.length === 0) return false;
    return filtered.every((r: any) => selected.has(String(r._id)));
  }, [filtered, selected]);
  const someSelected = useMemo(() => {
    if (allSelected) return false;
    return filtered.some((r: any) => selected.has(String(r._id)));
  }, [filtered, selected, allSelected]);

  const toggleAll = () => {
    const next = new Set(selected);
    if (allSelected) {
      filtered.forEach((r: any) => next.delete(String(r._id)));
    } else {
      filtered.forEach((r: any) => next.add(String(r._id)));
    }
    handle.set({ selectedRecordIds: next, selectionAnchorId: null });
  };

  return (
    <tr className="record-table__header-row">
      {showDragHandle && <th className="record-table__drag-head" aria-hidden="true" />}
      {selectable && (
        <th className="record-table__checkbox-cell">
          <input
            type="checkbox"
            aria-label={allSelected ? "Deselect all rows" : "Select all rows"}
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected;
            }}
            onChange={toggleAll}
          />
        </th>
      )}
      {visibleColumns.map((column) => (
        <RecordTableHeaderCell
          key={column.viewFieldId}
          recordField={column}
          collapsed={collapsed.has(column.viewFieldId)}
          isLabelIdentifier={column.field.name === identifierFieldName}
          // Only the object's own identifier is pinned in place and cannot be
          // hidden; a first column standing in for it moves and hides freely.
          lockIdentifier={column.field.name === objectMetadata.labelIdentifierFieldName}
        />
      ))}
      {hasRowActions && (
        <th className="record-table__row-actions-head" aria-hidden={isMobile ? undefined : true}>
          {isMobile && (
            <button
              type="button"
              className="btn btn--ghost btn--sm btn--icon record-table__scroll-columns"
              aria-label="Switch between first and last columns"
              onClick={(event) => {
                const scroller = event.currentTarget.closest<HTMLElement>(".record-table__scroll, .record-table__virtuoso");
                if (!scroller) return;
                const end = scroller.scrollWidth - scroller.clientWidth;
                scroller.scrollLeft = scroller.scrollLeft < end - 1 ? end : 0;
              }}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </th>
      )}
      <th className="record-table__fill-head" aria-hidden="true" />
    </tr>
  );
}
