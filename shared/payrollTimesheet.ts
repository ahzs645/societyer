/**
 * Period timesheets: hours for every employee and day of a pay period, saved
 * as the same work-day records the one-day form writes (payrollWorkDays).
 * Pure helpers for the grid (days, totals, pasting a block from a
 * spreadsheet) and for CSV import of hours; the save itself is
 * shared/functions/payrollTimesheet.ts. Checked by
 * scripts/check-payroll-timesheet.ts.
 */
import { bcStatutoryHolidays } from "./payrollPaySchedule";

export type TimesheetDayKind = "work" | "holiday" | "sick_paid" | "sick_unpaid";
export type TimesheetEntry = { employeeId: string; date: string; minutes: number; kind: TimesheetDayKind };
export const TIMESHEET_KIND_LABELS: Record<TimesheetDayKind, string> = {
  work: "Worked",
  holiday: "Statutory holiday",
  sick_paid: "Paid sick day",
  sick_unpaid: "Unpaid sick day",
};
export const TIMESHEET_MAX_DAYS = 31;
export const TIMESHEET_MAX_ENTRIES = 600;

const DAY = 86_400_000;
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** Every date from `start` to `end`, at most a month. */
export function timesheetDays(start: string, end: string): string[] {
  if (!isDate(start) || !isDate(end) || end < start) return [];
  const days: string[] = [];
  for (let time = Date.parse(`${start}T00:00:00Z`); time <= Date.parse(`${end}T00:00:00Z`) && days.length < TIMESHEET_MAX_DAYS; time += DAY) days.push(new Date(time).toISOString().slice(0, 10));
  return days;
}

export function isStatutoryHoliday(date: string) {
  return bcStatutoryHolidays(Number(date.slice(0, 4))).has(date);
}

/** "7.5", "7:30", "7h30" or "" (no time) to whole minutes; null when unreadable. */
export function parseTimesheetHours(raw: string): number | null {
  const value = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!value) return 0;
  const clock = /^(\d{1,2})[:h](\d{1,2})m?$/.exec(value);
  const minutes = clock ? Number(clock[1]) * 60 + Number(clock[2]) : /^\d+(\.\d+)?h?$/.test(value) ? Math.round(Number(value.replace(/h$/, "")) * 60) : NaN;
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440 || (clock && Number(clock[2]) >= 60)) return null;
  return minutes;
}

export function formatTimesheetHours(minutes: number) {
  if (!minutes) return "";
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0$/, "");
}

/** A block copied from a spreadsheet: rows split on new lines, cells on tabs (or commas when there are no tabs). */
export function parsePastedBlock(text: string): string[][] {
  const rows = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const separator = rows.some((row) => row.includes("\t")) ? "\t" : ",";
  return rows.map((row) => row.split(separator).map((cell) => cell.trim()));
}

/**
 * Places a pasted block into the grid starting at (row, column): returns the
 * minutes for every cell it covers and the cells it couldn't read.
 */
export function applyPastedHours(block: string[][], startRow: number, startColumn: number, rowCount: number, columnCount: number) {
  const cells: Array<{ row: number; column: number; minutes: number; sick?: "sick_paid" | "sick_unpaid" }> = [];
  const unreadable: string[] = [];
  block.forEach((values, rowOffset) =>
    values.forEach((value, columnOffset) => {
      const row = startRow + rowOffset, column = startColumn + columnOffset;
      if (row >= rowCount || column >= columnCount) return;
      // S and U, as typed into a cell: a paid or an unpaid sick day.
      const code = value.trim().toLowerCase();
      if (code === "s" || code === "sick" || code === "u" || code === "unpaid") {
        cells.push({ row, column, minutes: 0, sick: code.startsWith("s") ? "sick_paid" : "sick_unpaid" });
        return;
      }
      const minutes = parseTimesheetHours(value);
      if (minutes === null) unreadable.push(value);
      else cells.push({ row, column, minutes });
    }),
  );
  return { cells, unreadable };
}

export type TimesheetPerson = { _id: string; name: string; employeeNumber?: string };
export type TimesheetCsvRow = { line: number; employeeId: string | null; employeeName: string; date: string; minutes: number; kind: TimesheetDayKind; problem: string | null };

