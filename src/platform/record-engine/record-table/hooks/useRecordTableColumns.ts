import { useContext, useMemo } from "react";
import { useIsMobile } from "../../../../lib/useIsMobile";
import { limitColumnsForPhone } from "../../../../lib/mobileTableLayout";
import { InsideInspectorContext, useInspectorPanel } from "../../../../components/InspectorPanel";
import { FIELD_TYPES, type FieldMetadata, type HydratedView, type RecordField } from "../../types";
import type { AggregateOperation } from "../../types";
import { useRecordTableState } from "../state/recordTableStore";
import { moneyColumnFitWidth } from "../utils/moneyColumnWidth";

/** First N visible columns stay when a side panel condenses the table. */
const CONDENSED_KEEP_LEADING = 3;

type PanelPriorityConfig = {
  collapsibleWhenPanelOpen?: boolean;
  panelPriority?: "high" | "low";
  /** This column gives up width first when the table is wider than its frame (it truncates). */
  shrinkToFit?: boolean;
};

function panelConfig(column: RecordField): PanelPriorityConfig {
  return (column.field.config ?? {}) as PanelPriorityConfig;
}

/** A column marked to stay whenever a side panel is open (`panelPriority: "high"`). */
export function isAlwaysKept(column: RecordField) {
  const config = panelConfig(column);
  return config.panelPriority === "high" || config.collapsibleWhenPanelOpen === false;
}

/**
 * Whether a column folds away while a side panel is open beside the table.
 *
 * - The column that opens the record never folds.
 * - When any shown column is marked always-kept (`config.panelPriority:
 *   "high"`, which finance lists set on their identifier, date, amount and
 *   status), exactly those stay and every other column folds.
 * - Otherwise field metadata can still decide per column
 *   (`collapsibleWhenPanelOpen`, `panelPriority: "low"`), and by default the
 *   first three visible columns and any money column stay.
 */
export function isCollapsibleWhenPanelOpen(column: RecordField, visibleIndex: number, isLabelIdentifier: boolean, keptExplicitly = false) {
  if (isLabelIdentifier) return false;
  const config = panelConfig(column);
  if (keptExplicitly) return !isAlwaysKept(column);
  if (typeof config.collapsibleWhenPanelOpen === "boolean") return config.collapsibleWhenPanelOpen;
  if (config.panelPriority === "high") return false;
  if (config.panelPriority === "low") return true;
  if (column.field.fieldType === FIELD_TYPES.CURRENCY) return false;
  return visibleIndex >= CONDENSED_KEEP_LEADING;
}

/** The columns that fold beside an open panel (viewFieldIds), by the rule above. */
export function foldedColumns(columns: RecordField[], identifierFieldName: string | undefined): Set<string> {
  const collapsed = new Set<string>();
  if (columns.length <= CONDENSED_KEEP_LEADING + 1) return collapsed;
  const keptExplicitly = columns.some(isAlwaysKept);
  columns.forEach((column, index) => {
    if (isCollapsibleWhenPanelOpen(column, index, column.field.name === identifierFieldName, keptExplicitly)) {
      collapsed.add(column.viewFieldId);
    }
  });
  return collapsed;
}

const SHRINK_NAME = /^(description|memo|narration|notes?|details?|bankDescription|reference)$/i;

/**
 * The column that gives up width when the table is wider than its frame, so
 * amounts never scroll out of view: one marked `config.shrinkToFit`, else a
 * plain text column named like a description or memo.
 */
export function isShrinkColumn(column: RecordField) {
  const config = panelConfig(column);
  if (typeof config.shrinkToFit === "boolean") return config.shrinkToFit;
  return column.field.fieldType === FIELD_TYPES.TEXT && (SHRINK_NAME.test(column.field.name) || /^description$/i.test(column.field.label));
}

/** Narrowest a column gets while giving up width: a description, other text, the record's name. */
export const SHRINK_MIN_WIDTH = { description: 140, text: 96, identifier: 160 } as const;

export type ShrinkColumn = { viewFieldId: string; size: number; min: number };

