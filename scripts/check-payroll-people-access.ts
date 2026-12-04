/**
 * Who sees what each person is paid (shared/payrollPeopleAccess.ts).
 *
 * Anyone without `employees:read` (Bookkeeper, Accountant) sees payroll only
 * as totals per pay run and per period, never a figure tied to a named or
 * identifiable person. Owners, Admins, Treasurers, Directors and Viewers hold
 * `employees:read` and keep the detail; pay statements, T4 employee copies and
 * statement deliveries stay behind `employees:write` (Owners and Admins).
 *
 * For each of the seven roles and every payroll read, this asserts whether
 * per-person figures are present: the payroll register and its runs' employee
 * lines, year-end slips and records of employment, the five payroll reports
 * and their downloads (built from the same rows), the payroll home, the
 * calculation previews, saved calculations and recorded runs, the T4 / ROE
 * export context, remittance detail, pay statements, T4 copies, statement
 * deliveries and pay-page requests, the finance "Needs you" payroll counts,
 * journals posted from payroll, the year-end hand-off pack and the books
 * change log. It also checks that someone without employee access can't
 * replace a run's employee lines or write slips and ROEs, and that a payroll
 * journal names no one and carries no per-person line.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { hasPermission } from "../shared/functions/permissions";
import { mergePayrollLedgerLines, payrollAccrualAmounts } from "../shared/functions/payrollCalculationLedger";
import type { PayrollCalculationPreview } from "../shared/payrollCalculation";
import {
  buildEmployeeRoster,
  buildEmployerCostReport,
  buildPayrollRegister,
  buildPayrollSummary,
  buildSourceDeductionsReport,
  payrollReportTextRows,
  type PayrollReport,
  type PayrollReportRun,
  type PayrollReportSlip,
} from "../shared/payrollReports";
import { PAYROLL_PEOPLE_REPORT_REFUSAL, PAYROLL_PEOPLE_WRITE_REFUSAL, payrollReportListsPeople } from "../shared/payrollPeopleAccess";

const societyId = "societies_pay_people";
const now = "2026-05-01T12:00:00.000Z";
const ROLES = ["Owner", "Admin", "Treasurer", "Bookkeeper", "Accountant", "Director", "Viewer"] as const;
type Role = (typeof ROLES)[number];
/** Who sees per-person payroll figures: everyone holding employees:read. */
const SEES_PEOPLE: Record<Role, boolean> = { Owner: true, Admin: true, Treasurer: true, Bookkeeper: false, Accountant: false, Director: true, Viewer: true };
/** Who opens pay statements, T4 copies and deliveries: employees:write. */
const OPENS_STATEMENTS: Record<Role, boolean> = { Owner: true, Admin: true, Treasurer: false, Bookkeeper: false, Accountant: false, Director: false, Viewer: false };

for (const role of ROLES) {
  assert.equal(hasPermission(role, "employees:read"), SEES_PEOPLE[role], `${role}: employees:read matches the table above`);
  assert.equal(hasPermission(role, "employees:write"), OPENS_STATEMENTS[role], `${role}: employees:write matches the table above`);
  assert.equal(hasPermission(role, "financials:read"), true, `${role} reads the books`);
}

