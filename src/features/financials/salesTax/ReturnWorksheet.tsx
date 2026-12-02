import { useState } from "react";
import { api } from "@/lib/convexApi";
import { Banner, Field } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { useConfirm } from "../../../components/Modal";
import { usePermissionedMutation } from "../../../hooks/usePermissionedMutation";
import { formatDate } from "../../../lib/format";
import { parseMoneyInput } from "../../../lib/money";
import { GST_ADJUSTABLE_LINES, PST_ADJUSTABLE_LINES, computeGstReturn, computePstReturn, lineCents, type ReturnAdjustment } from "../../../../shared/salesTax/returns";
import { booksErrorMessage } from "../settings/booksSettings";
import { TaxFactsDrawer } from "./TaxFactsDrawer";
import { ReturnActionDrawer, type ReturnAction } from "./ReturnActionDrawer";
import { RETURN_FORM, useSalesTaxWorksheet, type ReturnKind, type SalesTaxOverview, type WorksheetLine } from "./useSalesTax";

const SOURCES: Record<ReturnKind, { href: string; label: string }> = {
  gst_hst: { href: "https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/calculate-prepare-report/instructions-preparing-return.html", label: "CRA return instructions" },
  bc_pst: { href: "https://www2.gov.bc.ca/assets/gov/taxes/sales-taxes/forms/fin-400-provincial-sales-tax-return.pdf", label: "B.C. PST return worksheet" },
  psb_rebate: { href: "https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4034/rc4034-gst-hst-public-service-bodies-rebate.html", label: "CRA rebate guide" },
};

type AdjustmentDraft = { amount: string; note: string };
const EMPTY_ADJUSTMENT: AdjustmentDraft = { amount: "", note: "" };
const FINAL_LINE = { gst_hst: "113C", bc_pst: "K", psb_rebate: "409" } as const;