/**
 * The columns that give up width, in turn, when the table is wider than its
 * frame, each with the narrowest it may get: description-like columns
 * (isShrinkColumn) first, then other plain text columns that are not marked
 * always-kept, then, last, the record's name. Money, dates, numbers and
 * statuses never shrink, so amounts are never cut off.
 */
export function shrinkOrder(columns: RecordField[], collapsed: ReadonlySet<string>, labelIdentifierFieldName?: string): ShrinkColumn[] {
  const open = columns.filter((column) => !collapsed.has(column.viewFieldId));
  const first = open.filter(isShrinkColumn);
  const identifier = resolveIdentifierFieldName(open, labelIdentifierFieldName);
  const plainText = (column: RecordField) =>
    column.field.fieldType === FIELD_TYPES.TEXT && panelConfig(column).shrinkToFit !== false && !STATUS_NAME.test(column.field.name);
  const then = open.filter(
    (column) => !first.includes(column) && column.field.name !== identifier && plainText(column) && !isAlwaysKept(column),
  );
  const last = open.filter((column) => !first.includes(column) && column.field.name === identifier && plainText(column));
  const entry = (min: number) => (column: RecordField): ShrinkColumn => {
    // Fit the longest word and a touch menu (48px including padding). Cap
    // the estimate so an unusually long label cannot force a wider table.
    const longest = Math.max(...column.field.label.split(/\s+/).map((word) => word.length));
    const labelWidth = Math.min(SHRINK_MIN_WIDTH.description, 48 + 7 * longest);
    return { viewFieldId: column.viewFieldId, size: column.size, min: Math.max(min, labelWidth) };
  };
  return [
    ...first.map(entry(SHRINK_MIN_WIDTH.description)),
    ...then.map(entry(SHRINK_MIN_WIDTH.text)),
    ...last.map(entry(SHRINK_MIN_WIDTH.identifier)),
  ];
}

/**
 * How many px each shrinking column gives up so `overflow` px disappear:
 * the first takes as much as it can (down to its `min`), then the next.
 * Columns already at or below their `min` give nothing.
 */
export function planColumnShrink(columns: ReadonlyArray<ShrinkColumn>, overflow: number): Map<string, number> {
  const cuts = new Map<string, number>();
  let left = Math.ceil(overflow);
  for (const column of columns) {
    if (left <= 0) break;
    const cut = Math.min(left, Math.max(0, column.size - column.min));
    if (cut > 0) {
      cuts.set(column.viewFieldId, cut);
      left -= cut;
    }
  }
  return cuts;
}

/**
 * A view with page-level column defaults: `keep` fields stay on screen
 * beside an open panel (see isCollapsibleWhenPanelOpen) and `sum` money
 * fields total in the footer unless the view already chose a calculation.
 */
export function withColumnDefaults(
  view: HydratedView | null,
  { keep = [], sum = [] }: { keep?: readonly string[]; sum?: readonly string[] },
): HydratedView | null {
  if (!view || (keep.length === 0 && sum.length === 0)) return view;
  const kept = new Set(keep);
  const summed = new Set(sum);
  let changed = false;
  const columns = view.columns.map((column) => {
    const keepIt = kept.has(column.field.name) && !isAlwaysKept(column);
    const sumIt = summed.has(column.field.name) && !column.aggregateOperation;
    if (!keepIt && !sumIt) return column;
    changed = true;
    return {
      ...column,
      ...(sumIt ? { aggregateOperation: "sum" as AggregateOperation } : {}),
      field: keepIt ? { ...column.field, config: { ...(column.field.config ?? {}), panelPriority: "high" } } : column.field,
    };
  });
  return changed ? { ...view, columns } : view;
}

/**
 * The field that opens the record: the object's label identifier when the view
 * shows it, otherwise the first visible column (a view that splits a name into
 * first/last columns would else have no way into the record from the table).
 */