const NAMES = ["Avery Paidwell", "Blake Paidwell"];
const line = (employeeId: string, employeeName: string, grossCents: number) => {
  const cpp = Math.round(grossCents * 0.0595), ei = Math.round(grossCents * 0.0164), tax = Math.round(grossCents * 0.15);
  return { employeeId, employeeName, grossCents, cppEmployeeCents: cpp, cpp2EmployeeCents: 0, eiEmployeeCents: ei, incomeTaxCents: tax, otherDeductionsCents: 0, cppEmployerCents: cpp, cpp2EmployerCents: 0, eiEmployerCents: Math.round(ei * 1.4), netCents: grossCents - cpp - ei - tax, vacationAccruedCents: Math.round(grossCents * 0.04) };
};
const sum = (lines: ReturnType<typeof line>[]) => {
  const keys = ["grossCents", "cppEmployeeCents", "cpp2EmployeeCents", "eiEmployeeCents", "incomeTaxCents", "otherDeductionsCents", "cppEmployerCents", "cpp2EmployerCents", "eiEmployerCents", "netCents"] as const;
  return Object.fromEntries(keys.map((key) => [key, lines.reduce((total, row) => total + row[key], 0)])) as Record<(typeof keys)[number], number>;
};
const aprilLines = [line("employees_avery", NAMES[0], 320000), line("employees_blake", NAMES[1], 185000)];
const mayLines = [line("employees_avery", NAMES[0], 320000)];
const run = (id: string, periodStart: string, periodEnd: string, payDate: string, lines: ReturnType<typeof line>[]) => ({
  _id: id, societyId, periodStart, periodEnd, payDate, ...sum(lines), lines, source: "manual", createdAtISO: now, updatedAtISO: now,
});
const users = ROLES.map((role) => ({ _id: `users_${role.toLowerCase()}`, societyId, role, status: "Active", displayName: `${role} person` }));

const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Pay people test", fiscalYearEnd: "12-31", jurisdictionCode: "CA-BC", timezone: "America/Vancouver" }],
    users,
    employees: [
      { _id: "employees_avery", societyId, firstName: "Avery", lastName: "Paidwell", role: "Editor", startDate: "2025-01-01", employmentType: "FullTime", annualSalaryCents: 7680000 },
      { _id: "employees_blake", societyId, firstName: "Blake", lastName: "Paidwell", role: "Reporter", startDate: "2025-01-01", employmentType: "PartTime" },
    ],
    payRuns: [
      run("payRuns_april", "2026-04-01", "2026-04-15", "2026-04-17", aprilLines),
      run("payRuns_may", "2026-04-16", "2026-04-30", "2026-04-30", mayLines),
      // Entered as totals only: what a bookkeeper may still change.
      { _id: "payRuns_totals", societyId, periodStart: "2026-03-16", periodEnd: "2026-03-31", payDate: "2026-03-31", ...sum(aprilLines), source: "manual", createdAtISO: now, updatedAtISO: now },
    ],
    payrollSlips: [
      { _id: "payrollSlips_avery", societyId, year: 2025, slipType: "T4", employeeId: "employees_avery", recipientName: NAMES[0], employmentIncomeCents: 7680000, cppCents: 400000, cpp2Cents: 0, eiCents: 100000, incomeTaxCents: 1100000, status: "draft", createdAtISO: now, updatedAtISO: now },
      { _id: "payrollSlips_contractor", societyId, year: 2025, slipType: "T4A", recipientName: "Casey Contractor", employmentIncomeCents: 0, otherIncomeCents: 250000, cppCents: 0, cpp2Cents: 0, eiCents: 0, incomeTaxCents: 0, status: "filed", createdAtISO: now, updatedAtISO: now },
    ],
    recordsOfEmployment: [
      { _id: "recordsOfEmployment_blake", societyId, employeeId: "employees_blake", employeeName: NAMES[1], reasonCode: "E", lastDayPaid: "2026-04-15", status: "to_issue", createdAtISO: now, updatedAtISO: now },
    ],
    payrollRemittances: [
      { _id: "payrollRemittances_april", societyId, periodStart: "2026-04-01", periodEnd: "2026-04-30", dueDate: "2026-05-15", amountDueCents: 0, createdAtISO: now, updatedAtISO: now },
    ],
    payrollCalculations: [
      { _id: "payrollCalculations_draft", societyId, year: 2026, periodStart: "2026-05-01", periodEnd: "2026-05-15", payDate: "2026-05-15", status: "draft", version: 1, employeeIds: ["employees_avery"], inputJson: "{}", resultJson: JSON.stringify({ employees: [], blockers: [], totals: { grossCents: 320000 } }), createdAtISO: now, updatedAtISO: now },
    ],
    financialAccounts: [
      { _id: "financialAccounts_bank", societyId, name: "Chequing", accountType: "Bank", currency: "CAD", isRestricted: false, balanceCents: 0, code: "1000" },
    ],
    booksSettings: [{ _id: "booksSettings_1", societyId, baseCurrency: "CAD", basis: "accrual" }],
  },
});

