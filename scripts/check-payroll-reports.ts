/**
 * Period payroll reports (shared/payrollReports.ts) on sample pay runs:
 * - the register's totals equal the sum of the runs, by run and by employee,
 *   including runs entered as totals and lines that don't add up;
 * - the summary equals the T4 figures the slips are prepared from
 *   (slipTotalsFromPayRuns), and the tie-out flags a slip that differs;
 * - source deductions equal each run's amount to remit and compare with the
 *   remittance recorded for the period;
 * - employer costs add EHT, WorkSafeBC, vacation and benefits where known;
 * - the roster and the period presets.
 */
import assert from "node:assert/strict";
import { remittableCents, slipTotalsFromPayRuns } from "../shared/businessRegisters";
import {
  buildEmployeeRoster,
  buildEmployerCostReport,
  buildPayrollRegister,
  buildPayrollSummary,
  buildSourceDeductionsReport,
  payrollMonthlyCost,
  payrollReportRange,
  payrollReportTextRows,
  payrollSummaryEntries,
  payrollT4TieOut,
  wholeCalendarYear,
  type PayrollCalculationCosts,
  type PayrollReportRun,
} from "../shared/payrollReports";

type Line = NonNullable<PayrollReportRun["lines"]>[number];
function line(employeeId: string, employeeName: string, gross: number, cpp: number, ei: number, tax: number, extra: Partial<Line> = {}): Line {
  const cpp2 = extra.cpp2EmployeeCents ?? 0, other = extra.otherDeductionsCents ?? 0;
  return {
    employeeId,
    employeeName,
    grossCents: gross,
    cppEmployeeCents: cpp,
    eiEmployeeCents: ei,
    incomeTaxCents: tax,
    netCents: gross - cpp - cpp2 - ei - tax - other,
    cppEmployerCents: cpp,
    cpp2EmployerCents: cpp2,
    eiEmployerCents: Math.round(ei * 1.4),
    ...extra,
  };
}
function run(id: string, payDate: string, lines: Line[], extra: Partial<PayrollReportRun> = {}): PayrollReportRun {
  const sum = (key: keyof Line) => lines.reduce((total, row) => total + Number(row[key] ?? 0), 0);
  return {
    _id: id,
    periodStart: `${payDate.slice(0, 8)}01`,
    periodEnd: `${payDate.slice(0, 8)}14`,
    payDate,
    source: "manual",
    grossCents: sum("grossCents"),
    cppEmployeeCents: sum("cppEmployeeCents"),
    cpp2EmployeeCents: sum("cpp2EmployeeCents"),
    eiEmployeeCents: sum("eiEmployeeCents"),
    incomeTaxCents: sum("incomeTaxCents"),
    otherDeductionsCents: sum("otherDeductionsCents"),
    netCents: sum("netCents"),
    cppEmployerCents: sum("cppEmployerCents"),
    cpp2EmployerCents: sum("cpp2EmployerCents"),
    eiEmployerCents: sum("eiEmployerCents"),
    lines,
    ...extra,
  };
}

const january = run("run-jan", "2026-01-20", [
  line("emp-a", "Avery Editor", 250000, 13500, 4100, 30000, { cpp2EmployeeCents: 0, otherDeductionsCents: 1500, vacationAccruedCents: 10000 }),
  line("emp-b", "Blake Writer", 120000, 6200, 1970, 9000, { vacationAccruedCents: 4800 }),
], { calculationId: "calc-jan" });
const february = run("run-feb", "2026-02-20", [
  line("emp-a", "Avery Editor", 250000, 13500, 4100, 30000, { otherDeductionsCents: 1500 }),
  line("emp-b", "Blake Writer", 100000, 5200, 1640, 7000),
]);
// Lines that leave part of the run unassigned: the run total is $50 more gross than its lines.
const februaryExtra = { ...february, _id: "run-feb-2", payDate: "2026-02-27", grossCents: february.grossCents + 5000, netCents: february.netCents + 5000 };
// Totals only: an entered run with no employee lines.
const march = run("run-mar", "2026-03-20", [], { grossCents: 80000, cppEmployeeCents: 4000, eiEmployeeCents: 1300, incomeTaxCents: 6000, netCents: 68700, cppEmployerCents: 4000, eiEmployerCents: 1820 });
// A provider run whose slips and remittances the provider handled.
const providerRun = run("run-wave", "2026-04-20", [line("emp-c", "Casey Designer", 90000, 4500, 1500, 5000)], { source: "import", providerName: "Wave", providerHandles: { remittances: true, slips: true } });
// Outside the year.
const lastYear = run("run-2025", "2025-12-19", [line("emp-a", "Avery Editor", 240000, 13000, 3900, 29000)]);
const runs = [january, february, februaryExtra, march, providerRun, lastYear];
const year2026 = { from: "2026-01-01", to: "2026-12-31" };
const inYear = runs.filter((row) => row.payDate.startsWith("2026"));

