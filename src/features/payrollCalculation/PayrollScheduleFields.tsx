import { useMemo, useState } from "react";
import type { PayrollFrequency } from "../../../shared/payrollCalculation";
import {
  generatePaySchedule,
  PAY_FREQUENCY_OPTIONS,
  payScheduleDates,
  type PayScheduleOverride,
  type PayScheduleSettings,
} from "../../../shared/payrollPaySchedule";
import { Select } from "../../components/Select";
import { Field } from "../../components/ui";
import { formatDate } from "../../lib/format";

const MOVED_LABEL = { weekend: "Moved from a weekend", holiday: "Moved from a statutory holiday", override: "Changed by hand" } as const;

/**
 * The employer year's pay schedule: frequency, first pay date, days from the
 * period end to pay day and whether weekend and holiday dates move earlier,
 * with a "Preview pay periods" list where any single date can be changed.
 * Writes `year`, `payFrequency`, `payDates` and `paySchedule` (JSON) into the
 * surrounding form. "Enter dates by hand" keeps the older typed list for an
 * unusual calendar.
 */
export function PayrollScheduleFields({
  year: initialYear,
  frequency: initialFrequency,
  payDates: savedDates,
  schedule: savedSchedule,
}: {
  year: number;
  frequency?: PayrollFrequency;
  payDates?: string[];
  schedule?: PayScheduleSettings;
}) {
  const [year, setYear] = useState(String(initialYear));
  const [frequency, setFrequency] = useState<PayrollFrequency>(initialFrequency ?? "biweekly");
  const [manual, setManual] = useState(Boolean(savedDates?.length && !savedSchedule));
  const [typed, setTyped] = useState((savedDates ?? []).join("\n"));
  const [firstPayDate, setFirstPayDate] = useState(savedSchedule?.firstPayDate ?? savedDates?.[0] ?? "");
  const [lag, setLag] = useState(String(savedSchedule?.payLagDays ?? 5));
  const [shift, setShift] = useState(savedSchedule?.shiftNonBusinessDays ?? true);
  const [overrides, setOverrides] = useState<PayScheduleOverride[]>(savedSchedule?.overrides ?? []);
  const [showAll, setShowAll] = useState(false);

  const settings: PayScheduleSettings = { firstPayDate, payLagDays: Number(lag), shiftNonBusinessDays: shift, ...(overrides.length ? { overrides } : {}) };
  const preview = useMemo(() => {
    if (manual) return { periods: [], error: "" };
    if (!/^\d{4}$/.test(year)) return { periods: [], error: "Enter the payment year." };
    if (!firstPayDate) return { periods: [], error: "Choose the first pay date to see the pay periods." };
    try {
      return { periods: generatePaySchedule(frequency, { firstPayDate, payLagDays: Number(lag), shiftNonBusinessDays: shift, overrides }, Number(year)), error: "" };
    } catch (cause) {
      return { periods: [], error: cause instanceof Error ? cause.message : "Check the schedule." };
    }
  }, [firstPayDate, frequency, lag, manual, overrides, shift, year]);
  const dates = manual ? typed.split(/[\s,;]+/).filter(Boolean) : payScheduleDates(preview.periods);
  const option = PAY_FREQUENCY_OPTIONS.find((entry) => entry.value === frequency);
  const setOverride = (scheduled: string, actual: string) =>
    setOverrides((old) => [...old.filter((row) => row.scheduled !== scheduled), ...(actual && actual !== scheduled ? [{ scheduled, actual }] : [])]);
  const visible = showAll ? preview.periods : preview.periods.slice(0, 6);
  // A date moved (or changed) to before its period ends can't be calculated as a regular run.
  const early = preview.periods.filter((period) => period.payDate < period.periodEnd);

  return (
    <fieldset className="payroll-schedule">
      <legend>Pay schedule</legend>
      <input type="hidden" name="payFrequency" value={frequency} />
      <input type="hidden" name="payDates" value={dates.join("\n")} />
      <input type="hidden" name="paySchedule" value={manual ? "" : JSON.stringify(settings)} />
      <div className="payroll-calculator__form-grid">
        <Field label="Payment year">
          <input className="input" name="year" type="number" min="2024" max="2100" value={year} onChange={(event) => setYear(event.target.value)} required />
        </Field>
        <Field label="How often people are paid" hint={option?.perYear}>
          <Select value={frequency} onChange={(value) => setFrequency(value as PayrollFrequency)} options={PAY_FREQUENCY_OPTIONS.map((entry) => ({ value: entry.value, label: entry.label }))} />
        </Field>
        {!manual && (
          <>
            <Field label="First pay date" hint="Any pay date on the schedule; the others are counted from it.">
              <input className="input" type="date" value={firstPayDate} onChange={(event) => setFirstPayDate(event.target.value)} required />
            </Field>
            <Field label="Days from end of pay period to pay day" hint="0 pays on the last day of the period. B.C. requires wages within 8 days.">
              <input className="input" type="number" min="0" max="31" inputMode="numeric" value={lag} onChange={(event) => setLag(event.target.value)} required />
            </Field>
          </>
        )}
      </div>
      {!manual && (
        <label className="checkbox-label">
          <input type="checkbox" checked={shift} onChange={(event) => setShift(event.target.checked)} /> Move a pay date on a weekend or B.C. statutory holiday to the business day before
        </label>
      )}
      {manual ? (
        <Field label="Pay dates" hint="Every pay date in the year, one per line or separated by commas.">
          <textarea className="input" rows={5} value={typed} onChange={(event) => setTyped(event.target.value)} required />
        </Field>
      ) : preview.error ? (
        <p className="muted">{preview.error}</p>
      ) : (
        <section className="payroll-schedule__preview" aria-label="Preview pay periods">
          <h3>Preview pay periods, {year}</h3>
          <p className="muted">{preview.periods.length === 1 ? "1 pay date" : `${preview.periods.length} pay dates`}. Change any single date if your organization pays on another day that time.</p>
          {early.length > 0 && (
            <p className="payroll-schedule__warning" role="status">
              {early.length === 1 ? "1 pay date falls" : `${early.length} pay dates fall`} before the end of {early.length === 1 ? "its" : "their"} pay period ({early.slice(0, 3).map((period) => formatDate(period.payDate)).join(", ")}{early.length > 3 ? " and others" : ""}).
              The calculator pays regular wages only after a period ends, so allow a day or more between the period end and pay day, or change {early.length === 1 ? "that date" : "those dates"}.
            </p>
          )}
          <ol className="payroll-schedule__list">
            {visible.map((period) => (
              <li key={period.scheduledDate} className="payroll-schedule__row">
                <span className="payroll-schedule__period">
                  <strong>Pay {period.index}: {formatDate(period.payDate)}</strong>
                  <span>Work {formatDate(period.periodStart)} to {formatDate(period.periodEnd)}</span>
                  {period.moved && <small className="payroll-schedule__moved">{MOVED_LABEL[period.moved]} ({formatDate(period.scheduledDate)})</small>}
                </span>
                <label className="payroll-schedule__date">
                  <span className="sr-only">Pay date for pay {period.index}</span>
                  <input className="input" type="date" value={period.payDate} onChange={(event) => setOverride(period.scheduledDate, event.target.value)} />
                </label>
              </li>
            ))}
          </ol>
          {preview.periods.length > 6 && (
            <button type="button" className="btn btn--sm" onClick={() => setShowAll((old) => !old)}>
              {showAll ? "Show fewer" : `Show all ${preview.periods.length} pay dates`}
            </button>
          )}
          {overrides.length > 0 && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setOverrides([])}>
              Undo {overrides.length === 1 ? "the changed date" : `all ${overrides.length} changed dates`}
            </button>
          )}
        </section>
      )}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => setManual((old) => !old)}>
        {manual ? "Generate the dates from a schedule instead" : "Enter dates by hand instead"}
      </button>
    </fieldset>
  );
}