const realNow = Date.now;
Date.now = () => Date.parse(now);
const runtimes = Object.fromEntries(ROLES.map((role) => [role, new PortableRuntime({
  db,
  capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `users_${role.toLowerCase()}`, userId: `users_${role.toLowerCase()}`, societyId }),
}).registerAll(PORTABLE_FUNCTIONS)])) as Record<Role, PortableRuntime>;

/** A value names one of the two employees, or carries an employee line. */
const namesSomeone = (value: unknown) => {
  const text = JSON.stringify(value ?? null);
  return NAMES.some((name) => text.includes(name)) || text.includes("Casey Contractor");
};
const refused = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

type Workspace = { peopleDetail: boolean; runs: Array<PayrollReportRun & { _id: string; headcount: number; lines: unknown[]; employeeDetailWithheld?: boolean }>; slips: PayrollReportSlip[]; roes: unknown[]; employees: unknown[] | null; remittances: Array<{ periodStart: string; periodEnd: string; amountDueCents: number }>; summary: { ytdGrossCents: number; slipCount: number; slipTotalCount: number; roeCount: number } };
const range = { from: "2026-04-01", to: "2026-04-30" };
const reportsFor = (workspace: Workspace): Array<[string, PayrollReport]> => [
  ["register by run", buildPayrollRegister(workspace.runs, range, "run")],
  ["register by employee", buildPayrollRegister(workspace.runs, range, "employee")],
  ["summary", buildPayrollSummary(workspace.runs, { from: "2026-01-01", to: "2026-12-31" }, workspace.slips)],
  ["source deductions by run", buildSourceDeductionsReport(workspace.runs, workspace.remittances, range, "run")],
  ["source deductions by period", buildSourceDeductionsReport(workspace.runs, workspace.remittances, range, "period")],
  ["employer costs", buildEmployerCostReport(workspace.runs, new Map(), range)],
];

