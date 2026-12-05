import { memo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Money } from "../../../components/Money";
import { Badge } from "../../../components/ui";
import { formatDate, pluralize } from "../../../lib/format";
import { useIsMobile } from "../../../lib/useIsMobile";
import type { GeneralLedgerAccountGroup, GeneralLedgerRow, GroupedGeneralLedger } from "../../../../shared/booksReports";
import { accountLabel, contraLabel, lineDescription } from "./generalLedgerExport";
import { TagChips } from "../transactions/TagPicker";
import { JournalNumber } from "../components/JournalNumber";
import type { FinanceTagsApi } from "../transactions/useFinanceTags";

/** Lines shown per account before "Show all". */
const GROUP_PAGE = 100;
const COLUMN_COUNT = 9;

const transactionHref = (transactionId: string) => `/app/financials?tab=transactions&transaction=${encodeURIComponent(transactionId)}`;

function SideAmount({ cents, currency }: { cents: number; currency: string }) {
  return cents ? <Money cents={cents} currency={currency} /> : null;
}

const LedgerLine = memo(function LedgerLine({ row, currency, tags, onOpen }: { row: GeneralLedgerRow; currency: string; tags: FinanceTagsApi; onOpen: (entryId: string) => void }) {
  const description = lineDescription(row);
  const contra = contraLabel(row);
  const entryName = row.entryNumber ? `entry ${row.entryNumber}` : "the journal entry";
  return (
    <tr className="books-ledger__line" onClick={(event) => {
      if ((event.target as HTMLElement).closest("a, button")) return;
      onOpen(row.entryId);
    }}>
      <td className="books-ledger__date">
        <button type="button" className="books-ledger__open" onClick={() => onOpen(row.entryId)} aria-label={`${formatDate(row.date)}, open ${entryName}`}>
          {formatDate(row.date)}
        </button>
      </td>
      <td className="books-ledger__entry"><JournalNumber number={row.entryNumber} /></td>
      <td className="books-ledger__memo">
        <span className="books-ledger__truncate">{row.memo || description || "—"}</span>
        {row.memo && description && <span className="books-ledger__truncate table__sub">{description}</span>}
        {row.tagIds?.length ? <TagChips tagIds={row.tagIds} tags={tags} /> : null}
      </td>
      <td className="books-ledger__contra" title={contra || undefined}>
        {row.contraAccounts.length > 2 && <Badge tone="info">Split</Badge>}
        <span className="books-ledger__truncate">{contra || "—"}</span>
      </td>
      <td className="books-ledger__party">{row.counterparty ?? <span className="muted">—</span>}</td>
      <td className="num"><SideAmount cents={row.debitCents} currency={currency} /></td>
      <td className="num"><SideAmount cents={row.creditCents} currency={currency} /></td>
      <td className="num"><Money cents={row.balanceCents ?? null} currency={currency} negativeStyle="parentheses" /></td>
      <td className="books-ledger__links">
        {row.financialTransactionId && (
          <Link className="btn btn--ghost btn--sm btn--icon" to={transactionHref(row.financialTransactionId)} aria-label={`Open the bank transaction for ${entryName} on ${formatDate(row.date)}`} title="Open bank transaction">
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
        )}
      </td>
    </tr>
  );
});

function BalanceRow({ label, date, cents, currency }: { label: string; date: string; cents: number; currency: string }) {
  return (
    <tr className="books-ledger__balance-row">
      <td className="books-ledger__date">{formatDate(date)}</td>
      <th scope="row" colSpan={6}>{label}</th>
      <td className="num"><Money cents={cents} currency={currency} negativeStyle="parentheses" /></td>
      <td />
    </tr>
  );
}

function groupHeading(group: GeneralLedgerAccountGroup) {
  return `${accountLabel(group.account)}${group.account.archived ? " (archived)" : ""}`;
}

function ShowAll({ group, shown, onShowAll }: { group: GeneralLedgerAccountGroup; shown: number; onShowAll: () => void }) {
  if (shown >= group.rows.length) return null;
  return (
    <button type="button" className="btn btn--sm books-ledger__more" onClick={onShowAll}>
      Show all {pluralize(group.rows.length, "line")} for {accountLabel(group.account)}
    </button>
  );
}