/* register */
const sumRuns = (key: keyof PayrollReportRun) => inYear.reduce((total, row) => total + Number(row[key] ?? 0), 0);
for (const groupBy of ["run", "employee"] as const) {
  const register = buildPayrollRegister(runs, year2026, groupBy);
  for (const key of ["grossCents", "cppEmployeeCents", "cpp2EmployeeCents", "eiEmployeeCents", "incomeTaxCents", "otherDeductionsCents", "netCents", "eiEmployerCents"] as const)
    assert.equal(register.totals[key], sumRuns(key), `register by ${groupBy}: ${key} equals the sum of the runs`);
  assert.equal(register.totals.employerCppCents, sumRuns("cppEmployerCents") + sumRuns("cpp2EmployerCents"));
  const totalRow = register.rows.at(-1)!;
  assert.equal(totalRow.kind, "total");
  assert.equal(totalRow.cells.grossCents, sumRuns("grossCents"), "the total row shows the grand total");
  assert.ok(register.rows.some((row) => row.cells.label === "Not assigned to an employee"), "unassigned amounts are shown, not dropped");
}
const byRun = buildPayrollRegister(runs, year2026, "run");
assert.equal(byRun.rows.filter((row) => row.kind === "section").length, inYear.length, "one section per run in the range");
const febSubtotal = byRun.rows.find((row) => row.key === "run:run-feb-2:total")!;
assert.equal(febSubtotal.cells.grossCents, februaryExtra.grossCents, "a run's subtotal is the run's own total");
const byEmployee = buildPayrollRegister(runs, year2026, "employee");
const avery = byEmployee.rows.find((row) => row.key === "employee:id:emp-a:total")!;
assert.equal(avery.cells.grossCents, 750000, "Avery's three 2026 runs");

/* summary and T4 */
const t4Basis = slipTotalsFromPayRuns(runs, 2026);
const t4Entries = payrollSummaryEntries(runs, year2026, { excludeProviderFiledSlips: true });
assert.equal(t4Entries.length, t4Basis.size, "same employees as the T4 slips");
for (const entry of t4Entries) {
  const slip = t4Basis.get(entry.key)!;
  assert.ok(slip, `${entry.name} has T4 figures`);
  assert.equal(entry.employmentIncomeCents, slip.employmentIncomeCents, `${entry.name}: box 14`);
  assert.equal(entry.cppCents, slip.cppCents, `${entry.name}: box 16`);
  assert.equal(entry.cpp2Cents, slip.cpp2Cents, `${entry.name}: box 16A`);
  assert.equal(entry.eiCents, slip.eiCents, `${entry.name}: box 18`);
  assert.equal(entry.incomeTaxCents, slip.incomeTaxCents, `${entry.name}: box 22`);
}
const slips = [
  { year: 2026, slipType: "T4", employeeId: "emp-a", recipientName: "Avery Editor", ...pick(t4Basis.get("id:emp-a")!) },
  { year: 2026, slipType: "T4", employeeId: "emp-b", recipientName: "Blake Writer", ...pick(t4Basis.get("id:emp-b")!), incomeTaxCents: t4Basis.get("id:emp-b")!.incomeTaxCents - 100 },
];
function pick(entry: { employmentIncomeCents: number; cppCents: number; cpp2Cents: number; eiCents: number; incomeTaxCents: number }) {
  return { employmentIncomeCents: entry.employmentIncomeCents, cppCents: entry.cppCents, cpp2Cents: entry.cpp2Cents, eiCents: entry.eiCents, incomeTaxCents: entry.incomeTaxCents };
}
const tie = payrollT4TieOut(runs, 2026, slips);
assert.equal(tie.find((row) => row.name === "Avery Editor")!.differs, false, "a matching slip ties out");
const blake = tie.find((row) => row.name === "Blake Writer")!;
assert.equal(blake.differs, true, "a slip $1 short is flagged");
assert.equal(blake.difference.incomeTaxCents, 100);
const summary = buildPayrollSummary(runs, year2026, slips);
assert.equal(wholeCalendarYear(year2026), 2026);
const summaryTotal = summary.rows.find((row) => row.key === "total")!;
const allLines = inYear.flatMap((row) => row.lines ?? []);
assert.equal(summaryTotal.cells.employmentIncomeCents, allLines.reduce((total, row) => total + (row.grossCents ?? 0), 0), "summary total = every employee line in the range");
assert.ok(summary.rows.some((row) => row.key === "t4:id:emp-b:difference"), "the summary shows the slip difference");
assert.ok(summary.notes.some((note) => note.includes("entered as totals")), "totals-only runs are explained");
assert.ok(summary.notes.some((note) => note.includes("provider")), "provider-filed runs are explained");
const providerFree = runs.filter((row) => !row.providerHandles);
const plain = payrollSummaryEntries(providerFree, year2026);
for (const entry of plain) assert.equal(entry.employmentIncomeCents, slipTotalsFromPayRuns(providerFree, 2026).get(entry.key)!.employmentIncomeCents, "without provider runs the summary equals the T4 figures directly");
assert.equal(buildPayrollSummary(runs, { from: "2026-01-01", to: "2026-06-30" }).rows.some((row) => row.key === "t4"), false, "the T4 comparison is for whole calendar years only");

