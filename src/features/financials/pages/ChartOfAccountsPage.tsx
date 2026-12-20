import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Archive, FileUp, ListTree, Plus, Tags, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { ObjectRecordTable, RecordTableEmpty, RecordTablePhoneCard, type RecordTableCardHelpers, type RecordTableCellRenderer } from "@/platform/record-engine";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useCreateIntent } from "../../../hooks/useCreateIntent";
import { FinanceCreateMenu } from "../components/FinanceCreateMenu";
import { useSociety } from "../../../hooks/useSociety";
import { useUrlTab } from "../../../hooks/useUrlTab";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { Money } from "../../../components/Money";
import { Badge } from "../../../components/ui";
import { organizationTodayISO } from "../../../lib/dateRanges";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu";
import { useSheetDownloadItems } from "../reports/SheetDownloadMenu";
import { chartOfAccountsSheet } from "../registers/chartExport";
import { SubtypeReviewDrawer } from "../registers/SubtypeReviewDrawer";
import { useToast } from "../../../components/Toast";
import { BooksNav } from "../components/BooksNav";
import { booksErrorMessage } from "../settings/booksSettings";
import { BooksImportDrawer } from "../dataImports/BooksImportDrawer";
import { AccountDrawer } from "../registers/AccountDrawer";
import { SectionTabs } from "../registers/SectionTabs";
import { SECTION_TAB_IDS, sectionCounts, type SectionTab } from "../registers/registerModel";
import { toChartRecords, type ChartAccountRecord, type ChartRegisterRowView } from "../registers/registerRecords";

/** Name cell: indented by depth, with the parent account muted under a sub-account. */
function AccountNameCell({ record }: { record: ChartAccountRecord }) {
  return (
    <span className="books-register__account" data-depth={Math.min(record.depth, 3)}>
      <span className="books-register__account-name">{record.name}</span>
      {record.archived && <span className="books-register__archived"><Badge>Archived</Badge></span>}
      {record.parentName && <span className="books-register__account-parent muted">{record.parentName}</span>}
    </span>
  );
}

/** Beside an open panel the chart keeps each account's name, code and balance. */
const CHART_KEEP_COLUMNS = ["name", "code", "balanceCents"] as const;

/**
 * A notice dismissed at a count stays away until the count grows (a newly
 * imported account with a suggested subtype brings it back). Per browser.
 */
function useDismissedCount(key: string | null) {
  const read = () => {
    if (!key) return 0;
    try {
      return Number(globalThis.localStorage?.getItem(key) ?? 0) || 0;
    } catch {
      return 0;
    }
  };
  const [dismissedAt, setDismissedAt] = useState(read);
  return {
    shown: (count: number) => count > dismissedAt,
    dismiss: (count: number) => {
      setDismissedAt(count);
      try {
        if (key) globalThis.localStorage?.setItem(key, String(count));
      } catch {
        /* storage unavailable: dismissed for this visit only */
      }
    },
  };
}

/** Phones: the account's name and balance on the first line, its code and subtype under them. */
function renderChartPhoneCard(record: ChartAccountRecord, helpers?: RecordTableCardHelpers) {
  return (
    <RecordTablePhoneCard
      title={record.name}
      badge={<Money cents={record.balanceCents} currency={record.currency ?? undefined} />}
      meta={[record.code ?? "", record.subtypeLabel, record.archived ? "Archived" : ""]}
      detail={record.parentName ? [`Under ${record.parentName}`] : undefined}
      onOpen={helpers?.open}
      selecting={helpers?.selecting}
    />
  );
}

const renderChartCell: RecordTableCellRenderer = ({ record, field }) => {
  const row = record as ChartAccountRecord;
  if (field.name === "name") return <AccountNameCell record={row} />;
  if (field.name === "code") return row.code ? <span className="num">{row.code}</span> : <span className="muted">—</span>;
  if (field.name === "openingBalanceCents") return <Money cents={row.openingBalanceCents} currency={row.currency ?? undefined} />;
  if (field.name === "balanceCents") return <Money cents={row.balanceCents} currency={row.currency ?? undefined} />;
  if (field.name === "subtypeLabel" && !row.subtypeLabel) return <span className="muted">—</span>;
  return undefined;
};

/**
 * Chart of accounts register: every ledger account with its type, subtype,
 * normal balance, opening balance and posted balance, tabbed by statement
 * section. Sub-accounts sit indented under their parent. Accounts are added
 * and edited in a drawer.
 */
