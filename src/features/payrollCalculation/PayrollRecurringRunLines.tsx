import { useState } from "react";
import type { PayrollCalculatedEmployee } from "../../../shared/payrollCalculation";
import {
  PAYROLL_RECURRING_BASE_SHORT,
  PAYROLL_RECURRING_DEDUCTION_TYPES,
  payrollRecurringPercentLabel,
  type PayrollRecurringApplied,
  type PayrollRecurringOverride,
} from "../../../shared/payrollRecurring";
import { Money } from "../../components/Money";
import { Badge, Field } from "../../components/ui";
import { Segmented } from "../../components/primitives";
import { parseMoneyInput } from "../../lib/money";
import { centsToDollarInput } from "../../lib/format";

/** "5% of gross $2,400.00", "Fixed $50.00", or the one-run change. */
export function RecurringBasis({ row }: { row: PayrollRecurringApplied }) {
  const d = row.definition;
  if (row.override?.action === "amount")
    return (
      <>
        Changed for this run to <Money cents={row.override.amountCents ?? 0} currency="CAD" />
      </>
    );
  if (row.override?.action === "skip") return <>Skipped this run</>;
  if (d.method === "fixed")
    return (
      <>
        Fixed <Money cents={d.amountCents ?? 0} currency="CAD" />
      </>
    );
  return (
    <>
      {payrollRecurringPercentLabel(d.percentBps ?? 0)} of {PAYROLL_RECURRING_BASE_SHORT[d.base ?? "gross"]}{" "}
      <Money cents={row.baseCents ?? 0} currency="CAD" />
    </>
  );
}

/** Why the amount isn't what the definition asked for, in a short phrase. */
function limitNote(row: PayrollRecurringApplied) {
  if (row.skipped === "annual") return "Yearly limit already reached; it starts again in January.";
  if (row.limitedBy === "cap") return row.completes ? "The last payment: takes what was left of the total cap." : "Limited to what's left of the total cap.";
  if (row.limitedBy === "annual") return "Limited to what's left of this year's limit.";
  if (row.limitedBy === "maximum") return "Held to the maximum each pay.";
  if (row.limitedBy === "minimum") return "Raised to the minimum each pay.";
  if (row.limitedBy === "net" && row.shortfallCents) return null;
  if (row.completes) return "The last payment: reaches the total cap.";
  return null;
}

/**
 * One line per recurring item a run applied for an employee, marked
 * "Recurring", with what it was based on and why it was limited. In a
 * preview, each line can be skipped or changed for this run only.
 */
