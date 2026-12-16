import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { FolderTree, Landmark } from "lucide-react";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge } from "../../../components/ui";
import type { MenuSection } from "../../../components/Menu";
import { Money } from "../../../components/Money";
import { formatDate, formatDateTime, pluralize } from "../../../lib/format";
import { AccountGroupDialog } from "./AccountGroupDialog";
import type { BankAccountRow } from "./types";

/** Imported and manual accounts are normal, not problems: neutral, never red or amber. */
export const BANK_ACCOUNT_STATUS_TONE = { connected: "success", imported: "neutral", manual: "neutral", needs_attention: "warn", disconnected: "warn" } as const;

const SOURCE_COLORS = ["blue", "purple", "teal", "orange", "pink", "gray"] as const;

function bankAccountsTable(sourceLabels: string[]) {
  return staticRecordTable({
    id: "bank-accounts",
    nameSingular: "bankAccount",
    namePlural: "bankAccounts",
    labelSingular: "Account",
    labelPlural: "Accounts",
    labelIdentifierFieldName: "name",
    viewName: "All accounts",
    density: "comfortable",
    groupBy: { field: "groupName" },
    fields: [
      { name: "name", label: "Account", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false }, keepWhenPanelOpen: true },
      { name: "kindLabel", label: "Type", fieldType: FIELD_TYPES.TEXT, size: 130, isVisible: false },
      { name: "institution", label: "Institution", fieldType: FIELD_TYPES.TEXT, size: 150, isVisible: false },
      { name: "groupName", label: "Account group", fieldType: FIELD_TYPES.TEXT, isVisible: false, config: { hideEmptyGroupHeader: true } },
      {
        // Where the lines came from is a column you can filter or group by, not a tab.
        name: "sourceLabel",
        label: "Source",
        fieldType: FIELD_TYPES.SELECT,
        size: 140,
        config: { options: sourceLabels.map((label, index) => ({ value: label, label, color: SOURCE_COLORS[index % SOURCE_COLORS.length] })) },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        size: 150,
        keepWhenPanelOpen: true,
        config: {
          options: [
            { value: "connected", label: "Connected", color: "green" },
            { value: "imported", label: "Imported", color: "gray" },
            { value: "manual", label: "Manual", color: "gray" },
            { value: "needs_attention", label: "Needs attention", color: "amber" },
            { value: "disconnected", label: "Disconnected", color: "amber" },
          ],
        },
      },
      // Beside the open account the name, status and balance stay; last activity folds so the balance is not cut off.
      { name: "lastActivity", label: "Last activity", fieldType: FIELD_TYPES.DATE, size: 170 },
      { name: "transactionCount", label: "Transactions", fieldType: FIELD_TYPES.NUMBER, size: 120, isVisible: false },
      { name: "reconciledThrough", label: "Reconciled to", fieldType: FIELD_TYPES.DATE, size: 130, isVisible: false },
      { name: "ledgerAccount", label: "Ledger account", fieldType: FIELD_TYPES.TEXT, size: 180 },
      { name: "isRestricted", label: "Restricted", fieldType: FIELD_TYPES.BOOLEAN, size: 110, isVisible: false },
      { name: "currency", label: "Currency", fieldType: FIELD_TYPES.TEXT, size: 100, isVisible: false },
      { name: "balanceCents", label: "Balance", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true }, keepWhenPanelOpen: true },
    ],
  });
}

type BankAccountRecord = {
  _id: string;
  name: string;
  kindLabel: string;
  institution: string;
  groupName: string;
  sourceLabel: string;
  status: BankAccountRow["status"];
  /** Last sync, else when it was imported, else last transaction, else the opening date. */
  lastActivity: string | null;
  transactionCount: number;
  reconciledThrough: string | null;
  ledgerAccount: string;
  isRestricted: boolean;
  currency: string;
  balanceCents: number;
  account: BankAccountRow;
};