/* source deductions */
const remitted = inYear.filter((row) => !row.providerHandles);
const deductionsByRun = buildSourceDeductionsReport(runs, [], year2026, "run");
assert.equal(deductionsByRun.totals.remittableCents, remitted.reduce((total, row) => total + remittableCents(row), 0), "total to remit = the runs' remittable amounts");
assert.equal(deductionsByRun.rows.filter((row) => row.kind === "data").length, remitted.length, "provider-remitted runs are left out");
for (const row of deductionsByRun.rows.filter((entry) => entry.kind === "data")) {
  const parts = ["cppEmployeeCents", "cppEmployerCents", "cpp2EmployeeCents", "cpp2EmployerCents", "eiEmployeeCents", "eiEmployerCents", "incomeTaxCents"].reduce((total, key) => total + Number(row.cells[key] ?? 0), 0);
  assert.equal(row.cells.remittableCents, parts, "each row's total is its parts");
}
const february2026Due = remittableCents(february) + remittableCents(februaryExtra);
const remittances = [
  { periodStart: "2026-01-01", periodEnd: "2026-01-31", dueDate: "2026-02-17", amountDueCents: remittableCents(january), paidCents: remittableCents(january) },
  { periodStart: "2026-02-01", periodEnd: "2026-02-28", dueDate: "2026-03-16", amountDueCents: february2026Due - 250, paidCents: 0 },
];
const byPeriod = buildSourceDeductionsReport(runs, remittances, year2026, "period");
const janPeriod = byPeriod.rows.find((row) => row.key === "period:2026-01-01:2026-01-31")!;
assert.equal(janPeriod.cells.differenceCents, 0, "January ties to its remittance");
const febPeriod = byPeriod.rows.find((row) => row.key === "period:2026-02-01:2026-02-28")!;
assert.equal(febPeriod.cells.remittableCents, february2026Due, "two February runs in one remitting period");
assert.equal(febPeriod.cells.differenceCents, 250, "a remittance $2.50 short shows the difference");
const marPeriod = byPeriod.rows.find((row) => row.key === "period:2026-03-01:2026-03-31")!;
assert.equal(marPeriod.cells.recordedDueCents, null, "a month without a remittance is still listed");
assert.equal(byPeriod.totals.remittableCents, deductionsByRun.totals.remittableCents, "periods and runs give the same total");