/** Desktop: one table, a body per account with opening balance, lines, totals and closing balance. */
function LedgerTable({ report, tags, caption, expanded, onShowAll, onOpen }: { report: GroupedGeneralLedger; tags: FinanceTagsApi; caption: string; expanded: Set<string>; onShowAll: (id: string) => void; onOpen: (entryId: string) => void }) {
  const { currency } = report;
  return (
    <div className="books-ledger" role="region" aria-label={caption} tabIndex={0}>
      <table className="table table--report books-ledger__table books-ledger__table--grouped">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Entry</th>
            <th scope="col">Memo / description</th>
            <th scope="col">Contra account(s)</th>
            <th scope="col">Vendor / customer</th>
            <th scope="col" className="num">Debit</th>
            <th scope="col" className="num">Credit</th>
            <th scope="col" className="num">Balance</th>
            <th scope="col"><span className="sr-only">Links</span></th>
          </tr>
        </thead>
        {report.groups.map((group) => {
          const id = group.account.accountId;
          const shown = expanded.has(id) ? group.rows.length : Math.min(GROUP_PAGE, group.rows.length);
          return (
            <tbody key={id} className="books-ledger__group">
              <tr className="books-ledger__group-head">
                <th scope="rowgroup" colSpan={COLUMN_COUNT}>{groupHeading(group)}</th>
              </tr>
              <BalanceRow label="Opening balance" date={report.from} cents={group.openingBalanceCents} currency={currency} />
              {group.rows.slice(0, shown).map((row) => <LedgerLine key={row.lineId} row={row} currency={currency} tags={tags} onOpen={onOpen} />)}
              {group.rows.length === 0 && (
                <tr className="table__empty-row"><td colSpan={COLUMN_COUNT} className="muted">No lines in this range{report.filtered ? " match the filters" : ""}.</td></tr>
              )}
              {shown < group.rows.length && (
                <tr><td colSpan={COLUMN_COUNT}><ShowAll group={group} shown={shown} onShowAll={() => onShowAll(id)} /></td></tr>
              )}
              <tr className="books-ledger__group-total">
                <td />
                <td />
                <th scope="row" colSpan={3}>Total {accountLabel(group.account)}</th>
                <td className="num"><Money cents={group.debitCents} currency={currency} /></td>
                <td className="num"><Money cents={group.creditCents} currency={currency} /></td>
                <td />
                <td />
              </tr>
              <BalanceRow label="Closing balance" date={report.to} cents={group.closingBalanceCents} currency={currency} />
            </tbody>
          );
        })}
        <tfoot>
          <tr>
            <th scope="row" colSpan={5}>Totals, {pluralize(report.totals.lineCount, "line")}</th>
            <td className="num"><Money cents={report.totals.debitCents} currency={currency} /></td>
            <td className="num"><Money cents={report.totals.creditCents} currency={currency} /></td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Phones: each account a header with its balances, each line a card with date, description and amount. */
function LedgerCards({ report, expanded, onShowAll, onOpen }: { report: GroupedGeneralLedger; expanded: Set<string>; onShowAll: (id: string) => void; onOpen: (entryId: string) => void }) {
  const { currency } = report;
  return (
    <div className="ledger-cards">
      {report.groups.map((group) => {
        const id = group.account.accountId;
        const shown = expanded.has(id) ? group.rows.length : Math.min(GROUP_PAGE, group.rows.length);
        return (
          <section key={id} className="ledger-cards__group" aria-label={groupHeading(group)}>
            <header className="ledger-cards__head">
              <h3 className="ledger-cards__account">{groupHeading(group)}</h3>
              <dl className="ledger-cards__balances">
                <div><dt>Opening</dt><dd><Money cents={group.openingBalanceCents} currency={currency} negativeStyle="parentheses" /></dd></div>
                <div><dt>Closing</dt><dd><Money cents={group.closingBalanceCents} currency={currency} negativeStyle="parentheses" /></dd></div>
              </dl>
            </header>
            {group.rows.length === 0 ? (
              <p className="muted ledger-cards__empty">No lines in this range{report.filtered ? " match the filters" : ""}.</p>
            ) : (
              <ul className="ledger-cards__list">
                {group.rows.slice(0, shown).map((row) => {
                  const description = lineDescription(row);
                  const debit = row.debitCents > 0;
                  return (
                    <li key={row.lineId}>
                      <button type="button" className="ledger-cards__card" onClick={() => onOpen(row.entryId)} aria-label={`${formatDate(row.date)}, ${row.memo || description || "journal entry"}: open entry${row.entryNumber ? ` ${row.entryNumber}` : ""}`}>
                        <span className="ledger-cards__line1">
                          <span className="ledger-cards__desc">{row.memo || description || "Journal entry"}</span>
                          <span className="ledger-cards__amount">
                            <span className="ledger-cards__side">{debit ? "Dr" : "Cr"}</span> <Money cents={debit ? row.debitCents : row.creditCents} currency={currency} />
                          </span>
                        </span>
                        <span className="ledger-cards__line2 muted">
                          <span>{formatDate(row.date)}{row.entryNumber ? <> · <JournalNumber number={row.entryNumber} /></> : null}{row.counterparty ? ` · ${row.counterparty}` : ""}</span>
                          <span>Bal <Money cents={row.balanceCents ?? null} currency={currency} negativeStyle="parentheses" /></span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <ShowAll group={group} shown={shown} onShowAll={() => onShowAll(id)} />
            <p className="ledger-cards__total muted">
              Shown: Dr <Money cents={group.debitCents} currency={currency} /> · Cr <Money cents={group.creditCents} currency={currency} />
            </p>
          </section>
        );
      })}
    </div>
  );
}

/**
 * The general ledger grouped by account: a table on wide screens, account
 * headers with line cards on phones. A line opens its journal entry through
 * `onOpen` without leaving the report.
 */
export function GroupedLedgerTable({ report, tags, caption, onOpen }: { report: GroupedGeneralLedger; tags: FinanceTagsApi; caption: string; onOpen: (entryId: string) => void }) {
  const isMobile = useIsMobile();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const showAll = (id: string) => setExpanded((current) => new Set([...current, id]));
  return isMobile
    ? <LedgerCards report={report} expanded={expanded} onShowAll={showAll} onOpen={onOpen} />
    : <LedgerTable report={report} tags={tags} caption={caption} expanded={expanded} onShowAll={showAll} onOpen={onOpen} />;
}
