/**
 * Period payroll reports, built from the payroll register's pay runs (entered,
 * imported or calculated in Societyer):
 *
 * - payroll register, by run or by employee;
 * - payroll summary by employee, on the T4 basis, with a tie-out to the T4
 *   slips recorded for a calendar year;
 * - source deductions (CPP, CPP2, EI, income tax; employee and employer
 *   shares) by run or by remitting period, compared with the remittance;
 * - employer cost summary (CPP, EI, EHT, WorkSafeBC, vacation, benefits);
 * - employee roster.
 *
 * Every report is one table of typed columns and rows, so the screen, CSV,
 * Excel and PDF all come from the same rows. scripts/check-payroll-reports.ts
 * proves the register equals the sum of the runs and the summary equals the
 * T4 figures (shared/businessRegisters.ts `slipTotalsFromPayRuns`).
 */
import {
  employerCostCents,
  humanDate,
  periodLabel,
  providerHandlesRemittances,
  providerHandlesSlips,
  remittableCents,
  slipTotalsFromPayRuns,
  type PayRunAmounts,
  type PayRunLine,
} from "./businessRegisters";
import { PAYROLL_PEOPLE_REPORT_REFUSAL } from "./payrollPeopleAccess";

/* ----------------------------------------------------------- periods */

export const PAYROLL_REPORT_PRESETS = ["this-month", "last-month", "this-quarter", "last-quarter", "ytd", "last-year", "custom"] as const;
export type PayrollReportPreset = (typeof PAYROLL_REPORT_PRESETS)[number];
export const PAYROLL_REPORT_PRESET_LABELS: Record<PayrollReportPreset, string> = {
  "this-month": "This month",
  "last-month": "Last month",
  "this-quarter": "This quarter",
  "last-quarter": "Last quarter",
  ytd: "Year to date",
  "last-year": "Last year",
  custom: "Custom",
};
export type PayrollReportRange = { from: string; to: string };

