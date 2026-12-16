import { useLayoutEffect, useMemo, useState } from "react";
import { Columns } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RecordField } from "../../types";
import { useRecordTableContextOrThrow } from "../contexts/RecordTableContext";
import { useSidePanelOpen, isAlwaysKept } from "../hooks/useRecordTableColumns";
import { useRecordTableState, useRecordTableStoreHandle } from "../state/recordTableStore";
import { getViewGroupBy } from "../utils/groupRecords";

// First to leave when a built-in register runs out of room. Keep identifiers,
// status, amounts, review flags and upcoming deadlines even if the remaining
// columns still need horizontal scrolling. Unknown fields stay in the table.
const secondary: Partial<Record<string, string[]>> = {
  agreement: ["kind", "term", "counterparty"],
  member: ["joinedAt", "email"],
  director: ["termStart"],
  meeting: ["motionCount", "type", "location"],
  document: ["tags", "linkedRecordCount", "sourceSystemLabel"],
  grant: ["committee", "publicIntake", "sources"],
  task: ["goalId", "committeeId"],
};

/** Reversible, local presentation only. Never change the saved or draft view. */
export function RecordTableColumnFit() {
  const { objectMetadata } = useRecordTableContextOrThrow();
  const priority = Object.hasOwn(secondary, objectMetadata.nameSingular) ? secondary[objectMetadata.nameSingular] : undefined;
  const { t } = useTranslation();
  const handle = useRecordTableStoreHandle();
  const toolbar = useRecordTableState((s) => s.toolbarElement);
  const columns = useRecordTableState((s) => s.columns);
  const filters = useRecordTableState((s) => s.filters);
  const sorts = useRecordTableState((s) => s.sorts);
  const group = useRecordTableState((s) => getViewGroupBy(s.viewGroups)?.fieldMetadataId);
  const untouched = useRecordTableState((s) => s.savedView?.columns === s.columns);
  const searching = useRecordTableState((s) => Boolean(s.searchTerm.trim() || s.anyFieldFilterValue));
  const panelOpen = useSidePanelOpen();
  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    if (!priority || !toolbar || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(toolbar.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [priority, toolbar]);

  const extra = useMemo(() => {
    if (!priority || !width || panelOpen || !untouched || searching) return [];
    const visible = columns.filter((column) => column.isVisible);
    const protectedFields = new Set([...filters, ...sorts].map((entry) => entry.fieldMetadataId));
    // Use the original widths, never the squeezed cells. Allow a little
    // compression for text before folding a whole field.
    // The grants register also has preview, edit and archive actions. Leave
    // room for them so that "Next action" can still describe the work.
    const actions = objectMetadata.nameSingular === "grant" ? 140 : 0;
    let excess = visible.reduce((sum, column) => sum + column.size, 0) + actions - width;
    const result: RecordField[] = [];
    for (const name of priority) {
      if (excess <= width * 0.08 || visible.length - result.length <= 4) break;
      const candidate = visible.find((column) => column.field.name === name);
      if (!candidate || name === objectMetadata.labelIdentifierFieldName || isAlwaysKept(candidate) ||
          candidate.aggregateOperation || candidate.fieldMetadataId === group || protectedFields.has(candidate.fieldMetadataId)) continue;
      result.push(candidate);
      excess -= candidate.size;
    }
    return result;
  }, [priority, width, panelOpen, untouched, searching, columns, sorts, filters, group, objectMetadata.labelIdentifierFieldName, objectMetadata.nameSingular]);

  // The keyboard model, header, cells, group rows and totals all consume
  // this same set. The column picker, exports and record preview do not.
  useLayoutEffect(() => {
    if (expanded || !extra.length) return;
    const folded = new Set(extra.map((column) => column.viewFieldId));
    const state = handle.get();
    const visible = state.columns.filter((column) => column.isVisible);
    const focused = state.editingCell ?? state.focusedCell;
    if (focused && folded.has(visible[focused.columnIndex]?.viewFieldId)) {
      setExpanded(true);
      return;
    }
    handle.set({ responsiveFoldedColumns: folded });
    return () => handle.set({ responsiveFoldedColumns: null });
  }, [handle, extra, expanded]);

  if (!extra.length) return null;
  const names = extra.map((column) => column.field.label).join(", ");
  return (
    <button
      type="button"
      className="record-table__toolbar-button record-table__column-fit"
      aria-expanded={expanded}
      aria-description={names}
      title={names}
      onClick={() => {
        if (expanded) handle.set({ focusedCell: null, rangeAnchor: null });
        setExpanded((open) => !open);
      }}
    >
      <Columns size={13} aria-hidden="true" />
      {expanded ? t("recordTable.fewerColumns", "Fewer columns") :
        t("recordTable.moreColumns", { count: extra.length, defaultValue: extra.length === 1 ? "{{count}} more column" : "{{count}} more columns" })}
    </button>
  );
}

/** Checked fields are still part of this view, including its exports. */
export function FoldedColumnsNote({ className }: { className?: string }) {
  const { t } = useTranslation();
  const folded = useRecordTableState((s) => s.responsiveFoldedColumns);
  const columns = useRecordTableState((s) => s.columns);
  if (!folded?.size) return null;
  const fields = columns.filter((column) => folded.has(column.viewFieldId)).map((column) => column.field.label).join(", ");
  return (
    <small className={className}>
      {t("recordTable.foldedColumns", { fields, defaultValue: "Includes columns folded to fit this screen — {{fields}}" })}
    </small>
  );
}
