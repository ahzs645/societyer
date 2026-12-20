import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "@/hooks/usePermissions";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { MenuSection } from "../../../../components/Menu";
import { RecordTableMetadataEmpty } from "../../../../components/RecordTableMetadataEmpty";
import type { HydratedView } from "../../types";
import { useObjectRecordTableData } from "../hooks/useHydratedView";
import { RecordTable, type RecordTableCellRenderer } from "./RecordTable";
import { RecordTableFilterChips } from "./RecordTableFilterChips";
import { RecordTableFilterPopover } from "./RecordTableFilterPopover";
import { RecordTableScope } from "./RecordTableScope";
import { RecordTableViewToolbar } from "./RecordTableViewToolbar";
import { RecordTableCardList } from "./RecordTableCardList";
import { useRecordTableState } from "../state/recordTableStore";
import { useIsMobile } from "../../../../lib/useIsMobile";
import { withColumnDefaults } from "../hooks/useRecordTableColumns";
import { RecordListShortcuts } from "../../record-panel/RecordListShortcuts";
import type { ShortcutSection } from "../../../../lib/shortcutsRegistry";

type ViewSummary = { _id: string; name: string; position: number; isSystem: boolean };

/** Workspaces (per object) this browser session already asked to top up. */
const requestedMetadataSeeds = new Set<string>();

/**
 * Workspaces created before an object (or one of its seeded views) existed get
 * it the same way other objects arrive: the idempotent seeder runs once, for
 * someone allowed to change settings. Everyone else sees the "Metadata not
 * seeded" state with its one-click button until then.
 */
function useEnsureRecordMetadata({
  societyId,
  nameSingular,
  loading,
  objectMissing,
  views,
  requiredViewNames,
}: {
  societyId: Id<"societies"> | undefined;
  nameSingular: string;
  loading: boolean;
  objectMissing: boolean;
  views: ViewSummary[];
  requiredViewNames?: readonly string[];
}) {
  const { loaded, can } = usePermissions();
  const ensure = useMutation(api.seedRecordTableMetadata.ensureForSociety);
  const canSeed = loaded && can("settings:write");
  const missingView = !objectMissing && (requiredViewNames ?? []).some((name) => !views.some((view) => view.name === name));
  useEffect(() => {
    if (!societyId || loading || !canSeed || (!objectMissing && !missingView)) return;
    const key = `${societyId}:${nameSingular}`;
    if (requestedMetadataSeeds.has(key)) return;
    requestedMetadataSeeds.add(key);
    void ensure({ societyId }).catch(() => undefined);
  }, [societyId, nameSingular, loading, canSeed, objectMissing, missingView, ensure]);
}

/**
 * A metadata-driven register: loads the object's fields and saved views,
 * wires the view toolbar (search, filters, sort, group by, export, saved
 * views), the filter chips and the preview sidebar around one RecordTable.
 *
 * Pages hand over display-ready records (joins and roll-ups already applied,
 * every field a plain value so sorting, filtering, export and the sidebar all
 * read the same thing) and keep composite cells through `renderCell`.
 */
