import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { FileUp, Landmark, Plus, Scale, Unplug } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useCreateIntent } from "../hooks/useCreateIntent";
import { useUrlTab } from "../hooks/useUrlTab";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { EmptyState } from "../components/ui";
import { Money } from "../components/Money";
import { useToast } from "../components/Toast";
import { pluralize } from "../lib/format";
import { Tabs } from "../components/primitives";
import { BANK_ACCOUNT_TABS, bankAccountMatchesTab, type BankAccountTab } from "../../shared/bankAccounts";
import { AddAccountDrawer } from "../features/financials/banking/AddAccountDrawer";
import { StatementImportDrawer } from "../features/financials/dataImports/StatementImportDrawer";
import { AccountDetailDrawer } from "../features/financials/banking/AccountDetailDrawer";
import { GroupAccountDrawer } from "../features/financials/banking/GroupAccountDrawer";
import { LinkLedgerDrawer } from "../features/financials/banking/LinkLedgerDrawer";
import { MergeAccountDrawer } from "../features/financials/banking/MergeAccountDrawer";
import { BankAccountsTable } from "../features/financials/banking/BankAccountsTable";
import { useAccountMenu } from "../features/financials/banking/useAccountMenu";
import type { BankAccountRow, BankAccountsOverview } from "../features/financials/banking/types";

const EMPTY_TAB: Record<BankAccountTab, string> = {
  all: "Connect Wave from Financials, import a bank statement, or add an account by hand.",
  bank: "No bank or cash accounts yet.",
  credit: "No credit cards yet. Add one to track and reconcile card spending.",
  payments: "No payment processor balances yet, such as Stripe, Square or PayPal.",
};

const ACCOUNT_TABS = [...BANK_ACCOUNT_TABS, { id: "archived", label: "Archived" }] as const;
const ACCOUNT_TAB_IDS = ACCOUNT_TABS.map((item) => item.id);
type AccountTab = (typeof ACCOUNT_TAB_IDS)[number];
/** The account open in the side panel (`?account=<id>`), so it can be linked to. */
const ACCOUNT_PARAM = "account";

/**
 * Money accounts: what each account is (tabs), where its transactions come
 * from (the Source column, filterable), whether anything keeps it up to date,
 * its balance and ledger account. Clicking an account opens it in the side
 * panel with its transactions. Accounts can be renamed, linked to a ledger
 * account, grouped under another, merged when the same account came in
 * twice, imported into from a statement, synced (live Wave only) and archived.
 */