function bankAccountRecord(row: BankAccountRow): BankAccountRecord {
  return {
    _id: row._id,
    name: row.name,
    kindLabel: row.kindLabel,
    institution: row.institution ?? "",
    groupName: row.groupName ?? "",
    sourceLabel: row.sourceLabel,
    status: row.status,
    lastActivity: row.lastSyncAtISO ?? row.importedAtISO ?? row.lastActivityDate ?? row.openingDate ?? null,
    transactionCount: row.transactionCount,
    reconciledThrough: row.reconciledThrough ?? null,
    ledgerAccount: row.ledgerAccount?.label ?? "",
    isRestricted: row.isRestricted,
    currency: row.currency,
    balanceCents: row.balanceCents,
    account: row,
  };
}

/** Where the books show an account's posted lines. */
export function generalLedgerHref(ledgerAccountId: string) {
  return `/app/financials/reports/general-ledger?account=${encodeURIComponent(ledgerAccountId)}`;
}

/** The small grey line under an account's name. */
export function bankAccountMeta(row: BankAccountRow): string {
  return [
    row.mergedInto ? `Merged into ${row.mergedInto.name}` : null,
    row.parentName ? `Sub-account of ${row.parentName}` : null,
    row.paidByName ? `Personal, owed to ${row.paidByName}` : null,
    row.institution,
    row.lastFour ? `••${row.lastFour}` : null,
    row.kindLabel,
    row.isRestricted ? "Restricted" : null,
    row.archived && !row.mergedInto ? "Archived" : null,
  ].filter(Boolean).join(" · ");
}

/** How an account relates to others, for its phone card: merged, grouped or personal. */
function phoneCardRelation(row: BankAccountRow): string | null {
  if (row.mergedInto) return `Merged into ${row.mergedInto.name}`;
  if (row.parentName) return `Under ${row.parentName}`;
  if (row.paidByName) return `Personal, owed to ${row.paidByName}`;
  return null;
}

export function BankAccountActivity({ row }: { row: BankAccountRow }) {
  if (row.source === "wave" && row.lastSyncAtISO) return <span title={`Wave balances and invoices refreshed ${formatDateTime(row.lastSyncAtISO)}`}>Wave refreshed {formatDate(row.lastSyncAtISO)}</span>;
  if (row.lastSyncAtISO) return <span title={`Last synced ${formatDateTime(row.lastSyncAtISO)}`}>Synced {formatDate(row.lastSyncAtISO)}</span>;
  if (row.importedAtISO) return <span title={`Imported ${formatDateTime(row.importedAtISO)}. Nothing updates it on its own.`}>Imported {formatDate(row.importedAtISO)}</span>;
  if (row.lastActivityDate) return <>{formatDate(row.lastActivityDate)}</>;
  if (row.openingDate) return <span className="muted">Opened {formatDate(row.openingDate)}</span>;
  return <span className="muted">—</span>;
}

/**
 * The Accounts page list: account, source, status, last activity, ledger
 * account and balance, with the account's actions behind its "…". Clicking a
 * row opens it in the side panel; the ledger account opens its general ledger.
 */