const summary: string[] = [];
for (const role of ROLES) {
  const rt = runtimes[role];
  const sees = SEES_PEOPLE[role];
  const row = (surface: string, present: boolean) => summary.push(`${role.padEnd(10)} ${surface.padEnd(44)} ${present ? "per person" : "totals only / refused"}`);

  /* The payroll register (payroll:workspace): runs, slips, ROEs, employees. */
  const workspace = await rt.runQuery("payroll:workspace", { societyId }) as Workspace;
  assert.equal(workspace.peopleDetail, sees, `${role}: peopleDetail`);
  assert.equal(workspace.runs.length, 3, `${role}: every run is listed`);
  const april = workspace.runs.find((r) => r._id === "payRuns_april")!;
  assert.equal(april.grossCents, 505000, `${role}: run totals are always there`);
  assert.equal(april.headcount, 2, `${role}: the headcount is a count, not a figure about anyone`);
  assert.equal(april.lines.length > 0, sees, `${role}: employee lines on a run`);
  assert.equal(april.employeeDetailWithheld === true, !sees, `${role}: a withheld run says so`);
  assert.equal(workspace.slips.length > 0, sees, `${role}: year-end slips (T4 and T4A)`);
  assert.equal(workspace.roes.length > 0, sees, `${role}: records of employment`);
  assert.equal(workspace.employees !== null, sees, `${role}: the employee list`);
  assert.equal(namesSomeone(workspace), sees, `${role}: the payroll register ${sees ? "names" : "must not name"} anyone`);
  assert.equal(workspace.summary.ytdGrossCents > 0, true, `${role}: year-to-date totals`);
  assert.equal(workspace.summary.slipTotalCount, 2, `${role}: slip count`);
  assert.equal(workspace.summary.roeCount, 1, `${role}: ROE count`);
  row("payroll:workspace (runs, slips, ROEs)", sees);

  /* The five payroll reports and their downloads, from the same rows. */
  for (const [label, report] of reportsFor(workspace)) {
    const listsPeople = label === "register by employee" || label === "summary";
    const text = payrollReportTextRows(report);
    if (listsPeople && !sees) {
      assert.equal(report.refused, PAYROLL_PEOPLE_REPORT_REFUSAL, `${role}: ${label} is refused with a plain message`);
      assert.equal(report.rows.length, 0, `${role}: a refused ${label} has nothing to download`);
    } else {
      assert.equal(report.refused, undefined, `${role}: ${label} is not refused`);
    }
    assert.equal(namesSomeone(text), sees && (listsPeople || label === "register by run"), `${role}: ${label} download ${sees ? "lists" : "never lists"} people`);
    if (!sees && label === "register by run") {
      const total = report.rows.find((r) => r.kind === "total");
      assert.equal(total?.cells.grossCents, 505000 + 320000, `${role}: the register by run still totals the period`);
      assert.ok(text.some((cells) => cells.includes("All employees on this run")), `${role}: one row for everyone on a withheld run`);
    }
    if (!sees && label === "employer costs") {
      const aprilRow = report.rows.find((r) => r.key === "run:payRuns_april");
      assert.equal(aprilRow?.cells.vacationCents, Math.round(320000 * 0.04) + Math.round(185000 * 0.04), `${role}: the vacation accrual total survives withholding`);
    }
    row(`report: ${label}`, namesSomeone(text));
  }
  // The roster lists people: the page builds it only with employee access, and the employee list is refused without it.
  assert.equal(payrollReportListsPeople("roster"), true);
  assert.equal(await refused(() => rt.runQuery("employees:list", { societyId })), !sees, `${role}: the employee list behind the roster`);
  if (sees) assert.equal(namesSomeone(payrollReportTextRows(buildEmployeeRoster([{ _id: "employees_avery", firstName: "Avery", lastName: "Paidwell" }], workspace.runs, range))), true);
  row("report: employee roster", sees);

  /* The payroll home and its to-do counts. */
  const home = await rt.runQuery("payrollCalculation:home", { societyId }) as { calculations: unknown; td1: unknown };
  assert.equal(home.calculations !== null, sees, `${role}: payroll home to-dos`);
  assert.equal(home.td1 !== null, sees, `${role}: payroll home TD1 names`);
  row("payrollCalculation:home", sees);

  /* Calculation previews, saved calculations, recorded runs, profiles, T4/ROE export context. */
  for (const collection of ["calculations", "recorded_runs", "profiles", "work", "openings", "employees"] as const) {
    assert.equal(await refused(() => rt.runQuery("payrollCalculation:workspace", { societyId, collection, year: 2026 })), !sees, `${role}: payrollCalculation:workspace ${collection}`);
  }
  assert.equal(await refused(() => rt.runQuery("payrollCalculation:workspace", { societyId, collection: "calculation", id: "payrollCalculations_draft" })), !sees, `${role}: a saved calculation`);
  assert.equal(await refused(() => rt.runQuery("payrollCalculation:preview", { societyId, input: { payDate: "2026-05-15", periodStart: "2026-05-01", periodEnd: "2026-05-15", employeeIds: ["employees_avery"] } })), true, `${role}: a preview of this incomplete setup is refused either way`);
  if (!sees) await assert.rejects(() => rt.runQuery("payrollCalculation:preview", { societyId, input: { payDate: "2026-05-15", periodStart: "2026-05-01", periodEnd: "2026-05-15", employeeIds: ["employees_avery"] } }), /employees:read/, `${role}: previews need employee access`);
  assert.equal(await refused(() => rt.runQuery("payrollCalculation:exportContext", { societyId, year: 2026 })), !sees, `${role}: T4 and ROE data`);
  row("calculations, previews, recorded runs, T4/ROE", sees);

  /* Remittance detail: agency totals by run, never by person. */
  const obligations = await rt.runQuery("payrollRemittance:workspace", { societyId, collection: "obligations" }) as { rows: unknown[] };
  assert.equal(obligations.rows.length, 1, `${role}: remittance obligations are totals`);
  assert.equal(namesSomeone(obligations), false, `${role}: remittances name no one`);
  row("payrollRemittance:workspace", false);

  /* Pay statements, T4 copies, statement deliveries, pay-page requests: employees:write. */
  const opens = OPENS_STATEMENTS[role];
  assert.equal(await refused(() => rt.runQuery("payStatements:forPayRun", { societyId, payRunId: "payRuns_april" })), !opens, `${role}: pay statements`);
  assert.equal(await refused(() => rt.runQuery("payrollSelfService:runStatements", { societyId, calculationId: "payrollCalculations_draft" })), !opens, `${role}: a run's statement deliveries`);
  if (!opens) await assert.rejects(() => rt.runQuery("payrollSelfService:runStatements", { societyId, calculationId: "payrollCalculations_draft" }), /employees:/, `${role}: statement deliveries need payroll-record access`);
  assert.equal(await refused(() => rt.runQuery("payrollSelfService:publishedT4Copies", { societyId, year: 2025 })), !opens, `${role}: T4 employee copies`);
  assert.equal(await refused(() => rt.runQuery("payrollSelfService:pendingRequests", { societyId })), !opens, `${role}: pay-page requests`);
  row("pay statements, T4 copies, deliveries", opens);

  /* "Needs you": counts only, and payroll counts only with employee access. */
  const needs = await rt.runQuery("financeHome:needsYou", { societyId }) as { counts?: Record<string, unknown> } & Record<string, unknown>;
  assert.equal(namesSomeone(needs), false, `${role}: Needs you names no one`);
  const counts = (needs.counts ?? needs) as Record<string, unknown>;
  assert.equal("payrollDrafts" in counts, sees, `${role}: payroll counts in Needs you`);
  row("financeHome:needsYou (counts)", false);

  /* The books change log. */
  const log = await rt.runQuery("ledgerChanges:recent", { societyId });
  assert.equal(namesSomeone(log), false, `${role}: the change log names no one`);
}