export function BankAccountsPage() {
  const navigate = useNavigate();
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const toast = useToast();
  const data = useQuery(api.bankAccounts.overview, society ? { societyId: society._id } : "skip") as BankAccountsOverview | undefined;
  const [tab, setTab] = useUrlTab<AccountTab>(ACCOUNT_TAB_IDS, "all");
  const showArchived = tab === "archived";
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState<BankAccountRow | true | null>(null);
  const [linking, setLinking] = useState<BankAccountRow | null>(null);
  const [merging, setMerging] = useState<BankAccountRow | null>(null);
  const [grouping, setGrouping] = useState<BankAccountRow | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get(ACCOUNT_PARAM);
  const setOpenId = (id: string | null, showActive = false) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (showActive && showArchived) next.delete("tab");
      if (id) next.set(ACCOUNT_PARAM, id);
      else next.delete(ACCOUNT_PARAM);
      return next;
    }, { replace: !id });
  };
  const openRow = (row: BankAccountRow) => setOpenId(row._id);
  const { menuFor, undoMerge, setAccountArchived } = useAccountMenu({ canWrite, onOpen: openRow, onLink: setLinking, onImport: setImporting, onMerge: setMerging, onGroup: setGrouping });
  // The finance Create menu's "Add → Bank account".
  useCreateIntent("new-account", "financials:write", () => setAdding(true));

  const rows = useMemo(
    () => (data?.rows ?? []).filter((row) => showArchived ? row.archived : !row.archived && bankAccountMatchesTab(row, tab)),
    [data, tab, showArchived],
  );
  const groupNames = useMemo(() => [...new Set(data?.rows.flatMap((row) => row.groupName ? [row.groupName] : []))].sort(), [data]);
  const open = data?.rows.find((row) => row._id === openId) ?? null;
  const missingAccount = Boolean(data && openId && !open);
  useEffect(() => {
    if (!missingAccount) return;
    toast.info("That account isn't available", "It may have been removed, or it belongs to another workspace.");
    setOpenId(null);
    // Only when a linked account turns out to be missing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingAccount]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const wave = data?.waveConnection;
  const otherDrawerOpen = adding || Boolean(importing || linking || merging || grouping);
  return (
    <div className="page bank-accounts-page">
      <PageHeader
        title="Accounts"
        icon={<Landmark size={16} />}
        iconColor="green"
        description="Bank accounts, cards and payment balances, and where their transactions come from."
        info={
          <p>
            Each account is a ledger account in your chart of accounts. The Wave connection refreshes balances and invoices. Import statements to add bank transactions.
            Imported accounts are a copy taken once (from Wave, a bank download or a CSV file) and stay as they are until you import again.
            Manual accounts are kept up to date by hand. Select accounts and choose Group accounts to show them together.
          </p>
        }
        actions={
          <>
            {/* One primary action; importing and the way to Reconciliation sit under More. */}
            <MoreActionsMenu
              items={[
                { id: "import", label: "Import statement", hint: "OFX, QFX, QBO or CSV", icon: <FileUp size={14} />, disabled: !canWrite, onSelect: () => setImporting(true) },
                { id: "reconcile", label: "Reconcile an account", icon: <Scale size={14} />, onSelect: () => navigate("/app/reconciliation") },
              ]}
            />
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite} onClick={() => setAdding(true)}>
              <Plus size={12} aria-hidden="true" /> Add account
            </button>
          </>
        }
      />

      {wave && wave.live && wave.status !== "connected" && (
        <div className="callout callout--warn bank-accounts-page__callout">
          <Unplug size={16} aria-hidden="true" />
          <div className="callout__body">
            <strong className="callout__title">Wave is {wave.status === "error" ? "reporting an error" : "not connected"}</strong>
            <div className="callout__note muted">{wave.lastError ?? "Reconnect to refresh Wave balances and invoices."}</div>
          </div>
          <Link className="btn btn--sm" to="/app/financials">Reconnect</Link>
        </div>
      )}

      <Tabs<AccountTab>
        value={tab}
        onChange={setTab}
        tabRoles
        ariaLabel="Account types"
        items={ACCOUNT_TABS.map((item) => ({ id: item.id, label: item.label, count: (item.id === "archived" ? data?.archivedCount : data?.counts[item.id]) ?? null }))}
      />

      <div className="card bank-accounts-card">
        <BankAccountsTable
          key={society._id}
          societyId={society._id}
          rows={rows}
          groupNames={groupNames}
          label={showArchived ? "Archived accounts" : BANK_ACCOUNT_TABS.find((item) => item.id === tab)?.label ?? "Accounts"}
          loading={data === undefined}
          canWrite={canWrite}
          archived={showArchived}
          openId={open?._id ?? null}
          onOpen={openRow}
          onLink={setLinking}
          menuFor={menuFor}
          emptyState={
            <EmptyState
              icon={<Landmark size={20} />}
              title={showArchived ? "No archived accounts" : "No accounts here"}
              description={showArchived ? "Archived accounts can be restored from here." : EMPTY_TAB[tab]}
              action={!showArchived && canWrite ? <button type="button" className="btn btn--sm btn--accent" onClick={() => setAdding(true)}><Plus size={12} aria-hidden="true" /> Add account</button> : undefined}
            />
          }
        />
        {!showArchived && rows.length > 1 && (
          // Mixed currencies don't add up, so the total is the CAD accounts' (as before).
          <div className="bank-accounts-card__total">
            <span>Total CAD ({pluralize(rows.filter((row) => row.currency === "CAD").length, "account")})</span>
            <Money cents={rows.filter((row) => row.currency === "CAD").reduce((sum, row) => sum + row.balanceCents, 0)} />
          </div>
        )}
      </div>

      {open && !otherDrawerOpen && (
        <AccountDetailDrawer
          account={open}
          canWrite={canWrite}
          onClose={() => setOpenId(null)}
          onImport={setImporting}
          onMerge={setMerging}
          onSetArchived={setAccountArchived}
          onUndoMerge={(mergeId, sourceName, survivorName) => void undoMerge(mergeId, sourceName, survivorName)}
          onOpenAccount={(id) => setOpenId(id)}
        />
      )}
      <AddAccountDrawer open={adding} societyId={society._id} usedCodes={data?.usedCodes ?? []} onClose={() => setAdding(false)} onCreated={(accountId) => { setAdding(false); setOpenId(accountId, true); }} />
      {importing && <StatementImportDrawer account={importing === true ? undefined : importing} societyId={society._id} onClose={() => setImporting(null)} />}
      <LinkLedgerDrawer account={linking} ledgerOptions={data?.ledgerOptions ?? []} onClose={() => setLinking(null)} />
      <MergeAccountDrawer
        account={merging}
        rows={data?.rows ?? []}
        onClose={() => setMerging(null)}
        onGroupInstead={(row) => { setMerging(null); setGrouping(row); }}
        onMerged={(survivorId) => { setMerging(null); setOpenId(survivorId); }}
      />
      <GroupAccountDrawer account={grouping} rows={data?.rows ?? []} onClose={() => setGrouping(null)} />
    </div>
  );
}
