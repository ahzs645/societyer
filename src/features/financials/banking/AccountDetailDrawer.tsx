import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, GitMerge, Paperclip, Scale, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge } from "../../../components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { Money } from "../../../components/Money";
import { formatDate, pluralize } from "../../../lib/format";
import { transactionFilterHref } from "../insights/transactionFilterLink";
import { BANK_ACCOUNT_STATUS_TONE, BankAccountActivity, bankAccountMeta, generalLedgerHref } from "./BankAccountsTable";
import type { BankAccountRow, BankAccountTransactionsPage } from "./types";
import { AccountHistorySection } from "./AccountHistorySection";
import { useSociety } from "../../../hooks/useSociety";

const PAGE_SIZE = 50;

/** How the Transactions table names an account: "Parent › Account" for a sub-account. */
function transactionsAccountLabel(row: BankAccountRow) {
  return row.parentName ? `${row.parentName} › ${row.name}` : row.name;
}

/**
 * One account in the side panel: balance, where it comes from and whether
 * anything keeps it up to date, its ledger account and merge history, and its
 * bank lines newest first, a page at a time.
 */
export function AccountDetailDrawer({
  account,
  canWrite,
  onClose,
  onImport,
  onMerge,
  onSetArchived,
  onUndoMerge,
  onOpenAccount,
}: {
  account: BankAccountRow;
  canWrite: boolean;
  onClose: () => void;
  onImport: (row: BankAccountRow) => void;
  onMerge: (row: BankAccountRow) => void;
  onSetArchived: (row: BankAccountRow, archived: boolean) => Promise<void>;
  onUndoMerge: (mergeId: string, sourceName: string, survivorName: string) => void;
  onOpenAccount: (id: string) => void;
}) {
  const merged = account.mergedInto;
  const society = useSociety();

  const live = !merged && !account.archived;
  const canImport = canWrite && (!account.archived || merged);
  // Reconcile moves an open account along; an archived one is restored, a merged one has statements to import.
  const primaryAction = live ? (
    <Link className="btn btn--accent" to={`/app/reconciliation?account=${encodeURIComponent(account._id)}`}><Scale size={12} aria-hidden="true" /> Reconcile</Link>
  ) : !merged && canWrite && account.archived ? (
    <button className="btn btn--accent" type="button" onClick={() => void onSetArchived(account, false)}><ArchiveRestore size={12} aria-hidden="true" /> Restore account</button>
  ) : null;
  const menu = [
    ...(live ? [{ id: "merge", label: "Merge into…", icon: <GitMerge size={14} />, disabled: !canWrite, onSelect: () => onMerge(account) }] : []),
    ...(!merged && canWrite && !account.archived ? [{ id: "archive", label: "Archive account…", icon: <Archive size={14} />, onSelect: () => void onSetArchived(account, true) }] : []),
  ];

  return (
    <RecordPanel
      recordId={account._id}
      kind="Account"
      noun="account"
      title={account.name}
      status={<Badge tone={BANK_ACCOUNT_STATUS_TONE[account.status]}>{account.statusLabel}</Badge>}
      onClose={onClose}
      menu={menu}
      primaryAction={primaryAction}
      secondaryActions={canImport ? <button className="btn" type="button" onClick={() => onImport(account)}>Import statement</button> : null}
      className="bank-account-detail"
    >
      {merged && (
        <div className="callout bank-account-detail__merged">
          <GitMerge size={16} aria-hidden="true" />
          <div className="callout__body">
            <strong className="callout__title">Merged into {merged.name}{merged.mergedAtISO ? ` on ${formatDate(merged.mergedAtISO)}` : ""}</strong>
            <div className="callout__note muted">Its transactions are on {merged.name} now, and later imports of this account land there too.</div>
          </div>
          <button type="button" className="btn btn--sm" onClick={() => onOpenAccount(merged._id)}>Open {merged.name}</button>
          {merged.mergeId && (
            <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={() => onUndoMerge(merged.mergeId!, account.name, merged.name)}>
              <Undo2 size={12} aria-hidden="true" /> Undo merge
            </button>
          )}
        </div>
      )}

      <div className="bank-account-detail__hero">
        <div>
          <Money cents={account.balanceCents} currency={account.currency} variant="hero" />
          <div className="muted bank-account-detail__meta">{bankAccountMeta(account)}</div>
        </div>
      </div>
      <p className="muted bank-account-detail__note">
        {account.statusNote}
        {account.statusReasons.length > 0 ? ` ${account.statusReasons.join(" ")}` : ""}
      </p>

      <dl className="claim-drawer__facts">
        <div><dt>Source</dt><dd>{account.sourceLabel}</dd></div>
        {account.groupName && <div><dt>Account group</dt><dd>{account.groupName}</dd></div>}
        {account.archivedAtISO && !merged && <div><dt>Archived on</dt><dd>{formatDate(account.archivedAtISO)}</dd></div>}
        <div><dt>Last activity</dt><dd><BankAccountActivity row={account} /></dd></div>
        <div>
          <dt>Ledger account</dt>
          <dd>{account.ledgerAccount ? <Link to={generalLedgerHref(account.ledgerAccount._id)}>{account.ledgerAccount.label}</Link> : <span className="muted">Not linked</span>}</dd>
        </div>
        {account.reconciledThrough && <div><dt>Reconciled to</dt><dd>{formatDate(account.reconciledThrough)}</dd></div>}
        {account.paidByName && <div><dt>Paid personally by</dt><dd>{account.paidByName}</dd></div>}
        {typeof account.openingBalanceCents === "number" && (
          <div><dt>Opening balance</dt><dd><Money cents={account.openingBalanceCents} currency={account.currency} />{account.openingDate ? ` on ${formatDate(account.openingDate)}` : ""}</dd></div>
        )}
      </dl>
      {account.paidByName && (
        <p className="muted bank-account-detail__note">
          A personal card or account {account.paidByName} used to pay for the organization. What it spent is owed back to {account.paidByName}; a negative balance here is roughly what is still owed.
        </p>
      )}

      {account.mergedFrom.length > 0 && (
        <section className="claim-drawer__section" aria-labelledby="bank-account-merged-from">
          <h3 id="bank-account-merged-from" className="claim-drawer__section-title">Merged into this account</h3>
          <ul className="bank-account-detail__merges">
            {account.mergedFrom.map((entry) => (
              <li key={entry.mergeId}>
                <span>
                  <strong>{entry.name}</strong>
                  <span className="muted"> · {formatDate(entry.mergedAtISO)} by {entry.mergedByName} · {pluralize(entry.transactionCount, "transaction")}</span>
                </span>
                <button type="button" className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => onUndoMerge(entry.mergeId, entry.name, account.name)}>
                  <Undo2 size={12} aria-hidden="true" /> Undo
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {society && !merged && <AccountHistorySection account={account} societyId={society._id} />}

      <AccountTransactions account={account} />
    </RecordPanel>
  );
}

/** The account's bank lines, newest first, PAGE_SIZE at a time. */
function AccountTransactions({ account }: { account: BankAccountRow }) {
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [account._id]);
  const page = useQuery(api.bankAccounts.transactions, { id: account._id, offset, limit: PAGE_SIZE }) as BankAccountTransactionsPage | undefined;
  const merged = account.mergedInto;
  return (
    <section className="claim-drawer__section" aria-labelledby="bank-account-transactions">
      <div className="bank-account-detail__section-head">
        <h3 id="bank-account-transactions" className="claim-drawer__section-title">Transactions</h3>
        {!merged && account.transactionCount > 0 && (
          <Link className="btn btn--ghost btn--sm" to={transactionFilterHref({ field: "account", value: transactionsAccountLabel(account) })}>Open in Transactions</Link>
        )}
      </div>
      {page === undefined ? (
        <p className="muted">Loading transactions…</p>
      ) : page.total === 0 ? (
        <p className="muted">{merged ? `No transactions: they moved to ${merged.name}.` : "No transactions in this account yet."}</p>
      ) : (
        <>
          <p className="muted bank-account-detail__totals">
            {pluralize(page.total, "transaction")} · <Money cents={page.moneyInCents} currency={account.currency} /> in · <Money cents={-page.moneyOutCents} currency={account.currency} /> out
            {page.truncated ? " · only the most recent are shown; open Transactions for the rest" : ""}
          </p>
          <ul className="bank-account-detail__lines">
            {page.rows.map((line) => (
              <li key={line._id}>
                <span className="bank-account-detail__date">{formatDate(line.date)}</span>
                <span className="bank-account-detail__what">
                  <span className="bank-account-detail__desc">{line.counterparty || line.description || "No description"}</span>
                  <span className="muted bank-account-detail__sub">
                    {[
                      line.counterparty && line.description && line.description !== line.counterparty ? line.description : null,
                      line.category || "Uncategorized",
                      line.reconciled ? "Reconciled" : null,
                      line.mergedFromName ? `From ${line.mergedFromName}` : null,
                    ].filter(Boolean).join(" · ")}
                    {line.hasReceipt && <Paperclip size={11} aria-label="Has a receipt" className="bank-account-detail__clip" />}
                  </span>
                </span>
                <Money cents={line.amountCents} currency={account.currency} tone="auto" />
              </li>
            ))}
          </ul>
          {(page.offset > 0 || page.nextOffset !== null) && (
            <div className="bank-account-detail__pager">
              <span className="muted">{page.offset + 1}–{page.offset + page.rows.length} of {page.total}</span>
              <button type="button" className="btn btn--sm" disabled={page.offset === 0} onClick={() => setOffset(Math.max(0, page.offset - PAGE_SIZE))} aria-label="Newer transactions">
                <ChevronLeft size={12} aria-hidden="true" /> Newer
              </button>
              <button type="button" className="btn btn--sm" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && setOffset(page.nextOffset)} aria-label="Older transactions">
                Older <ChevronRight size={12} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