/* Writes: without employee access, per-person detail can't be replaced, removed or written. */
for (const role of ["Bookkeeper"] as const) {
  const rt = runtimes[role];
  await assert.rejects(() => rt.runMutation("payroll:savePayRun", { id: "payRuns_april", societyId, periodStart: "2026-04-01", periodEnd: "2026-04-15", payDate: "2026-04-17", clearLines: true, ...sum(aprilLines) }), (error: Error) => error.message === PAYROLL_PEOPLE_WRITE_REFUSAL, `${role} can't replace employee lines with totals`);
  await assert.rejects(() => rt.runMutation("payroll:savePayRun", { id: "payRuns_april", societyId, periodStart: "2026-04-01", periodEnd: "2026-04-15", payDate: "2026-04-17", lines: [aprilLines[0]] }), (error: Error) => error.message === PAYROLL_PEOPLE_WRITE_REFUSAL, `${role} can't overwrite employee lines`);
  // Notes on a detailed run, with its totals untouched, still save.
  await rt.runMutation("payroll:savePayRun", { id: "payRuns_april", societyId, periodStart: "2026-04-01", periodEnd: "2026-04-15", payDate: "2026-04-17", notes: "Checked against the bank" });
  assert.equal((await db.get("payRuns_april", "payRuns") as { lines?: unknown[] } | null)?.lines?.length, 2, "the employee lines are kept");
  // A totals-only run is theirs to edit.
  await rt.runMutation("payroll:savePayRun", { id: "payRuns_totals", societyId, periodStart: "2026-03-16", periodEnd: "2026-03-31", payDate: "2026-03-31", ...sum(aprilLines), grossCents: sum(aprilLines).grossCents, notes: "Totals" });
  for (const [name, args] of [
    ["payroll:generateSlips", { societyId, year: 2026 }],
    ["payroll:saveSlip", { societyId, year: 2026, slipType: "T4", recipientName: "Someone", employmentIncomeCents: 1, cppCents: 0, eiCents: 0, incomeTaxCents: 0, status: "draft" }],
    ["payroll:removeSlip", { id: "payrollSlips_avery" }],
    ["payroll:saveRoe", { societyId, employeeName: "Someone", lastDayPaid: "2026-04-15" }],
    ["payroll:removeRoe", { id: "recordsOfEmployment_blake" }],
  ] as const) {
    await assert.rejects(() => rt.runMutation(name, args), (error: Error) => error.message === PAYROLL_PEOPLE_WRITE_REFUSAL, `${role}: ${name} needs employee access`);
  }
}