const KIND_WORDS: Record<string, TimesheetDayKind> = {
  "": "work", work: "work", worked: "work", regular: "work", reg: "work",
  holiday: "holiday", stat: "holiday", "statutory holiday": "holiday",
  sick: "sick_paid", "paid sick": "sick_paid", "sick paid": "sick_paid",
  "unpaid sick": "sick_unpaid", "sick unpaid": "sick_unpaid",
};

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "", quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { current += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { cells.push(current.trim()); current = ""; }
    else current += char;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * CSV of hours, one row per person per day, with a header naming the
 * columns: employee (name or employee number), date (YYYY-MM-DD), hours (or
 * minutes) and an optional type (worked, holiday, sick, unpaid sick).
 */
export function parseTimesheetCsv(text: string, people: readonly TimesheetPerson[], period?: { start: string; end: string }): { rows: TimesheetCsvRow[]; error: string | null } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((line) => line.trim());
  if (!lines.length) return { rows: [], error: "The file is empty." };
  const header = splitCsvLine(lines[0]).map((cell) => cell.toLowerCase());
  const find = (...names: string[]) => header.findIndex((cell) => names.includes(cell));
  const employee = find("employee", "name", "employee name", "employee number", "employee #", "number"), date = find("date", "work date", "day"), hours = find("hours", "hours worked"), minutes = find("minutes"), type = find("type", "kind", "day type");
  if (employee < 0 || date < 0 || (hours < 0 && minutes < 0)) return { rows: [], error: "Name the columns in the first row: employee, date and hours (type is optional)." };
  if (lines.length - 1 > TIMESHEET_MAX_ENTRIES) return { rows: [], error: `Import at most ${TIMESHEET_MAX_ENTRIES} rows at a time.` };
  const byName = new Map(people.map((person) => [person.name.trim().toLowerCase(), person]));
  const byNumber = new Map(people.filter((person) => person.employeeNumber).map((person) => [String(person.employeeNumber).trim().toLowerCase(), person]));
  const seen = new Set<string>();
  const rows = lines.slice(1).map((line, index): TimesheetCsvRow => {
    const cells = splitCsvLine(line);
    const who = (cells[employee] ?? "").trim();
    const person = byNumber.get(who.toLowerCase()) ?? byName.get(who.toLowerCase()) ?? null;
    const day = (cells[date] ?? "").trim();
    const time = hours >= 0 ? parseTimesheetHours(cells[hours] ?? "") : /^\d+$/.test((cells[minutes] ?? "").trim()) ? Number(cells[minutes]) : null;
    const kind = KIND_WORDS[(type >= 0 ? cells[type] ?? "" : "").trim().toLowerCase()];
    let problem: string | null = null;
    if (!person) problem = `No employee called “${who}”.`;
    else if (!isDate(day)) problem = "Use a date like 2026-03-14.";
    else if (period && (day < period.start || day > period.end)) problem = "Outside the pay period.";
    else if (time === null || time > 1440) problem = "Hours must be a number from 0 to 24.";
    else if (!kind) problem = "Type must be worked, holiday, sick or unpaid sick.";
    else if (seen.has(`${person._id}:${day}`)) problem = "This person and day appear twice.";
    if (person && isDate(day)) seen.add(`${person._id}:${day}`);
    return { line: index + 2, employeeId: person?._id ?? null, employeeName: person?.name ?? who, date: day, minutes: time ?? 0, kind: kind ?? "work", problem };
  });
  return { rows, error: null };
}

/** Hours per person and per day, for the grid's totals. */
export function timesheetTotals(entries: readonly TimesheetEntry[]) {
  const byEmployee = new Map<string, number>(), byDate = new Map<string, number>();
  let total = 0;
  for (const entry of entries) {
    byEmployee.set(entry.employeeId, (byEmployee.get(entry.employeeId) ?? 0) + entry.minutes);
    byDate.set(entry.date, (byDate.get(entry.date) ?? 0) + entry.minutes);
    total += entry.minutes;
  }
  return { byEmployee, byDate, total };
}

/** Saves only what changed: new days with time or a flag, and days whose time or kind differ. */
export function timesheetChanges(entries: readonly TimesheetEntry[], saved: ReadonlyMap<string, { minutes: number; kind: TimesheetDayKind }>): TimesheetEntry[] {
  return entries.filter((entry) => {
    const before = saved.get(`${entry.employeeId}:${entry.date}`);
    if (!before) return entry.minutes > 0 || entry.kind !== "work";
    return before.minutes !== entry.minutes || before.kind !== entry.kind;
  });
}

export function workDayKind(row: { holiday?: boolean; sickLeave?: "paid" | "unpaid" }): TimesheetDayKind {
  return row.sickLeave === "paid" ? "sick_paid" : row.sickLeave === "unpaid" ? "sick_unpaid" : row.holiday ? "holiday" : "work";
}
