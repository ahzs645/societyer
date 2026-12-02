import { Undo2 } from "lucide-react";
import { Money } from "../../components/Money";
import { formatDate, formatDateTime } from "../../lib/format";
import { PAYABLE_ISSUE_LABEL } from "../../../shared/payables/consolidation";
import type { PayableItemView, PayablesWorkspace } from "./types";

/** The Problems, By person and Linked tabs of the Payouts page. */

type ItemsById = ReadonlyMap<string, PayableItemView>;

export function PayoutProblems({ workspace, itemsById }: { workspace: PayablesWorkspace; itemsById: ItemsById }) {
  return (
    <div className="card">
      <div className="card__head"><h2 className="card__title">Where the app and the bank disagree</h2></div>
      <div className="card__body">
        {workspace.issues.length === 0 ? (
          <p className="muted">Nothing to look at. Every paid item has a bank payment, and every linked payment matches its items.</p>
        ) : (
          <div className="table-wrap">
            <table className="table table--report">
              <thead><tr><th>Problem</th><th>Person</th><th>What happened</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {workspace.issues.map((issue, index) => (
                  <tr key={`${issue.kind}-${issue.itemIds.join(",")}-${index}`}>
                    <td><span className={`badge ${issue.kind === "long_unpaid" ? "badge--gray" : "badge--warn"}`}>{PAYABLE_ISSUE_LABEL[issue.kind]}</span></td>
                    <td>{issue.payeeName}</td>
                    <td>
                      {issue.message}
                      <div className="muted payout-items">{issue.itemIds.map((id) => itemsById.get(id)?.description || "Untitled item").join(" · ")}</div>
                    </td>
                    <td className="num"><Money cents={issue.amountCents} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function PayoutPeople({ workspace }: { workspace: PayablesWorkspace }) {
  return (
    <div className="card">
      <div className="card__head"><h2 className="card__title">Totals by person and month</h2></div>
      <div className="card__body">
        {workspace.rows.length === 0 ? (
          <p className="muted">Nothing imported yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="table table--report">
              <thead>
                <tr><th>Person</th><th>Month</th><th className="num">Items</th><th className="num">Owed</th><th className="num">Paid (app says)</th><th className="num">Paid (bank)</th><th className="num">Still open</th><th className="num">Problems</th></tr>
              </thead>
              <tbody>
                {workspace.rows.map((row) => (
                  <tr key={row.key}>
                    <td>{row.payeeName}</td>
                    <td>{row.period ? formatDate(`${row.period}-01`, "MMM yyyy") : <span className="muted">No date</span>}</td>
                    <td className="num">{row.itemCount}</td>
                    <td className="num"><Money cents={row.owedCents} /></td>
                    <td className="num"><Money cents={row.sourcePaidCents} /></td>
                    <td className="num"><Money cents={row.bankPaidCents} /></td>
                    <td className="num"><Money cents={row.openCents} /></td>
                    <td className="num">{row.issueCount ? <span className="badge badge--warn">{row.issueCount}</span> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function PayoutLinked({ workspace, itemsById, canWrite, busy, onUndo }: {
  workspace: PayablesWorkspace;
  itemsById: ItemsById;
  canWrite: boolean;
  busy: boolean;
  onUndo: (id: string) => void;
}) {
  return (
    <div className="card">
      <div className="card__head"><h2 className="card__title">Linked bank payments</h2></div>
      <div className="card__body">
        {workspace.confirmed.length === 0 ? (
          <p className="muted">Payments you confirm are listed here, with what they paid.</p>
        ) : (
          <div className="table-wrap">
            <table className="table table--report">
              <thead><tr><th>Paid</th><th>Bank line</th><th>Paid for</th><th className="num">Bank amount</th><th className="num">Items</th><th>Linked by</th><th /></tr></thead>
              <tbody>
                {workspace.confirmed.map((row) => {
                  const items = row.itemIds.map((id) => itemsById.get(id)).filter((item): item is PayableItemView => Boolean(item));
                  return (
                    <tr key={row._id}>
                      <td>{row.transaction ? formatDate(row.transaction.date) : <span className="muted">Removed</span>}</td>
                      <td>{row.transaction?.description ?? <span className="muted">The bank line was removed</span>}</td>
                      <td>
                        {items[0]?.payeeName ?? "—"}
                        <div className="muted payout-items">{row.allocations ? row.allocations.map(({ itemId, amountCents }, index) => (
                          <span key={itemId}>{index > 0 && " · "}{itemsById.get(itemId)?.description || "Untitled item"} <Money cents={amountCents} currency={itemsById.get(itemId)?.currency} /></span>
                        )) : items.map((item) => item.description || "Untitled item").join(" · ")}</div>
                      </td>
                      <td className="num"><Money cents={row.paidCents} /></td>
                      <td className="num"><Money cents={row.itemsCents} /></td>
                      <td className="muted">{row.decidedByName ?? "—"}<div>{formatDateTime(row.decidedAtISO)}</div></td>
                      <td>
                        {canWrite && (
                          <button type="button" className="btn-action" disabled={busy} onClick={() => onUndo(row._id)} aria-label="Undo this link">
                            <Undo2 size={12} aria-hidden="true" /> Undo
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
