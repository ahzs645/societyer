import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ChevronDown, CheckCircle2, FileUp, Inbox, Keyboard, MoreHorizontal, Plus, Download, Tags, Zap, X, SearchX, PiggyBank } from "lucide-react";
import { Segmented } from "../../../components/primitives";
import { Select } from "../../../components/Select";
import { Menu, type MenuItem } from "../../../components/Menu";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu";
import { EmptyState } from "../../../components/ui";
import { useRecordTableState, useRecordTableStoreHandle } from "@/platform/record-engine/record-table/state/recordTableStore";
import { useFilteredRecords } from "@/platform/record-engine/record-table/hooks/useFilteredRecords";
import {
  CATEGORISATION_METHOD_OPTIONS,
  hasQuickFilterParams,
  quickStateFromFilters,
  quickStateFromParams,
  reviewCounts,
  transactionsEmptyKind,
  withoutQuickFilterParams,
  withQuickState,
  type CategorisationMethod,
  type FilterableTransaction,
  type QuickFilterFieldIds,
  type ReviewChoice,
  type TransactionFilterState,
} from "./transactionFilters";
import type { FinanceTagsApi } from "./useFinanceTags";

/**
 * The quick filters in the transactions toolbar: All / To review / Reviewed
 * (with counts), how a line was categorised, and a tag. With `ids` they read
 * and write the table's own filters (chips, Clear filters, saved views);
 * without (a table setup that predates the fields) they keep the old
 * URL-held state that filters the rows before the table.
 */
export function TransactionsQuickFilters({
  ids,
  urlState,
  onUrlChange,
  rows,
  tags,
}: {
  ids: QuickFilterFieldIds | null;
  urlState: TransactionFilterState;
  onUrlChange: (next: TransactionFilterState) => void;
  /** Every row the table holds, for the queue counts. */
  rows: readonly FilterableTransaction[];
  tags: FinanceTagsApi;
}) {
  const filters = useRecordTableState((state) => state.filters);
  const handle = useRecordTableStoreHandle();
  const state = useMemo(() => (ids ? quickStateFromFilters(filters, ids) : urlState), [filters, ids, urlState]);
  const set = (next: TransactionFilterState) => {
    if (ids) handle.set({ filters: withQuickState(handle.get().filters, ids, next) });
    else onUrlChange(next);
  };
  const counts = useMemo(() => reviewCounts(rows, state), [rows, state]);
  const tagOptions = tags.options;
  const selectedTag = state.tagId ? tags.tag(state.tagId) : undefined;
  // An archived tag in a filter still filters; show it in the picker too.
  const options = selectedTag && !tagOptions.some((option) => option.value === selectedTag._id)
    ? [...tagOptions, { value: selectedTag._id, label: `${selectedTag.name} (archived)`, hint: tags.group(selectedTag.groupId)?.name ?? "", color: tags.colorOf(selectedTag._id) }]
    : tagOptions;
  return (
    <div className="txn-quick-filters" role="group" aria-label="Review and quick filters">
      <Segmented<ReviewChoice>
        className="txn-quick-filters__review"
        value={state.review}
        onChange={(review) => set({ ...state, review })}
        // The queue keeps its count; All and Reviewed name theirs to screen readers (the view picker counts what shows).
        items={[
          { id: "all", label: "All", ariaLabel: `All, ${counts.all.toLocaleString("en-CA")}` },
          { id: "to_review", label: "To review", count: counts.to_review },
          { id: "reviewed", label: "Reviewed", ariaLabel: `Reviewed, ${counts.reviewed.toLocaleString("en-CA")}` },
        ]}
      />
      {/* Method and tag pick lists show where the row has room (wide screens); elsewhere the
          Filter button offers both fields, and a chosen one shows as a chip. */}
      <Select<CategorisationMethod>
        size="sm"
        className="txn-quick-filters__select"
        aria-label="Categorization method"
        value={state.method ?? ""}
        onChange={(method) => set({ ...state, method: method || undefined })}
        options={CATEGORISATION_METHOD_OPTIONS.map((option) => ({ value: option.value, label: option.label, hint: option.hint }))}
        placeholder="Any method"
        clearable
        clearLabel="Any method"
        menuMinWidth={260}
      />
      <Select
        size="sm"
        className="txn-quick-filters__select"
        aria-label="Tag"
        value={state.tagId ?? ""}
        onChange={(tagId) => set({ ...state, tagId: tagId || undefined })}
        options={options}
        placeholder={tags.loaded && options.length === 0 ? "No tags yet" : "Any tag"}
        clearable
        clearLabel="Any tag"
        searchable
        disabled={options.length === 0}
        menuMinWidth={240}
      />
    </div>
  );
}

