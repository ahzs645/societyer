import { Money } from "@/components/Money";
import { formatDate } from "@/lib/format";
import { gapLabel } from "../../../../shared/cheques";
import type { ChequeRegister, ChequeRow } from "./types";

/**
 * The printable cheque register: the rows the list shows (its status
 * choice), each account's outstanding total and missing numbers, and the
 * date printed. Rendered at the end of the page only while printing.
 */
export function ChequePrint({ data, rows, filterLabel, organizationName }: { data: ChequeRegister; rows: ChequeRow[]; filterLabel: string; organizationName: string }) {
  const sorted = [...rows].sort((a, b) => a.bankAccountName.localeCompare(b.bankAccountName) || a.numberValue - b.numberValue);
  const total = sorted.reduce((sum, row) => sum + (row.status === "void" || row.status === "stopped" ? 0 : row.amountCents), 0);
  return (
    <div className="cheque-print__body">
      <h1 className="cheque-print__title">Cheque register</h1>
      <p className="cheque-print__meta">{organizationName} · {filterLabel} · printed {formatDate(data.today)}</p>
      <table className="cheque-print__table">
        <thead>
          <tr><th>Cheque</th><th>Date</th><th>Bank account</th><th>Payee</th><th>Pays</th><th>Signed by</th><th>Status</th><th className="num">Amount</th></tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={row._id}>
              <td>{row.number}</td>
              <td>{formatDate(row.date)}</td>
              <td>{row.bankAccountName}</td>
              <td>{row.payeeName}</td>
              <td>{row.paysLabel}{row.memo ? ` · ${row.memo}` : ""}</td>
              <td>{row.signers.map((signer) => signer.name).join(", ")}</td>
              <td>{row.statusLabel}{row.clearedDate ? ` ${formatDate(row.clearedDate)}` : ""}{row.voidReason ? `: ${row.voidReason}` : ""}</td>
              <td className="num"><Money cents={row.amountCents} currency={row.currency} /></td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={7}>Total (void and stopped cheques left out)</td><td className="num"><Money cents={total} /></td></tr>
        </tfoot>
      </table>
      {data.accounts.map((account) => (
        <p key={account._id} className="cheque-print__account">
          <strong>{account.name}:</strong> {account.outstandingCount} outstanding, <Money cents={account.outstandingCents} />.
          {account.gapTotal > 0 ? ` Missing numbers: ${account.gaps.map((gap) => gapLabel(gap, account.numberWidth)).join(", ")}${account.gapTotal > account.gaps.reduce((sum, gap) => sum + gap.count, 0) ? ", and more" : ""}.` : " No missing numbers."}
        </p>
      ))}
    </div>
  );
}