const pad = (value: number) => String(value).padStart(2, "0");
function monthStart(year: number, month: number) {
  const index = year * 12 + (month - 1);
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}-01`;
}
function monthEnd(year: number, month: number) {
  const index = year * 12 + month; // first of the next month
  const next = new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

/** The calendar range a preset stands for on the organization's `today`. */
export function payrollReportRange(preset: Exclude<PayrollReportPreset, "custom">, today: string): PayrollReportRange {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const quarterStart = month - ((month - 1) % 3);
  switch (preset) {
    case "this-month":
      return { from: monthStart(year, month), to: monthEnd(year, month) };
    case "last-month":
      return { from: monthStart(year, month - 1), to: monthEnd(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1) };
    case "this-quarter":
      return { from: monthStart(year, quarterStart), to: monthEnd(year, quarterStart + 2) };
    case "last-quarter": {
      const start = quarterStart - 3 < 1 ? { year: year - 1, month: quarterStart + 9 } : { year, month: quarterStart - 3 };
      return { from: monthStart(start.year, start.month), to: monthEnd(start.year, start.month + 2) };
    }
    case "ytd":
      return { from: `${year}-01-01`, to: today };
    case "last-year":
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
  }
}

/** The calendar year a range covers exactly, for the T4 tie-out; null otherwise. */
export function wholeCalendarYear(range: PayrollReportRange): number | null {
  const year = Number(range.from.slice(0, 4));
  return range.from === `${year}-01-01` && range.to === `${year}-12-31` ? year : null;
}

/* ------------------------------------------------------------- shapes */

export type PayrollReportId = "register" | "summary" | "deductions" | "employer_costs" | "roster";
export type PayrollReportColumnKind = "text" | "date" | "money" | "number";
export type PayrollReportColumn = { key: string; label: string; kind: PayrollReportColumnKind; description?: string };
export type PayrollReportCell = string | number | null;
export type PayrollReportRow = { key: string; kind: "data" | "section" | "subtotal" | "total"; cells: Record<string, PayrollReportCell> };
export type PayrollReport = {
  id: PayrollReportId;
  title: string;
  subtitle: string;
  range: PayrollReportRange;
  columns: PayrollReportColumn[];
  rows: PayrollReportRow[];
  /** The grand totals of the money and number columns. */
  totals: Record<string, number>;
  /** The amount a phone card shows beside each row's name. */
  primaryKey: string;
  notes: string[];
  /**
   * Set when the report lists people and the reader's runs came without
   * their employee lines (shared/payrollPeopleAccess.ts): the plain reason,
   * shown instead of rows. A refused report has no rows to show or download.
   */
  refused?: string;
};

/** A pay run as the payroll register returns it. */
export type PayrollReportRun = PayRunAmounts & {
  _id: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  source?: string;
  providerName?: string;
  runType?: string;
  calculationId?: string;
  providerHandles?: { remittances?: boolean; slips?: boolean } | null;
  lines?: ReadonlyArray<Partial<PayRunLine>>;
  /** The run has employee lines the reader may not see (payroll:workspace without employee access). */
  employeeDetailWithheld?: boolean;
  /** With the lines withheld: the run's vacation accrual, summed from its lines. */
  vacationAccruedCents?: number;
};

export type PayrollReportRemittance = { periodStart: string; periodEnd: string; dueDate?: string | null; amountDueCents: number; paidCents?: number | null };
export type PayrollReportSlip = { year: number; slipType: string; employeeId?: string | null; recipientName: string; employmentIncomeCents: number; cppCents: number; cpp2Cents?: number | null; eiCents: number; incomeTaxCents: number };
export type PayrollReportEmployee = {
  _id: string;
  firstName?: string;
  lastName?: string;
  name?: string;
  role?: string;
  employmentType?: string;
  startDate?: string;
  endDate?: string;
  annualSalaryCents?: number;
  hourlyWageCents?: number;
};
/** One pay-rate record (a payroll profile's effective date and rate). */
export type PayrollReportRateChange = { employeeId: string; effectiveFrom: string; compensation: "hourly" | "monthly" | "annual"; rateCents: number };
/** Employer costs a calculated run kept beyond CPP and EI, by calculation id. */
export type PayrollCalculationCosts = { ehtCents: number; workSafeCents: number; vacationAccrualCents: number; benefitsCents: number; pensionCents: number };

/** Sums a calculation result's per-employee employer costs (EHT, WorkSafeBC, vacation, benefits, pension). */
export function payrollCalculationCosts(result: { employees?: ReadonlyArray<{ employerCosts?: Partial<PayrollCalculationCosts> | null }> }): PayrollCalculationCosts {
  const total: PayrollCalculationCosts = { ehtCents: 0, workSafeCents: 0, vacationAccrualCents: 0, benefitsCents: 0, pensionCents: 0 };
  for (const employee of result.employees ?? [])
    for (const key of Object.keys(total) as Array<keyof PayrollCalculationCosts>) total[key] += Math.round(Number(employee.employerCosts?.[key] ?? 0) || 0);
  return total;
}

const AMOUNT_KEYS = ["grossCents", "cppEmployeeCents", "cpp2EmployeeCents", "eiEmployeeCents", "incomeTaxCents", "otherDeductionsCents", "netCents", "cppEmployerCents", "cpp2EmployerCents", "eiEmployerCents"] as const;
type AmountKey = (typeof AMOUNT_KEYS)[number];
type Amounts = Record<AmountKey, number>;

const zero = (): Amounts => ({ grossCents: 0, cppEmployeeCents: 0, cpp2EmployeeCents: 0, eiEmployeeCents: 0, incomeTaxCents: 0, otherDeductionsCents: 0, netCents: 0, cppEmployerCents: 0, cpp2EmployerCents: 0, eiEmployerCents: 0 });
const amountsOf = (row: Partial<PayRunAmounts>): Amounts => {
  const value = zero();
  for (const key of AMOUNT_KEYS) value[key] = Math.round(Number(row[key] ?? 0) || 0);
  return value;
};
const add = (target: Amounts, source: Amounts) => {
  for (const key of AMOUNT_KEYS) target[key] += source[key];
  return target;
};
const subtract = (a: Amounts, b: Amounts): Amounts => {
  const value = zero();
  for (const key of AMOUNT_KEYS) value[key] = a[key] - b[key];
  return value;
};
const isZero = (value: Amounts) => AMOUNT_KEYS.every((key) => value[key] === 0);

export function runsInRange<T extends { payDate: string }>(runs: readonly T[], range: PayrollReportRange): T[] {
  return runs.filter((run) => run.payDate >= range.from && run.payDate <= range.to).sort((a, b) => a.payDate.localeCompare(b.payDate));
}

const RUN_TYPE_LABELS: Record<string, string> = { regular: "Regular", bonus: "Bonus", off_cycle: "Off-cycle", final: "Final pay", correction: "Correction", reversal: "Reversal" };
function runLabel(run: PayrollReportRun) {
  const type = run.runType && run.runType !== "regular" ? ` (${RUN_TYPE_LABELS[run.runType] ?? run.runType})` : "";
  return `Paid ${humanDate(run.payDate)}${type} · ${periodLabel(run.periodStart, run.periodEnd)}`;
}

/** The same employee key the T4 slips use: employee record, provider employee, else name. */
function lineKey(run: PayrollReportRun, line: Partial<PayRunLine>) {
  return line.employeeId ? `id:${line.employeeId}` : line.providerEmployeeId ? `provider:${String(run.providerName || "").trim().toLowerCase()}:${line.providerEmployeeId}` : `name:${String(line.employeeName ?? "").trim().toLowerCase()}`;
}

function totalsOf(rows: readonly PayrollReportRow[], columns: readonly PayrollReportColumn[]) {
  const totals: Record<string, number> = {};
  for (const column of columns) if (column.kind === "money" || column.kind === "number") totals[column.key] = 0;
  for (const row of rows) {
    if (row.kind !== "data") continue;
    for (const key of Object.keys(totals)) totals[key] += typeof row.cells[key] === "number" ? (row.cells[key] as number) : 0;
  }
  return totals;
}

const totalRow = (key: string, label: string, totals: Record<string, number>, labelKey = "label"): PayrollReportRow => ({ key, kind: "total", cells: { ...totals, [labelKey]: label } });

/* ----------------------------------------------------------- register */

const REGISTER_COLUMNS: PayrollReportColumn[] = [
  { key: "label", label: "Employee / pay run", kind: "text" },
  { key: "grossCents", label: "Gross pay", kind: "money", description: "Earnings before deductions, including taxable benefits." },
  { key: "cppEmployeeCents", label: "CPP", kind: "money", description: "Employee Canada Pension Plan contributions." },
  { key: "cpp2EmployeeCents", label: "CPP2", kind: "money", description: "Employee second additional CPP contributions." },
  { key: "eiEmployeeCents", label: "EI", kind: "money", description: "Employee Employment Insurance premiums." },
  { key: "incomeTaxCents", label: "Income tax", kind: "money", description: "Federal and provincial income tax withheld." },
  { key: "otherDeductionsCents", label: "Other deductions", kind: "money", description: "Union dues, registered plans and other amounts withheld." },
  { key: "netCents", label: "Net pay", kind: "money", description: "What employees take home." },
  { key: "employerCppCents", label: "Employer CPP", kind: "money", description: "The employer's CPP and CPP2." },
  { key: "eiEmployerCents", label: "Employer EI", kind: "money", description: "The employer's EI premiums." },
  { key: "employerCostCents", label: "Gross + employer CPP and EI", kind: "money", description: "Gross pay plus the employer's CPP, CPP2 and EI." },
];

function registerCells(label: string, amounts: Amounts): Record<string, PayrollReportCell> {
  return {
    label,
    grossCents: amounts.grossCents,
    cppEmployeeCents: amounts.cppEmployeeCents,
    cpp2EmployeeCents: amounts.cpp2EmployeeCents,
    eiEmployeeCents: amounts.eiEmployeeCents,
    incomeTaxCents: amounts.incomeTaxCents,
    otherDeductionsCents: amounts.otherDeductionsCents,
    netCents: amounts.netCents,
    employerCppCents: amounts.cppEmployerCents + amounts.cpp2EmployerCents,
    eiEmployerCents: amounts.eiEmployerCents,
    employerCostCents: employerCostCents(amounts),
  };
}

const UNASSIGNED = "Not assigned to an employee";
/** A run whose employee lines the reader may not see: one row for everyone on it. */
const ALL_EMPLOYEES = "All employees on this run";
const TOTALS_ONLY_NOTE = "Amounts for each person aren't shown: your role sees payroll as totals for each pay run and period.";

const withheld = (runs: readonly PayrollReportRun[]) => runs.some((run) => run.employeeDetailWithheld === true);

/** A report that lists people, refused because the reader's runs came without employee lines. */
function refusedReport(id: PayrollReportId, title: string, subtitle: string, range: PayrollReportRange, columns: PayrollReportColumn[], primaryKey: string): PayrollReport {
  return { id, title, subtitle, range, columns, rows: [], totals: {}, primaryKey, notes: [], refused: PAYROLL_PEOPLE_REPORT_REFUSAL };
}

/** Each run's employee lines, plus whatever the lines leave out of the run's totals. */
function runParts(run: PayrollReportRun): Array<{ key: string; name: string; amounts: Amounts }> {
  if (run.employeeDetailWithheld) return [{ key: "all", name: ALL_EMPLOYEES, amounts: amountsOf(run) }];
  const parts = (run.lines ?? []).map((line, index) => ({ key: lineKey(run, line) === "name:" ? `unnamed:${index}` : lineKey(run, line), name: String(line.employeeName ?? "").trim() || UNASSIGNED, amounts: amountsOf(line) }));
  const lineTotal = parts.reduce((total, part) => add(total, part.amounts), zero());
  const rest = subtract(amountsOf(run), lineTotal);
  if (!parts.length) return [{ key: "unassigned", name: UNASSIGNED, amounts: amountsOf(run) }];
  if (!isZero(rest)) parts.push({ key: "unassigned", name: UNASSIGNED, amounts: rest });
  return parts;
}

export function buildPayrollRegister(allRuns: readonly PayrollReportRun[], range: PayrollReportRange, groupBy: "run" | "employee"): PayrollReport {
  // By employee lists people: refused when the reader may not see employee lines.
  if (groupBy === "employee" && withheld(allRuns)) return refusedReport("register", "Payroll register", "By employee", range, REGISTER_COLUMNS, "netCents");
  const runs = runsInRange(allRuns, range);
  const rows: PayrollReportRow[] = [];
  if (groupBy === "run") {
    for (const run of runs) {
      rows.push({ key: `run:${run._id}`, kind: "section", cells: { label: runLabel(run) } });
      for (const [index, part] of runParts(run).entries()) rows.push({ key: `run:${run._id}:${index}`, kind: "data", cells: registerCells(part.name, part.amounts) });
      rows.push({ key: `run:${run._id}:total`, kind: "subtotal", cells: registerCells("Run total", amountsOf(run)) });
    }
  } else {
    const people = new Map<string, { name: string; lines: Array<{ run: PayrollReportRun; amounts: Amounts }> }>();
    for (const run of runs)
      for (const part of runParts(run)) {
        const key = part.key.startsWith("unnamed:") ? "unassigned" : part.key;
        const entry = people.get(key) ?? { name: part.name, lines: [] };
        entry.lines.push({ run, amounts: part.amounts });
        people.set(key, entry);
      }
    const ordered = [...people.entries()].sort(([a, x], [b, y]) => (a === "unassigned" ? 1 : b === "unassigned" ? -1 : x.name.localeCompare(y.name)));
    for (const [key, person] of ordered) {
      rows.push({ key: `employee:${key}`, kind: "section", cells: { label: person.name } });
      const subtotal = zero();
      for (const [index, line] of person.lines.entries()) {
        rows.push({ key: `employee:${key}:${index}`, kind: "data", cells: registerCells(runLabel(line.run), line.amounts) });
        add(subtotal, line.amounts);
      }
      rows.push({ key: `employee:${key}:total`, kind: "subtotal", cells: registerCells(`Total for ${person.name}`, subtotal) });
    }
  }
  const totals = totalsOf(rows, REGISTER_COLUMNS);
  rows.push(totalRow("total", "Total", totals));
  return {
    id: "register",
    primaryKey: "netCents",
    title: "Payroll register",
    subtitle: groupBy === "run" ? "By pay run" : "By employee",
    range,
    columns: REGISTER_COLUMNS,
    rows,
    totals,
    notes: [
      ...(runs.some((run) => runParts(run).some((part) => part.name === UNASSIGNED)) ? ["Some runs were entered as totals, or their employee lines don't add up to the run. That amount shows as “Not assigned to an employee”."] : []),
      ...(withheld(runs) ? [TOTALS_ONLY_NOTE] : []),
    ],
  };
}

/* ------------------------------------------------------------ summary */

const SUMMARY_COLUMNS: PayrollReportColumn[] = [
  { key: "label", label: "Employee", kind: "text" },
  { key: "runs", label: "Pay runs", kind: "number", description: "Pay runs in the period that paid this person." },
  { key: "employmentIncomeCents", label: "Employment income (T4 box 14)", kind: "money", description: "Gross pay, the amount T4 box 14 reports." },
  { key: "cppCents", label: "CPP (box 16)", kind: "money", description: "Employee CPP contributions." },
  { key: "cpp2Cents", label: "CPP2 (box 16A)", kind: "money", description: "Employee second additional CPP contributions." },
  { key: "eiCents", label: "EI (box 18)", kind: "money", description: "Employee EI premiums." },
  { key: "incomeTaxCents", label: "Income tax (box 22)", kind: "money", description: "Income tax deducted." },
  { key: "otherDeductionsCents", label: "Other deductions", kind: "money", description: "Other amounts withheld; not a T4 box on its own." },
  { key: "netCents", label: "Net pay", kind: "money", description: "What the employee took home." },
];

export type PayrollSummaryEntry = { key: string; name: string; employeeId?: string; runs: number; employmentIncomeCents: number; cppCents: number; cpp2Cents: number; eiCents: number; incomeTaxCents: number; otherDeductionsCents: number; netCents: number };

/** Per-employee totals for the range, keyed as the T4 slips key them. Runs whose slips a provider filed are counted separately. */
export function payrollSummaryEntries(allRuns: readonly PayrollReportRun[], range: PayrollReportRange, options: { excludeProviderFiledSlips?: boolean } = {}): PayrollSummaryEntry[] {
  const byEmployee = new Map<string, PayrollSummaryEntry>();
  for (const run of runsInRange(allRuns, range)) {
    if (options.excludeProviderFiledSlips && providerHandlesSlips(run)) continue;
    for (const line of run.lines ?? []) {
      const key = lineKey(run, line);
      if (key === "name:") continue;
      const entry = byEmployee.get(key) ?? { key, name: String(line.employeeName ?? ""), employeeId: line.employeeId, runs: 0, employmentIncomeCents: 0, cppCents: 0, cpp2Cents: 0, eiCents: 0, incomeTaxCents: 0, otherDeductionsCents: 0, netCents: 0 };
      const amounts = amountsOf(line);
      entry.runs += 1;
      entry.employmentIncomeCents += amounts.grossCents;
      entry.cppCents += amounts.cppEmployeeCents;
      entry.cpp2Cents += amounts.cpp2EmployeeCents;
      entry.eiCents += amounts.eiEmployeeCents;
      entry.incomeTaxCents += amounts.incomeTaxCents;
      entry.otherDeductionsCents += amounts.otherDeductionsCents;
      entry.netCents += amounts.netCents;
      byEmployee.set(key, entry);
    }
  }
  return [...byEmployee.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const SLIP_BOXES = ["employmentIncomeCents", "cppCents", "cpp2Cents", "eiCents", "incomeTaxCents"] as const;

export function buildPayrollSummary(allRuns: readonly PayrollReportRun[], range: PayrollReportRange, slips: readonly PayrollReportSlip[] = []): PayrollReport {
  if (withheld(allRuns)) return refusedReport("summary", "Payroll summary", "By employee, with T4 box totals", range, SUMMARY_COLUMNS, "employmentIncomeCents");
  const entries = payrollSummaryEntries(allRuns, range);
  const rows: PayrollReportRow[] = entries.map((entry) => ({
    key: `employee:${entry.key}`,
    kind: "data",
    cells: { label: entry.name, runs: entry.runs, employmentIncomeCents: entry.employmentIncomeCents, cppCents: entry.cppCents, cpp2Cents: entry.cpp2Cents, eiCents: entry.eiCents, incomeTaxCents: entry.incomeTaxCents, otherDeductionsCents: entry.otherDeductionsCents, netCents: entry.netCents },
  }));
  const totals = totalsOf(rows, SUMMARY_COLUMNS);
  rows.push(totalRow("total", "Total", totals));
  const notes: string[] = [];
  const inRange = runsInRange(allRuns, range);
  const totalsOnly = inRange.filter((run) => !(run.lines ?? []).length);
  if (totalsOnly.length) notes.push(`${totalsOnly.length} pay run${totalsOnly.length === 1 ? " was" : "s were"} entered as totals with no employee lines, so ${totalsOnly.length === 1 ? "it isn't" : "they aren't"} in this summary or on T4 slips.`);
  const year = wholeCalendarYear(range);
  if (year !== null) {
    const tie = payrollT4TieOut(allRuns, year, slips);
    rows.push({ key: "t4", kind: "section", cells: { label: `Compared with the T4 slips for ${year}` } });
    for (const row of tie) {
      rows.push({ key: `t4:${row.key}:slip`, kind: "subtotal", cells: { label: `${row.name}: ${row.slip ? "T4 slip" : "no T4 slip recorded"}`, ...(row.slip ?? {}) } });
      if (row.differs) rows.push({ key: `t4:${row.key}:difference`, kind: "subtotal", cells: { label: `${row.name}: pay runs less slip`, ...row.difference } });
    }
    if (inRange.some((run) => providerHandlesSlips(run))) notes.push("Some runs had their T4 slips filed by the payroll provider; they are left out of the comparison with the slips recorded here.");
    if (tie.some((row) => row.differs)) notes.push("Where the pay runs and a T4 slip differ, update the slip (Year-end slips) or correct the pay run before filing.");
    else if (tie.length) notes.push(`The pay runs match the T4 slips recorded for ${year}.`);
  }
  return { id: "summary", primaryKey: "employmentIncomeCents", title: "Payroll summary", subtitle: "By employee, with T4 box totals", range, columns: SUMMARY_COLUMNS, rows, totals, notes };
}

export type PayrollT4TieOutRow = {
  key: string;
  name: string;
  basis: Record<(typeof SLIP_BOXES)[number], number>;
  slip: Record<(typeof SLIP_BOXES)[number], number> | null;
  difference: Record<(typeof SLIP_BOXES)[number], number>;
  differs: boolean;
};

/** The T4 figures the pay runs give for `year` (as the slips are prepared) beside the slips recorded. */
export function payrollT4TieOut(runs: readonly PayrollReportRun[], year: number, slips: readonly PayrollReportSlip[]): PayrollT4TieOutRow[] {
  const basis = slipTotalsFromPayRuns(runs, year);
  const yearSlips = slips.filter((slip) => slip.year === year && slip.slipType === "T4");
  const used = new Set<PayrollReportSlip>();
  const rows: PayrollT4TieOutRow[] = [];
  for (const [key, entry] of basis) {
    const slip = yearSlips.find((candidate) => !used.has(candidate) && (entry.employeeId ? candidate.employeeId === entry.employeeId : candidate.recipientName.trim().toLowerCase() === entry.employeeName.trim().toLowerCase()));
    if (slip) used.add(slip);
    const values = { employmentIncomeCents: entry.employmentIncomeCents, cppCents: entry.cppCents, cpp2Cents: entry.cpp2Cents, eiCents: entry.eiCents, incomeTaxCents: entry.incomeTaxCents };
    const slipValues = slip ? { employmentIncomeCents: slip.employmentIncomeCents, cppCents: slip.cppCents, cpp2Cents: slip.cpp2Cents ?? 0, eiCents: slip.eiCents, incomeTaxCents: slip.incomeTaxCents } : null;
    const difference = Object.fromEntries(SLIP_BOXES.map((box) => [box, values[box] - (slipValues?.[box] ?? 0)])) as PayrollT4TieOutRow["difference"];
    rows.push({ key, name: entry.employeeName, basis: values, slip: slipValues, difference, differs: SLIP_BOXES.some((box) => difference[box] !== 0) });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/* --------------------------------------------------- source deductions */

const DEDUCTION_COLUMNS: PayrollReportColumn[] = [
  { key: "label", label: "Pay run / remitting period", kind: "text" },
  { key: "cppEmployeeCents", label: "CPP, employee", kind: "money", description: "CPP withheld from employees." },
  { key: "cppEmployerCents", label: "CPP, employer", kind: "money", description: "The employer's matching CPP." },
  { key: "cpp2EmployeeCents", label: "CPP2, employee", kind: "money", description: "Second additional CPP withheld." },
  { key: "cpp2EmployerCents", label: "CPP2, employer", kind: "money", description: "The employer's matching CPP2." },
  { key: "eiEmployeeCents", label: "EI, employee", kind: "money", description: "EI premiums withheld." },
  { key: "eiEmployerCents", label: "EI, employer", kind: "money", description: "The employer's EI (normally 1.4 times the employee's)." },
  { key: "incomeTaxCents", label: "Income tax", kind: "money", description: "Federal and provincial income tax withheld." },
  { key: "remittableCents", label: "Total to remit", kind: "money", description: "Everything owed to the CRA for these runs." },
];
const PERIOD_COLUMNS: PayrollReportColumn[] = [
  ...DEDUCTION_COLUMNS,
  { key: "dueDate", label: "Due", kind: "date", description: "When the CRA expects the remittance." },
  { key: "recordedDueCents", label: "Remittance recorded", kind: "money", description: "The amount on the remittance in the Remittances tab." },
  { key: "paidCents", label: "Paid", kind: "money", description: "What has been recorded as paid to the CRA." },
  { key: "differenceCents", label: "Difference", kind: "money", description: "Total to remit less the remittance recorded. Anything but zero needs a look." },
];

function deductionCells(label: string, amounts: Amounts): Record<string, PayrollReportCell> {
  return {
    label,
    cppEmployeeCents: amounts.cppEmployeeCents,
    cppEmployerCents: amounts.cppEmployerCents,
    cpp2EmployeeCents: amounts.cpp2EmployeeCents,
    cpp2EmployerCents: amounts.cpp2EmployerCents,
    eiEmployeeCents: amounts.eiEmployeeCents,
    eiEmployerCents: amounts.eiEmployerCents,
    incomeTaxCents: amounts.incomeTaxCents,
    remittableCents: remittableCents(amounts),
  };
}

export function buildSourceDeductionsReport(allRuns: readonly PayrollReportRun[], remittances: readonly PayrollReportRemittance[], range: PayrollReportRange, groupBy: "run" | "period"): PayrollReport {
  const inRange = runsInRange(allRuns, range);
  const runs = inRange.filter((run) => !providerHandlesRemittances(run));
  const rows: PayrollReportRow[] = [];
  const notes: string[] = [];
  if (inRange.length > runs.length) notes.push(`${inRange.length - runs.length} pay run${inRange.length - runs.length === 1 ? " was" : "s were"} remitted by the payroll provider and ${inRange.length - runs.length === 1 ? "is" : "are"} left out.`);
  if (groupBy === "run") {
    for (const run of runs) rows.push({ key: `run:${run._id}`, kind: "data", cells: deductionCells(runLabel(run), amountsOf(run)) });
    const totals = totalsOf(rows, DEDUCTION_COLUMNS);
    rows.push(totalRow("total", "Total", totals));
    return { id: "deductions", primaryKey: "remittableCents", title: "Source deductions", subtitle: "By pay run", range, columns: DEDUCTION_COLUMNS, rows, totals, notes };
  }
  const periods = new Map<string, { start: string; end: string; remittance: PayrollReportRemittance | null; amounts: Amounts; runs: number }>();
  for (const run of runs) {
    const remittance = remittances.find((row) => run.payDate >= row.periodStart && run.payDate <= row.periodEnd) ?? null;
    const year = Number(run.payDate.slice(0, 4)), month = Number(run.payDate.slice(5, 7));
    const start = remittance?.periodStart ?? monthStart(year, month), end = remittance?.periodEnd ?? monthEnd(year, month);
    const key = `${start}:${end}`;
    const entry = periods.get(key) ?? { start, end, remittance, amounts: zero(), runs: 0 };
    add(entry.amounts, amountsOf(run));
    entry.runs += 1;
    periods.set(key, entry);
  }
  let unmatched = 0;
  for (const [key, period] of [...periods.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const cells = deductionCells(`${periodLabel(period.start, period.end)} (${period.runs} run${period.runs === 1 ? "" : "s"})`, period.amounts);
    const remittable = cells.remittableCents as number;
    if (!period.remittance) unmatched += 1;
    rows.push({
      key: `period:${key}`,
      kind: "data",
      cells: {
        ...cells,
        dueDate: period.remittance?.dueDate ?? null,
        recordedDueCents: period.remittance ? period.remittance.amountDueCents : null,
        paidCents: period.remittance ? Math.round(period.remittance.paidCents ?? 0) : null,
        differenceCents: period.remittance ? remittable - period.remittance.amountDueCents : null,
      },
    });
  }
  if (unmatched) notes.push(`${unmatched} period${unmatched === 1 ? " has" : "s have"} no remittance recorded yet; set the remittance schedule in Payroll settings to create them.`);
  const totals = totalsOf(rows, PERIOD_COLUMNS);
  rows.push(totalRow("total", "Total", totals));
  return { id: "deductions", primaryKey: "remittableCents", title: "Source deductions", subtitle: "By remitting period", range, columns: PERIOD_COLUMNS, rows, totals, notes };
}

/* ------------------------------------------------------ employer costs */

const EMPLOYER_COLUMNS: PayrollReportColumn[] = [
  { key: "label", label: "Pay run", kind: "text" },
  { key: "grossCents", label: "Gross pay", kind: "money", description: "Earnings paid to employees before deductions." },
  { key: "employerCppCents", label: "Employer CPP", kind: "money", description: "The employer's CPP and CPP2." },
  { key: "eiEmployerCents", label: "Employer EI", kind: "money", description: "The employer's EI premiums." },
  { key: "ehtCents", label: "EHT", kind: "money", description: "B.C. Employer Health Tax for the run. Only runs calculated in Societyer have it." },
  { key: "workSafeCents", label: "WorkSafeBC", kind: "money", description: "WorkSafeBC premium on assessable earnings. Only runs calculated in Societyer have it." },
  { key: "vacationCents", label: "Vacation accrued", kind: "money", description: "Vacation pay earned but not yet paid." },
  { key: "benefitsCents", label: "Benefits and pension", kind: "money", description: "Employer-paid benefits and pension contributions." },
  { key: "totalCents", label: "Total employer cost", kind: "money", description: "Gross pay plus every employer cost known for the run." },
];

export function buildEmployerCostReport(allRuns: readonly PayrollReportRun[], costs: ReadonlyMap<string, PayrollCalculationCosts>, range: PayrollReportRange): PayrollReport {
  const runs = runsInRange(allRuns, range);
  let missing = 0;
  const rows: PayrollReportRow[] = runs.map((run) => {
    const amounts = amountsOf(run);
    const calculated = run.calculationId ? costs.get(run.calculationId) ?? null : null;
    const lineVacation = (run.lines ?? []).some((line) => line.vacationAccruedCents !== undefined) ? (run.lines ?? []).reduce((total, line) => total + Math.round(line.vacationAccruedCents ?? 0), 0) : run.vacationAccruedCents ?? null;
    const vacation = calculated ? calculated.vacationAccrualCents : lineVacation;
    if (!calculated) missing += 1;
    const known = [calculated?.ehtCents, calculated?.workSafeCents, vacation, calculated ? calculated.benefitsCents + calculated.pensionCents : null].reduce<number>((total, value) => total + (value ?? 0), 0);
    return {
      key: `run:${run._id}`,
      kind: "data",
      cells: {
        label: runLabel(run),
        grossCents: amounts.grossCents,
        employerCppCents: amounts.cppEmployerCents + amounts.cpp2EmployerCents,
        eiEmployerCents: amounts.eiEmployerCents,
        ehtCents: calculated ? calculated.ehtCents : null,
        workSafeCents: calculated ? calculated.workSafeCents : null,
        vacationCents: vacation,
        benefitsCents: calculated ? calculated.benefitsCents + calculated.pensionCents : null,
        totalCents: employerCostCents(amounts) + known,
      },
    };
  });
  const totals = totalsOf(rows, EMPLOYER_COLUMNS);
  rows.push(totalRow("total", "Total", totals));
  const notes = missing ? [`${missing} pay run${missing === 1 ? " was" : "s were"} entered or imported rather than calculated here, so EHT, WorkSafeBC and benefits show as blank for ${missing === 1 ? "it" : "them"}. Add those from your WorkSafeBC and EHT returns.`] : [];
  return { id: "employer_costs", primaryKey: "totalCents", title: "Employer cost summary", subtitle: "By pay run", range, columns: EMPLOYER_COLUMNS, rows, totals, notes };
}

/* -------------------------------------------------------------- roster */

const ROSTER_COLUMNS: PayrollReportColumn[] = [
  { key: "label", label: "Employee", kind: "text" },
  { key: "role", label: "Role", kind: "text" },
  { key: "type", label: "Type", kind: "text" },
  { key: "startDate", label: "Started", kind: "date" },
  { key: "endDate", label: "Ended", kind: "date" },
  { key: "change", label: "In this period", kind: "text", description: "Hired, ended, or employed throughout." },
  { key: "rate", label: "Pay rate", kind: "text", description: "The rate in effect at the end of the period." },
  { key: "rateChanges", label: "Rate changes", kind: "number", description: "Pay rate changes that took effect in the period." },
  { key: "runs", label: "Pay runs", kind: "number", description: "Pay runs in the period that paid this person." },
  { key: "grossCents", label: "Gross pay", kind: "money", description: "Gross pay in the period." },
];
const TYPE_LABELS: Record<string, string> = { FullTime: "Full-time", PartTime: "Part-time", Casual: "Casual", Contractor: "Contractor" };
const money = (cents: number) => `$${(cents / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function buildEmployeeRoster(employees: readonly PayrollReportEmployee[], allRuns: readonly PayrollReportRun[], range: PayrollReportRange, rateChanges: readonly PayrollReportRateChange[] = []): PayrollReport {
  const summary = new Map(payrollSummaryEntries(allRuns, range).filter((entry) => entry.employeeId).map((entry) => [entry.employeeId!, entry]));
  const rows: PayrollReportRow[] = [];
  const people = [...employees]
    .filter((employee) => summary.has(employee._id) || ((!employee.startDate || employee.startDate <= range.to) && (!employee.endDate || employee.endDate >= range.from)))
    .map((employee) => ({ employee, name: employee.name ?? `${employee.firstName ?? ""} ${employee.lastName ?? ""}`.trim() }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const { employee, name } of people) {
    const paid = summary.get(employee._id);
    const changes = rateChanges.filter((change) => change.employeeId === employee._id).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    const current = changes.filter((change) => change.effectiveFrom <= range.to).slice(-1)[0];
    const rate = current
      ? `${money(current.rateCents)}${current.compensation === "hourly" ? " an hour" : current.compensation === "monthly" ? " a month" : " a year"}`
      : employee.hourlyWageCents
        ? `${money(employee.hourlyWageCents)} an hour`
        : employee.annualSalaryCents
          ? `${money(employee.annualSalaryCents)} a year`
          : "";
    const hired = Boolean(employee.startDate && employee.startDate >= range.from && employee.startDate <= range.to);
    const ended = Boolean(employee.endDate && employee.endDate >= range.from && employee.endDate <= range.to);
    rows.push({
      key: `employee:${employee._id}`,
      kind: "data",
      cells: {
        label: name,
        role: employee.role ?? "",
        type: TYPE_LABELS[employee.employmentType ?? ""] ?? employee.employmentType ?? "",
        startDate: employee.startDate ?? null,
        endDate: employee.endDate ?? null,
        change: hired && ended ? "Hired and ended" : hired ? "Hired" : ended ? "Ended" : employee.endDate && employee.endDate < range.from ? "Ended earlier (paid in period)" : "Employed",
        rate,
        rateChanges: changes.filter((change) => change.effectiveFrom >= range.from && change.effectiveFrom <= range.to).length,
        runs: paid?.runs ?? 0,
        grossCents: paid?.employmentIncomeCents ?? 0,
      },
    });
  }
  const totals = totalsOf(rows, ROSTER_COLUMNS);
  rows.push(totalRow("total", `${people.length} ${people.length === 1 ? "person" : "people"}`, totals));
  return { id: "roster", primaryKey: "grossCents", title: "Employee roster", subtitle: "Employed at any time in the period", range, columns: ROSTER_COLUMNS, rows, totals, notes: [] };
}

/* ------------------------------------------------------------ exports */

/** Rows as plain text (CSV): money in dollars with two decimals, blanks for empty cells. */
export function payrollReportTextRows(report: PayrollReport): string[][] {
  const header = report.columns.map((column) => column.label);
  const body = report.rows.map((row) =>
    report.columns.map((column) => {
      const value = row.cells[column.key];
      if (value === null || value === undefined || value === "") return "";
      if (column.kind === "money" && typeof value === "number") return (value / 100).toFixed(2);
      return String(value);
    }),
  );
  return [[report.title], [`${report.subtitle} · ${humanDate(report.range.from)} to ${humanDate(report.range.to)}`], [], header, ...body, ...(report.notes.length ? [[], ...report.notes.map((note) => [note])] : [])];
}

/* --------------------------------------------------- payroll home chart */

export type PayrollMonthCost = { month: string; date: string; grossCents: number; employerCents: number; totalCents: number; runs: number };

/**
 * Total payroll cost (gross plus employer CPP, CPP2 and EI) for each of the
 * twelve months ending with `today`'s month, from runs paid by `today`.
 */
export function payrollMonthlyCost(runs: ReadonlyArray<PayRunAmounts & { payDate: string }>, today: string): PayrollMonthCost[] {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const months: PayrollMonthCost[] = Array.from({ length: 12 }, (_, index) => {
    const date = monthStart(year, month - 11 + index);
    return { month: date.slice(0, 7), date, grossCents: 0, employerCents: 0, totalCents: 0, runs: 0 };
  });
  const byMonth = new Map(months.map((entry) => [entry.month, entry]));
  for (const run of runs) {
    if (run.payDate > today) continue;
    const entry = byMonth.get(run.payDate.slice(0, 7));
    if (!entry) continue;
    const total = employerCostCents(run), gross = Math.round(run.grossCents || 0);
    entry.grossCents += gross;
    entry.employerCents += total - gross;
    entry.totalCents += total;
    entry.runs += 1;
  }
  return months;
}