export function ObjectRecordTable({
  societyId,
  nameSingular,
  tableId,
  label,
  icon,
  objectLabel,
  records,
  loading = false,
  renderCell,
  renderRowActions,
  rowMenuSections,
  emptyState,
  selectable,
  onRecordClick,
  toolbarActions,
  quickFilters,
  filterViews,
  transformView,
  requiredViewNames,
  renderPhoneCard,
  openRecordId,
  keepColumns,
  sumColumns,
  shortcuts,
  children,
}: {
  societyId: Id<"societies"> | undefined;
  /** Object metadata name, e.g. "inventoryItem". */
  nameSingular: string;
  /** Distinguishes several tables of one object (scopes grouping/collapse memory). */
  tableId?: string;
  label: string;
  icon?: ReactNode;
  /** Used in the "Metadata not seeded" state, e.g. "inventory item". */
  objectLabel: string;
  records: any[];
  loading?: boolean;
  renderCell?: RecordTableCellRenderer;
  renderRowActions?: (record: any) => ReactNode;
  rowMenuSections?: (record: any) => MenuSection[];
  emptyState?: ReactNode;
  selectable?: boolean;
  /**
   * Opens the record's full surface (detail page or the page's own editor)
   * from the preview sidebar. Without it rows still open the preview.
   */
  onRecordClick?: (recordId: string, record: any) => void;
  toolbarActions?: ReactNode;
  /**
   * A status choice (a Segmented of the list's states, a filter chip) in the
   * toolbar's row after the view picker; phones give it the row under it.
   * The tools then show as icons and search as a button, so the row stays
   * one row on a laptop.
   */
  quickFilters?: ReactNode;
  /** Narrow the saved views offered by this page (e.g. route-specific ones). */
  filterViews?: (views: ViewSummary[]) => ViewSummary[];
  /** Page-level column adjustments (e.g. hide a column that never applies). */
  transformView?: (view: HydratedView | null) => HydratedView | null;
  /** Seeded views this page relies on; a workspace missing one is topped up. */
  requiredViewNames?: readonly string[];
  /**
   * Phones: show each record as this card instead of a frozen-column table
   * row. The cards follow the same search, filters, sort and group-by as the
   * table (group headers sit between them); kanban and calendar views are
   * unchanged.
   */
  renderPhoneCard?: (record: any) => ReactNode;
  /**
   * The page opens rows in its own record panel (RecordPanel): the id of the
   * record it shows, or null while none is open. Rows then open straight
   * through `onRecordClick` instead of the generic preview first, and the
   * panel can step through the rows (see RecordTableScope).
   */
  openRecordId?: string | null;
  /**
   * Field names that stay on screen while a side panel is open beside the
   * table (the identifier, date, amount and status); every other column
   * folds away. Without it the first three columns and money columns stay.
   */
  keepColumns?: readonly string[];
  /**
   * Money fields the footer totals for the rows shown (search and filters
   * applied) unless the view chose another calculation; the selection bar
   * totals the first of them for the checked rows.
   */
  sumColumns?: readonly string[];
  /** More keys for the list's `?` sheet (a create form's "Save and add another"). */
  shortcuts?: ShortcutSection[];
  /** Rendered inside the table scope after the table (bulk bars, footers). */
  children?: ReactNode;
}) {
  const [viewId, setViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const tableData = useObjectRecordTableData({ societyId, nameSingular, viewId });
  const objectMissing = !tableData.loading && !tableData.objectMetadata;
  useEnsureRecordMetadata({
    societyId,
    nameSingular,
    loading: tableData.loading,
    objectMissing,
    views: tableData.views,
    requiredViewNames,
  });
  const views = useMemo(
    () => (filterViews ? filterViews(tableData.views) : tableData.views),
    [filterViews, tableData.views],
  );
  // Joined so a page passing a fresh array literal each render keeps the view stable.
  const keepKey = keepColumns?.join(",") ?? "";
  const sumKey = sumColumns?.join(",") ?? "";
  const hydratedView = useMemo(
    () => withColumnDefaults(transformView ? transformView(tableData.hydratedView) : tableData.hydratedView, {
      keep: keepKey ? keepKey.split(",") : [],
      sum: sumKey ? sumKey.split(",") : [],
    }),
    [transformView, tableData.hydratedView, keepKey, sumKey],
  );

  if (objectMissing) return <RecordTableMetadataEmpty societyId={societyId} objectLabel={objectLabel} />;
  if (!tableData.objectMetadata || !societyId) {
    return (
      <div className="record-table__loading" aria-busy="true">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="record-table__loading-row" />
        ))}
      </div>
    );
  }

  return (
    <RecordTableScope
      tableId={tableId ?? nameSingular}
      objectMetadata={tableData.objectMetadata}
      hydratedView={hydratedView}
      records={records}
      recordPreview
      onRecordClick={onRecordClick ? (recordId, record) => onRecordClick(recordId, record) : undefined}
      openRecordId={onRecordClick ? openRecordId : undefined}
    >
      <RecordTableViewToolbar
        societyId={societyId}
        objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
        icon={icon}
        label={label}
        views={views}
        currentViewId={viewId ?? views[0]?._id ?? null}
        onChangeView={(next) => setViewId(next as Id<"views">)}
        onOpenFilter={() => setFilterOpen((open) => !open)}
        actions={toolbarActions}
        quickFilters={quickFilters}
        compactTools={quickFilters ? true : undefined}
        collapsibleSearch={Boolean(quickFilters)}
      />
      <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
      <RecordTableFilterChips />
      {openRecordId !== undefined && onRecordClick && (
        <RecordListShortcuts
          noun={(tableData.objectMetadata.labelSingular ?? objectLabel).toLowerCase()}
          nounPlural={(tableData.objectMetadata.labelPlural ?? `${objectLabel}s`).toLowerCase()}
          selectable={Boolean(selectable)}
          extra={shortcuts}
        />
      )}
      {/* Phones (table view): RecordTable draws the page's cards, with the
          row actions behind each card's "…" button. */}
      <RecordTable
        loading={loading || tableData.loading}
        selectable={selectable}
        emptyState={emptyState}
        renderCell={renderCell}
        renderRowActions={renderRowActions}
        rowMenuSections={rowMenuSections}
        renderPhoneCard={renderPhoneCard}
      />
      {children}
    </RecordTableScope>
  );
}