export function ChartOfAccountsPage() {
  const society = useSociety();
  const { canWrite, canManageIntegration: canImportBooks } = useFinancePermissions();
  const toast = useToast();
  const rows = useQuery(api.accounting.chartOfAccountsRegister, society ? { societyId: society._id } : "skip") as ChartRegisterRowView[] | undefined;
  const seedChart = useMutation(api.accounting.seedSocietyChartOfAccounts);
  const [tab, setTab] = useUrlTab<SectionTab>(SECTION_TAB_IDS, "all");
  const [drawer, setDrawer] = useState<{ id: string | null } | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const subtypeNotice = useDismissedCount(society ? `societyer.chartSubtypeNotice.${society._id}` : null);
  const records = useMemo(() => (rows ? toChartRecords(rows) : []), [rows]);
  const archivedCount = useMemo(() => records.filter((row) => row.archived).length, [records]);
  const guessedCount = useMemo(() => records.filter((row) => row.subtypeGuessed && row.subtypeId && !row.archived).length, [records]);
  // Archived accounts stay out of the list (and its counts) unless asked for.
  const listed = useMemo(() => (showArchived ? records : records.filter((row) => !row.archived)), [records, showArchived]);
  const counts = useMemo(() => (rows ? sectionCounts(listed, (row) => [row.section]) : null), [rows, listed]);
  const visible = useMemo(() => (tab === "all" ? listed : listed.filter((row) => row.section === tab)), [listed, tab]);
  const closeDrawer = useCallback(() => setDrawer(null), []);
  const openAccount = useCallback((id: string) => setDrawer({ id }), []);
  useCreateIntent("import-books", "financials:write", () => { if (canImportBooks) setImporting(true); }, rows !== undefined);
  useCreateIntent("new-account", "financials:write", () => setDrawer({ id: null }), rows !== undefined);

  const today = society ? organizationTodayISO(society) : "";
  const downloadItems = useSheetDownloadItems(
    `Chart of accounts ${today}`,
    rows && society ? () => chartOfAccountsSheet(records, [society.name, "Chart of accounts", `As of ${today}`]) : undefined,
  );

  if (society === undefined) return <div className="page">Loading…</div>;
  if (society === null) return <SeedPrompt />;

  const seed = async () => {
    setSeeding(true);
    try {
      await seedChart({ societyId: society._id });
      toast.success("Standard chart of accounts set up");
    } catch (error) {
      toast.error("Chart of accounts not set up", booksErrorMessage(error));
    } finally {
      setSeeding(false);
    }
  };

  const active = drawer?.id ? records.find((row) => row._id === drawer.id) ?? null : null;
  const noAccounts = rows !== undefined && rows.length === 0;

  return (
    <div className="page page--wide books-register-page">
      <PageHeader
        title="Chart of accounts"
        icon={<ListTree size={16} />}
        iconColor="green"
        description="Every ledger account, its normal balance and what it holds today."
        info={
          <>
            <p>
              Sub-accounts roll up into their parent on the Balance sheet and Statement of operations, so a parent shows the
              total of everything under it.
            </p>
            <p>
              The normal balance is the side that increases an account: debit for assets and expenses, credit for liabilities,
              net assets and revenue. Balances here are shown in that direction, so a positive number is the usual case.
            </p>
            <p>The opening balance comes from the opening-balance entry posted when the books started.</p>
            <p>
              The subtype decides where an account sits on the balance sheet (current or long-term) and in the cash flow.
              A subtype marked suggested was guessed from how the account was set up; confirm it once you have checked it.
            </p>
            <p>
              An account that was never used can be deleted. One with entries is archived instead: it leaves the account
              pickers and stays in reports for the periods it was used. Accounts the books post to automatically can't be
              archived.
            </p>
          </>
        }
        actions={
          <>
            <FinanceCreateMenu hideOnPhone />
            <MoreActionsMenu
              items={[
                ...downloadItems,
                { id: "import", label: canImportBooks ? "Import books" : "Import history", icon: <FileUp size={14} />, onSelect: () => setImporting(true) },
              ]}
            />
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite || rows === undefined} onClick={() => setDrawer({ id: null })}>
              <Plus size={12} aria-hidden="true" /> New account
            </button>
          </>
        }
      />
      <BooksNav />

      {guessedCount > 0 && subtypeNotice.shown(guessedCount) && (
        <div className="notice notice--info books-register__notice" role="status">
          <Tags size={14} aria-hidden="true" />
          <span>
            {guessedCount === 1 ? "1 account has" : `${guessedCount} accounts have`} a suggested subtype to check and confirm.
          </span>
          {canWrite && <button type="button" className="btn btn--sm" onClick={() => setReviewing(true)}>Review subtypes</button>}
          <button type="button" className="btn btn--ghost btn--sm btn--icon books-register__notice-close" aria-label="Dismiss" title="Dismiss" onClick={() => subtypeNotice.dismiss(guessedCount)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      <SectionTabs value={tab} onChange={setTab} counts={counts} ariaLabel="Account types" />
      {archivedCount > 0 && (
        <div className="books-register__toolbar">
          <button type="button" className={`finance-chip${showArchived ? " is-active" : ""}`} aria-pressed={showArchived} onClick={() => setShowArchived((value) => !value)}>
            <Archive size={12} aria-hidden="true" /> Show archived ({archivedCount})
          </button>
        </div>
      )}

      <ObjectRecordTable
        societyId={society._id}
        nameSingular="ledgerAccount"
        label="Chart of accounts"
        objectLabel="chart of accounts"
        icon={<ListTree size={14} />}
        records={visible}
        loading={rows === undefined}
        onRecordClick={openAccount}
        keepColumns={CHART_KEEP_COLUMNS}
        renderCell={renderChartCell}
        renderPhoneCard={renderChartPhoneCard}
        emptyState={
          noAccounts ? (
            <RecordTableEmpty
              title="No accounts yet"
              description="Start from a nonprofit chart of accounts template, then rename, add or nest accounts to fit your organization."
              action={canWrite ? (
                <button type="button" className="btn btn--accent btn--sm" disabled={seeding} onClick={() => void seed()}>
                  Set up standard chart of accounts
                </button>
              ) : undefined}
            />
          ) : (
            <RecordTableEmpty variant="filtered" title="No accounts of this type" description="Choose another tab or add an account." />
          )
        }
      />

      {reviewing && <SubtypeReviewDrawer societyId={society._id} accounts={records} onClose={() => setReviewing(false)} />}
      {importing && <BooksImportDrawer societyId={society._id} canImport={canImportBooks} onClose={() => setImporting(false)} />}
      {drawer && (drawer.id === null || active) && (
        <AccountDrawer
          key={drawer.id ?? "new"}
          societyId={society._id}
          account={active}
          accounts={records}
          canWrite={canWrite}
          onClose={closeDrawer}
        />
      )}
    </div>
  );
}
