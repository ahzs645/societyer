import { createContext, useContext, useMemo } from "react";
import { createStore, useStore } from "zustand";
import type {
  HydratedView,
  AggregateOperation,
  RecordField,
  ViewFilter,
  ViewFilterGroup,
  ViewFieldGroup,
  ViewGroup,
  ViewType,
  ViewCalendarLayout,
  ViewOpenRecordIn,
  ViewSort,
  ViewVisibility,
} from "../../types";
import type { DateRangeContext } from "../../../../lib/dateRanges";
import { todayDateOnly } from "../../../../../shared/dateOnly";
import { stageWrites, type StagedEdits, type StagedWrite } from "../utils/stagedEdits";
import { EMPTY_EDIT_HISTORY, type EditHistory } from "../utils/editHistory";

/**
 * Per-table-instance state. Mirrors Twenty's `createAtomComponentState`
 * pattern: every RecordTable on the page has its own independent store
 * (for selection, hover, focus, column widths, etc.), and components
 * inside it pull the store from context.
 *
 * ## Draft vs. saved
 *
 * View-level fields (columns / filters / sorts / density / searchTerm)
 * live at the top level as the *live* values — that's what the UI reads
 * and writes. `savedView` holds a snapshot of the last DB-synced state.
 * `isDirty` (selector) is true whenever live ≠ savedView, which drives
 * "You have unsaved changes" indicators. `markSaved()` promotes live
 * into savedView after a successful server write; `discardDraftChanges()`
 * throws away live edits and restores savedView. Interaction state
 * (selection / hover / focus / records) is intentionally *not* split —
 * dirty-checking those would be noise.
 */

export type CellPosition = { rowIndex: number; columnIndex: number };

export type PendingEdit = { value: unknown; token: number; settled: boolean };

let pendingEditToken = 0;