/* Journals posted from payroll: no names, no per-person lines. */
// An entered run, posted by the owner, then read by an accountant.
const posting = await runtimes.Accountant.runQuery("payroll:registerRunPosting", { societyId, id: "payRuns_april" }) as { lines: unknown[] };
assert.equal(namesSomeone(posting), false, "the posting preview names no one");
const entryId = await runtimes.Owner.runMutation("payroll:postRegisterRun", { societyId, id: "payRuns_april" }) as string;
const entry = await db.get(entryId, "journalEntries") as { memo?: string } | null;
const lines = await db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).collect();
assert.ok(entry && !namesSomeone(entry.memo) && !namesSomeone(lines), "a register run's journal names no one");
// A calculated run with two employees: one line per account and side, summed.
const employee = (employeeId: string, employeeName: string, cash: number) => ({
  employeeId, employeeName, priorVacationLiabilityReleasedCents: 0,
  deductions: { netCashCents: cash - 900, cppEmployeeCents: 300, cpp2EmployeeCents: 0, eiEmployeeCents: 100, incomeTaxCents: 500, totalDeductionsCents: 900, cppEmployerCents: 300, cpp2EmployerCents: 0, eiEmployerCents: 140, input: { deductions: {} } },
  employerCosts: { vacationAccrualCents: 40, workSafeCents: 20, ehtCents: 0, benefitsCents: 0, pensionCents: 0 },
  allocations: [{ amounts: { cashRemunerationCents: cash, vacationLiabilityReleasedCents: 0, employerCppCents: 300, employerEiCents: 140 } }],
});
const preview = { employees: [employee("employees_avery", NAMES[0], 5000), employee("employees_blake", NAMES[1], 3000)] } as unknown as PayrollCalculationPreview;
const accrual = payrollAccrualAmounts(preview);
assert.equal(namesSomeone(accrual), false, "a calculated run's accrual journal names no one");
const keys = accrual.map((amount) => `${amount.role}:${amount.side}`);
assert.equal(new Set(keys).size, keys.length, "one line per account and side: no per-person lines");
assert.equal(accrual.find((amount) => amount.role === "wagesExpenseAccountId")?.amountCents, 8000, "wages are the run total");
assert.equal(accrual.find((amount) => amount.role === "netPayLiabilityAccountId")?.amountCents, 8000 - 1800, "net pay payable is the run total");
const merged = mergePayrollLedgerLines([{ accountId: "w", amountCents: 5000, side: "debit" as const, description: "Cash wages" }, { accountId: "w", amountCents: 3000, side: "debit" as const, description: "Cash wages" }, { accountId: "n", amountCents: 4100, side: "credit" as const }], (l) => l.accountId);
assert.deepEqual(merged.map((l) => [l.accountId, l.amountCents]), [["w", 8000], ["n", 4100]], "cash-basis wage lines are summed per account");

/* The year-end hand-off pack: the books as an accountant downloads them. */
const pack = await runtimes.Accountant.runQuery("yearEndClose:handoffPack", { societyId, fiscalYear: "2026" });
assert.ok(JSON.stringify(pack).includes("Payroll Apr"), "the hand-off pack carries the payroll journal");
assert.equal(namesSomeone(pack), false, "the hand-off pack names no employee");
summary.push("Accountant  yearEndClose:handoffPack                       totals only / refused");

Date.now = realNow;
if (process.env.VERBOSE) console.log(summary.join("\n"));
console.log(`payroll people access: per-person payroll figures only with employee access, for ${ROLES.length} roles and every payroll read`);
