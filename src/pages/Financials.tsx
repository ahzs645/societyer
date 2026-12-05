import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { ImportCandidatesNotice } from "../components/ImportCandidatesNotice";
import { Drawer, Field, Flag } from "../components/ui";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { useCreateIntent } from "../hooks/useCreateIntent";
import { FinanceCreateMenu } from "../features/financials/components/FinanceCreateMenu";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { DatePicker } from "../components/DatePicker";
import { Select } from "../components/Select";
import { formatDate, formatDateTime, pluralize } from "../lib/format";
import { organizationTodayISO } from "../lib/dateRanges";
import { formatMoney } from "../lib/money";
import { Money } from "../components/Money";
import { usePathTab } from "../hooks/usePathTab";
import { VARIANCE_HELP } from "../features/financials/components/VarianceCell";
import { BudgetLinesTable, type BudgetLine } from "../features/financials/components/BudgetLinesTable";
import { isDemoMode } from "../lib/demoMode";
import { StatementImportDrawer } from "../features/financials/dataImports/StatementImportDrawer";
import { useImportFilterChips } from "../features/financials/dataImports/ImportHistory";
import { RuleJobsProvider, TransactionCategoryCell } from "../features/financials/rules";
import { ImportedDataTab } from "../features/financials/imported/ImportedDataTab";
import { FINANCIALS_TABS, FINANCIALS_VIEW_PATHS, FinancialsNav } from "../features/financials/components/FinancialsNav";
import { RuleDrawerProvider } from "../features/financials/transactions/RuleDrawerHost";
import { TransactionsBulkBar } from "../features/financials/transactions/TransactionsBulkBar";
import { useTransactionsSurface } from "../features/financials/transactions/useTransactionsSurface";
import { useFinanceTags } from "../features/financials/transactions/useFinanceTags";
import { TransactionsSelectionSummary } from "../features/financials/transactions/TransactionsSummary";
import {
  TransactionQuickFilterLink,
  TransactionsFirstRun,
  TransactionsQuickFilters,
  TransactionsTableEmptyGate,
} from "../features/financials/transactions/TransactionsToolbar";
import { TransactionPhoneCard, type TransactionCardRow } from "../features/financials/transactions/TransactionPhoneCard";
import { RulesPendingNotice, TransactionsToolbarMenus } from "../features/financials/transactions/TransactionsToolbarMenus";
import { notifyTransactionsChanged } from "../features/financials/transactions/transactionSnapshotSync";
import { AddBankTransactionDrawer } from "../features/financials/reconciliation/AddBankTransactionDrawer";
import { NeedsYouCard, useNeedsYou } from "../features/financials/insights/NeedsYouCard";
import { fiscalYearChoices, ledgerAssetsToDate, ledgerTotalsForWindow, type AccountingBasis } from "../features/financials/insights/ledgerYear";
import { formatNeedsYouCount } from "../../shared/financeNeedsYou";
import type { ReferenceNames } from "../../shared/functions/financeHome";
import { TransactionsExportDialog } from "../features/financials/transactions/TransactionsExportDialog";
import { TransactionHotkeys, TransactionShortcutsSheet } from "../features/financials/transactions/TransactionShortcuts";
import { useTransactionBulkEdit } from "../features/financials/transactions/useTransactionBulkEdit";
import {
  matchesTransactionFilters,
  quickFilterFieldIds,
  quickFilterValues,
  quickStateFromFilters,
  readTransactionFilters,
  withQuickFilter,
  withTransactionFilters,
  type FilterableTransaction,
  type QuickFilterFieldIds,
  type ReviewChoice,
  type TransactionFilterState,
} from "../features/financials/transactions/transactionFilters";
import { isSplitTransaction, transactionTagIds } from "../../shared/transactionLines";
import { Database, FileUp, KeyRound, Link2, PiggyBank, PlusCircle, RefreshCw, ShieldCheck, Table2, Trash2 } from "lucide-react";
import { WaveCredentialDrawer } from "../features/financials/components/WaveCredentialDrawer";
import { InfoPopover } from "../components/InfoPopover";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useToast } from "../components/Toast";
import { appliesBcSocietyRules } from "../../shared/entityRuleScope";
import { fiscalWindow } from "../../shared/functions/treasury";
import { useConfirm } from "../components/Modal";
import { hasErrors, validateBudgetLineInput, type FieldErrors } from "../../shared/recordValidation";
import {
  WaveHealthPanel,
  redactWaveHealthResult,
} from "../features/financials/components/WaveHealthPanel";
import { WaveResourceDrawer } from "../features/financials/components/WaveCacheExplorer";
import { OperatingSubscriptionsCard, ProviderCard } from "../features/financials/components/FinancialDashboardCards";
import { StatTile } from "../components/StatTile";
import { InvestedReservesTile, useInvestedReserves } from "../features/businessRegisters/InvestedReserves";
import { MobileFold } from "../components/MobileFold";
import { SortableTh } from "../components/SortableTh";
import { useSortableRows } from "../hooks/useSortableRows";
import { YearOverYearFinancialsCard } from "../features/financials/components/YearOverYearFinancialsCard";
import {
  OPERATING_SUBSCRIPTION_INTERVALS,
  OPERATING_SUBSCRIPTION_STATUSES,
  monthlyEstimateCents,
  newOperatingSubscriptionForm,
  operatingSubscriptionFormFromRow,
  optionalText,
} from "../features/financials/lib/operatingSubscriptions";
import {
  activeBookkeepingConnection,
  isBrowserBackedWaveConnection,
} from "../features/financials/lib/waveResources";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { usePermissions } from "../hooks/usePermissions";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
  TableDate,
} from "@/platform/record-engine";
import { useRecordTableState } from "@/platform/record-engine/record-table/state/recordTableStore";
import { withColumnDefaults } from "@/platform/record-engine/record-table/hooks/useRecordTableColumns";
import type { Id } from "../../convex/_generated/dataModel";
import type { FieldMetadata } from "@/platform/record-engine";
import { openGlobalAssetCreate } from "@/features/assets/GlobalAssetCreate";
import { assetCategoryFromTransaction, isAssetPurchaseTransaction } from "../features/assets/assetUtils";
import { useCompleteFinanceSummary, useFinanceSources } from "../features/financials/reports/useCompleteFinanceSummary";
import { FinancialInsightsLazy } from "../features/financials/insights/lazy";
import type { FinanceMoreMetrics } from "../features/financials/insights/FinancialInsights";
import { TransactionLinkFilters } from "../features/financials/insights/TransactionLinkFilters";
import { useIsMobile } from "../lib/useIsMobile";
import { BudgetGridDrawer } from "../features/financials/components/BudgetGridDrawer";
import { StoredTotalsStarter } from "../features/financials/settings/StoredTotalsStarter";

// Financials › Imported data › Statements to verify (formerly the Finance imports page).
const FinanceImportsRegisters = lazy(() => import("./EvidenceRegisters").then((m) => ({ default: m.FinanceImportsRegisters })));

/** Beside the open transaction the table keeps these; the other columns fold (useRecordTableColumns). */
const TRANSACTION_KEEP_COLUMNS = ["date", "description", "amountCents", "status"];
/**
 * The built-in view's columns as first seeded (name and width). While a
 * workspace's view still has exactly these, nobody has chosen columns, and
 * the page shows the set that fits a laptop (TRANSACTION_DEFAULT_HIDDEN
 * left off, through Options › Columns) instead of eleven cut-off columns.
 */
const SEEDED_TRANSACTION_COLUMNS: Record<string, number> = {
  description: 272, date: 102, amountCents: 130, account: 180, method: 170, category: 200,
  fundRestrictionId: 150, memo: 300, receiptStatus: 104, status: 104, items: 150,
};
const TRANSACTION_DEFAULT_HIDDEN = new Set(["method", "fundRestrictionId", "memo", "items"]);
/** Widths for the default set: description gives way first, category keeps room for "Uncategorized" and a suggestion. */
const TRANSACTION_DEFAULT_SIZES: Record<string, number> = { description: 240, date: 104, amountCents: 124, account: 160, category: 220, receiptStatus: 108, status: 96 };
/** The page title for each view (the sidebar names the views the same way). */
const VIEW_TITLES: Record<(typeof FINANCIALS_TABS)[number], string> = {
  overview: "Financials",
  transactions: "Transactions",
  imported: "Imported data",
  subscriptions: "Subscriptions",
};

/** "Restricted" means three different figures; each says which it is. */
const RESTRICTED_BANK_HELP = (
  <p>
    The balance of bank accounts flagged as restricted. Restricted grants (money received for a set purpose) are on
    the Treasurer's report, and fund balances from the ledger are under Accounting.
  </p>
);

