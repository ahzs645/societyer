import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { useMutation } from "convex/react";
import { FileUp } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { EmployerSettingsFields, WorkDayFields } from "../../../shared/payrollCalculation";
import { generatePaySchedule, type PayPeriodPreview } from "../../../shared/payrollPaySchedule";
import {
  applyPastedHours,
  formatTimesheetHours,
  isStatutoryHoliday,
  parsePastedBlock,
  parseTimesheetCsv,
  parseTimesheetHours,
  TIMESHEET_KIND_LABELS,
  TIMESHEET_MAX_ENTRIES,
  timesheetChanges,
  timesheetDays,
  workDayKind,
  type TimesheetCsvRow,
  type TimesheetDayKind,
  type TimesheetEntry,
} from "../../../shared/payrollTimesheet";
import { Select } from "../../components/Select";
import { useToast } from "../../components/Toast";
import { Banner, Field } from "../../components/ui";
import { formatDate } from "../../lib/format";
import { useIsMobile } from "../../lib/useIsMobile";
import { payrollFailure, payrollFields, usePayrollPages, type PayrollRow } from "./payrollUi";
import type { PayrollPickerRow } from "./PayrollSourceForms";

type Person = PayrollPickerRow & { startDate?: string; endDate?: string };
type Cell = { text: string };
type Period = { start: string; end: string };

const DAY = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-CA", { weekday: "short", timeZone: "UTC" });
const dayOfMonth = (date: string) => Number(date.slice(8, 10));
const key = (employeeId: string, date: string) => `${employeeId}:${date}`;
const employed = (person: Person, date: string) => (!person.startDate || person.startDate <= date) && (!person.endDate || person.endDate >= date);

/** What a cell says: hours worked, or S / U for a paid or unpaid sick day. Statutory holidays are marked by date. */
function readCell(text: string, date: string): { minutes: number | null; kind: TimesheetDayKind } {
  const value = text.trim().toLowerCase();
  if (value === "s" || value === "sick") return { minutes: 0, kind: "sick_paid" };
  if (value === "u" || value === "unpaid") return { minutes: 0, kind: "sick_unpaid" };
  const minutes = parseTimesheetHours(value);
  return { minutes, kind: isStatutoryHoliday(date) ? "holiday" : "work" };
}
function cellText(minutes: number, kind: TimesheetDayKind) {
  if (kind === "sick_paid") return "S";
  if (kind === "sick_unpaid") return "U";
  return formatTimesheetHours(minutes);
}

function defaultPeriod(periods: PayPeriodPreview[], today: string): Period {
  const current = periods.find((period) => period.periodStart <= today && period.periodEnd >= today) ?? [...periods].reverse().find((period) => period.periodEnd < today);
  return current ? { start: current.periodStart, end: current.periodEnd } : { start: shift(today, -13), end: today };
}

/**
 * Hours for a whole pay period at once: employees down, days across, totals
 * per person and per day. Arrow keys and Enter move between cells, a block
 * pasted from a spreadsheet fills the cells from where it lands, and hours
 * can be imported from a CSV after a preview. On phones it is one person at a
 * time with a list of days. Saving writes the same work days as the one-day
 * form, in one save.
 */