export function PayrollRecurringRunLines({
  employee,
  overrides,
  onOverride,
}: {
  employee: PayrollCalculatedEmployee;
  /** The run's one-run changes; with `onOverride`, lines can be changed. */
  overrides?: readonly PayrollRecurringOverride[];
  onOverride?: (next: PayrollRecurringOverride[]) => void;
}) {
  const rows = employee.recurring ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  if (!rows.length) return null;
  const others = (overrides ?? []).filter((row) => row.employeeId !== employee.employeeId);
  const mine = (overrides ?? []).filter((row) => row.employeeId === employee.employeeId);
  const replace = (itemId: string, next?: PayrollRecurringOverride) => {
    onOverride?.([...others, ...mine.filter((row) => row.itemId !== itemId), ...(next ? [next] : [])]);
    setEditing(null);
  };
  return (
    <section className="card payroll-calculator__panel payroll-recurring-lines" aria-label={`${employee.employeeName}: recurring earnings and deductions`}>
      <div className="card__head">
        <h3 className="card__title">Recurring earnings and deductions</h3>
      </div>
      <div className="card__body">
        <ul className="payroll-recurring-lines__list">
          {rows.map((row) => {
            const note = limitNote(row);
            return (
              <li key={row.itemId} className="payroll-recurring-lines__row">
                <div className="payroll-recurring-lines__main">
                  <div className="payroll-recurring-lines__name">
                    <strong>{row.name}</strong> <Badge tone="purple">Recurring</Badge>
                  </div>
                  <div className="payroll-recurring-lines__basis muted">
                    {row.kind === "earning" ? `Earning${row.earningCode ? `, ${row.earningCode.name}` : ""}` : PAYROLL_RECURRING_DEDUCTION_TYPES[row.definition.deductionType ?? "otherCashCents"].label}
                    {" · "}
                    <RecurringBasis row={row} />
                  </div>
                  {note && <div className="payroll-recurring-lines__note">{note}</div>}
                  {row.limitedBy === "net" && row.shortfallCents ? (
                    <div className="payroll-recurring-lines__note payroll-recurring-lines__note--warn" role="note">
                      Net pay couldn't cover <Money cents={row.shortfallCents} currency="CAD" /> of it, so that wasn't taken this pay.
                      {row.definition.courtOrdered || row.definition.deductionType === "maintenanceCents" ? " It is court-ordered: tell the court or agency about the shortfall." : ""}
                    </div>
                  ) : null}
                  {row.override && <div className="payroll-recurring-lines__note">Reason: {row.override.reason}</div>}
                  {row.definition.totalCapCents !== undefined && (
                    <div className="payroll-recurring-lines__note muted">
                      Taken before this run <Money cents={row.takenBeforeCents} currency="CAD" /> of <Money cents={row.definition.totalCapCents} currency="CAD" />
                    </div>
                  )}
                </div>
                <div className="payroll-recurring-lines__amount">
                  <Money cents={row.kind === "deduction" ? -row.amountCents : row.amountCents} currency="CAD" signDisplay="exceptZero" />
                  <span className="muted payroll-recurring-lines__ytd">
                    Year to date <Money cents={row.yearBeforeCents + row.amountCents} currency="CAD" />
                  </span>
                </div>
                {onOverride && (
                  <div className="payroll-recurring-lines__extra">
                    <div className="payroll-recurring-lines__actions">
                      {row.override ? (
                        <button type="button" className="btn btn--sm btn--ghost" onClick={() => replace(row.itemId)}>Undo this run's change</button>
                      ) : editing !== row.itemId ? (
                        <button type="button" className="btn btn--sm" onClick={() => setEditing(row.itemId)}>Change for this run</button>
                      ) : null}
                    </div>
                    {editing === row.itemId && (
                      <OverrideForm
                        row={row}
                        onCancel={() => setEditing(null)}
                        onApply={(change) => replace(row.itemId, { employeeId: employee.employeeId, itemId: row.itemId, ...change })}
                      />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {!onOverride && <p className="muted">These amounts are kept with the run as they were calculated. Changing an item later doesn't change this run.</p>}
      </div>
    </section>
  );
}

function OverrideForm({
  row,
  onCancel,
  onApply,
}: {
  row: PayrollRecurringApplied;
  onCancel: () => void;
  onApply: (change: { action: "skip" | "amount"; amountCents?: number; reason: string }) => void;
}) {
  const [action, setAction] = useState<"skip" | "amount">("amount");
  const [amount, setAmount] = useState(centsToDollarInput(row.amountCents));
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const apply = () => {
    if (!reason.trim()) return setError("Say why this run is different.");
    if (action === "amount") {
      const cents = parseMoneyInput(amount);
      if (cents === undefined || !Number.isSafeInteger(cents) || cents < 0) return setError("Enter this run's amount, like 25.00.");
      return onApply({ action, amountCents: cents, reason: reason.trim() });
    }
    onApply({ action, reason: reason.trim() });
  };
  return (
    <div className="payroll-recurring-lines__override" role="group" aria-label={`Change ${row.name} for this run`}>
      <Segmented<"skip" | "amount">
        aria-label="Skip or change the amount"
        value={action}
        onChange={setAction}
        items={[{ id: "amount", label: "Another amount" }, { id: "skip", label: "Skip this run" }]}
      />
      {action === "amount" && (
        <Field label="Amount this run" hint="Still limited by the yearly limit and total cap.">
          <input className="input num" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
        </Field>
      )}
      <Field label="Reason" required hint="Kept with the run. The profile doesn't change.">
        <input className="input" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
      </Field>
      {error && <p role="alert" className="payroll-recurring-lines__note payroll-recurring-lines__note--warn">{error}</p>}
      <div className="payroll-recurring-lines__actions">
        <button type="button" className="btn btn--sm btn--accent" onClick={apply}>Apply to this run</button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