export function ReturnWorksheet({ societyId, overview, kind, period, canFile, canReopen }: {
  societyId: string;
  overview: SalesTaxOverview;
  kind: ReturnKind;
  period: { start: string; end: string };
  canFile: boolean;
  canReopen: boolean;
}) {
  const [edits, setEdits] = useState<Record<string, AdjustmentDraft>>({});
  const [claimCommission, setClaimCommission] = useState(false);
  const [rebateExclusions, setRebateExclusions] = useState<string[]>([]);
  const [selectedExclusions, setSelectedExclusions] = useState<string[]>([]);
  const [factLine, setFactLine] = useState<string | null>(null);
  const [action, setAction] = useState<ReturnAction | null>(null);
  const [removing, setRemoving] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const remove = usePermissionedMutation(api.salesTax.removePayment, canFile);
  const allowed = kind === "gst_hst" ? GST_ADJUSTABLE_LINES : kind === "bc_pst" ? PST_ADJUSTABLE_LINES : [];
  const validAmount = (value: string) => {
    const cents = parseMoneyInput(value);
    return Number.isSafeInteger(cents) && Math.abs(cents!) <= 100_000_000_000 ? cents : undefined;
  };
  const invalid = Object.values(edits).some(({ amount }) => amount.trim() && validAmount(amount) == null);
  const adjustments: ReturnAdjustment[] = Object.entries(edits).flatMap(([line, { amount, note }]) => {
    const cents = validAmount(amount);
    return cents ? [{ line, cents, ...(note.trim() ? { note: note.trim() } : {}) }] : [];
  });
  const worksheet = useSalesTaxWorksheet(societyId, kind, period, rebateExclusions);
  const filed = worksheet?.filed;
  const liveLines = !worksheet ? []
    : filed ? worksheet.lines
    : kind === "gst_hst" ? computeGstReturn(worksheet.facts, adjustments, worksheet.settings.gstMethod)
    : kind === "bc_pst" ? computePstReturn(worksheet.facts, adjustments, claimCommission)
    : worksheet.lines;
  const lines = filed?.lines ?? liveLines;
  const amount = lineCents(lines, FINAL_LINE[kind]);
  const activeFact = liveLines.find((line) => line.line === factLine) ?? null;
  const source = SOURCES[kind];
  const setEdit = (line: string, patch: Partial<AdjustmentDraft>) => {
    setEdits((current) => ({ ...current, [line]: { ...(current[line] ?? EMPTY_ADJUSTMENT), ...patch } }));
  };

  async function removePayment(id: string) {
    if (!(await confirm({ title: "Remove the recorded settlement?", message: "This removes the settlement journal entry from your books.", confirmLabel: "Remove settlement", tone: "danger" }))) return;
    setRemoving(true);
    try {
      await remove({ id });
      toast.success("Settlement removed");
    } catch (error) {
      toast.error("Settlement could not be removed", booksErrorMessage(error));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section className="card sales-tax-worksheet" aria-labelledby="sales-tax-worksheet-title">
      <div className="sales-tax-worksheet__header">
        <div>
          <h2 id="sales-tax-worksheet-title">{RETURN_FORM[kind]} worksheet</h2>
          <p className="muted">{formatDate(period.start)} – {formatDate(period.end)}</p>
        </div>
        <a href={source.href} target="_blank" rel="noreferrer">{source.label}</a>
      </div>
      {worksheet ? (
        <div className="sales-tax-worksheet__body">
          {filed ? (
            <Banner tone="success">Filed {formatDate(filed.filedDate)}{filed.filedByName ? ` by ${filed.filedByName}` : ""}{filed.reference ? ` · ${filed.reference}` : ""}. {filed.notes}</Banner>
          ) : (
            <p className="muted">
              {kind === "psb_rebate"
                ? worksheet.claimDeadline ? `Standard claim deadline ${formatDate(worksheet.claimDeadline)}.` : ""
                : worksheet.period.dueDate ? `Standard due date ${formatDate(worksheet.period.dueDate)}. Confirm the date on your tax account.` : ""}
            </p>
          )}
          {filed && worksheet.changedSinceFiling && <Banner tone="warn">The current books differ from the filed figures shown below.</Banner>}
          {kind === "psb_rebate" && !filed && worksheet.eligibility && <Banner tone={worksheet.eligibility.eligible ? "info" : "warn"}>{worksheet.eligibility.reason}</Banner>}
          {kind === "psb_rebate" && worksheet.needsGst523 && <p>File GST523-1 for each completed fiscal year you claim for.</p>}
          {kind === "psb_rebate" && !filed && <p className="muted">This worksheet covers the federal rebate for a B.C. resident. Review purchase eligibility and amounts already recovered before filing.</p>}
          {kind === "bc_pst" && !filed && (
            <label className="sales-tax-check">
              <input type="checkbox" checked={claimCommission} onChange={(event) => setClaimCommission(event.target.checked)} />
              Include commission when filing and paying in full by the due date
            </label>
          )}
          {kind === "psb_rebate" && !filed && worksheet.eligibility?.eligible && worksheet.facts.length > 0 && (
            <details className="sales-tax-guidance">
              <summary>Exclude ineligible or already recovered purchases</summary>
              <ul className="sales-tax-exclusions">
                {worksheet.facts.map((fact) => (
                  <li key={fact.key}>
                    <label className="sales-tax-check">
                      <input type="checkbox" checked={selectedExclusions.includes(fact.key)} onChange={(event) => {
                        const checked = event.target.checked;
                        setSelectedExclusions((current) => checked ? [...current, fact.key] : current.filter((key) => key !== fact.key));
                      }} />
                      <span>{formatDate(fact.date)} · {fact.reference} · <Money cents={fact.gstCents} /></span>
                    </label>
                  </li>
                ))}
              </ul>
              <button className="btn btn--sm" type="button" onClick={() => setRebateExclusions(selectedExclusions)} disabled={selectedExclusions === rebateExclusions}>Apply exclusions</button>
            </details>
          )}
          {lines.length > 0 && (
            <>
              <div className="sales-tax-worksheet__balance">
                <strong>{kind === "psb_rebate" ? "Rebate claimed" : amount < 0 ? "Refund" : "Balance due"}</strong>
                <Money cents={Math.abs(amount)} />
              </div>
              <table className="table table--report sales-tax-lines">
                <thead><tr><th scope="col">{kind === "bc_pst" ? "Box" : "Line"}</th><th scope="col">Description</th><th scope="col" className="num">Amount</th></tr></thead>
                <tbody>
                  {lines.map((line) => {
                    const live: WorksheetLine | undefined = liveLines.find((entry) => entry.line === line.line);
                    const canTrace = Boolean(live?.factKeys.length && !worksheet.changedSinceFiling);
                    return (
                      <tr key={line.line}>
                        <th scope="row">{line.line}</th>
                        <td>
                          {line.label}
                          {canTrace && <button className="btn btn--ghost btn--sm sales-tax-lines__facts" type="button" onClick={() => setFactLine(line.line)} aria-label={`View source records for ${line.line}`}>View sources</button>}
                          {!filed && live?.hint && <small>{live.hint}</small>}
                        </td>
                        <td className="num"><Money cents={line.cents} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
          {!filed && allowed.length > 0 && (
            <details className="sales-tax-guidance">
              <summary>Enter adjustments</summary>
              <div className="sales-tax-adjustments">
                {allowed.map((id) => {
                  const line = liveLines.find((entry) => entry.line === id);
                  if (!line) return null;
                  const edit = edits[id] ?? EMPTY_ADJUSTMENT;
                  return (
                    <div className="sales-tax-adjustments__row" key={id}>
                      <Field label={`${id} · ${line.label}`}>
                        <input aria-label={`Adjustment amount for ${id}`} className="input input--money" inputMode="decimal" placeholder="0.00" value={edit.amount} onChange={(event) => setEdit(id, { amount: event.target.value })} />
                      </Field>
                      <Field label="Supporting note">
                        <input aria-label={`Supporting note for ${id}`} className="input" maxLength={300} value={edit.note} onChange={(event) => setEdit(id, { note: event.target.value })} />
                      </Field>
                    </div>
                  );
                })}
                {invalid && <p className="field__error" role="alert">Enter valid adjustment amounts in Canadian dollars.</p>}
              </div>
            </details>
          )}
          {filed?.adjustments.some((item) => item.note) && (
            <details className="sales-tax-guidance">
              <summary>Filed adjustment notes</summary>
              <ul>{filed.adjustments.filter((item) => item.note).map((item, index) => <li key={index}>{item.line} · {item.note}</li>)}</ul>
            </details>
          )}
          {filed?.claimRecorded && <p>GST66 claim posted to GST/HST rebate receivable.</p>}
          {filed?.payment && <p>{filed.payment.direction === "refund" ? "Refund" : "Payment"} recorded {formatDate(filed.payment.date)} · <Money cents={filed.payment.amountCents} />{filed.payment.reference ? ` · ${filed.payment.reference}` : ""}</p>}
          <div className="sales-tax-actions">
            {!filed && canFile && period.end <= overview.today && lines.length > 0 && (
              <button className="btn btn--accent" type="button" disabled={invalid} onClick={() => setAction("file")}>Mark as filed</button>
            )}
            {filed && canFile && kind !== "psb_rebate" && amount !== 0 && !filed.payment && (
              <button className="btn btn--accent" type="button" onClick={() => setAction("payment")}>{amount < 0 ? "Record refund" : "Record payment"}</button>
            )}
            {filed?.payment && canFile && <button className="btn" type="button" disabled={removing} onClick={() => void removePayment(filed._id)}>Remove settlement</button>}
            {filed && canReopen && !filed.payment && <button className="btn" type="button" onClick={() => setAction("reopen")}>Reopen worksheet</button>}
          </div>
          <TaxFactsDrawer line={activeFact} facts={worksheet.facts} onClose={() => setFactLine(null)} />
          {action && (
            <ReturnActionDrawer
              action={action} worksheet={worksheet} overview={overview} amount={amount} societyId={societyId} adjustments={adjustments}
              claimCommission={claimCommission} excludedRebateKeys={rebateExclusions} canFile={canFile} canReopen={canReopen}
              onClose={() => setAction(null)}
            />
          )}
        </div>
      ) : <p className="muted" role="status">Calculating worksheet…</p>}
    </section>
  );
}