function sameValue(a: unknown, b: unknown) {
  if (Object.is(a, b)) return true;
  const isBlank = (value: unknown) => value === null || value === undefined || value === "";
  if (isBlank(a) && isBlank(b)) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function withoutPendingEdits(
  pending: Map<string, Map<string, PendingEdit>>,
  drop: (recordId: string, fieldName: string, edit: PendingEdit) => boolean,
) {
  let changed = false;
  const next = new Map<string, Map<string, PendingEdit>>();
  for (const [recordId, fields] of pending) {
    const kept = new Map<string, PendingEdit>();
    for (const [fieldName, edit] of fields) {
      if (drop(recordId, fieldName, edit)) changed = true;
      else kept.set(fieldName, edit);
    }
    if (kept.size > 0) next.set(recordId, kept);
  }
  return changed ? next : pending;
}

/** Records with the pending inline edits laid over them. */
export function applyPendingEdits(records: any[], pending: Map<string, Map<string, PendingEdit>>) {
  if (pending.size === 0) return records;
  return records.map((record) => {
    const fields = pending.get(String(record?._id));
    if (!fields) return record;
    const next = { ...record };
    for (const [fieldName, edit] of fields) next[fieldName] = edit.value;
    return next;
  });
}

type SavedViewSnapshot = {
  viewId: string | null;
  columns: RecordField[];
  density: "compact" | "comfortable";
  filters: ViewFilter[];
  filterGroups: ViewFilterGroup[];
  sorts: ViewSort[];
  type: ViewType;
  kanbanFieldMetadataId?: string;
  calendarFieldMetadataId?: string;
  calendarLayout: ViewCalendarLayout;
  fieldGroups: ViewFieldGroup[];
  searchTerm: string;
  anyFieldFilterValue: string;
  viewGroups: ViewGroup[];
  visibility: ViewVisibility;
  openRecordIn: ViewOpenRecordIn;
};

export type RecordTableState = {
  /* identity */
  tableId: string;
  objectMetadataId: string;
  viewId: string | null;

  /* columns — derived from the active view, but mutable for unsaved
     resize / reorder gestures */
  columns: RecordField[];
  setColumns: (columns: RecordField[]) => void;
  resizeColumn: (viewFieldId: string, size: number) => void;
  reorderColumns: (orderedViewFieldIds: string[]) => void;
  toggleColumnVisibility: (viewFieldId: string) => void;
  setColumnAggregateOperation: (viewFieldId: string, operation: AggregateOperation | null) => void;

  /* density */
  density: "compact" | "comfortable";
  setDensity: (density: "compact" | "comfortable") => void;

  /* filters + sort + search */
  filters: ViewFilter[];
  setFilters: (filters: ViewFilter[]) => void;
  filterGroups: ViewFilterGroup[];
  setFilterGroups: (filterGroups: ViewFilterGroup[]) => void;
  sorts: ViewSort[];
  setSorts: (sorts: ViewSort[]) => void;
  type: ViewType;
  setType: (type: ViewType) => void;
  kanbanFieldMetadataId?: string;
  setKanbanFieldMetadataId: (fieldMetadataId?: string) => void;
  calendarFieldMetadataId?: string;
  calendarLayout: ViewCalendarLayout;
  setCalendarFieldMetadataId: (fieldMetadataId?: string) => void;
  setCalendarLayout: (layout: ViewCalendarLayout) => void;
  fieldGroups: ViewFieldGroup[];
  setFieldGroups: (fieldGroups: ViewFieldGroup[]) => void;
  searchTerm: string;
  setSearchTerm: (searchTerm: string) => void;
  anyFieldFilterValue: string;
  setAnyFieldFilterValue: (anyFieldFilterValue: string) => void;
  viewGroups: ViewGroup[];
  setViewGroups: (viewGroups: ViewGroup[]) => void;
  visibility: ViewVisibility;
  setVisibility: (visibility: ViewVisibility) => void;
  openRecordIn: ViewOpenRecordIn;
  setOpenRecordIn: (openRecordIn: ViewOpenRecordIn) => void;

  /* phone selection mode — the toggle lives in the toolbar row when a
     toolbar is mounted, otherwise above the table */
  mobileSelectionMode: boolean;
  setMobileSelectionMode: (on: boolean) => void;
  mobileSelectable: boolean;
  setMobileSelectable: (on: boolean) => void;
  /** The column whose header menu is open (its viewFieldId). While one is,
   *  the table keeps its current layout so the menu isn't remounted. */
  openColumnMenu: string | null;
  setOpenColumnMenu: (viewFieldId: string | null) => void;
  /** Where the toolbar shows the filter chips, in its own row (wider screens);
   *  null puts them under the toolbar. */
  chipsSlot: HTMLElement | null;
  setChipsSlot: (slot: HTMLElement | null) => void;
  toolbarMounted: boolean;
  setToolbarMounted: (on: boolean) => void;
  /** The mounted toolbar's root: the filter editor floats from it. */
  toolbarElement: HTMLElement | null;
  /** Temporary folds on a narrow built-in view. Never part of a saved view. */
  responsiveFoldedColumns: ReadonlySet<string> | null;
  setToolbarElement: (element: HTMLElement | null) => void;

  /* selection */
  selectedRecordIds: Set<string>;
  setSelectedRecordIds: (next: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
  clearSelection: () => void;
  selectionAnchorId: string | null;
  selectRow: (visibleRows: readonly { _id: string }[], rowIndex: number, extendRange?: boolean) => void;

  /* interaction state */
  hoverPosition: CellPosition | null;
  setHoverPosition: (pos: CellPosition | null) => void;
  focusedCell: CellPosition | null;
  setFocusedCell: (pos: CellPosition | null) => void;
  editingCell: CellPosition | null;
  setEditingCell: (pos: CellPosition | null) => void;
  editingInitialValue?: string;
  setEditingInitialValue: (value?: string) => void;
  /**
   * Commits the open inline editor's draft the same way Enter does. Editors
   * register it while mounted so an outside click/tap can save the edit
   * before the editor is torn down. Returns false when the draft cannot be
   * saved (invalid JSON, …) and the editor should stay open.
   */
  editorFlush: (() => boolean | void) | null;
  setEditorFlush: (flush: (() => boolean | void) | null) => void;

  /**
   * Inline edits sent to the server but not yet reflected in `records`.
   * Shown straight away (optimistic) and marked pending until they land.
   */
  pendingEdits: Map<string, Map<string, PendingEdit>>;
  beginPendingEdit: (recordId: string, fieldName: string, value: unknown) => number;
  settlePendingEdit: (token: number, ok: boolean) => void;

  /*
   * Grid mode (RecordTable `inlineEdit`): the batch changeset not saved yet,
   * the session's undo/redo stack, and the screen-reader announcement.
   */
  stagedEdits: StagedEdits;
  stageEdits: (writes: StagedWrite[]) => void;
  clearStagedEdits: () => void;
  editHistory: EditHistory;
  setEditHistory: (history: EditHistory) => void;
  gridAnnouncement: string;
  announce: (message: string) => void;

  /* loaded records */
  serverProcessed: boolean;
  setServerProcessed: (value: boolean) => void;
  records: any[];
  setRecords: (records: any[]) => void;
  /**
   * Records still arriving in batches (`RecordTableScope` `loadingProgress`):
   * how many are loaded of how many there are. Null once complete.
   */
  loadingProgress: RecordTableLoadingProgress | null;
  setLoadingProgress: (progress: RecordTableLoadingProgress | null) => void;

  /* paging — the open page of a view shown in pages (interaction state,
     never dirty). Back to the first page whenever the search, filters,
     sort, grouping or view change. */
  pageIndex: number;
  setPageIndex: (pageIndex: number) => void;

  /* grouping — which groups are folded (interaction state, never dirty) */
  collapsedGroupKeys: Set<string>;
  setCollapsedGroupKeys: (keys: Set<string>) => void;
  toggleGroupCollapsed: (key: string) => void;

  /* cell range: the anchor corner; the focused cell is the other corner */
  rangeAnchor: CellPosition | null;
  setRangeAnchor: (pos: CellPosition | null) => void;

  /* filter editor — chips ask the (page-mounted) filter popover to open */
  filterEditorRequest: { filterIndex?: number; nonce: number } | null;
  requestFilterEditor: (filterIndex?: number) => void;
  clearFilterEditorRequest: () => void;

  /* phone "View options" sheet — the sort chip asks the toolbar to open it */
  viewOptionsRequest: number;
  requestViewOptions: () => void;

  /* record open in the preview panel (drives row highlight + condensing) */
  panelRecordId: string | null;
  setPanelRecordId: (recordId: string | null) => void;

  /* rows that just appeared (created / restored) and should flash */
  flashRecordIds: Set<string>;
  setFlashRecordIds: (ids: Set<string>) => void;

  /* organisation calendar for relative date filters and export names */
  dateContext: DateRangeContext;
  setDateContext: (context: DateRangeContext) => void;

  /* draft / current split */
  savedView: SavedViewSnapshot | null;
  /** Load a view from the server — replaces both live state and savedView. */
  loadView: (hydrated: HydratedView) => void;
  /** Promote current live state into savedView (call after server save). */
  markSaved: (savedState?: RecordTableState) => void;
  /**
   * Restore live state to savedView, throwing away unsaved edits.
   * `keepQuickSearch` leaves a transient search typed over a view that saves
   * none (choosing the view again resets its filters, not the search box).
   */
  discardDraftChanges: (options?: { keepQuickSearch?: boolean }) => void;
};

export type RecordTableLoadingProgress = { loaded: number; total: number };

export type RecordTableStore = ReturnType<typeof createRecordTableStore>;

export function createRecordTableStore(opts: {
  tableId: string;
  objectMetadataId: string;
  labelIdentifierFieldName?: string;
}) {
  const store = createStore<RecordTableState>()((set, get) => ({
    tableId: opts.tableId,
    objectMetadataId: opts.objectMetadataId,
    viewId: null,
    columns: [],
    density: "compact",
    filters: [],
    filterGroups: [],
    sorts: [],
    type: "table",
    kanbanFieldMetadataId: undefined,
    calendarFieldMetadataId: undefined,
    calendarLayout: "month",
    fieldGroups: [],
    searchTerm: "",
    anyFieldFilterValue: "",
    viewGroups: [],
    visibility: "personal",
    openRecordIn: "drawer",
    mobileSelectionMode: false,
    mobileSelectable: false,
    openColumnMenu: null,
    chipsSlot: null,
    toolbarMounted: false,
    toolbarElement: null,
    responsiveFoldedColumns: null,
    selectedRecordIds: new Set(),
    selectionAnchorId: null,
    hoverPosition: null,
    focusedCell: null,
    editingCell: null,
    editingInitialValue: undefined,
    editorFlush: null,
    pendingEdits: new Map(),
    stagedEdits: new Map(),
    editHistory: EMPTY_EDIT_HISTORY,
    gridAnnouncement: "",
    records: [],
    serverProcessed: false,
    setServerProcessed: (serverProcessed) => set({serverProcessed}),
    loadingProgress: null,
    pageIndex: 0,
    collapsedGroupKeys: new Set(),
    rangeAnchor: null,
    filterEditorRequest: null,
    viewOptionsRequest: 0,
    panelRecordId: null,
    flashRecordIds: new Set(),
    dateContext: { today: todayDateOnly() },
    savedView: null,

    setColumns: (columns) =>
      set({ columns: normalizeIdentifierColumn(columns, opts.labelIdentifierFieldName) }),
    resizeColumn: (viewFieldId, size) =>
      set((state) => ({
        columns: state.columns.map((c) =>
          c.viewFieldId === viewFieldId ? { ...c, size } : c,
        ),
      })),
    reorderColumns: (orderedViewFieldIds) =>
      set((state) => {
        const byId = new Map(state.columns.map((c) => [c.viewFieldId, c]));
        const reordered: RecordField[] = [];
        orderedViewFieldIds.forEach((id, i) => {
          const col = byId.get(id);
          if (col) reordered.push({ ...col, position: i });
        });
        // Keep any columns we didn't know about.
        for (const col of state.columns) {
          if (!orderedViewFieldIds.includes(col.viewFieldId)) reordered.push(col);
        }
        return {
          columns: normalizeIdentifierColumn(
            reordered,
            opts.labelIdentifierFieldName,
          ),
        };
      }),
    toggleColumnVisibility: (viewFieldId) =>
      set((state) => ({
        columns: state.columns.map((c) =>
          c.viewFieldId === viewFieldId &&
          c.field.name !== opts.labelIdentifierFieldName
            ? { ...c, isVisible: !c.isVisible }
            : c,
        ),
      })),
    setColumnAggregateOperation: (viewFieldId, aggregateOperation) =>
      set((state) => ({
        columns: state.columns.map((column) =>
          column.viewFieldId === viewFieldId
            ? { ...column, aggregateOperation }
            : column,
        ),
      })),

    setDensity: (density) => set({ density }),
    setFilters: (filters) => set({ filters }),
    setFilterGroups: (filterGroups) => set({ filterGroups }),
    setSorts: (sorts) => set({ sorts }),
    setType: (type) => set({ type }),
    setKanbanFieldMetadataId: (kanbanFieldMetadataId) => set({ kanbanFieldMetadataId }),
    setCalendarFieldMetadataId: (calendarFieldMetadataId) => set({ calendarFieldMetadataId }),
    setCalendarLayout: (calendarLayout) => set({ calendarLayout }),
    setFieldGroups: (fieldGroups) => set({ fieldGroups }),
    setSearchTerm: (searchTerm) => set({ searchTerm }),
    setAnyFieldFilterValue: (anyFieldFilterValue) => set({ anyFieldFilterValue }),
    setViewGroups: (viewGroups) => set({ viewGroups }),
    setVisibility: (visibility) => set({ visibility }),
    setOpenRecordIn: (openRecordIn) => set({ openRecordIn }),

    setSelectedRecordIds: (next) =>
      set((state) => {
        const resolved =
          typeof next === "function"
            ? (next as (prev: Set<string>) => Set<string>)(state.selectedRecordIds)
            : next;
        return { selectedRecordIds: resolved };
      }),
    clearSelection: () => set({ selectedRecordIds: new Set(), selectionAnchorId: null }),
    selectRow: (visibleRows, rowIndex, extendRange = false) => set((state) => {
      const row = visibleRows[rowIndex];
      if (!row) return state;
      const id = String(row._id);
      const selectedRecordIds = new Set(state.selectedRecordIds);
      const anchorIndex = extendRange && state.selectionAnchorId !== null
        ? visibleRows.findIndex((record) => String(record._id) === state.selectionAnchorId)
        : -1;
      if (extendRange) {
        const anchor = anchorIndex === -1 ? rowIndex : anchorIndex;
        for (let index = Math.min(anchor, rowIndex); index <= Math.max(anchor, rowIndex); index += 1) {
          selectedRecordIds.add(String(visibleRows[index]._id));
        }
      } else if (selectedRecordIds.has(id)) {
        selectedRecordIds.delete(id);
      } else {
        selectedRecordIds.add(id);
      }
      return { selectedRecordIds, selectionAnchorId: anchorIndex === -1 ? id : state.selectionAnchorId };
    }),
    setMobileSelectionMode: (mobileSelectionMode) => set({ mobileSelectionMode }),
    setMobileSelectable: (mobileSelectable) => set({ mobileSelectable }),
    setOpenColumnMenu: (openColumnMenu) => set({ openColumnMenu }),
    setChipsSlot: (chipsSlot) => set({ chipsSlot }),
    setToolbarMounted: (toolbarMounted) => set({ toolbarMounted }),
    setToolbarElement: (toolbarElement) => set({ toolbarElement }),

    setHoverPosition: (pos) => set({ hoverPosition: pos }),
    setFocusedCell: (pos) => set({ focusedCell: pos }),
    setEditingCell: (pos) => set({ editingCell: pos, editingInitialValue: pos ? get().editingInitialValue : undefined }),
    setEditingInitialValue: (value) => set({ editingInitialValue: value }),
    setEditorFlush: (editorFlush) => set({ editorFlush }),

    beginPendingEdit: (recordId, fieldName, value) => {
      const token = ++pendingEditToken;
      set((state) => {
        const next = new Map(state.pendingEdits);
        const fields = new Map(next.get(recordId) ?? []);
        fields.set(fieldName, { value, token, settled: false });
        next.set(recordId, fields);
        return { pendingEdits: next };
      });
      return token;
    },
    settlePendingEdit: (token, ok) =>
      set((state) => {
        const byId = new Map(state.records.map((record) => [String(record?._id), record]));
        // A failed save drops the edit, so the old value shows again. A saved
        // one stays until the records reflect it, so the old value never
        // flashes back in between.
        const pendingEdits = withoutPendingEdits(state.pendingEdits, (recordId, fieldName, edit) =>
          edit.token === token && (!ok || sameValue(byId.get(recordId)?.[fieldName], edit.value)),
        );
        if (!ok) return pendingEdits === state.pendingEdits ? state : { pendingEdits };
        let marked = false;
        const next = new Map(pendingEdits);
        for (const [recordId, fields] of pendingEdits) {
          for (const [fieldName, edit] of fields) {
            if (edit.token !== token) continue;
            const copy = new Map(next.get(recordId) ?? fields);
            copy.set(fieldName, { ...edit, settled: true });
            next.set(recordId, copy);
            marked = true;
          }
        }
        const result = marked ? next : pendingEdits;
        return result === state.pendingEdits ? state : { pendingEdits: result };
      }),

    stageEdits: (writes) =>
      set((state) => {
        const byId = new Map(state.records.map((record) => [String(record?._id), record]));
        const stagedEdits = stageWrites(state.stagedEdits, writes, (recordId, fieldName) => byId.get(recordId)?.[fieldName]);
        return stagedEdits === state.stagedEdits ? state : { stagedEdits };
      }),
    clearStagedEdits: () => set((state) => (state.stagedEdits.size === 0 ? state : { stagedEdits: new Map() })),
    setEditHistory: (editHistory) => set({ editHistory }),
    // A trailing zero-width space makes a repeated message announce again.
    announce: (message) =>
      set((state) => ({ gridAnnouncement: state.gridAnnouncement === message ? `${message}\u200b` : message })),

    setRecords: (records) =>
      set((state) => {
        if (state.pendingEdits.size === 0) return { records };
        const byId = new Map(records.map((record) => [String(record?._id), record]));
        // New server data: saved edits have landed, and unsaved ones that the
        // data already matches are done too.
        const pendingEdits = withoutPendingEdits(state.pendingEdits, (recordId, fieldName, edit) =>
          edit.settled || sameValue(byId.get(recordId)?.[fieldName], edit.value),
        );
        return { records, pendingEdits };
      }),

    setLoadingProgress: (loadingProgress) =>
      set((state) =>
        state.loadingProgress?.loaded === loadingProgress?.loaded && state.loadingProgress?.total === loadingProgress?.total
          ? state
          : { loadingProgress },
      ),
    setPageIndex: (pageIndex) => set({ pageIndex: Math.max(0, Math.floor(pageIndex)) }),

    setCollapsedGroupKeys: (collapsedGroupKeys) => set({ collapsedGroupKeys }),
    toggleGroupCollapsed: (key) =>
      set((state) => {
        const next = new Set(state.collapsedGroupKeys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return { collapsedGroupKeys: next };
      }),
    setRangeAnchor: (rangeAnchor) => set({ rangeAnchor }),
    requestFilterEditor: (filterIndex) =>
      set((state) => ({ filterEditorRequest: { filterIndex, nonce: (state.filterEditorRequest?.nonce ?? 0) + 1 } })),
    clearFilterEditorRequest: () => set({ filterEditorRequest: null }),
    requestViewOptions: () => set((state) => ({ viewOptionsRequest: state.viewOptionsRequest + 1 })),
    setPanelRecordId: (panelRecordId) => set({ panelRecordId }),
    setFlashRecordIds: (flashRecordIds) => set({ flashRecordIds }),
    setDateContext: (dateContext) =>
      set((state) =>
        state.dateContext.today === dateContext.today && state.dateContext.fiscalYearEnd === dateContext.fiscalYearEnd
          ? state
          : { dateContext },
      ),

    loadView: (hydrated) => {
      const normalizedColumns = normalizeIdentifierColumn(
        hydrated.columns,
        opts.labelIdentifierFieldName,
      );
      const snapshot: SavedViewSnapshot = {
        viewId: hydrated.view._id,
        columns: normalizedColumns,
        density: hydrated.view.density,
        filters: hydrated.view.filters,
        filterGroups: hydrated.view.filterGroups,
        sorts: hydrated.view.sorts,
        type: hydrated.view.type,
        kanbanFieldMetadataId: hydrated.view.kanbanFieldMetadataId,
        calendarFieldMetadataId: hydrated.view.calendarFieldMetadataId,
        calendarLayout: hydrated.view.calendarLayout ?? "month",
        fieldGroups: hydrated.view.fieldGroups,
        searchTerm: hydrated.view.searchTerm ?? "",
        anyFieldFilterValue: hydrated.view.anyFieldFilterValue ?? "",
        viewGroups: hydrated.view.groups,
        visibility: hydrated.view.visibility,
        openRecordIn: hydrated.view.openRecordIn,
      };
      set({
        viewId: snapshot.viewId,
        columns: snapshot.columns,
        density: snapshot.density,
        filters: snapshot.filters,
        filterGroups: snapshot.filterGroups,
        sorts: snapshot.sorts,
        type: snapshot.type,
        kanbanFieldMetadataId: snapshot.kanbanFieldMetadataId,
        calendarFieldMetadataId: snapshot.calendarFieldMetadataId,
        calendarLayout: snapshot.calendarLayout,
        fieldGroups: snapshot.fieldGroups,
        searchTerm: snapshot.searchTerm,
        anyFieldFilterValue: snapshot.anyFieldFilterValue,
        viewGroups: snapshot.viewGroups,
        visibility: snapshot.visibility,
        openRecordIn: snapshot.openRecordIn,
        savedView: snapshot,
      });
    },

    markSaved: (savedState) => {
      const s = savedState ?? get();
      set({
        savedView: {
          viewId: s.viewId,
          columns: s.columns,
          density: s.density,
          filters: s.filters,
          filterGroups: s.filterGroups,
          sorts: s.sorts,
          type: s.type,
          kanbanFieldMetadataId: s.kanbanFieldMetadataId,
          calendarFieldMetadataId: s.calendarFieldMetadataId,
          calendarLayout: s.calendarLayout,
          fieldGroups: s.fieldGroups,
          searchTerm: s.searchTerm,
          anyFieldFilterValue: s.anyFieldFilterValue,
          viewGroups: s.viewGroups,
          visibility: s.visibility,
          openRecordIn: s.openRecordIn,
        },
      });
    },

    discardDraftChanges: (options) => {
      const snap = get().savedView;
      if (!snap) return;
      const searchTerm = options?.keepQuickSearch && snap.searchTerm === "" ? get().searchTerm : snap.searchTerm;
      set({
        viewId: snap.viewId,
        columns: snap.columns,
        density: snap.density,
        filters: snap.filters,
        filterGroups: snap.filterGroups,
        sorts: snap.sorts,
        type: snap.type,
        kanbanFieldMetadataId: snap.kanbanFieldMetadataId,
        calendarFieldMetadataId: snap.calendarFieldMetadataId,
        calendarLayout: snap.calendarLayout,
        fieldGroups: snap.fieldGroups,
        searchTerm,
        anyFieldFilterValue: snap.anyFieldFilterValue,
        viewGroups: snap.viewGroups,
        visibility: snap.visibility,
        openRecordIn: snap.openRecordIn,
      });
    },
  }));
  // A new search, filter, sort, grouping or view starts again from page one
  // (the list it pages through is a different one). More records arriving
  // in batches keep the page.
  store.subscribe((state, previous) => {
    if (state.pageIndex === 0) return;
    if (
      state.viewId !== previous.viewId ||
      state.searchTerm !== previous.searchTerm ||
      state.filters !== previous.filters ||
      state.filterGroups !== previous.filterGroups ||
      state.sorts !== previous.sorts ||
      state.viewGroups !== previous.viewGroups ||
      state.type !== previous.type
    ) {
      store.setState({ pageIndex: 0 });
    }
  });
  return store;
}

function normalizeIdentifierColumn(
  columns: RecordField[],
  labelIdentifierFieldName?: string,
) {
  if (!labelIdentifierFieldName) return columns;
  const identifier = columns.find(
    (column) => column.field.name === labelIdentifierFieldName,
  );
  if (!identifier) return columns;
  const ordered = [
    { ...identifier, isVisible: true },
    ...columns.filter((column) => column.viewFieldId !== identifier.viewFieldId),
  ];
  return ordered.map((column, position) => ({ ...column, position }));
}

/* ----------------------- context & hooks ----------------------- */

export const RecordTableStoreContext = createContext<RecordTableStore | null>(null);

export function useRecordTableStoreOrThrow(): RecordTableStore {
  const store = useContext(RecordTableStoreContext);
  if (!store) {
    throw new Error(
      "useRecordTableStore must be used inside a <RecordTableScope>.",
    );
  }
  return store;
}

/**
 * Reactive selector hook — like Twenty's `useAtomComponentValue`. Pass
 * a selector function and the component re-renders when that slice
 * changes.
 */
export function useRecordTableState<T>(selector: (state: RecordTableState) => T): T {
  const store = useRecordTableStoreOrThrow();
  return useStore(store, selector);
}

/**
 * Imperative handle — for event handlers that don't need to re-render
 * on state changes. Analogous to Twenty's `useRecoilCallback`/Jotai's
 * `store.get`/`store.set`.
 */
export function useRecordTableStoreHandle() {
  const store = useRecordTableStoreOrThrow();
  // Authority checks compare handles across awaited saves. Ordinary query
  // refreshes retain the same store; only a genuine scope change replaces it.
  return useMemo(() => ({
    get: store.getState,
    set: store.setState,
    subscribe: store.subscribe,
  }), [store]);
}

/* ----------------------- dirty-checking ----------------------- */

function filtersEqual(a: ViewFilter[], b: ViewFilter[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.fieldMetadataId !== y.fieldMetadataId ||
      x.operator !== y.operator ||
      JSON.stringify(x.value) !== JSON.stringify(y.value)
    ) {
      return false;
    }
  }
  return true;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sortsEqual(a: ViewSort[], b: ViewSort[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].fieldMetadataId !== b[i].fieldMetadataId ||
      a[i].direction !== b[i].direction
    ) {
      return false;
    }
  }
  return true;
}

function columnsEqual(a: RecordField[], b: RecordField[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].viewFieldId !== b[i].viewFieldId ||
      a[i].position !== b[i].position ||
      a[i].size !== b[i].size ||
      a[i].isVisible !== b[i].isVisible
    ) {
      return false;
    }
  }
  return true;
}