export function PayrollTimesheet({
  societyId,
  year,
  today,
  employees,
  canWrite,
}: {
  societyId: string;
  year: number;
  today: string;
  employees: Person[];
  canWrite: boolean;
}) {
  const toast = useToast();
  const isMobile = useIsMobile();
  const save = useMutation(api.payrollCalculation.saveTimesheet);
  const employer = usePayrollPages<PayrollRow<EmployerSettingsFields>>({ societyId, collection: "employer", year }, "Pay schedule");
  const schedule = payrollFields(employer.rows[0]);
  const periods = useMemo(() => {
    if (!schedule?.paySchedule) return [];
    try {
      return generatePaySchedule(schedule.payFrequency, schedule.paySchedule, schedule.year);
    } catch {
      return [];
    }
  }, [schedule]);
  const [period, setPeriod] = useState<Period | null>(null);
  useEffect(() => {
    if (!period && employer.ready && today) setPeriod(defaultPeriod(periods, today));
  }, [employer.ready, period, periods, today]);
  const active = period ?? { start: shift(today || "2026-01-14", -13), end: today || "2026-01-14" };
  const days = useMemo(() => timesheetDays(active.start, active.end), [active.end, active.start]);
  const work = usePayrollPages<PayrollRow<WorkDayFields>>(period ? { societyId, collection: "work", from: period.start, to: period.end } : undefined, "Saved hours");
  const people = useMemo(
    () => employees.filter((person) => (!person.startDate || person.startDate <= active.end) && (!person.endDate || person.endDate >= active.start)),
    [active.end, active.start, employees],
  );
  const saved = useMemo(() => {
    const map = new Map<string, { minutes: number; kind: TimesheetDayKind; posted: boolean }>();
    for (const row of work.rows) {
      const fields = payrollFields(row);
      if (!fields || !row.employeeId) continue;
      map.set(key(row.employeeId, fields.date), { minutes: fields.minutes, kind: workDayKind(fields), posted: Boolean((row as { postedCalculationId?: string }).postedCalculationId) });
    }
    return map;
  }, [work.rows]);
  const [cells, setCells] = useState<Map<string, Cell>>(new Map());
  const [loadedFor, setLoadedFor] = useState("");
  const periodKey = `${active.start}:${active.end}`;
  useEffect(() => {
    if (!work.ready || loadedFor === periodKey) return;
    const next = new Map<string, Cell>();
    for (const [cellKey, value] of saved) next.set(cellKey, { text: cellText(value.minutes, value.kind) });
    setCells(next);
    setLoadedFor(periodKey);
  }, [loadedFor, periodKey, saved, work.ready]);

  const entries: TimesheetEntry[] = [];
  const unreadable: string[] = [];
  for (const person of people)
    for (const date of days) {
      if (!employed(person, date)) continue;
      const text = cells.get(key(person._id, date))?.text ?? "";
      const read = readCell(text, date);
      if (read.minutes === null) unreadable.push(key(person._id, date));
      else entries.push({ employeeId: person._id, date, minutes: read.minutes, kind: read.kind });
    }
  const changes = timesheetChanges(entries, saved);
  const minutesOf = (employeeId: string, date: string) => entries.find((entry) => entry.employeeId === employeeId && entry.date === date)?.minutes ?? 0;
  const personTotal = (employeeId: string) => days.reduce((total, date) => total + minutesOf(employeeId, date), 0);
  const dayTotal = (date: string) => people.reduce((total, person) => total + minutesOf(person._id, date), 0);
  const grandTotal = people.reduce((total, person) => total + personTotal(person._id), 0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [csv, setCsv] = useState<{ rows: TimesheetCsvRow[]; error: string | null } | null>(null);
  const [phonePerson, setPhonePerson] = useState("");
  const grid = useRef<HTMLTableElement>(null);

  const setText = (employeeId: string, date: string, text: string) =>
    setCells((old) => new Map(old).set(key(employeeId, date), { text }));
  const focusCell = (row: number, column: number) => {
    const input = grid.current?.querySelector<HTMLInputElement>(`input[data-row="${row}"][data-column="${column}"]`);
    if (input) {
      input.focus();
      input.select();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, row: number, column: number) => {
    const input = event.currentTarget;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length;
    const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], Enter: [event.shiftKey ? -1 : 1, 0], ArrowLeft: atStart || all ? [0, -1] : null, ArrowRight: atEnd || all ? [0, 1] : null }[event.key as "ArrowUp"];
    if (!move) return;
    event.preventDefault();
    focusCell(Math.max(0, Math.min(people.length - 1, row + move[0])), Math.max(0, Math.min(days.length - 1, column + move[1])));
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>, row: number, column: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    const { cells: pasted, unreadable: bad } = applyPastedHours(parsePastedBlock(text), row, column, people.length, days.length);
    setCells((old) => {
      const next = new Map(old);
      for (const cell of pasted) next.set(key(people[cell.row]._id, days[cell.column]), { text: formatTimesheetHours(cell.minutes) });
      return next;
    });
    if (bad.length) toast.info("Some pasted cells weren't hours", `Left as they were: ${bad.slice(0, 5).join(", ")}`);
  };

  async function saveAll() {
    if (!changes.length) return;
    setBusy(true);
    setError("");
    try {
      let count = 0;
      for (let index = 0; index < changes.length; index += TIMESHEET_MAX_ENTRIES) {
        const result = await save({ societyId, entries: changes.slice(index, index + TIMESHEET_MAX_ENTRIES) });
        count += result.saved;
      }
      toast.success("Hours saved", `${count} day${count === 1 ? "" : "s"} updated for ${formatDate(active.start)} to ${formatDate(active.end)}.`);
    } catch (cause) {
      setError(payrollFailure(cause));
    } finally {
      setBusy(false);
    }
  }

  async function readCsv(file: File) {
    const text = await file.text();
    setCsv(parseTimesheetCsv(text, people.map((person) => ({ _id: person._id, name: person.name ?? person.employeeName ?? "" })), active));
  }
  function applyCsv() {
    if (!csv) return;
    setCells((old) => {
      const next = new Map(old);
      for (const row of csv.rows) if (!row.problem && row.employeeId) next.set(key(row.employeeId, row.date), { text: cellText(row.minutes, row.kind === "holiday" ? "work" : row.kind) });
      return next;
    });
    setCsv(null);
  }

  const periodOptions = periods.map((entry) => ({ value: `${entry.periodStart}:${entry.periodEnd}`, label: `Pay ${entry.index} · ${formatDate(entry.periodStart)} to ${formatDate(entry.periodEnd)}` }));
  const nameOf = (person: Person) => person.name ?? person.employeeName ?? "Employee";
  const selectedPerson = people.find((person) => person._id === phonePerson) ?? people[0];
  const locked = (person: Person, date: string) => !employed(person, date) || saved.get(key(person._id, date))?.posted === true;
  const anyFinalized = people.some((person) => days.some((date) => employed(person, date) && saved.get(key(person._id, date))?.posted === true));
  const loading = !employer.ready || !work.ready || loadedFor !== periodKey;

  return (
    <section className="payroll-timesheet" aria-label="Period timesheet">
      {employer.loader}
      {work.loader}
      <div className="payroll-timesheet__controls">
        {periodOptions.length > 0 && (
          <Field label="Pay period">
            <Select
              value={periodOptions.some((option) => option.value === periodKey) ? periodKey : ""}
              placeholder="Choose a pay period"
              onChange={(value) => {
                const [start, end] = value.split(":");
                setPeriod({ start, end });
              }}
              options={periodOptions}
            />
          </Field>
        )}
        <Field label="From">
          <input className="input" type="date" value={active.start} onChange={(event) => event.target.value && setPeriod({ start: event.target.value, end: active.end < event.target.value ? event.target.value : active.end })} />
        </Field>
        <Field label="To" hint={days.length >= 31 ? "Up to 31 days at a time." : undefined}>
          <input className="input" type="date" value={active.end} onChange={(event) => event.target.value && setPeriod({ start: active.start, end: event.target.value })} />
        </Field>
        <label className="btn btn--sm payroll-timesheet__import">
          <FileUp size={14} aria-hidden="true" /> Import hours from CSV
          <input type="file" accept=".csv,text/csv" className="sr-only" disabled={!canWrite} onChange={(event) => { const file = event.target.files?.[0]; if (file) void readCsv(file); event.target.value = ""; }} />
        </label>
      </div>
      <p className="muted payroll-timesheet__help">
        Type hours (7.5 or 7:30). Type S for a paid sick day or U for an unpaid one. Statutory holidays are marked and saved for everyone, with any hours worked that day. Paste a block from a spreadsheet to fill several cells.
      </p>
      {anyFinalized && (
        <p className="muted payroll-timesheet__help" role="note">
          Greyed days are already in a finalized pay run and can't be changed here. To change them, reverse that run or start a correction from its saved calculation.
        </p>
      )}
      {error && <Banner tone="danger">{error}</Banner>}
      {csv && (
        <div className="card payroll-timesheet__csv" role="region" aria-label="CSV import preview">
          <div className="card__head">
            <h3 className="card__title">Hours from the CSV</h3>
          </div>
          <div className="card__body">
            {csv.error ? (
              <p role="alert">{csv.error}</p>
            ) : (
              <>
                <p>
                  {csv.rows.filter((row) => !row.problem).length} of {csv.rows.length} rows can be added. Rows with a problem are left out.
                </p>
                <div className="payroll-timesheet__csv-scroll">
                  <table className="table table--report">
                    <thead>
                      <tr>
                        <th scope="col">Row</th>
                        <th scope="col">Employee</th>
                        <th scope="col">Date</th>
                        <th scope="col" className="num">Hours</th>
                        <th scope="col">Type</th>
                        <th scope="col">Problem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {csv.rows.slice(0, 200).map((row) => (
                        <tr key={row.line} className={row.problem ? "payroll-timesheet__csv-bad" : undefined}>
                          <td>{row.line}</td>
                          <th scope="row">{row.employeeName}</th>
                          <td>{/^\d{4}-\d{2}-\d{2}$/.test(row.date) ? formatDate(row.date) : row.date}</td>
                          <td className="num">{formatTimesheetHours(row.minutes) || "0"}</td>
                          <td>{TIMESHEET_KIND_LABELS[row.kind]}</td>
                          <td>{row.problem ?? "Ready"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <div className="payroll-calculator__actions">
              <button type="button" className="btn" onClick={() => setCsv(null)}>Cancel</button>
              <button type="button" className="btn btn--accent" disabled={Boolean(csv.error) || !csv.rows.some((row) => !row.problem)} onClick={applyCsv}>
                Add these hours to the timesheet
              </button>
            </div>
          </div>
        </div>
      )}
      {loading ? (
        <p role="status">Loading saved hours…</p>
      ) : !people.length ? (
        <p className="muted">No one is employed in this period. Add staff under Employees, then enter their hours here.</p>
      ) : isMobile ? (
        <div className="payroll-timesheet__phone">
          <Field label="Employee">
            <Select value={selectedPerson?._id ?? ""} onChange={setPhonePerson} options={people.map((person) => ({ value: person._id, label: `${nameOf(person)} · ${formatTimesheetHours(personTotal(person._id)) || "0"} h` }))} />
          </Field>
          {selectedPerson && (
            <ol className="payroll-timesheet__days">
              {days.map((date) => {
                const text = cells.get(key(selectedPerson._id, date))?.text ?? "";
                const invalid = readCell(text, date).minutes === null;
                return (
                  <li key={date} className={isStatutoryHoliday(date) ? "is-holiday" : undefined}>
                    <label>
                      <span>
                        {weekday(date)} {formatDate(date)}
                        {isStatutoryHoliday(date) && <small> · Statutory holiday</small>}
                      </span>
                      <input className="input" inputMode="decimal" value={text} aria-invalid={invalid || undefined} disabled={!canWrite || locked(selectedPerson, date)} onChange={(event) => setText(selectedPerson._id, date, event.target.value)} />
                    </label>
                  </li>
                );
              })}
              <li className="payroll-timesheet__phone-total">
                <span>Total</span>
                <strong>{formatTimesheetHours(personTotal(selectedPerson._id)) || "0"} h</strong>
              </li>
            </ol>
          )}
        </div>
      ) : (
        <div className="payroll-timesheet__scroll">
          <table className="payroll-timesheet__grid" ref={grid} aria-label="Hours by employee and day">
            <thead>
              <tr>
                <th scope="col" className="payroll-timesheet__name">Employee</th>
                {days.map((date) => (
                  <th key={date} scope="col" className={isStatutoryHoliday(date) ? "is-holiday" : undefined} title={isStatutoryHoliday(date) ? "Statutory holiday" : formatDate(date)}>
                    <span>{weekday(date)}</span>
                    <span>{dayOfMonth(date)}</span>
                  </th>
                ))}
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {people.map((person, row) => (
                <tr key={person._id}>
                  <th scope="row" className="payroll-timesheet__name">{nameOf(person)}</th>
                  {days.map((date, column) => {
                    const text = cells.get(key(person._id, date))?.text ?? "";
                    const invalid = readCell(text, date).minutes === null;
                    return (
                      <td key={date} className={isStatutoryHoliday(date) ? "is-holiday" : undefined}>
                        <input
                          className="payroll-timesheet__cell"
                          inputMode="decimal"
                          aria-label={`${nameOf(person)}, ${weekday(date)} ${formatDate(date)}`}
                          aria-invalid={invalid || undefined}
                          data-row={row}
                          data-column={column}
                          value={text}
                          disabled={!canWrite || locked(person, date)}
                          title={!employed(person, date) ? "Not employed on this day" : locked(person, date) ? "Already in a finalized pay run" : undefined}
                          onChange={(event) => setText(person._id, date, event.target.value)}
                          onKeyDown={(event) => onKeyDown(event, row, column)}
                          onPaste={(event) => onPaste(event, row, column)}
                          onFocus={(event) => event.currentTarget.select()}
                        />
                      </td>
                    );
                  })}
                  <td className="num">{formatTimesheetHours(personTotal(person._id)) || "0"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="payroll-timesheet__name">Total</th>
                {days.map((date) => (
                  <td key={date} className="num">{formatTimesheetHours(dayTotal(date))}</td>
                ))}
                <td className="num">{formatTimesheetHours(grandTotal) || "0"}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <div className="payroll-timesheet__footer">
        <span className="muted">
          {unreadable.length
            ? `${unreadable.length} cell${unreadable.length === 1 ? " isn't" : "s aren't"} hours. Fix ${unreadable.length === 1 ? "it" : "them"} to save.`
            : changes.length
              ? `${changes.length} day${changes.length === 1 ? "" : "s"} to save.`
              : "No changes."}
        </span>
        <button type="button" className="btn btn--accent" disabled={!canWrite || busy || !changes.length || unreadable.length > 0} onClick={() => void saveAll()}>
          {busy ? "Saving hours…" : "Save hours"}
        </button>
      </div>
    </section>
  );
}