/* employer costs */
const costs = new Map<string, PayrollCalculationCosts>([["calc-jan", { ehtCents: 0, workSafeCents: 1100, vacationAccrualCents: 14800, benefitsCents: 3000, pensionCents: 2000 }]]);
const employer = buildEmployerCostReport(runs, costs, year2026);
const janCost = employer.rows.find((row) => row.key === "run:run-jan")!;
assert.equal(janCost.cells.totalCents, january.grossCents + january.cppEmployerCents + (january.cpp2EmployerCents ?? 0) + january.eiEmployerCents + 1100 + 14800 + 5000, "a calculated run adds WorkSafeBC, vacation and benefits");
const febCost = employer.rows.find((row) => row.key === "run:run-feb")!;
assert.equal(febCost.cells.workSafeCents, null, "an entered run shows WorkSafeBC as unknown, not zero");
assert.equal(employer.totals.grossCents, sumRuns("grossCents"));
assert.ok(employer.notes.length === 1, "unknown employer costs are explained");

/* roster */
const roster = buildEmployeeRoster(
  [
    { _id: "emp-a", firstName: "Avery", lastName: "Editor", role: "Editor", employmentType: "FullTime", startDate: "2024-09-01", annualSalaryCents: 6000000 },
    { _id: "emp-b", firstName: "Blake", lastName: "Writer", role: "Writer", employmentType: "PartTime", startDate: "2026-01-05", endDate: "2026-02-28", hourlyWageCents: 2500 },
    { _id: "emp-d", firstName: "Dana", lastName: "Former", role: "Writer", employmentType: "Casual", startDate: "2023-01-01", endDate: "2025-06-30" },
  ],
  runs,
  year2026,
  [{ employeeId: "emp-a", effectiveFrom: "2026-07-01", compensation: "annual", rateCents: 6300000 }],
);
const rosterRows = roster.rows.filter((row) => row.kind === "data");
assert.deepEqual(rosterRows.map((row) => row.cells.label), ["Avery Editor", "Blake Writer"], "people employed in the period; a former employee is left out");
assert.equal(rosterRows[0].cells.rateChanges, 1);
assert.equal(rosterRows[0].cells.rate, "$63,000.00 a year");
assert.equal(rosterRows[1].cells.change, "Hired and ended");
assert.equal(rosterRows[1].cells.type, "Part-time");
assert.equal(rosterRows[0].cells.grossCents, 750000);

/* presets */
assert.deepEqual(payrollReportRange("this-month", "2026-02-10"), { from: "2026-02-01", to: "2026-02-28" });
assert.deepEqual(payrollReportRange("last-month", "2026-01-10"), { from: "2025-12-01", to: "2025-12-31" });
assert.deepEqual(payrollReportRange("this-quarter", "2026-05-10"), { from: "2026-04-01", to: "2026-06-30" });
assert.deepEqual(payrollReportRange("last-quarter", "2026-02-10"), { from: "2025-10-01", to: "2025-12-31" });
assert.deepEqual(payrollReportRange("ytd", "2026-05-10"), { from: "2026-01-01", to: "2026-05-10" });
assert.deepEqual(payrollReportRange("last-year", "2026-05-10"), { from: "2025-01-01", to: "2025-12-31" });

/* CSV text */
const text = payrollReportTextRows(byRun);
assert.equal(text[3][0], "Employee / pay run", "header after the title lines");
assert.ok(text.some((cells) => cells[0] === "Total" && cells[1] === (sumRuns("grossCents") / 100).toFixed(2)), "money is written in dollars");

console.log("payroll reports: register, summary/T4, source deductions, employer costs, roster and presets ok");

/* payroll home chart */
{
  const months = payrollMonthlyCost(runs, "2026-03-25");
  assert.equal(months.length, 12);
  assert.equal(months[0].month, "2025-04");
  assert.equal(months[11].month, "2026-03");
  const feb = months.find((entry) => entry.month === "2026-02")!;
  assert.equal(feb.runs, 2);
  assert.equal(feb.totalCents, [february, februaryExtra].reduce((total, row) => total + row.grossCents + row.cppEmployerCents + (row.cpp2EmployerCents ?? 0) + row.eiEmployerCents, 0));
  assert.equal(months.find((entry) => entry.month === "2025-12")!.runs, 1, "last year's December run is in the window");
  assert.equal(payrollMonthlyCost(runs, "2026-03-19").find((entry) => entry.month === "2026-03")!.runs, 0, "a run after today isn't counted yet");
  console.log("payroll home chart: monthly cost ok");
}