export function BankAccountsTable({
  societyId,
  rows,
  groupNames,
  label,
  loading,
  canWrite,
  archived,
  openId,
  onOpen,
  onLink,
  menuFor,
  emptyState,
}: {
  societyId: string;
  rows: BankAccountRow[];
  groupNames: string[];
  /** The tab's name, for the list's search ("Search accounts…"). */
  label: string;
  loading: boolean;
  canWrite: boolean;
  archived: boolean;
  /** The account open in the side panel. */
  openId: string | null;
  onOpen: (row: BankAccountRow) => void;
  onLink: (row: BankAccountRow) => void;
  menuFor: (row: BankAccountRow) => MenuSection[];
  emptyState: ReactNode;
}) {
  const [grouping, setGrouping] = useState<BankAccountRow[] | null>(null);
  const records = useMemo(() => rows.map(bankAccountRecord), [rows]);
  const sourceKey = [...new Set(rows.map((row) => row.sourceLabel))].sort().join("\u0000");
  const table = useMemo(() => bankAccountsTable(sourceKey ? sourceKey.split("\u0000") : []), [sourceKey]);
  return (
    <RecordListTable<BankAccountRecord>
      variant="card"
      showTitle
      table={table}
      tableId="bank-accounts"
      label={label}
      icon={<Landmark size={14} />}
      records={records}
      loading={loading}
      highlightedRecordId={openId}
      openRecordId={openId}
      onOpen={(record) => onOpen(record.account)}
      selectRowsOnShiftClick
      bulkActions={canWrite && !archived ? [{
        id: "group-accounts",
        label: "Group accounts",
        icon: <FolderTree size={14} aria-hidden="true" />,
        keepSelection: true,
        onRun: (_ids, selected: BankAccountRecord[]) => setGrouping(selected.map((record) => record.account)),
      }] : undefined}
      renderCell={({ record, field }) => {
        const row = record.account;
        if (field.name === "name") {
          const meta = bankAccountMeta(row);
          return (
            <span className={row.parentAccountId ? "bank-accounts-table__sub" : undefined}>
              <span className="bank-accounts-table__name" title={row.name}>{row.parentAccountId ? <span aria-hidden="true">↳ </span> : null}{row.name}</span>
              <span className="muted bank-accounts-table__meta" title={meta}>{meta}</span>
            </span>
          );
        }
        if (field.name === "status")
          return (
            <>
              <span title={[row.statusNote, ...row.statusReasons].join(" ") || undefined}><Badge tone={BANK_ACCOUNT_STATUS_TONE[row.status]}>{row.statusLabel}</Badge></span>
              {row.statusReasons.length > 0 && <span className="bank-accounts-table__reason" title={row.statusReasons[0]}>{row.statusReasons[0]}</span>}
            </>
          );
        if (field.name === "lastActivity")
          return (
            <>
              <BankAccountActivity row={row} />
              <span className="muted bank-accounts-table__meta">{pluralize(row.transactionCount, "transaction")}{row.reconciledThrough ? ` · reconciled to ${formatDate(row.reconciledThrough)}` : ""}</span>
            </>
          );
        if (field.name === "ledgerAccount")
          return row.ledgerAccount ? (
            <Link to={generalLedgerHref(row.ledgerAccount._id)} onClick={(event) => event.stopPropagation()}>{row.ledgerAccount.label}</Link>
          ) : row.mergedInto ? (
            <span className="muted">—</span>
          ) : (
            <button type="button" className="link-button" disabled={!canWrite} onClick={(event) => { event.stopPropagation(); onLink(row); }}>Link a ledger account</button>
          );
        if (field.name === "balanceCents") return <Money cents={row.balanceCents} currency={row.currency} />;
        return undefined;
      }}
      rowMenuSections={(record) => menuFor(record.account)}
      renderPhoneCard={(record, { open, selecting }) => (
        // Account names run long ("… Operating Chequing Account"): two lines
        // before the ellipsis. The balance leads the first line; grouping,
        // a personal card or a merge lead the second, as under the name on
        // wider screens.
        <RecordTablePhoneCard
          title={record.name}
          wrapTitle
          badge={<Badge tone={BANK_ACCOUNT_STATUS_TONE[record.status]}>{record.account.statusLabel}</Badge>}
          meta={[<Money key="balance" cents={record.balanceCents} currency={record.currency} />, record.sourceLabel]}
          detail={[
            phoneCardRelation(record.account) ?? (
              record.account.ledgerAccount?.isSelf ? "" : record.ledgerAccount || "No ledger account"
            ),
            record.isRestricted ? "Restricted" : "",
          ]}
          recordName={record.name}
          onOpen={open}
          selecting={selecting}
        />
      )}
      emptyState={emptyState}
    >
      {grouping && canWrite && !archived && (
        <AccountGroupDialog societyId={societyId} accounts={grouping} groupNames={groupNames} onClose={() => setGrouping(null)} />
      )}
    </RecordListTable>
  );
}