export function computeIsDirty(s: RecordTableState): boolean {
  const snap = s.savedView;
  if (!snap) return false;
  return (
    s.viewId !== snap.viewId ||
    s.density !== snap.density ||
    // A quick search is transient: it only counts as a change when the
    // saved view itself carries a search (which it then edits or clears).
    (snap.searchTerm !== "" && s.searchTerm !== snap.searchTerm) ||
    s.anyFieldFilterValue !== snap.anyFieldFilterValue ||
    s.type !== snap.type ||
    s.kanbanFieldMetadataId !== snap.kanbanFieldMetadataId ||
    s.calendarFieldMetadataId !== snap.calendarFieldMetadataId ||
    s.calendarLayout !== snap.calendarLayout ||
    s.visibility !== snap.visibility ||
    s.openRecordIn !== snap.openRecordIn ||
    !filtersEqual(s.filters, snap.filters) ||
    !jsonEqual(s.filterGroups, snap.filterGroups) ||
    !jsonEqual(s.fieldGroups, snap.fieldGroups) ||
    !jsonEqual(s.viewGroups, snap.viewGroups) ||
    !sortsEqual(s.sorts, snap.sorts) ||
    !columnsEqual(s.columns, snap.columns)
  );
}

/** Returns true whenever the live view state differs from what's saved on the server. */
export function useRecordTableIsDirty(): boolean {
  return useRecordTableState(computeIsDirty);
}

/**
 * Whether the rows on show are no longer the view's own: its filters, sort or
 * saved search were changed (or cleared) since it loaded. Columns, density and
 * a transient quick search don't count; the view still shows what it says.
 */
export function computeIsViewEdited(s: RecordTableState): boolean {
  const snap = s.savedView;
  if (!snap) return false;
  return (
    (snap.searchTerm !== "" && s.searchTerm !== snap.searchTerm) ||
    s.anyFieldFilterValue !== snap.anyFieldFilterValue ||
    !filtersEqual(s.filters, snap.filters) ||
    !jsonEqual(s.filterGroups, snap.filterGroups) ||
    !sortsEqual(s.sorts, snap.sorts)
  );
}

/** Whether the sort on show is one the person chose, not the view's own. */
export function computeIsSortEdited(s: RecordTableState): boolean {
  return !s.savedView || !sortsEqual(s.sorts, s.savedView.sorts);
}

export function useRecordTableIsViewEdited(): boolean {
  return useRecordTableState(computeIsViewEdited);
}