export function resolveIdentifierFieldName(columns: RecordField[], labelIdentifierFieldName?: string) {
  if (labelIdentifierFieldName && columns.some((column) => column.field.name === labelIdentifierFieldName)) {
    return labelIdentifierFieldName;
  }
  return columns[0]?.field.name;
}

/** Status-like by name even when stored as plain text ("reviewStatus"). */
const STATUS_NAME = /(^|[a-z])(status|state|stage)$/i;

/**
 * The field that reads as a record's status, in order of preference: a
 * select named like a status, any select, then a status-named text or
 * yes/no field (a receipt's "Status": "Voided"). The phone column cap keeps
 * it in view and the automatic phone card draws it as the badge.
 */
export function pickStatusField(fields: FieldMetadata[]): FieldMetadata | undefined {
  return (
    fields.find((field) => field.fieldType === FIELD_TYPES.SELECT && STATUS_NAME.test(field.name)) ??
    fields.find((field) => field.fieldType === FIELD_TYPES.SELECT) ??
    fields.find((field) => STATUS_NAME.test(field.name) && (field.fieldType === FIELD_TYPES.TEXT || field.fieldType === FIELD_TYPES.BOOLEAN))
  );
}

export type RecordTableColumns = {
  /** Columns the body renders (the visible ones, in order; capped on phones). */
  columns: RecordField[];
  /** Field name of the column that opens the record (see resolveIdentifierFieldName). */
  identifierFieldName: string | undefined;
  /** Fields folded for a narrow built-in view or a side panel. */
  collapsed: ReadonlySet<string>;
  /** Column indexes keyboard navigation and range copy may land on. */
  navigable: number[];
};

/**
 * Whether a side panel is open beside this table: the table's own preview,
 * or any drawer in the docked inspector column (a page's record panel, a
 * form). A table that is itself inside the inspector does not count.
 */
export function useSidePanelOpen() {
  const previewOpen = useRecordTableState((state) => state.panelRecordId !== null);
  const inspector = useInspectorPanel();
  const insideInspector = useContext(InsideInspectorContext);
  return previewOpen || (!insideInspector && Boolean(inspector?.activePanelId));
}

/**
 * Single source of truth for which columns the header, rows, footer, group
 * rows and keyboard navigation work with, so they cannot disagree. Money
 * columns are at least as wide as their largest amount (moneyColumnFitWidth).
 */
export function useRecordTableColumns(labelIdentifierFieldName?: string): RecordTableColumns {
  const allColumns = useRecordTableState((state) => state.columns);
  const records = useRecordTableState((state) => state.records);
  const panelOpen = useSidePanelOpen();
  const responsiveFolds = useRecordTableState((state) => state.responsiveFoldedColumns);
  const isMobile = useIsMobile();

  return useMemo(() => {
    const shown = allColumns
      .filter((column) => column.isVisible)
      .map((column) => {
        if (column.field.fieldType !== FIELD_TYPES.CURRENCY) return column;
        const fit = moneyColumnFitWidth(column, records);
        return fit > column.size ? { ...column, size: fit } : column;
      });
    const identifierFieldName = resolveIdentifierFieldName(shown, labelIdentifierFieldName);
    // Phones render the identifier, a status-like column and the next one or
    // two; the rest stay in the record drawer and the view's column settings
    // (which read the store).
    const columns = limitColumnsForPhone(
      shown,
      isMobile,
      (column) => column.field.name === identifierFieldName,
      (candidates) => {
        const status = pickStatusField(candidates.map((column) => column.field));
        return status ? candidates.find((column) => column.field === status) : undefined;
      },
    );
    // Phone cards and open panels have their own field priorities.
    const collapsed = isMobile ? new Set<string>()
      : panelOpen ? foldedColumns(columns, identifierFieldName)
      : responsiveFolds ?? new Set<string>();
    const navigable = columns.map((_, index) => index).filter((index) => !collapsed.has(columns[index].viewFieldId));
    return { columns, identifierFieldName, collapsed, navigable };
  }, [allColumns, records, isMobile, labelIdentifierFieldName, panelOpen, responsiveFolds]);
}