/**
 * Turns a link's `review`, `method` and `tag` parameters into table filters
 * once the saved view has loaded, then drops them from the URL (the filters
 * show as chips and save with the view from there). Renders nothing.
 */
export function TransactionQuickFilterLink({ ids }: { ids: QuickFilterFieldIds }) {
  const [params, setParams] = useSearchParams();
  const handle = useRecordTableStoreHandle();
  const viewId = useRecordTableState((state) => state.viewId);
  const linked = hasQuickFilterParams(params);
  const key = linked ? `${params.get("review") ?? ""}|${params.get("method") ?? ""}|${params.get("tag") ?? ""}` : "";
  useEffect(() => {
    if (!key || !viewId) return;
    // Run after the scope's own view-loading effect in this commit (as TransactionLinkFilters does).
    const timer = window.setTimeout(() => {
      const current = handle.get().filters;
      const next = quickStateFromParams(params, quickStateFromFilters(current, ids));
      handle.set({ filters: withQuickState(current, ids, next) });
      setParams((prev) => withoutQuickFilterParams(prev), { replace: true });
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the three parameters read here
  }, [key, viewId, ids, handle, setParams]);
  return null;
}

/**
 * The toolbar's actions: "Import" (statements, receipts), "Add transaction",
 * and a "…" menu for rules, tags, export and shortcuts. Neighbouring features
 * add their own entries through `importItems` (e.g. "Undo an import") and
 * `moreItems`. `compact` is the phone row's form: an icon "Add" and one "…"
 * menu that leads with the import items.
 */
export function TransactionsToolbarActions({
  canWrite,
  receiptsWaiting,
  onImportStatement,
  onAddTransaction,
  onExport,
  onShortcuts,
  onApplyRules,
  rulesPending,
  exportDisabled,
  importItems = [],
  moreItems = [],
  compact = false,
}: {
  canWrite: boolean;
  /** Receipts in the inbox waiting for a transaction (for the menu's count). */
  receiptsWaiting?: string;
  onImportStatement: () => void;
  onAddTransaction: () => void;
  onExport: () => void;
  onShortcuts: () => void;
  /** Runs "Apply rules" (the rules notice's action), when rules match uncategorised lines. */
  onApplyRules?: () => void;
  rulesPending?: number;
  exportDisabled?: boolean;
  importItems?: MenuItem[];
  moreItems?: MenuItem[];
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const importMenu: MenuItem[] = [
    ...(canWrite ? [{ id: "statement", label: "Import a bank statement", hint: "OFX, QFX, QBO or CSV", icon: <FileUp size={14} />, onSelect: onImportStatement }] : []),
    { id: "receipts", label: "Match receipts", hint: "The receipt inbox", icon: <Inbox size={14} />, right: receiptsWaiting, onSelect: () => navigate("/app/financials/receipt-inbox") },
    ...importItems,
  ];
  const otherItems: MenuItem[] = [
    ...(onApplyRules && rulesPending ? [{ id: "apply-rules", label: "Apply rules", hint: `${rulesPending} uncategorized ${rulesPending === 1 ? "line matches" : "lines match"}`, icon: <Zap size={14} />, disabled: !canWrite, onSelect: onApplyRules }] : []),
    { id: "rules", label: "Manage rules", icon: <Zap size={14} />, onSelect: () => navigate("/app/transaction-rules") },
    { id: "tags", label: "Manage tags", icon: <Tags size={14} />, onSelect: () => navigate("/app/financials/tags") },
    { id: "export", label: "Export", icon: <Download size={14} />, disabled: exportDisabled, onSelect: onExport },
    ...(compact ? [] : [{ id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard size={14} />, onSelect: onShortcuts }]),
    ...moreItems,
  ];
  if (compact) {
    return (
      <>
        {canWrite && (
          <button type="button" className="record-table__toolbar-button txn-toolbar__add-icon" aria-label="Add transaction" title="Add transaction" onClick={onAddTransaction}>
            <Plus size={16} aria-hidden="true" />
          </button>
        )}
        <Menu
          align="right"
          sheetTitle="Transactions"
          // Hints under their labels: side by side, a phone squeezes "Suggest categories" into a column.
          described
          trigger={
            <button type="button" className="record-table__toolbar-button txn-toolbar__more" aria-label="Import and more actions" title="Import and more actions">
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
          }
          sections={[
            { id: "import", label: "Import", items: importMenu },
            { id: "more", label: "More", items: otherItems },
          ]}
        />
      </>
    );
  }
  return (
    <>
      <Menu
        align="right"
        sheetTitle="Import"
        trigger={
          <button type="button" className="btn btn--sm txn-toolbar__import">
            <FileUp size={12} aria-hidden="true" /> Import <ChevronDown size={12} aria-hidden="true" />
          </button>
        }
        sections={[{ id: "import", items: importMenu }]}
      />
      {canWrite && (
        <button type="button" className="btn btn--sm btn--accent txn-toolbar__add" onClick={onAddTransaction}>
          <Plus size={12} aria-hidden="true" /> <span>Add<span className="finance-label-wide"> transaction</span></span>
        </button>
      )}
      <MoreActionsMenu align="right" label="" items={otherItems} />
    </>
  );
}

/**
 * The table, or the empty state that fits when its filters leave no rows:
 * an emptied review queue is good news ("You're all caught up"); other
 * filters offer to clear them. Mount inside the table scope.
 */
export function TransactionsTableEmptyGate({
  ids,
  loading,
  scope,
  children,
}: {
  ids: QuickFilterFieldIds | null;
  loading: boolean;
  /** A filter the page applies before the table (one import's lines): with no rows left, say so and offer to clear it. */
  scope?: { description: string; onClear: () => void };
  children: ReactNode;
}) {
  const records = useRecordTableState((state) => state.records);
  const filters = useRecordTableState((state) => state.filters);
  const searchTerm = useRecordTableState((state) => state.searchTerm);
  const handle = useRecordTableStoreHandle();
  const filtered = useFilteredRecords();
  if (!loading && records.length === 0 && scope) {
    return (
      <div className="card txn-empty">
        <EmptyState
          icon={<SearchX size={18} />}
          title="No lines left here"
          description={scope.description}
          action={<button type="button" className="btn btn--sm" onClick={scope.onClear}><X size={12} aria-hidden="true" /> Show all transactions</button>}
        />
      </div>
    );
  }
  if (loading || records.length === 0 || filtered.length > 0) return <>{children}</>;
  const kind = transactionsEmptyKind(filters, ids, searchTerm);
  const showAll = () => handle.set(ids ? { filters: withQuickState(filters, ids, { review: "all" }) } : { filters: [] });
  if (kind === "caught_up") {
    return (
      <div className="card txn-empty">
        <EmptyState
          icon={<CheckCircle2 size={18} />}
          title="You're all caught up"
          description="Nothing left to review. New lines from imports and bank feeds land here."
          action={<button type="button" className="btn btn--sm" onClick={showAll}>Show all transactions</button>}
        />
      </div>
    );
  }
  if (kind === "categorised") {
    return (
      <div className="card txn-empty">
        <EmptyState
          icon={<CheckCircle2 size={18} />}
          title="You're all caught up"
          description="Every transaction has a category."
          action={<button type="button" className="btn btn--sm" onClick={() => handle.set({ filters: ids ? withQuickState(filters, ids, { review: quickStateFromFilters(filters, ids).review }) : [] })}>Show all categories</button>}
        />
      </div>
    );
  }
  return (
    <div className="card txn-empty">
      <EmptyState
        icon={<SearchX size={18} />}
        title={searchTerm.trim() ? `Nothing matches “${searchTerm.trim()}”` : "Nothing matches your filters"}
        description="Try fewer filters or different words to see more activity."
        action={
          <>
            {searchTerm.trim() && <button type="button" className="btn btn--sm" onClick={() => handle.get().setSearchTerm("")}><X size={12} aria-hidden="true" /> Clear search</button>}
            {filters.length > 0 && <button type="button" className="btn btn--sm" onClick={() => handle.set({ filters: [], filterGroups: [] })}><X size={12} aria-hidden="true" /> Clear filters</button>}
          </>
        }
      />
    </div>
  );
}

/** No bank lines at all yet: import a statement, add one by hand, or connect a feed. */
export function TransactionsFirstRun({
  canWrite,
  onImportStatement,
  onAddTransaction,
  connectHint,
  onConnect,
}: {
  canWrite: boolean;
  onImportStatement: () => void;
  onAddTransaction: () => void;
  /** What connecting a bank feed involves here, when nothing is connected. */
  connectHint?: string;
  onConnect?: () => void;
}) {
  return (
    <div className="card financials-empty-card">
      <EmptyState
        icon={<PiggyBank size={18} />}
        title="No transactions yet"
        description={`Bank lines you import or add appear here to categorize and review.${connectHint ? ` ${connectHint}` : ""}`}
        action={
          <>
            {canWrite && <button type="button" className="btn-action btn-action--primary" onClick={onImportStatement}><FileUp size={12} aria-hidden="true" /> Import a statement</button>}
            {canWrite && <button type="button" className="btn-action" onClick={onAddTransaction}><Plus size={12} aria-hidden="true" /> Add a transaction</button>}
            {onConnect && <button type="button" className="btn-action" onClick={onConnect}>Connect a bookkeeping source</button>}
            <Link className="btn-action" to="/app/financials/chart-of-accounts">Chart of accounts</Link>
          </>
        }
      />
    </div>
  );
}

/**
 * Whether a notice was put away for this session (until what it says, its
 * `signature`, changes), and the function that puts it away.
 */
export function useDismissedNotice(id: string, signature: string): [boolean, () => void] {
  const storageKey = `societyer:dismissed-notice:${id}`;
  const [dismissed, setDismissed] = useState<string | null>(() => readSession(storageKey));
  return [
    dismissed === signature,
    () => {
      writeSession(storageKey, signature);
      setDismissed(signature);
    },
  ];
}

/** A notice that can be put away for this session (until what it says changes). */
export function DismissibleNotice({ id, signature, children }: { id: string; signature: string; children: ReactNode }) {
  const storageKey = `societyer:dismissed-notice:${id}`;
  const [dismissed, setDismissed] = useState<string | null>(() => readSession(storageKey));
  if (dismissed === signature) return null;
  return (
    <div className="txn-notice">
      <div className="txn-notice__body">{children}</div>
      <button
        type="button"
        className="btn btn--ghost btn--sm btn--icon txn-notice__close"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => {
          writeSession(storageKey, signature);
          setDismissed(signature);
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

function readSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Blocked storage: the notice just stays dismissed until the page reloads.
  }
}
