import { Link } from "react-router-dom";
import { Drawer } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { formatDate } from "../../../lib/format";
import { SOURCE_LABEL, type WorksheetFact, type WorksheetLine } from "./useSalesTax";

/** Where a fact's document opens. */
function factLink(fact: WorksheetFact): string | null {
  if (fact.source === "invoice") return `/app/invoices?invoice=${encodeURIComponent(fact.sourceId)}`;
  if (fact.source === "bill") return `/app/bills?bill=${encodeURIComponent(fact.sourceId)}`;
  if (fact.source === "expense_claim") return `/app/approvals?claim=${encodeURIComponent(fact.sourceId)}`;
  if (fact.source === "bank") return `/app/financials?tab=transactions&transaction=${encodeURIComponent(fact.sourceId)}`;
  return null;
}

/** The amount a fact adds to a line, in the line's terms. */
export function factAmountForLine(line: string, fact: WorksheetFact): number {
  if (line === "101" || line === "A") return fact.netCents;
  if (line === "103") return fact.gstCents + fact.hstProvincialCents;
  if (line === "106") return fact.itcCents;
  if (line === "B") return fact.pstCents;
  if (line === "E") return fact.netCents;
  if (line === "F") return fact.selfAssessPstCents;
  return fact.gstCents;
}

/**
 * The documents behind one return line: date, where it came from, who, the
 * tax code and the amounts. The table scrolls sideways on phones.
 */
export function TaxFactsDrawer({ line, facts, onClose }: { line: WorksheetLine | null; facts: readonly WorksheetFact[]; onClose: () => void }) {
  const keys = new Set(line?.factKeys ?? []);
  const rows = facts.filter((fact) => keys.has(fact.key)).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  const total = line ? rows.reduce((sum, fact) => sum + factAmountForLine(line.line, fact), 0) : 0;
  return (
    <Drawer open={Boolean(line)} onClose={onClose} title={line ? `Line ${line.line}: ${line.label}` : "Line"} size="wide" className="sales-tax-facts">
      {line && (
        <>
          <p className="muted sales-tax-facts__intro">
            {rows.length} {rows.length === 1 ? "item adds" : "items add"} up to <Money cents={total} /> before worksheet adjustments or rebate factors.
            {line.line === "101" ? " The return rounds it to the dollar." : ""}
          </p>
          <div className="table-wrap sales-tax-facts__wrap" data-testid="sales-tax-facts-scroll">
            <table className="table table--report sales-tax-facts__table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>From</th>
                  <th>Details</th>
                  <th>Tax code</th>
                  <th className="num">Before tax</th>
                  <th className="num">GST/HST</th>
                  <th className="num">PST</th>
                  <th className="num">On this line</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((fact) => {
                  const href = factLink(fact);
                  const label = [fact.reference, fact.counterparty].filter(Boolean).join(" · ") || fact.description || SOURCE_LABEL[fact.source];
                  return (
                    <tr key={fact.key}>
                      <td className="sales-tax-facts__date">{formatDate(fact.date)}</td>
                      <td>{SOURCE_LABEL[fact.source]}{fact.reversal ? <div className="muted">Cancelled or voided</div> : null}</td>
                      <td className="sales-tax-facts__details">
                        {href ? <Link to={href}>{label}</Link> : label}
                        {fact.accountLabel ? <div className="muted">{fact.accountLabel}</div> : null}
                      </td>
                      <td>{fact.taxCodeLabel ?? <span className="muted">—</span>}</td>
                      <td className="num"><Money cents={fact.netCents} /></td>
                      <td className="num"><Money cents={fact.gstCents + fact.hstProvincialCents} /></td>
                      <td className="num"><Money cents={fact.pstCents + fact.selfAssessPstCents} /></td>
                      <td className="num"><Money cents={factAmountForLine(line.line, fact)} /></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={7}>Total</td>
                  <td className="num"><Money cents={total} /></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </Drawer>
  );
}