export function FinancialsPage() {
  const { canWrite, canEditSettings, canManageIntegration } = useFinancePermissions();
  const society = useSociety();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Only what the open tab (or drawer) uses is loaded; see each query's gate.
  // Each view has its own address (/app/financials/transactions); older ?tab= links move there.
  const [tab, setTab] = usePathTab(FINANCIALS_TABS, "overview", "/app/financials", FINANCIALS_VIEW_PATHS);
  const onOverview = tab === "overview";
  const onTransactions = tab === "transactions";
  const items = useQuery(api.financials.list, society ? { societyId: society._id } : "skip");
  const orgHistory = useQuery(api.organizationHistory.list, society && onOverview ? { societyId: society._id } : "skip");
  const connections = useQuery(
    api.financialHub.connections,
    society ? { societyId: society._id } : "skip",
  );
  const [overviewCurrency, setOverviewCurrency] = useState<string | undefined>();
  // The open side panel's transaction stays live while it is worked on.
  const [panelTransactionId, setPanelTransactionId] = useState<string | null>(null);
  // The review queue the table shows (from its filters), so the panel knows when a line leaves it.
  const [tableReview, setTableReview] = useState<ReviewChoice>("all");
  const watchTransactionIds = useMemo(() => (panelTransactionId ? [panelTransactionId] : []), [panelTransactionId]);
  // The complete ledger and bank snapshot: the overview's figures and the transactions table.
  const sources = useFinanceSources(society?._id, onOverview || onTransactions, { watchTransactionIds });
  const { summary: hub, currencies, currency } = useCompleteFinanceSummary(sources, society?.fiscalYearEnd, overviewCurrency);
  const accounts = sources.books?.accounts as any[] | undefined;
  const transactions = sources.transactions;

  // The ledger figures' basis (Books settings); the overview sums the snapshot for one fiscal year.
  const booksSettings = useQuery(api.accounting.booksSettings, society && onOverview ? { societyId: society._id } : "skip") as { accountingBasis?: AccountingBasis } | undefined;
  const [ledgerYearLabel, setLedgerYearLabel] = useState<string | null>(null);
  const operatingSubscriptions = useQuery(
    api.financialHub.operatingSubscriptions,
    society && tab === "subscriptions" ? { societyId: society._id } : "skip",
  );
  const oauth = useQuery(
    api.financialHub.oauthUrl,
    society ? { societyId: society._id } : "skip",
  );
  const markConnected = useMutation(api.financialHub.markConnectionConnected);
  const disconnect = useMutation(api.financialHub.disconnect);
  const sync = useAction(api.financialHub.sync);
  const syncWaveCache = useAction(api.waveCache.sync);
  const checkWaveHealth = useAction(api.waveCache.healthCheck);
  const upsertBudget = useMutation(api.financialHub.upsertBudget);
  const removeBudget = useMutation(api.financialHub.removeBudget);
  const upsertOperatingSubscription = useMutation(api.financialHub.upsertOperatingSubscription);
  const removeOperatingSubscription = useMutation(api.financialHub.removeOperatingSubscription);
  const [linkTxn, setLinkTxn] = useState<any>(null);
  // Purchase links show in the transactions table; the item list only when the link drawer is open.
  const inventoryItems = useQuery(api.inventoryHub.items, society && linkTxn ? { societyId: society._id } : "skip");
  const inventoryLinks = useQuery(api.inventoryHub.receiptLinks, society && onTransactions ? { societyId: society._id } : "skip");
  const assets = useQuery(api.assets.list, society && onTransactions ? { societyId: society._id } : "skip");
  // Account and fund names for the table and export (not the rules workspace, which carries every transaction).
  const referenceNames = useQuery(api.financeHome.referenceNames, society && onTransactions ? { societyId: society._id } : "skip") as ReferenceNames | undefined;
  const linkInventoryReceipt = useMutation(api.inventoryHub.linkReceipt);
  const unlinkInventoryReceipt = useMutation(api.inventoryHub.unlinkReceipt);
  const updateAsset = useMutation(api.assets.update);
  const [linkTargetType, setLinkTargetType] = useState<"asset" | "inventory">("asset");
  const [linkAssetId, setLinkAssetId] = useState("");
  const [linkItemId, setLinkItemId] = useState("");
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [waveHealthBusy, setWaveHealthBusy] = useState(false);
  const [waveHealth, setWaveHealth] = useState<any>(null);
  // Connecting Wave with this workspace's own access token (kept in the access vault).
  const [waveCredentialOpen, setWaveCredentialOpen] = useState(false);
  const [budgetForm, setBudgetForm] = useState<{ id?: string; category: string; planned: string } | null>(null);
  const [budgetErrors, setBudgetErrors] = useState<FieldErrors>({});
  const [budgetGridOpen, setBudgetGridOpen] = useState(false);
  const [subscriptionForm, setSubscriptionForm] = useState<any>(null);
  const [selectedWaveResourceId, setSelectedWaveResourceId] = useState<string | null>(null);
  const [addTransactionOpen, setAddTransactionOpen] = useState(false);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [statementImportOpen, setStatementImportOpen] = useState(false);
  useCreateIntent("import-csv", "financials:write", () => setStatementImportOpen(true), Boolean(society));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // "Wave data" became "Imported data" (every source, not one provider): old links still land there.
  useEffect(() => {
    if (searchParams.get("tab") !== "wave") return;
    const next = new URLSearchParams(searchParams);
    next.set("tab", "imported");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const selectedWaveResource = useQuery(
    api.waveCache.resource,
    selectedWaveResourceId ? { id: selectedWaveResourceId as any } : "skip",
  );

  const sorted = (items ?? []).slice().sort((a, b) => b.fiscalYear.localeCompare(a.fiscalYear));
  const latest = sorted[0];
  const fiscalYear = latest?.fiscalYear ?? new Date().getFullYear().toString();
  // Budget lines follow the fiscal year the hub reports on (the current one).
  const budgetFiscalYear: string = hub?.budgetFiscalYear ?? fiscalYear;
  // The window the budget actuals are summed over, for the links into them.
  const budgetRange = hub?.budgetFiscalYear ? fiscalWindow(hub.budgetFiscalYear, society?.fiscalYearEnd) : null;
  // The provider feed (Wave) owns Sync/Cache/Disconnect; manual bank accounts
  // and internal postings also live on "connected" rows but are not a feed.
  const activeConnection = activeBookkeepingConnection(connections);
  // Bank figures and transactions show whenever the books hold them, whether
  // they came from a feed, a CSV import or a feed that was since disconnected.
  const hasBankData = (hub?.bankAccountCount ?? 0) > 0 || (transactions?.length ?? 0) > 0;
  const browserBackedWaveConnection = isBrowserBackedWaveConnection(activeConnection);
  const importedBudgetReviewCount = (orgHistory?.budgets ?? []).filter((budget: any) => budget.status === "NeedsReview").length;
  const linksByTransactionId = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const link of (inventoryLinks ?? []) as any[]) {
      if (!link.financialTransactionId) continue;
      const rows = map.get(link.financialTransactionId) ?? [];
      rows.push(link);
      map.set(link.financialTransactionId, rows);
    }
    return map;
  }, [inventoryLinks]);
  const assetsByTransactionId = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const asset of (assets ?? []) as any[]) {
      if (!asset.purchaseTransactionId) continue;
      const rows = map.get(String(asset.purchaseTransactionId)) ?? [];
      rows.push(asset);
      map.set(String(asset.purchaseTransactionId), rows);
    }
    return map;
  }, [assets]);
  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "financialTransaction",
    viewId: currentViewId,
  });
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  // The quick filters are table filters on three derived fields. A table setup
  // from before those fields is topped up (by someone who may change settings);
  // until then the quick filters narrow the rows before the table, as before.
  const quickIds = useMemo(() => (tableData.objectMetadata ? quickFilterFieldIds(tableData.objectMetadata.fields) : null), [tableData.objectMetadata]);
  // The review choice shows in its own segmented control, so it needs no chip or Filter count.
  const quietQuickFields = useMemo(() => (quickIds ? [quickIds.review] : undefined), [quickIds]);
  const { loaded: permissionsLoaded, can } = usePermissions();
  const ensureMetadata = useMutation(api.seedRecordTableMetadata.ensureForSociety);
  const [metadataTopUp, setMetadataTopUp] = useState(false);
  useEffect(() => {
    if (!onTransactions || !society || !tableData.objectMetadata || quickIds || metadataTopUp || !permissionsLoaded || !can("settings:write")) return;
    setMetadataTopUp(true);
    void ensureMetadata({ societyId: society._id }).catch(() => undefined);
  }, [can, ensureMetadata, metadataTopUp, onTransactions, permissionsLoaded, quickIds, society, tableData.objectMetadata]);
  // On phones only the frozen description and one more column fit, so the
  // amount moves up beside the description instead of sitting off-screen.
  const isMobile = useIsMobile();
  const financialHydratedView = useMemo(() => {
    if (!tableData.hydratedView) return null;
    const visibleNow = tableData.hydratedView.columns.filter((column) => column.isVisible);
    const untouchedSeed = tableData.hydratedView.view.isSystem
      && visibleNow.length === Object.keys(SEEDED_TRANSACTION_COLUMNS).length
      && visibleNow.every((column) => SEEDED_TRANSACTION_COLUMNS[column.field.name] === column.size);
    let columns = tableData.hydratedView.columns.map((column) => {
      const name = column.field.name;
      let next = name === "items" ? { ...column, field: { ...column.field, label: "Purchase links" } } : column;
      if (untouchedSeed) {
        next = TRANSACTION_DEFAULT_HIDDEN.has(name)
          ? { ...next, isVisible: false }
          : { ...next, size: TRANSACTION_DEFAULT_SIZES[name] ?? next.size };
      }
      if (name === "categorisationMethods" || name === "categorizedBy") next = { ...next, field: canadianSpelling(next.field) };
      // The category (its badge or suggestion with Accept) never gives up width to fit the row.
      if (name === "category") next = { ...next, field: { ...next.field, config: { ...(next.field.config ?? {}), shrinkToFit: false } } };
      return next;
    });
    // The amount column totals what is shown (the filtered net) in the table's footer.
    columns = columns.map((column) => column.field.name === "amountCents" && !column.aggregateOperation ? { ...column, aggregateOperation: "sum" as const } : column);
    // Beside the open transaction the table keeps the date, description, amount and status; the rest fold.
    columns = withColumnDefaults({ ...tableData.hydratedView, columns }, { keep: TRANSACTION_KEEP_COLUMNS })?.columns ?? columns;
    if (isMobile) {
      const ordered = [...columns].sort((a, b) => a.position - b.position);
      const amount = ordered.find((column) => column.field.name === "amountCents");
      if (amount && ordered.length > 2) {
        const rest = ordered.filter((column) => column !== amount);
        columns = [rest[0], amount, ...rest.slice(1)].map((column, position) => ({ ...column, position }));
      }
    }
    // The built-in views open on the review queue (To review) unless they say otherwise; "All" is one click away.
    const view = tableData.hydratedView.view;
    const filters = quickIds && view.isSystem && !view.filters.some((filter) => filter.fieldMetadataId === quickIds.review)
      ? withQuickFilter(view.filters, quickIds, "review", "to_review")
      : view.filters;
    return { ...tableData.hydratedView, view: { ...view, filters }, columns };
  }, [isMobile, quickIds, tableData.hydratedView]);
  // `?transaction=` names one linked transaction, or a comma-separated set
  // (every bank payment of a payroll run).
  const focusedTransactionId = searchParams.get("transaction");
  const focusedTransactionIds = useMemo(() => new Set((focusedTransactionId ?? "").split(",").filter(Boolean)), [focusedTransactionId]);
  const focusedTransactions = (transactions ?? []).filter((row) => focusedTransactionIds.has(String(row._id)));
  const focusedTransaction = focusedTransactions.length === 1 ? focusedTransactions[0] : undefined;
  // Without the quick-filter fields: the queue, method and tag held in the URL, as before.
  const txnFilters = useMemo(() => readTransactionFilters(searchParams), [searchParams]);
  const setTxnFilters = (next: TransactionFilterState) => setSearchParams((prev) => withTransactionFilters(prev, next), { replace: true });
  const financeTags = useFinanceTags(society?._id);
  // Detail panel, bulk island, in-place rule editor, rule prompt and payee names.
  // The rules workspace (every transaction) loads on this tab only; names come from a small query.
  const txnSurface = useTransactionsSurface({
    societyId: society?._id,
    canWrite,
    transactions,
    tags: financeTags,
    reviewSegment: quickIds ? tableReview : txnFilters.review,
    rulesEnabled: onTransactions,
    references: referenceNames,
  });
  const runTransactionBulk = useTransactionBulkEdit(society?._id);
  const { decorate: decorateTransactions } = txnSurface;
  const accountsById = useMemo(() => new Map((accounts ?? []).map((account) => [account._id, account])), [accounts]);
  const allRecords = useMemo(
    () => decorateTransactions((transactions ?? []).filter((t: any) => !focusedTransactionId || focusedTransactionIds.has(String(t._id))).map((t: any) => ({
      ...t,
      // A sub-account reads under its parent ("Vancity Account › Savings"), so filtering by the parent finds its lines.
      account: accountPath(accountsById, t.accountId),
      currency: accountsById.get(t.accountId)?.currency,
      items: new Set([
        ...(linksByTransactionId.get(t._id) ?? []).map((link: any) => String(link.assetId ?? link.inventoryItemId ?? link._id)),
        ...(assetsByTransactionId.get(t._id) ?? []).map((asset: any) => String(asset._id)),
      ]).size,
      // The quick filters' fields: review queue, categorisation methods, tags (split lines included).
      ...quickFilterValues(t as FilterableTransaction, transactionTagIds(t)),
    }))),
    [transactions, accountsById, linksByTransactionId, assetsByTransactionId, focusedTransactionId, focusedTransactionIds, decorateTransactions],
  );
  // One statement import's lines (`?import=`, from "Review the 42 new lines"): narrowed here,
  // before the table, and named by a pill in the table's filter row that clears it.
  const importFilter = useImportFilterChips(onTransactions ? society?._id : undefined);
  const importScopedRecords = useMemo(
    () => (txnFilters.importId && !focusedTransactionId ? allRecords.filter((row) => String((row as FilterableTransaction).importId ?? "") === txnFilters.importId) : allRecords),
    [allRecords, focusedTransactionId, txnFilters.importId],
  );
  // A linked purchase (`?transaction=`) shows on its own, whatever the queue. With the
  // quick-filter fields the table filters itself; without, the rows are narrowed here.
  const records = useMemo(
    () => (focusedTransactionId || quickIds ? importScopedRecords : importScopedRecords.filter((row) => matchesTransactionFilters(row as FilterableTransaction, txnFilters))),
    [importScopedRecords, focusedTransactionId, quickIds, txnFilters],
  );
  // The tag field's options are the workspace's tags, so chips and the filter editor name them.
  const txnObjectMetadata = useMemo(() => {
    const metadata = tableData.objectMetadata;
    if (!metadata) return null;
    const tagOptions = financeTags.options.map((option) => ({ value: option.value, label: option.label, color: option.color }));
    return {
      ...metadata,
      fields: metadata.fields.map((field) => {
        if (field.name === "tagIds") return { ...field, config: { ...(field.config ?? {}), options: tagOptions } };
        // Stored labels predate the Canadian spelling the rest of the page uses ("categorize").
        if (field.name === "categorisationMethods" || field.name === "categorizedBy") return canadianSpelling(field);
        return field;
      }),
    };
  }, [financeTags.options, tableData.objectMetadata]);
  const rulesWorkspace = txnSurface.ruleDrawer.api.workspace;
  const exportLookups = useMemo(
    () => ({
      tagName: financeTags.tagName,
      fundName: (id: string) => referenceNames?.fundRestrictions.find((fund) => fund._id === id)?.name ?? referenceNames?.archivedFunds.find((fund) => fund._id === id)?.name,
      accountName: (id: string) => {
        const account = referenceNames?.accounts.find((row) => row._id === id);
        return account ? `${account.code ? `${account.code} ` : ""}${account.name}` : undefined;
      },
    }),
    [financeTags, referenceNames],
  );
  // The receipt count for the Import menu (the overview's card reads the same subscription).
  const needsYou = useNeedsYou(onOverview || onTransactions ? society?._id : undefined);
  const receiptsWaiting = needsYou.result?.counts.receiptsUnmatched;
  const rulesPending = rulesWorkspace && rulesWorkspace.rules.some((rule) => rule.enabled) ? rulesWorkspace.pendingMatches : 0;
  const onTransactionAdded = useCallback((id: string) => notifyTransactionsChanged(society?._id, [id]), [society?._id]);
  const { renderSidePanel: renderTransactionSidePanel } = txnSurface;
  const renderTransactionPanel = useMemo(() => renderTransactionSidePanel(allRecords as any[]), [renderTransactionSidePanel, allRecords]);
  const closePurchaseLink = () => {
    setLinkTxn(null);
    setLinkAssetId("");
    setLinkItemId("");
    setLinkTargetType("asset");
  };
  const savePurchaseLink = async () => {
    if (!linkTxn) return;
    if (linkTargetType === "asset") {
      const asset = (assets ?? []).find((row: any) => String(row._id) === linkAssetId) as any;
      if (!asset) {
        toast.error("Choose an asset to link.");
        return;
      }
      await updateAsset({
        id: asset._id,
        patch: {
          purchaseTransactionId: linkTxn._id,
          ...(!asset.purchaseDate ? { purchaseDate: linkTxn.date } : {}),
          ...(asset.purchaseValueCents == null ? { purchaseValueCents: Math.abs(linkTxn.amountCents) } : {}),
          ...(!asset.supplier && linkTxn.counterparty ? { supplier: linkTxn.counterparty } : {}),
        },
      } as any);
      toast.success("Accounting purchase linked to asset", asset.name);
      closePurchaseLink();
      return;
    }
    if (!linkItemId) {
      toast.error("Choose an inventory item to link.");
      return;
    }
    await linkInventoryReceipt({
      societyId: society!._id,
      inventoryItemId: linkItemId as any,
      financialTransactionId: linkTxn._id,
      createdByUserId: actingUserId as any,
    } as any);
    toast.success("Accounting purchase linked to inventory item");
    closePurchaseLink();
  };
  const waveLive = oauth?.live === true;
  const waveDemoAvailable = !waveLive && isDemoMode() && oauth?.demoAvailable === true;
  const canConnectWave = waveLive || waveDemoAvailable;
  const activeOperatingSubscriptions = (operatingSubscriptions ?? []).filter((row) => row.status === "Active");
  const plannedOperatingSubscriptions = (operatingSubscriptions ?? []).filter((row) => row.status === "Planned");
  const activeMonthlyCents = activeOperatingSubscriptions.reduce((sum, row) => sum + (row.monthlyEstimateCents ?? monthlyEstimateCents(row)), 0);
  const plannedMonthlyCents = plannedOperatingSubscriptions.reduce((sum, row) => sum + (row.monthlyEstimateCents ?? monthlyEstimateCents(row)), 0);
  const projectedMonthlyCents = activeMonthlyCents + plannedMonthlyCents;
  const budgetRows = (hub?.budgetRows ?? []) as any[];
  const budgetEvidence = useMemo(() => ({ accounts: accounts ?? [], transactions: transactions ?? [] }), [accounts, transactions]);
  const restrictedSort = useSortableRows(hub?.restrictedAccounts as Array<{ name: string; purpose?: string; balanceCents: number }> | undefined, {
    fund: (a) => a.name,
    purpose: (a) => a.purpose,
    balance: (a) => a.balanceCents,
  });
  // Ledger figures for one fiscal year (the current one unless chosen), from the snapshot already loaded.
  const overviewToday = society ? organizationTodayISO(society) : "";
  const ledgerYears = useMemo(() => (overviewToday ? fiscalYearChoices(overviewToday, society?.fiscalYearEnd) : []), [overviewToday, society?.fiscalYearEnd]);
  const ledgerYear = ledgerYears.find((year) => year.label === ledgerYearLabel) ?? ledgerYears[0];
  const books = sources.books;
  const booksBasis: AccountingBasis = booksSettings?.accountingBasis === "cash" ? "cash" : "accrual";
  const ledgerInput = useMemo(
    () => (books ? { accounts: books.accounts, entries: books.entries, lines: books.lines, basis: booksBasis, currency } : null),
    [books, booksBasis, currency],
  );
  const ledgerYearTotals = useMemo(() => (ledgerInput && ledgerYear ? ledgerTotalsForWindow(ledgerInput, ledgerYear) : null), [ledgerInput, ledgerYear]);
  const ledgerAssetCents = useMemo(() => (ledgerInput && overviewToday ? ledgerAssetsToDate(ledgerInput, overviewToday) : 0), [ledgerInput, overviewToday]);
  const hasLedgerLines = Boolean(books && books.lines.length > 0);
  const investedReserves = useInvestedReserves(society?._id);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  const todayISO = organizationTodayISO(society);

  // Overview summary figures. Desktop shows them in one card; phones put them
  // in the trends' "More metrics" fold, where the bank balance is already a
  // headline tile. Revenue, expenses and net cover one fiscal year, named on
  // each tile; while the books load the tiles hold their place.
  const yearLabel = ledgerYear ? `FY ${ledgerYear.label}` : "This fiscal year";
  const yearRange = ledgerYear ? `${formatDate(ledgerYear.start, "MMM d, yyyy")} – ${formatDate(ledgerYear.end, "MMM d, yyyy")}${ledgerYear.start <= todayISO && todayISO <= ledgerYear.end ? " (to date)" : ""}` : undefined;
  const loadingValue = <span className="skeleton skeleton--text stat-tile__skeleton" aria-label="Loading" />;
  const ledgerInfo = (
    <p>
      From posted journal entries dated in {yearLabel} ({yearRange}), on the books' {booksBasis} basis. Revenue and
      expense accounts only; the year-end closing entry is left out, as on the statements.
    </p>
  );
  const ledgerNetCents = ledgerYearTotals?.netCents ?? 0;
  const ledgerTiles = !books && !sources.error ? [
    <StatTile key="ledger-revenue" label={`Revenue · ${yearLabel}`} value={loadingValue} />,
    <StatTile key="ledger-expenses" label={`Expenses · ${yearLabel}`} value={loadingValue} />,
    <StatTile key="ledger-net" label={`Net · ${yearLabel}`} value={loadingValue} />,
  ] : hasLedgerLines && ledgerYearTotals ? [
    <StatTile key="ledger-revenue" label={`Revenue · ${yearLabel}`} value={<Money variant="hero" trimWholeCents cents={ledgerYearTotals.revenueCents} currency={ledgerYearTotals.currency} />} sub={yearRange} info={ledgerInfo} infoLabel="About the ledger figures" />,
    <StatTile key="ledger-expenses" label={`Expenses · ${yearLabel}`} value={<Money variant="hero" trimWholeCents cents={ledgerYearTotals.expenseCents} currency={ledgerYearTotals.currency} />} sub={yearRange} />,
    <StatTile key="ledger-net" label={`Net · ${yearLabel}`} value={<Money variant="hero" trimWholeCents cents={ledgerNetCents} currency={ledgerYearTotals.currency} />} sub={ledgerYearTotals.lineCount === 0 ? "Nothing posted in this year" : yearRange} tone={ledgerNetCents < 0 ? "danger" : "neutral"} />,
    // Ledger assets (a balance today, not a period figure) only earn a tile when they differ from the bank balance beside them.
    ...(hasBankData && hub && hub.totalBalance === ledgerAssetCents
      ? []
      : [<StatTile key="ledger-assets" label="Ledger assets" value={<Money variant="hero" trimWholeCents cents={ledgerAssetCents} currency={ledgerYearTotals.currency} />} sub="Balance today" />]),
  ] : [];
  const syncedAt = activeConnection?.lastSyncAtISO ? formatDateTime(activeConnection.lastSyncAtISO) : null;
  const lastSynced = syncedAt ? `Last synced ${syncedAt}` : null;
  const restrictedCents = hub ? hub.totalBalance - hub.unrestricted : 0;
  // With nothing restricted, "Unrestricted" would repeat the balance: say so under it instead.
  const bankBalanceSub = restrictedCents === 0
    ? (syncedAt ? `All unrestricted · synced ${syncedAt}` : "All unrestricted")
    : (syncedAt ? `Synced ${syncedAt}` : undefined);
  const bankBalanceTile = hasBankData && hub
    ? <StatTile label="Bank balance" value={<Money variant="hero" trimWholeCents cents={hub.totalBalance} />} sub={bankBalanceSub} />
    : !hub && !sources.error
      ? <StatTile label="Bank balance" value={loadingValue} />
      : null;
  const bankTiles = hasBankData && hub ? [
    <StatTile key="unrestricted" label="Unrestricted" value={<Money variant="hero" trimWholeCents cents={hub.unrestricted} />} tone={hub.unrestricted < 0 ? "danger" : "neutral"} />,
    <StatTile key="restricted" label="Restricted bank accounts" value={<Money variant="hero" trimWholeCents cents={hub.totalBalance - hub.unrestricted} />} info={RESTRICTED_BANK_HELP} infoLabel="About restricted bank accounts" />,
  ] : [];
  const desktopBankTiles = restrictedCents === 0 ? [] : bankTiles;
  const hasInvestedReserves = Boolean(investedReserves && investedReserves.activeCount > 0);
  const mobileMoreMetrics: FinanceMoreMetrics | undefined = isMobile
    ? {
        tiles: <>{ledgerTiles}{bankTiles}<InvestedReservesTile societyId={society._id} /></>,
        count: ledgerTiles.length + bankTiles.length + (hasInvestedReserves ? 1 : 0),
        note: lastSynced ? `Bank figures: ${lastSynced.charAt(0).toLowerCase()}${lastSynced.slice(1)}.` : undefined,
      }
    : undefined;
  const budgetPlannedCents = budgetRows.reduce((sum: number, b: any) => sum + (b.plannedCents ?? 0), 0);
  const budgetActualCents = budgetRows.reduce((sum: number, b: any) => sum + (b.actualCents ?? 0), 0);

  const openFinancialYear = (fiscalYear: string) => {
    navigate(`/app/financials/fy/${encodeURIComponent(fiscalYear)}`);
  };

  const connect = async () => {
    if (!society) return;
    if (!canConnectWave) {
      setWaveCredentialOpen(true);
      return;
    }
    setBusy(true);
    try {
      const demo = !waveLive && waveDemoAvailable;
      const connectionId = await markConnected({
        societyId: society._id,
        provider: "wave",
        accountLabel: demo ? "Riverside demo book" : "Connected Wave book",
        externalBusinessId: demo ? "biz_demo_01" : undefined,
        demo,
      });
      await sync({ connectionId });
      sources.refresh();
      toast.success(demo ? "Connected to demo Wave workspace" : "Connected to Wave");
    } catch (err: any) {
      toast.error(err?.message ?? "Connect failed");
    } finally {
      setBusy(false);
    }
  };

  const refreshWaveCache = async () => {
    if (!society) return;
    setBusy(true);
    try {
      const result = await syncWaveCache({
        societyId: society._id,
        connectionId: activeConnection?._id,
      });
      toast.success(
        `Cached ${result.resourceCount} Wave resources and ${result.structureCount} structures.`,
      );
    } catch (err: any) {
      toast.error(err?.message ?? "Wave cache refresh failed");
    } finally {
      setBusy(false);
    }
  };

  const runWaveHealthCheck = async () => {
    if (!society) return;
    setWaveHealthBusy(true);
    setTab("imported");
    try {
      const result = redactWaveHealthResult(await checkWaveHealth({
        societyId: society._id,
        businessId: activeConnection?.externalBusinessId,
      }));
      setWaveHealth(result);
      if (result.ok) {
        toast.success("Wave health check passed");
      } else {
        const failingStep = result.steps?.find((step: any) => step.status === "fail");
        toast.warn("Wave health check needs attention", failingStep?.message ?? "Review the Wave diagnostics.");
      }
    } catch (err: any) {
      toast.error(err?.message ?? "Wave health check failed");
    } finally {
      setWaveHealthBusy(false);
    }
  };

  const refreshItems = tab === "overview" || tab === "transactions"
    ? [{ id: "refresh", label: "Refresh financial data", icon: <RefreshCw size={14} />, onSelect: sources.refresh }]
    : [];

  return (
    // Rule runs and undone imports started on this page keep their progress toast while it is open.
    <RuleJobsProvider societyId={society._id}>
    <div className="page page--wide">
      <StoredTotalsStarter />
      <PageHeader
        title={VIEW_TITLES[tab]}
        icon={<PiggyBank size={16} />}
        iconColor="green"
        subtitle={
          tab === "transactions" ? "Every bank and card line: review it, give it a category and match it to a receipt, bill or invoice."
          : tab === "imported" ? "Statements, budgets and bookkeeping data brought in from files and other programs."
          : tab === "subscriptions" ? "Charges that repeat, found in your bank lines."
          : "What you have, what changed and what needs you: balances, bank transactions, budgets and statements."
        }
        info={
          <>
            <p>
              Bank figures come from your bank accounts and their transactions. Revenue, expenses and net come from the
              posted ledger for the fiscal year shown on each tile, on the basis set in Books settings.
            </p>
            <p>
              Year-over-year figures come from each year's recorded financial statements, so they may differ from the
              ledger if a statement predates recent postings.
            </p>
            {/* The s.36 remuneration disclosure is a Societies Act duty; other entities do not see it. */}
            {appliesBcSocietyRules(society) && <p>Societies must disclose remuneration of $75,000 or more in the AGM financial statements (s.36).</p>}
          </>
        }
        actions={
          activeConnection ? (
            <>
              <FinanceCreateMenu />
              <MoreActionsMenu
                items={[
                  ...refreshItems,
                  {
                    id: "sync",
                    label: "Sync",
                    icon: <RefreshCw size={14} />,
                    disabled: !canWrite || (busy),
                    onSelect: async () => {
                      setBusy(true);
                      try {
                        const result = await sync({ connectionId: activeConnection._id });
                        if (!result) {
                          if (isDemoMode() && activeConnection.demo === true) toast.info("Demo bookkeeping data is already loaded. Live sync requires configured Wave credentials.");
                          else toast.warn("The bookkeeping source returned no sync result. Check the connection before trying again.");
                          return;
                        }
                        toast.success(
                          `Synced ${result.accounts} accounts, ${result.transactions} transactions.`,
                        );
                        sources.refresh();
                      } catch (err: any) {
                        toast.error(err?.message ?? "Sync failed");
                      } finally {
                        setBusy(false);
                      }
                    },
                  },
                  { id: "cache", label: "Cache", icon: <Database size={14} />, disabled: !canEditSettings || (busy), onSelect: refreshWaveCache },
                  { id: "check", label: "Check", icon: <ShieldCheck size={14} />, disabled: !canEditSettings || (busy || waveHealthBusy), onSelect: runWaveHealthCheck },
                  ...(activeConnection.provider === "wave" && !browserBackedWaveConnection && !activeConnection.demo
                    ? [{ id: "wave-token", label: "Wave access token", icon: <KeyRound size={14} />, disabled: !canManageIntegration, onSelect: () => setWaveCredentialOpen(true) }]
                    : []),
                  { disabled: !canManageIntegration,
                    id: "disconnect",
                    label: "Disconnect",
                    destructive: true,
                    onSelect: async () => {
                      const label = providerLabel(activeConnection.provider);
                      try {
                        await disconnect({ connectionId: activeConnection._id });
                        // Cached accounts and transactions stay; only the feed's status changes.
                        toast.info(`Disconnected ${label}`);
                      } catch (err: any) {
                        toast.error(err?.message ?? `Could not disconnect ${label}`);
                      }
                    },
                  },
                ]}
              />
            </>
          ) : (
            <>
              <FinanceCreateMenu />
              <MoreActionsMenu
                items={[
                  ...refreshItems,
                  { id: "check", label: "Check", icon: <ShieldCheck size={14} />, disabled: !canEditSettings || (busy || waveHealthBusy), onSelect: runWaveHealthCheck },
                ]}
              />
              <button
                className="btn-action btn-action--primary"
                disabled={!canManageIntegration || busy}
                onClick={connect}
                title={!canConnectWave ? "Connect with this workspace's own Wave access token." : undefined}
              >
                <Link2 size={12} /> Connect Wave
              </button>
            </>
          )
        }
      />
      <ImportCandidatesNotice noun="financial statement" targets={["financials", "financialStatements", "financialStatementImports"]} kinds={["financialStatement", "financialStatementImport", "budgetSnapshot", "treasurerReport"]} documentCategory="FinancialStatement" emptyRegister={!(items ?? []).length} also={{ to: "/app/financials/imported?view=statements", label: "Imported statements and budget snapshots awaiting verification are in Imported data" }} />

      {/* Rules that would categorize waiting lines: a short notice in the tab row that can be put away, not a standing row. */}
      <FinancialsNav
        current={tab}
        onSelectTab={setTab}
        aside={tab === "transactions" && rulesPending > 0 ? <RulesPendingNotice societyId={society._id} pending={rulesPending} /> : undefined}
      />

      {statementImportOpen && (
        <StatementImportDrawer societyId={society._id} onClose={() => setStatementImportOpen(false)} onImported={sources.refresh} />
      )}
      {addTransactionOpen && (
        <AddBankTransactionDrawer open societyId={society._id} canWrite={canWrite} onClose={() => setAddTransactionOpen(false)} onSaved={onTransactionAdded} />
      )}
      {(tab === "overview" && (currencies.length > 1 || sources.error)) || (tab === "transactions" && sources.error) ? (
        <div className={`financials-snapshot financials-snapshot--${tab}`} role="status">
          {currencies.length > 1 && <Select className="financials-snapshot__currency" aria-label="Summary currency" value={currency} onChange={setOverviewCurrency} options={currencies.map((currency) => ({ value: currency, label: currency }))} />}
          {sources.error && <span className="field__error">{sources.error}</span>}
        </div>
      ) : null}

      {tab === "overview" && <NeedsYouCard societyId={society._id} />}

      {tab === "overview" && !activeConnection && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card__head">
            <h2 className="card__title">Connect a bookkeeping source</h2>
            <span className="card__subtitle">
              Pull balances, transactions and restricted-fund splits from Wave.{" "}
              {oauth?.live ? (
                <>Live mode — sync uses configured Wave API credentials.</>
              ) : waveDemoAvailable ? (
                <>Demo mode — connecting seeds a fictional book so the dashboard lights up.</>
              ) : (
                <>Connect with this workspace's own Wave access token. It's kept in the access vault.</>
              )}
            </span>
          </div>
          <div className="card__body" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <ProviderCard
              name="Wave"
              desc="Free bookkeeping, REST + GraphQL API."
              status={waveLive ? "live" : waveDemoAvailable ? "demo" : "setup"}
              onConnect={canManageIntegration ? connect : undefined}
              setupHref="/app/browser-connectors?connector=wave"
              busy={busy}
            />
            <ProviderCard name="QuickBooks" desc="Coming soon — OAuth flow planned." status="planned" />
            <ProviderCard name="Xero" desc="Coming soon — for multi-currency orgs." status="planned" />
          </div>
        </div>
      )}

      {tab === "imported" && waveHealth && <WaveHealthPanel result={waveHealth} />}

      {/* Phones show these figures in the trends' "More metrics" fold instead (bank balance as a headline tile).
          Desktop: one row of standard tiles, lined up with the range tiles below. */}
      {tab === "overview" && (ledgerTiles.length > 0 || bankBalanceTile) && ledgerYears.length > 1 && (
        <div className="financials-year">
          <span className="muted">Ledger figures for</span>
          <Select
            size="sm"
            aria-label="Fiscal year for the ledger figures"
            value={ledgerYear?.label ?? ""}
            onChange={(label) => setLedgerYearLabel(label)}
            options={ledgerYears.map((year, index) => ({ value: year.label, label: `FY ${year.label}${index === 0 ? " (current)" : ""}`, hint: `${formatDate(year.start, "MMM yyyy")} – ${formatDate(year.end, "MMM yyyy")}` }))}
            menuMinWidth={220}
          />
          {!hub && !sources.error && <span className="muted financials-year__loading" role="status">Loading the books… {sources.progress.toLocaleString()} records</span>}
        </div>
      )}
      {tab === "overview" && !isMobile && (ledgerTiles.length > 0 || bankBalanceTile) && (
        <div className="stat-grid financials-summary-stats" aria-label={ledgerTiles.length > 0 ? "Ledger and bank summary" : "Bank summary"} aria-busy={!hub || undefined}>
          {bankBalanceTile}
          {desktopBankTiles}
          {ledgerTiles}
          <InvestedReservesTile societyId={society._id} />
        </div>
      )}

      {tab === "overview" && <FinancialInsightsLazy sources={sources} society={society} moreMetrics={mobileMoreMetrics} hideBudgetChart={isMobile && hasBankData} />}

      {tab === "imported" && (
        <>
          <ImportedDataTab
            societyId={String(society._id)}
            liveWave={Boolean(activeConnection)}
            onOpenWaveResource={(id) => setSelectedWaveResourceId(id)}
            onRefreshWave={activeConnection ? refreshWaveCache : undefined}
            refreshingWave={busy}
            importForm={canWrite ? (
              <div className="finance-import__stack">
                <section className="card settings-section finance-import__stack">
                  <h2 className="settings-section__title">Import a bank statement</h2>
                  <p className="muted">Review transactions from an OFX, QFX, QBO or CSV download before adding them to an account.</p>
                  <button type="button" className="btn btn--accent" onClick={() => setStatementImportOpen(true)}><FileUp size={14} aria-hidden="true" /> Import statement</button>
                </section>
                {canManageIntegration && (
                  <section className="card settings-section finance-import__stack">
                    <h2 className="settings-section__title">Import books</h2>
                    <p className="muted">Bring in accounts, opening balances or journal history from QuickBooks Online, Xero or Wave.</p>
                    <Link className="btn" to="/app/financials/chart-of-accounts?intent=import-books">Open books import</Link>
                  </section>
                )}
              </div>
            ) : null}
            statements={<Suspense fallback={<p className="muted" role="status">Loading statements to verify…</p>}><FinanceImportsRegisters /></Suspense>}
          />
          <WaveResourceDrawer
            open={Boolean(selectedWaveResourceId)}
            societyId={society._id}
            syncConnectionId={activeConnection?._id}
            syncFinancials={browserBackedWaveConnection ? undefined : sync}
            resource={selectedWaveResource}
            fallback={null}
            onClose={() => setSelectedWaveResourceId(null)}
          />
        </>
      )}

      {tab === "subscriptions" && (
        <OperatingSubscriptionsCard
          rows={operatingSubscriptions ?? []}
          loading={operatingSubscriptions === undefined}
          activeMonthlyCents={activeMonthlyCents}
          plannedMonthlyCents={plannedMonthlyCents}
          projectedMonthlyCents={projectedMonthlyCents}
          onNew={() => setSubscriptionForm(newOperatingSubscriptionForm())}
          onEdit={(row) => setSubscriptionForm(operatingSubscriptionFormFromRow(row))}
          onRemove={async (row) => {
            await removeOperatingSubscription({ id: row._id });
            toast.info("Subscription cost removed");
          }}
        />
      )}

      {tab === "overview" && hasBankData && hub && hub.restrictedAccounts.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card__head">
            <h2 className="card__title">Restricted bank accounts</h2>
            <span className="card__subtitle">Bank accounts flagged as restricted, with today's balance.</span>
            <InfoPopover label="About restricted bank accounts">
              <p>
                Bank accounts flagged as restricted. Restricted grants are on the <Link to="/app/treasurer">Treasurer</Link> page;
                fund balances from the ledger are under <Link to="/app/financials/accounting">Accounting</Link>. The audited
                figure is in the year's statements.
              </p>
            </InfoPopover>
          </div>
          <div className="table-wrap">
            <table className="table table--report financials-restricted-table">
              <thead>
                <tr>
                  <SortableTh column="fund" sort={restrictedSort.sort} onSort={restrictedSort.toggle}>Fund</SortableTh>
                  <SortableTh column="purpose" sort={restrictedSort.sort} onSort={restrictedSort.toggle}>Purpose</SortableTh>
                  <SortableTh column="balance" sort={restrictedSort.sort} onSort={restrictedSort.toggle} className="num">Balance</SortableTh>
                </tr>
              </thead>
              <tbody>
                {restrictedSort.rows.map((a, i) => (
                  <tr key={i}>
                    <td>{a.name}</td>
                    <td className="muted">{a.purpose ?? "—"}</td>
                    <td className="num"><Money cents={a.balanceCents} /></td>
                  </tr>
                ))}
              </tbody>
              {hub.restrictedAccounts.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>Total restricted</th>
                    <td className="num"><Money cents={hub.restrictedAccounts.reduce((sum, a) => sum + (a.balanceCents ?? 0), 0)} /></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {tab === "overview" && hasBankData && (
        <MobileFold
          title={`Budget vs actuals — FY ${budgetFiscalYear}`}
          summary={budgetRows.length === 0
            ? "No budget lines yet"
            : `${formatMoney(Math.round(budgetActualCents / 100) * 100, { trimWholeCents: true })} of ${formatMoney(Math.round(budgetPlannedCents / 100) * 100, { trimWholeCents: true })} planned · ${budgetRows.length} ${budgetRows.length === 1 ? "line" : "lines"}`}
        >
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card__head">
              <h2 className="card__title">Budget vs actuals — FY {budgetFiscalYear}</h2>
              <span className="card__subtitle">Plan a category, actuals come from synced transactions.</span>
              <InfoPopover label="About variance">{VARIANCE_HELP}</InfoPopover>
              <div style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button className="btn-action" onClick={() => setBudgetGridOpen(true)}>
                  <Table2 size={12} /> Edit as grid
                </button>
                <button
                  className="btn-action"
                  onClick={() => { setBudgetErrors({}); setBudgetForm({ category: "", planned: "" }); }} disabled={!canWrite}
                >
                  <PlusCircle size={12} /> Add budget line
                </button>
                <Link className="btn-action" to="/app/financials/budgets">Monthly, program and fund budgets</Link>
              </div>
            </div>
            <BudgetLinesTable
              rows={budgetRows as BudgetLine[]}
              evidence={budgetEvidence}
              range={budgetRange}
              canWrite={canWrite}
              onEdit={(line) => { setBudgetErrors({}); setBudgetForm({ id: line._id, category: line.category, planned: String((line.plannedCents ?? 0) / 100) }); }}
              onDelete={async (line) => {
                const approved = await confirm({
                  title: "Delete budget line?",
                  message: `The FY ${budgetFiscalYear} "${line.category}" budget of ${formatMoney(line.plannedCents)} will be removed. Actual transactions are not affected.`,
                  confirmLabel: "Delete budget line",
                  tone: "danger",
                });
                if (!approved) return;
                try {
                  await removeBudget({ id: line._id as Id<"budgets"> });
                  toast.success("Budget line deleted", line.category);
                } catch (error: unknown) {
                  toast.error("Could not delete budget line", error instanceof Error ? error.message : undefined);
                }
              }}
            />

            {budgetForm && (
              <div className="card__body" style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                <Field label="Category" required error={budgetErrors.category}>
                  <input
                    className="input"
                    value={budgetForm.category}
                    disabled={Boolean(budgetForm.id)}
                    onChange={(e) => setBudgetForm({ ...budgetForm, category: e.target.value })}
                    placeholder="e.g. Program supplies"
                  />
                </Field>
                <Field label="Planned (CAD)" required error={budgetErrors.plannedCents}>
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={budgetForm.planned}
                    onChange={(e) => setBudgetForm({ ...budgetForm, planned: e.target.value })}
                    placeholder="12000"
                  />
                </Field>
                <button
                  className="btn btn--accent"
                  onClick={async () => {
                    const plannedCents = budgetForm.planned.trim() === "" ? Number.NaN : Math.round(Number(budgetForm.planned) * 100);
                    const payload = { fiscalYear: budgetFiscalYear, category: budgetForm.category.trim(), plannedCents };
                    const errors = validateBudgetLineInput(payload, hub?.budgetRows ?? [], budgetForm.id);
                    setBudgetErrors(errors);
                    if (hasErrors(errors)) return;
                    try {
                      await upsertBudget({ id: budgetForm.id as any, societyId: society._id, ...payload });
                      setBudgetForm(null);
                      toast.success(budgetForm.id ? "Budget updated" : "Budget saved");
                    } catch (error: any) {
                      toast.error("Could not save budget line", error?.data?.message ?? error?.message);
                    }
                  }}
                >
                  Save
                </button>
                <button className="btn" onClick={() => setBudgetForm(null)}>
                  Cancel
                </button>
              </div>
            )}
            <BudgetGridDrawer
              open={budgetGridOpen}
              onClose={() => setBudgetGridOpen(false)}
              societyId={society._id}
              fiscalYear={budgetFiscalYear}
              canWrite={canWrite}
            />
          </div>
        </MobileFold>
      )}

      {tab === "transactions" && transactions && transactions.length > 0 && (
        <>
        {focusedTransactions.length > 0 && (
          <div className="callout callout--info">
            <Link2 size={16} />
            <div className="callout__body">
              <strong className="callout__title">{focusedTransaction ? "Linked transaction" : `${focusedTransactions.length} linked transactions`}</strong>
              {focusedTransaction && <div className="callout__note muted">{focusedTransaction.date} · {focusedTransaction.description} · {formatMoney(Math.abs(focusedTransaction.amountCents), { currency: accountsById.get(focusedTransaction.accountId)?.currency })}</div>}
            </div>
            <button className="btn btn--sm" onClick={() => navigate("/app/financials/transactions")}>Show all transactions</button>
          </div>
        )}
        {showMetadataWarning ? (
          <div style={{ marginBottom: 16 }}>
            <RecordTableMetadataEmpty societyId={society?._id} objectLabel="financial transaction" />
          </div>
        ) : tableData.objectMetadata && txnObjectMetadata ? (
          <div className="txn-table" style={{ marginBottom: 16 }}>
            <RuleDrawerProvider value={txnSurface.ruleDrawer.api}>
            <RecordTableScope
              tableId="financialTransactions"
              objectMetadata={txnObjectMetadata}
              hydratedView={financialHydratedView}
              records={records}
              recordPreview
              renderSidePanel={renderTransactionPanel}
              onUpdate={canWrite ? txnSurface.handleUpdate : undefined}
            >
              <RecordTableViewToolbar
                societyId={society._id}
                objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
                icon={<PiggyBank size={14} />}
                label="Recent transactions"
                views={tableData.views}
                currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
                onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
                onOpenFilter={() => setFilterOpen((x) => !x)}
                // One row: saved view, review queue (and, on wide screens, method and tag), search,
                // the table's tools as icons, then Import, Add and "…". Phones: Add and "…" in the row.
                compactTools
                collapsibleSearch
                searchPlaceholder="Search payee, description, notes…"
                quietFilterFieldIds={quietQuickFields}
                phoneActions={
                  <TransactionsToolbarMenus
                    compact
                    societyId={society._id}
                    canWrite={canWrite}
                    receiptsWaiting={receiptsWaiting && receiptsWaiting.count > 0 ? formatNeedsYouCount(receiptsWaiting) : undefined}
                    onImportStatement={() => setStatementImportOpen(true)}
                    onAddTransaction={() => setAddTransactionOpen(true)}
                    onExport={() => setExportOpen(true)}
                    onShortcuts={() => setShortcutsOpen(true)}
                    exportDisabled={records.length === 0}
                  />
                }
                quickFilters={focusedTransactionId ? undefined : (
                  <TransactionsQuickFilters ids={quickIds} urlState={txnFilters} onUrlChange={setTxnFilters} rows={importScopedRecords as FilterableTransaction[]} tags={financeTags} />
                )}
                actions={
                  <TransactionsToolbarMenus
                    societyId={society._id}
                    canWrite={canWrite}
                    receiptsWaiting={receiptsWaiting && receiptsWaiting.count > 0 ? formatNeedsYouCount(receiptsWaiting) : undefined}
                    onImportStatement={() => setStatementImportOpen(true)}
                    onAddTransaction={() => setAddTransactionOpen(true)}
                    onExport={() => setExportOpen(true)}
                    onShortcuts={() => setShortcutsOpen(true)}
                    exportDisabled={records.length === 0}
                  />
                }
              />
              <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
              <RecordTableFilterChips extraChips={importFilter.chips} onClearExtra={importFilter.clear} quietFieldIds={quietQuickFields} />
              <TransactionLinkFilters />
              {quickIds && !focusedTransactionId && <TransactionQuickFilterLink ids={quickIds} />}
              <TransactionTableWatch ids={quickIds} onPanel={setPanelTransactionId} onReview={setTableReview} />
              <TransactionsTableEmptyGate
                ids={quickIds}
                loading={tableData.loading || transactions === undefined}
                scope={txnFilters.importId && !focusedTransactionId && allRecords.length > 0 ? { description: "None of this import's lines are in the books any more: the import was undone or its lines were deleted.", onClear: importFilter.clear } : undefined}
              >
              <RecordTable
                selectable={canWrite}
                loading={tableData.loading || transactions === undefined}
                inlineEdit={txnSurface.inlineEdit}
                renderPhoneCard={(record, { open, selecting }) => (
                  <TransactionPhoneCard txn={record as unknown as TransactionCardRow} accountLabel={(value) => txnSurface.accountLabels.get(value)} onOpen={open} selecting={selecting} />
                )}
                renderCell={({ record: t, field }) => {
                  if (field.name === "description" && t.payeeRenamed) return <span title={t.description}>{t.payeeName}</span>;
                  // Phones show one text column: the payee reads better than "e-Transfer debit Ref 20…".
                  if (field.name === "description" && isMobile && t.counterparty && t.counterparty !== t.description) return <span title={t.description}>{t.counterparty}</span>;
                  if (field.name === "counterparty") return t.payeeRenamed ? <span title={t.counterparty || t.description}>{t.payeeName}</span> : undefined;
                  if (field.name === "date") return <TableDate value={t.date} />;
                  if (field.name === "account") return <span className="muted">{t.account || "—"}</span>;
                  if (field.name === "category") return <TransactionCategoryCell txn={t} societyId={society._id} canWrite={canWrite} accountLabel={(value) => txnSurface.accountLabels.get(value)} tags={financeTags} />;
                  if (field.name === "amountCents") return <Money cents={t.amountCents} currency={t.currency} tone={t.amountCents > 0 ? "in" : "auto"} />;
                  if (field.name === "fundRestrictionId") {
                    if (isSplitTransaction(t)) return <span className="muted">By line</span>;
                    return t.fundRestrictionId ? <span>{txnSurface.fundNames.get(String(t.fundRestrictionId)) ?? "Archived fund"}</span> : <span className="muted">Unrestricted</span>;
                  }
                  if (field.name === "items") {
                    const links = linksByTransactionId.get(t._id) ?? [];
                    const linkedAssetIds = new Set(links.map((link: any) => String(link.assetId ?? "")).filter(Boolean));
                    const directlyLinkedAssets = (assetsByTransactionId.get(t._id) ?? []).filter((asset: any) => !linkedAssetIds.has(String(asset._id)));
                    return (
                      <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        {links.map((link: any) => (
                          <span key={link._id} className="row" style={{ gap: 4, alignItems: "center" }}>
                            <Link to={link.asset ? `/app/assets/${link.asset._id}` : "/app/inventory"} onClick={(e) => e.stopPropagation()}>{link.asset?.name ?? link.inventoryItem?.name ?? link.receiptLineLabel ?? "Linked item"}</Link>
                            {!link.asset && <button
                                className="btn btn--ghost btn--sm btn--icon"
                                aria-label="Unlink inventory item"
                                onClick={async (e) => { e.stopPropagation(); await unlinkInventoryReceipt({ id: link._id }); toast.success("Inventory item unlinked"); }} disabled={!canWrite}
                              >
                                <Trash2 size={12} />
                              </button>}
                          </span>
                        ))}
                        {directlyLinkedAssets.map((asset: any) => (
                          <Link key={asset._id} to={`/app/assets/${asset._id}`} onClick={(e) => e.stopPropagation()}>{asset.name}</Link>
                        ))}
                        {isAssetPurchaseTransaction(t) && <button className="btn btn--ghost btn--sm" onClick={(e) => { e.stopPropagation(); setLinkTxn(t); setLinkAssetId(""); setLinkItemId(""); }} disabled={!canWrite}>
                          <Link2 size={12} /> Link purchase
                        </button>}
                      </div>
                    );
                  }
                  return undefined;
                }}
              />
              </TransactionsTableEmptyGate>
              <TransactionsBulkBar societyId={society._id} canWrite={canWrite} exportName="Transactions" tags={financeTags} summary={(rows) => <TransactionsSelectionSummary rows={rows} />} />
              <TransactionsExportDialog
                open={exportOpen}
                onClose={() => setExportOpen(false)}
                viewName="Transactions"
                lookups={exportLookups}
              />
              <TransactionShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
              <TransactionHotkeys
                canWrite={canWrite}
                onToggleSheet={() => setShortcutsOpen((open) => !open)}
                onSetReviewed={(ids, reviewed) =>
                  void runTransactionBulk(ids, { reviewed }, (count) => (reviewed ? `Marked ${pluralize(count, "transaction")} as reviewed` : `Moved ${pluralize(count, "transaction")} back to To review`))
                }
              />
            </RecordTableScope>
            {txnSurface.ruleDrawer.element}
            </RuleDrawerProvider>
          </div>
        ) : null}
        </>
      )}

      {tab === "transactions" && transactions === undefined && !sources.error && (
        <div className="card txn-loading" role="status" aria-busy="true">
          <div className="record-table__loading">
            {Array.from({ length: 6 }).map((_, index) => <div key={index} className="record-table__loading-row" />)}
          </div>
          <p className="muted txn-loading__text">Loading transactions… {sources.progress.toLocaleString()} records</p>
        </div>
      )}

      {tab === "transactions" && transactions && transactions.length === 0 && (
        <TransactionsFirstRun
          canWrite={canWrite}
          onImportStatement={() => setStatementImportOpen(true)}
          onAddTransaction={() => setAddTransactionOpen(true)}
          connectHint={activeConnection ? `Or sync ${providerLabel(activeConnection.provider)} from the page menu.` : undefined}
          onConnect={!activeConnection && canManageIntegration ? () => setTab("overview") : undefined}
        />
      )}

      {tab === "overview" && importedBudgetReviewCount > 0 && (
        <div style={{ marginBottom: 16 }}>
          <Flag level="warn">
            <strong>{importedBudgetReviewCount} imported budget record{importedBudgetReviewCount === 1 ? "" : "s"}</strong>{" "}
            awaiting review.{" "}
            <Link to="/app/org-history?section=budgets">Review in history →</Link>
          </Flag>
        </div>
      )}

      {tab === "overview" && (
        <MobileFold
          title="Year-over-year"
          summary={items === undefined ? undefined : sorted.length === 0 ? "No financial statements recorded" : `${sorted.length} ${sorted.length === 1 ? "fiscal year" : "fiscal years"} · latest FY ${sorted[0].fiscalYear}`}
        >
          <YearOverYearFinancialsCard rows={sorted} loading={items === undefined} onOpenFinancialYear={openFinancialYear} />
        </MobileFold>
      )}

      {tab === "overview" && latest && latest.remunerationDisclosures.length > 0 && appliesBcSocietyRules(society) && (
        <>
          <div className="spacer-6" />
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Remuneration disclosure — FY {latest.fiscalYear}</h2>
              <span className="card__subtitle">Top employees/contractors paid ≥ $75,000 (s.36 Societies Act).</span>
            </div>
            <table className="table table--report">
              <thead>
                <tr><th>Position</th><th className="num">Total compensation</th></tr>
              </thead>
              <tbody>
                {latest.remunerationDisclosures.map((r, i) => (
                  <tr key={i}>
                    <td>{r.role}</td>
                    <td className="num"><Money cents={r.amountCents} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <WaveCredentialDrawer
        open={waveCredentialOpen}
        onClose={() => setWaveCredentialOpen(false)}
        societyId={society._id}
        current={activeConnection?.provider === "wave" && !browserBackedWaveConnection ? activeConnection : null}
        onSaved={async (connectionId) => {
          const result = await sync({ connectionId });
          sources.refresh();
          toast.success("Connected to Wave", result ? `Synced ${result.accounts} accounts, ${result.transactions} transactions.` : undefined);
        }}
      />

      <Drawer
        open={!!subscriptionForm}
        onClose={() => setSubscriptionForm(null)}
        title={subscriptionForm?.id ? "Edit subscription cost" : "Add subscription cost"}
        footer={
          <>
            <button className="btn" onClick={() => setSubscriptionForm(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              disabled={!subscriptionForm?.name || !subscriptionForm?.amountCad}
              onClick={async () => {
                if (!subscriptionForm) return;
                await upsertOperatingSubscription({
                  id: subscriptionForm.id,
                  societyId: society._id,
                  name: subscriptionForm.name,
                  vendorName: optionalText(subscriptionForm.vendorName),
                  category: subscriptionForm.category || "Operations",
                  amountCents: Math.round(Number(subscriptionForm.amountCad) * 100),
                  currency: "CAD",
                  interval: subscriptionForm.interval,
                  status: subscriptionForm.status,
                  nextRenewalDate: optionalText(subscriptionForm.nextRenewalDate),
                  notes: optionalText(subscriptionForm.notes),
                });
                toast.success("Subscription cost saved");
                setSubscriptionForm(null);
              }}
            >
              Save
            </button>
          </>
        }
      >
        {subscriptionForm && (
          <div>
            <Field label="Service">
              <input
                className="input"
                value={subscriptionForm.name}
                onChange={(e) => setSubscriptionForm({ ...subscriptionForm, name: e.target.value })}
                placeholder="e.g. Google Workspace"
              />
            </Field>
            <Field label="Vendor">
              <input
                className="input"
                value={subscriptionForm.vendorName ?? ""}
                onChange={(e) => setSubscriptionForm({ ...subscriptionForm, vendorName: e.target.value })}
                placeholder="e.g. Google"
              />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Category">
                <input
                  className="input"
                  value={subscriptionForm.category}
                  onChange={(e) => setSubscriptionForm({ ...subscriptionForm, category: e.target.value })}
                  placeholder="Software"
                />
              </Field>
              <Field label="Status">
                <Select
                  value={subscriptionForm.status}
                  onChange={(value) => setSubscriptionForm({ ...subscriptionForm, status: value })}
                  options={OPERATING_SUBSCRIPTION_STATUSES}
                />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Amount (CAD)">
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.01"
                  value={subscriptionForm.amountCad}
                  onChange={(e) => setSubscriptionForm({ ...subscriptionForm, amountCad: e.target.value })}
                  placeholder="49.00"
                />
              </Field>
              <Field label="Billing cadence">
                <Select
                  value={subscriptionForm.interval}
                  onChange={(value) => setSubscriptionForm({ ...subscriptionForm, interval: value })}
                  options={OPERATING_SUBSCRIPTION_INTERVALS}
                />
              </Field>
            </div>
            <Field label="Next renewal">
              <DatePicker
                value={subscriptionForm.nextRenewalDate ?? ""}
                onChange={(value) => setSubscriptionForm({ ...subscriptionForm, nextRenewalDate: value })}
              />
            </Field>
            <Field label="Notes">
              <MarkdownEditor
                rows={4}
                value={subscriptionForm.notes ?? ""}
                onChange={(markdown) => setSubscriptionForm({ ...subscriptionForm, notes: markdown })}
                placeholder="Seats, contract notes, cancellation owner, or review reminder."
              />
            </Field>
            <div className="muted" style={{ fontSize: 13 }}>
              Monthly estimate: {formatMoney(monthlyEstimateCents({
                amountCents: Math.round(Number(subscriptionForm.amountCad || 0) * 100),
                interval: subscriptionForm.interval,
              }))}
            </div>
          </div>
        )}
      </Drawer>

      <Drawer
        open={Boolean(linkTxn)}
        onClose={closePurchaseLink}
        title="Link accounting purchase"
        footer={
          <>
            <button className="btn" onClick={closePurchaseLink}>Cancel</button>
            <button className="btn btn--accent" onClick={savePurchaseLink} disabled={!canWrite}>Link purchase</button>
          </>
        }
      >
        {linkTxn && (
          <div className="form-grid">
            <Field label="Transaction">
              <input className="input" readOnly value={`${linkTxn.date} · ${linkTxn.description} · ${formatMoney(Math.abs(linkTxn.amountCents))}`} />
            </Field>
            <Field label="Connect to">
              <Select
                value={linkTargetType}
                onChange={(value) => setLinkTargetType(value as "asset" | "inventory")}
                options={[
                  { value: "asset", label: "Asset register" },
                  { value: "inventory", label: "Inventory item" },
                ]}
              />
            </Field>
            {linkTargetType === "asset" ? (
              <>
                <Field label="Asset" hint="The asset will show this transaction as its accounting purchase.">
                  <Select
                    value={linkAssetId}
                    onChange={setLinkAssetId}
                    placeholder="Choose an asset"
                    searchable
                    options={((assets ?? []) as any[]).map((asset) => ({ value: asset._id, label: `${asset.assetTag} · ${asset.name}` }))}
                  />
                </Field>
                <div className="accounting-purchase-create">
                  <span className="muted">The purchased item is not in the register yet?</span>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      openGlobalAssetCreate({
                        name: linkTxn.description ?? "",
                        category: assetCategoryFromTransaction(linkTxn),
                        supplier: linkTxn.counterparty ?? "",
                        purchaseDate: linkTxn.date ?? "",
                        purchaseValue: (Math.abs(linkTxn.amountCents) / 100).toFixed(2),
                        purchaseTransactionId: String(linkTxn._id),
                      });
                      closePurchaseLink();
                    }}
                  >
                    <PlusCircle size={12} /> Create asset from purchase
                  </button>
                </div>
              </>
            ) : (
              <>
                <Field label="Inventory item" hint="Back-link a stocked item to this purchase.">
                  <Select
                    value={linkItemId}
                    onChange={setLinkItemId}
                    placeholder="Choose an item"
                    searchable
                    options={((inventoryItems ?? []) as any[]).map((item) => ({ value: item._id, label: item.sku ? `${item.name} (${item.sku})` : item.name }))}
                  />
                </Field>
                <p className="muted">Need a new stocked item first? <Link to="/app/inventory">Open inventory →</Link></p>
              </>
            )}
          </div>
        )}
      </Drawer>
    </div>
    </RuleJobsProvider>
  );
}

/**
 * Tells the page which transaction the side panel shows (that line stays
 * live while it is edited) and which review queue the table's filters show.
 */
function TransactionTableWatch({ ids, onPanel, onReview }: { ids: QuickFilterFieldIds | null; onPanel: (id: string | null) => void; onReview: (review: ReviewChoice) => void }) {
  const panelRecordId = useRecordTableState((state) => state.panelRecordId);
  const filters = useRecordTableState((state) => state.filters);
  const review = ids ? quickStateFromFilters(filters, ids).review : "all";
  useEffect(() => {
    onPanel(panelRecordId);
  }, [onPanel, panelRecordId]);
  useEffect(() => () => onPanel(null), [onPanel]);
  useEffect(() => {
    onReview(review);
  }, [onReview, review]);
  return null;
}

type AccountNameRow = { name?: string; parentAccountId?: string | null };

/** An account's name, after its parent's for a sub-account. */
function accountPath(accountsById: ReadonlyMap<string, AccountNameRow>, accountId: string): string {
  const account = accountsById.get(accountId);
  if (!account) return "";
  const parent = account.parentAccountId ? accountsById.get(String(account.parentAccountId)) : undefined;
  return parent?.name ? `${parent.name} › ${account.name ?? ""}` : account.name ?? "";
}

/** "Categorisation method" and its "Uncategorised" option, as stored by older seeds, in Canadian spelling. */
function canadianSpelling(field: FieldMetadata): FieldMetadata {
  const spell = (text: string) => text.replace(/([Cc])ategoris/g, "$1ategoriz");
  const options = Array.isArray(field.config?.options)
    ? (field.config.options as Array<{ label?: unknown }>).map((option) => (typeof option.label === "string" ? { ...option, label: spell(option.label) } : option))
    : undefined;
  return { ...field, label: spell(field.label), ...(options ? { config: { ...field.config, options } } : {}) };
}

function providerLabel(provider: string | undefined) {
  const value = String(provider ?? "").trim();
  if (!value) return "Connected";
  if (value.toLowerCase() === "quickbooks") return "QuickBooks";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
