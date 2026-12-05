/**
 * Recurring earnings and deductions (shared/payrollRecurring.ts) flow through
 * the one existing payroll calculation. Worked examples, with the expected
 * numbers derived by hand in the comments, on both local runtimes.
 *
 * Setting for the hand calculations: British Columbia, 2026 January rule
 * edition (pay dates before July), semimonthly pay (P = 24), Option 1,
 * basic TD1 claims, hourly $25.00, 10 days × 8 hours = 80 hours = $2,000.00
 * regular pay, vacation accrued (not paid each cheque). Rates (from
 * shared/payrollRates/reviewed-2026.json): CPP 5.95% with a $3,500 yearly
 * exemption ($3,500 / 24 = $145.83 a pay, truncated), EI 1.63%, federal
 * 14% and BC 5.06% in the first brackets, the BC tax reduction ending at
 * $41,722 of income.
 *
 *   CPP  = 5.95% × ($2,000.00 − $145.83) = 5.95% × $1,854.17 = $110.32
 *   EI   = 1.63% × $2,000.00                                  = $32.60
 *
 * The existing payroll checks (test:payroll, test:payroll-calculation,
 * test:payroll-controls, test:payroll-review-reports, test:payroll-operations)
 * run unchanged beside this one: they show that employees with no recurring
 * items calculate exactly as before.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { LocalStoreDb, MemoryRowStore } from "../shared/portable/localRowStore";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import type {
  CalculationInput,
  EmployeeProfileFields,
  EmployerSettingsFields,
  PayrollCalculatedEmployee,
  PayrollCalculationPreview,
} from "../shared/payrollCalculation";
import { emptyPayrollYtd } from "../shared/payrollDeductions";
import {
  cleanPayrollRecurringItem,
  payrollRecurringSize,
  payrollRecurringStatus,
  payrollRecurringTaken,
  type PayrollRecurringItemFields,
} from "../shared/payrollRecurring";
import { payrollStatementReport } from "../shared/payrollReporting";
import * as payroll from "../shared/functions/payrollCalculation";
import { assertStoredTotalsIntact, buildStoredTotals, withLedgerWriter } from "./rollup-probe";

const societyId = "recurring_org", ownerId = "recurring_owner";
const AVERY = "emp_avery", BLAKE = "emp_blake", CASEY = "emp_casey";
const principal = { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "recurring-owner", issuer: "https://recurring.test", userId: ownerId, societyId } as const;
const accounts = [["wages", "Expense"], ["employer_cost", "Expense"], ["netpay", "Liability"], ["deductions", "Liability"], ["benefits", "Liability"], ["bank", "Bank"]].map(([id, accountType]) => ({
  _id: id, societyId, name: id, accountType, currency: "CAD", connectionId: "connection", externalId: id, balanceCents: 0, isRestricted: false,
}));
const employee = (_id: string, firstName: string) => ({ _id, societyId, firstName, lastName: "Sample", role: "Coordinator", startDate: "2025-02-01", birthDate: "1990-05-05", employmentType: "PartTime" });
const seed = {
  societies: [{ _id: societyId, name: "Recurring payroll test", jurisdictionCode: "CA-BC" }, { _id: "foreign", name: "Elsewhere" }],
  users: [
    { _id: ownerId, societyId, role: "Owner", status: "Active", authSubject: principal.subject, authIssuer: principal.issuer },
  ],
  employees: [employee(AVERY, "Avery"), employee(BLAKE, "Blake"), employee(CASEY, "Casey"), { _id: "foreign_employee", societyId: "foreign", firstName: "Elsewhere", lastName: "Person" }],
  financialAccounts: accounts,
  payrollSettings: [{ _id: "settings", societyId, remitterType: "regular", payrollAccountNumber: "123456789RP0001", updatedAtISO: "2026-01-01T00:00:00Z" }],
};
const employer: EmployerSettingsFields = {
  year: 2026,
  payFrequency: "semimonthly",
  payDates: Array.from({ length: 12 }, (_, i) => [`2026-${String(i + 1).padStart(2, "0")}-15`, new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10)]).flat(),
  eiEmployerMultiplier: 1.4,
  ehtEmployerClass: "ordinary",
  ehtOpeningRemunerationCents: 0,
  ehtOpeningThroughDate: "2025-12-31",
  ehtOpeningConfirmed: true,
  ehtOpeningSourceReference: "Confirmed zero same-employer year opening",
  ehtOpeningRepresentedPayRunIds: [],
  ehtAssociated: false,
  ehtPermanentEstablishmentDays: 365,
  workSafeRatePer100Dollars: 1.2,
  workSafeAssessableLimitCents: 12750000,
  workSafeClassificationCode: "reviewed",
  workSafeRateEvidence: "Actual reviewed annual net rate",
  employerBenefitsCentsPerPay: 0,
  employerPensionPercent: 0,
  ledger: { wagesExpenseAccountId: "wages", employerExpenseAccountId: "employer_cost", netPayLiabilityAccountId: "netpay", deductionsLiabilityAccountId: "deductions", benefitsLiabilityAccountId: "benefits" },
};
const profile: EmployeeProfileFields = {
  effectiveFrom: "2025-01-01", provinceOfEmployment: "BC", employmentKind: "ordinary", compensation: "hourly", rateCents: 2500,
  normalWeeklyMinutes: 2400, averageWeeklyMinutes: 2400, policy: "ordinary_bc", restPeriodsConfirmed: true,
  historyCompleteFrom: "2025-01-01", historyCompleteThrough: "2026-12-31", ytdConfirmed: true, vacationMode: "accrue",
  td1: { confirmed: true, declarationReference: "Employer recorded signed current TD1" }, cpp: { exempt: false }, eiExempt: false,
};
const run = (employeeIds: string[], periodStart: string, periodEnd: string, payDate = periodEnd, extra: Partial<CalculationInput> = {}): CalculationInput => ({
  periodStart, periodEnd, payDate, runType: "regular", employeeIds, method: "option1", ...extra,
});
// The ledger writer around the store, as both runtimes put it (it keeps the stored totals and numbers entries).
function tracked(db: PortableMutationCtx["db"]) {
  return withLedgerWriter({ db, principal, capabilities: makeCapabilities({}) } as PortableMutationCtx);
}
/** Weekdays between two dates, inclusive. */
function weekdays(from: string, to: string) {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const day = new Date(t);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10));
  }
  return days;
}
const one = (preview: PayrollCalculationPreview, id: string): PayrollCalculatedEmployee => preview.employees.find((row) => row.employeeId === id)!;
const statutory = (e: PayrollCalculatedEmployee) => ({ cpp: e.deductions!.cppEmployeeCents, cpp2: e.deductions!.cpp2EmployeeCents, ei: e.deductions!.eiEmployeeCents });

// ------------------------------------------------------------ pure rules
{
  // A deduction that lowers tax can't be a percentage of net pay.
  assert.throws(() => cleanPayrollRecurringItem({ kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "percent", percentBps: 500, base: "net", paused: false }), /net pay depends on it/);
  assert.throws(() => cleanPayrollRecurringItem({ kind: "earning", name: "Stipend", earningCodeId: "code", method: "percent", percentBps: 500, base: "net", paused: false }), /Choose what the percentage is of/);
  assert.ok(cleanPayrollRecurringItem({ kind: "deduction", name: "Loan", deductionType: "otherCashCents", method: "percent", percentBps: 1000, base: "net", paused: false }));
  assert.throws(() => cleanPayrollRecurringItem({ kind: "deduction", name: "Dues", deductionType: "unionDuesCents", method: "fixed", amountCents: 100, courtOrdered: true, paused: false }), /court-ordered/);
  // Yearly limit resets in January: $250 a year, $100 a pay. December 2025
  // took $100 + $100 + $50 (the limit), so a December pay takes nothing;
  // January 2026 starts from zero and takes the full $100.
  const december = { annualLimitCents: 25000, applications: [
    { calculationId: "c1", payDate: "2025-11-30", amountCents: 10000 },
    { calculationId: "c2", payDate: "2025-12-15", amountCents: 10000 },
    { calculationId: "c3", payDate: "2025-12-31", amountCents: 5000 },
  ] };
  const item = { method: "fixed" as const, amountCents: 10000, annualLimitCents: 25000 };
  assert.deepEqual(payrollRecurringSize({ item, taken: payrollRecurringTaken(december, 2025) }), { calculatedCents: 10000, amountCents: 0, limitedBy: "annual" });
  assert.deepEqual(payrollRecurringSize({ item, taken: payrollRecurringTaken(december, 2026) }), { calculatedCents: 10000, amountCents: 10000 });
  // A reversal nets its run out of the totals.
  const reversed = { applications: [...december.applications, { calculationId: "c3", payDate: "2025-12-31", amountCents: -5000, reversal: true }] };
  assert.equal(payrollRecurringTaken(reversed, 2025).yearCents, 20000);
  assert.equal(payrollRecurringTaken(reversed, 2025).runs, 2);
  // Status: ended beats complete beats paused beats not started.
  assert.equal(payrollRecurringStatus({ paused: false, endDate: "2026-05-10" }, "2026-06-01", { totalCents: 0 }), "ended");
  assert.equal(payrollRecurringStatus({ paused: true, totalCapCents: 100 }, "2026-06-01", { totalCents: 100 }), "complete");
  assert.equal(payrollRecurringStatus({ paused: true }, "2026-06-01", { totalCents: 0 }), "paused");
  assert.equal(payrollRecurringStatus({ paused: false, startDate: "2026-07-01" }, "2026-06-01", { totalCents: 0 }), "not_started");
  // 5.25% of $1,234.56 = $64.8144, rounded half up to $64.81; min $70 lifts it.
  assert.deepEqual(payrollRecurringSize({ item: { method: "percent", percentBps: 525 }, baseCents: 123456, taken: { totalCents: 0, yearCents: 0 } }), { calculatedCents: 6481, amountCents: 6481 });
  assert.deepEqual(payrollRecurringSize({ item: { method: "percent", percentBps: 525, minPerPayCents: 7000 }, baseCents: 123456, taken: { totalCents: 0, yearCents: 0 } }), { calculatedCents: 7000, amountCents: 7000, limitedBy: "minimum" });
}

for (const runtime of ["memory", "indexed-local"] as const) {
  const db = runtime === "memory" ? new MemoryDb({ seed: structuredClone(seed) }) : new LocalStoreDb(new MemoryRowStore(structuredClone(seed), { indexed: true }));
  const invoke = <T>(fn: (ctx: PortableMutationCtx) => Promise<T>) => db.transaction(() => fn(tracked(db)));
  const preview = (input: CalculationInput) => payroll.previewPortable(tracked(db), { societyId, input });
  const items = (employeeId: string) => payroll.recurringItemsPortable(tracked(db), { societyId, employeeId });
  const save = (employeeId: string, fields: PayrollRecurringItemFields, id?: string) => invoke((ctx) => payroll.saveRecurringItemPortable(ctx, { societyId, employeeId, fields, ...(id ? { id } : {}) }));
  await invoke((ctx) => payroll.saveEmployerSettingsPortable(ctx, { societyId, fields: employer }));
  const zero = emptyPayrollYtd();
  for (const key of ["regularFederalTaxCents", "regularProvincialTaxCents", "bonusFederalTaxCents", "bonusProvincialTaxCents"] as const) delete zero[key];
  for (const employeeId of [AVERY, BLAKE, CASEY]) {
    await invoke((ctx) => payroll.saveProfilePortable(ctx, { societyId, employeeId, fields: profile }));
    await invoke((ctx) => payroll.saveOpeningBalancePortable(ctx, { societyId, employeeId, fields: {
      year: 2026, coveredThroughDate: "2025-12-31", sameEmployerConfirmed: true, ytd: zero, insurableHours: 0, cashPaidCents: 0, netPaidCents: 0,
      vacationBalanceCents: 0, workSafeAssessableCents: 0, sickPaidDaysUsed: 0, sickUnpaidDaysUsed: 0, sourceReference: "Confirmed zero opening",
      representedPayRunIds: [], provinceOfEmployment: "BC", employerCppCents: 0, employerCpp2Cents: 0,
    } }));
  }
  const work = async (employeeId: string, dates: string[], minutes = 480) => {
    for (const date of dates)
      await invoke((ctx) => payroll.saveWorkDayPortable(ctx, { societyId, employeeId, fields: { date, minutes, historicalNonOvertimeWagesCents: minutes * 2500 / 60, workedOrEarned: true } }));
  };
  // Avery: 10 days of 8 hours in 1–15 May and in 16–31 January.
  await work(AVERY, weekdays("2026-05-04", "2026-05-15"));
  await work(AVERY, weekdays("2026-01-19", "2026-01-30"));
  const allowanceCode = await invoke((ctx) => payroll.saveEarningCodePortable(ctx, { societyId, fields: {
    code: "ALLOW", name: "Transit allowance", paymentKind: "other",
    classifications: { cash: true, taxable: true, pensionable: true, insurable: true, vacationable: false, eht: true, workSafe: false },
    classificationEvidence: "Taxable cash allowance (CRA T4130)", active: true,
  } }));
  const may = run([AVERY], "2026-05-01", "2026-05-15");
  // The stored totals exist before any pay run posts: every posting below must keep them equal to the journal.
  const entriesBefore = await invoke((ctx) => buildStoredTotals(ctx, societyId));

  // ---------------------------------------------------- no recurring items
  const plain = await preview(may);
  assert.deepEqual(plain.blockers, [], `${runtime}: ${plain.blockers.join("; ")}`);
  const base = one(plain, AVERY);
  assert.equal(base.recurring, undefined, "no recurring items: nothing added to the result");
  assert.equal(base.earnings.bases.taxableCents, 200000);
  assert.equal(base.deductions!.cppEmployeeCents, 11032, "CPP = 5.95% × $1,854.17");
  assert.equal(base.deductions!.eiEmployeeCents, 3260, "EI = 1.63% × $2,000.00");
  // Income tax by hand (T4127 Option 1):
  //   F5A (enhanced CPP deduction) = $110.32 × 1.00/5.95 = $18.54
  //   A = 24 × ($2,000.00 − $18.54) = $47,555.04
  //   K1 = 14% × $16,452 = $2,303.28; K4 = 14% × $1,501 = $210.14
  //   K2 = 14% × (24 × $110.32 × 4.95/5.95 + 24 × $32.60) = 14% × ($2,202.69 + $782.40) = $417.91
  //   federal = (14% × A − K1 − K2 − K4) / 24 = ($6,657.71 − $2,931.33) / 24 = $155.27
  //   K1P = 5.06% × $13,216 = $668.73; K2P = 5.06% × $2,985.09 = $151.05; BC reduction is nil above $41,722
  //   BC = (5.06% × A − K1P − K2P) / 24 = ($2,406.29 − $819.78) / 24 = $66.10
  //   income tax = $155.27 + $66.10 = $221.37
  assert.equal(base.deductions!.federalTaxCents, 15527, "federal tax on $2,000.00");
  assert.equal(base.deductions!.provincialTaxCents, 6610, "BC tax on $2,000.00");
  assert.equal(base.deductions!.incomeTaxCents, 22137, "income tax on $2,000.00");
  assert.deepEqual(base.statement!.otherDeductions, [], "no other deductions line");

  // ---- 1. A percentage-of-gross RRSP lowers income tax only.
  // 5% of gross $2,000.00 = $100.00 a pay, so A falls by 24 × $100 = $2,400.
  // Both incomes stay in the first brackets and above the BC reduction, and
  // CPP and EI (so K2) don't move, so the tax falls by exactly
  //   federal 14% × $2,400 / 24 = $14.00, BC 5.06% × $2,400 / 24 = $5.06: $19.06.
  const rrsp = await save(AVERY, { kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "percent", percentBps: 500, base: "gross", paused: false });
  const withRrsp = one(await preview(may), AVERY);
  assert.deepEqual(withRrsp.blockers, []);
  assert.deepEqual(statutory(withRrsp), statutory(base), "CPP and EI unchanged");
  assert.equal(base.deductions!.incomeTaxCents - withRrsp.deductions!.incomeTaxCents, 1906, "income tax falls by $19.06");
  const rrspLine = withRrsp.recurring!.find((row) => row.itemId === rrsp)!;
  assert.equal(rrspLine.amountCents, 10000);
  assert.equal(rrspLine.baseCents, 200000, "5% of gross $2,000.00");
  assert.equal(withRrsp.deductions!.input.deductions?.registeredPlanCents, 10000, "posted to the registered plan payable");
  // Net = $2,000 − $110.32 − $32.60 − tax − $100.
  assert.equal(withRrsp.deductions!.netCashCents, 200000 - 11032 - 3260 - withRrsp.deductions!.incomeTaxCents - 10000);
  assert.deepEqual(withRrsp.statement!.otherDeductions, [{ label: "Group RRSP", amountCents: 10000, yearToDateCents: 10000 }]);
  const report = payrollStatementReport(withRrsp.statement!, { audience: "employee" });
  const pay = report.sections!.find((section) => section.title === "Pay and employee deductions")!;
  assert.equal(pay.columns.at(-1)?.label, "Year to date");
  assert.deepEqual(pay.rows.find((row) => row.cells[0] === "Group RRSP")?.cells, ["Group RRSP", "$100.00", "$100.00"]);
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: rrsp, action: "pause" }));

  // ---- 2. A percentage-of-net loan repayment changes no statutory amount.
  // 10% of net after statutory deductions = 10% × ($2,000 − $110.32 − $32.60 − $221.37) = 10% × $1,635.71 = $163.571, rounded $163.57.
  const loan = await save(AVERY, { kind: "deduction", name: "Laptop loan", deductionType: "otherCashCents", method: "percent", percentBps: 1000, base: "net", paused: false });
  const withLoan = one(await preview(may), AVERY);
  assert.deepEqual(statutory(withLoan), statutory(base));
  assert.equal(withLoan.deductions!.incomeTaxCents, base.deductions!.incomeTaxCents, "income tax unchanged");
  const afterStatutory = 200000 - 11032 - 3260 - base.deductions!.incomeTaxCents;
  const loanLine = withLoan.recurring!.find((row) => row.itemId === loan)!;
  assert.equal(loanLine.baseCents, afterStatutory);
  assert.equal(loanLine.amountCents, Math.round(afterStatutory / 10));
  assert.equal(loanLine.amountCents, 16357, "10% of net");
  assert.equal(withLoan.deductions!.netCashCents, afterStatutory - loanLine.amountCents);
  assert.equal(withLoan.deductions!.input.deductions?.otherCashCents, loanLine.amountCents, "posted to other deductions payable");
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: loan, action: "pause" }));

  // ---- 3. A fixed taxable allowance matches entering it by hand on the run.
  // $150 of pensionable, insurable, taxable cash:
  //   CPP = 5.95% × ($2,150.00 − $145.83) = 5.95% × $2,004.17 = $119.25 (+$8.93)
  //   EI  = 1.63% × $2,150.00 = $35.045, rounded half up = $35.05 (+$2.45)
  const allowance = await save(AVERY, { kind: "earning", name: "Transit allowance", earningCodeId: allowanceCode, method: "fixed", amountCents: 15000, paused: false });
  const withAllowance = one(await preview(may), AVERY);
  assert.deepEqual(withAllowance.blockers, []);
  assert.equal(withAllowance.deductions!.cppEmployeeCents, 11925);
  assert.equal(withAllowance.deductions!.eiEmployeeCents, 3505);
  assert.ok(withAllowance.deductions!.incomeTaxCents > base.deductions!.incomeTaxCents, "income tax rises");
  const allowanceLine = withAllowance.earnings.lines.find((line) => line.label === "Transit allowance")!;
  assert.equal(allowanceLine.amountCents, 15000);
  assert.equal(withAllowance.statement!.earnings.find((line) => line.label === "Transit allowance")?.yearToDateCents, 15000);
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: allowance, action: "pause" }));
  const byHand = one(await preview({ ...may, adjustments: [{ employeeId: AVERY, earningCodeId: allowanceCode, date: "2026-05-15", amountCents: 15000, label: "Transit allowance" }] }), AVERY);
  for (const key of ["cppEmployeeCents", "cpp2EmployeeCents", "eiEmployeeCents", "incomeTaxCents", "netCashCents", "taxableGrossCents"] as const)
    assert.equal(withAllowance.deductions![key], byHand.deductions![key], `allowance ${key} matches the hand-entered one`);
  assert.equal(withAllowance.employerCosts!.totalEmployerCostCents, byHand.employerCosts!.totalEmployerCostCents);

  // ---- 6. An end date stops an item; 7. a paused item is skipped.
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: allowance, action: "resume" }));
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: allowance, action: "end", endDate: "2026-05-10" }));
  const afterEnd = one(await preview(may), AVERY);
  assert.equal(afterEnd.recurring, undefined, "the ended allowance and the paused RRSP and loan aren't applied");
  assert.equal(afterEnd.deductions!.incomeTaxCents, base.deductions!.incomeTaxCents);
  const listed = await items(AVERY);
  assert.deepEqual(listed.items.map((row) => [row.fields.name, row.status]), [["Group RRSP", "paused"], ["Laptop loan", "paused"], ["Transit allowance", "ended"]]);

  // ---- 9. A one-run override changes the run, never the profile.
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: rrsp, action: "resume" }));
  const before = (await items(AVERY)).items.find((row) => row._id === rrsp)!;
  const overridden = one(await preview({ ...may, recurringOverrides: [{ employeeId: AVERY, itemId: rrsp, action: "amount", amountCents: 2500, reason: "Employee asked for less this pay" }] }), AVERY);
  const overriddenLine = overridden.recurring!.find((row) => row.itemId === rrsp)!;
  assert.equal(overriddenLine.amountCents, 2500);
  assert.equal(overriddenLine.override?.reason, "Employee asked for less this pay");
  const skipped = one(await preview({ ...may, recurringOverrides: [{ employeeId: AVERY, itemId: rrsp, action: "skip", reason: "Plan enrolment on hold" }] }), AVERY);
  assert.equal(skipped.recurring!.find((row) => row.itemId === rrsp)!.amountCents, 0);
  assert.equal(skipped.recurring!.find((row) => row.itemId === rrsp)!.skipped, "override");
  assert.equal(skipped.deductions!.incomeTaxCents, base.deductions!.incomeTaxCents);
  assert.deepEqual((await items(AVERY)).items.find((row) => row._id === rrsp), before, "the profile item is untouched");
  const foreignOverride = await preview({ ...may, recurringOverrides: [{ employeeId: AVERY, itemId: "not-an-item", action: "skip", reason: "Typo" }] });
  assert.ok(foreignOverride.blockers.some((line) => /doesn't have/.test(line)));
  const bonusOverride = await preview({ ...may, runType: "bonus", recurringOverrides: [{ employeeId: AVERY, itemId: rrsp, action: "skip", reason: "Not this run" }] });
  assert.ok(bonusOverride.blockers.some((line) => /bonus or off-cycle/.test(line)), "bonus runs don't apply recurring items");
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: rrsp, action: "pause" }));

  // ---- 5. A yearly limit resets in January (on a run). The yearly limit is
  // $250 and December 2025 runs took all of it ($100 + $100 + $50); the
  // 31 January 2026 pay starts a new year and takes the full $100.
  const yearly = await save(AVERY, { kind: "deduction", name: "Union dues", deductionType: "unionDuesCents", method: "fixed", amountCents: 10000, annualLimitCents: 25000, paused: false });
  await db.transaction(() => db.patch(yearly, { applications: [
    { calculationId: "dec-a", payDate: "2025-11-30", amountCents: 10000 },
    { calculationId: "dec-b", payDate: "2025-12-15", amountCents: 10000 },
    { calculationId: "dec-c", payDate: "2025-12-31", amountCents: 5000 },
  ] }));
  const january = one(await preview(run([AVERY], "2026-01-16", "2026-01-31")), AVERY);
  assert.deepEqual(january.blockers, []);
  assert.equal(january.recurring!.find((row) => row.itemId === yearly)!.amountCents, 10000, "a new year's limit");
  assert.equal(january.recurring!.find((row) => row.itemId === yearly)!.yearBeforeCents, 0);
  await invoke((ctx) => payroll.removeRecurringItemPortable(ctx, { societyId, id: yearly })).then(
    () => assert.fail("an applied item can't be deleted"),
    (error: Error) => assert.match(error.message, /can't be deleted/),
  );
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: yearly, action: "end", endDate: "2026-01-01" }));

  // ---- 8. Net pay never goes below zero.
  // Casey: 4 hours = $100.00. CPP: $100.00 is under the $145.83 exemption, so $0.
  // EI = 1.63% × $100 = $1.63. Income tax: A = $2,400 a year, under the basic
  // personal amount, so $0. Net after statutory deductions = $98.37.
  // RRSP $80 (lowers tax, comes first), then a $500 loan: the loan is cut to
  // $98.37 − $80 = $18.37 and the $481.63 shortfall is a warning.
  await work(CASEY, ["2026-05-05"], 240);
  const caseyRrsp = await save(CASEY, { kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "fixed", amountCents: 8000, paused: false });
  const caseyLoan = await save(CASEY, { kind: "deduction", name: "Pay advance", deductionType: "otherCashCents", method: "fixed", amountCents: 50000, paused: false });
  const short = await preview(run([CASEY], "2026-05-01", "2026-05-15"));
  const casey = one(short, CASEY);
  assert.deepEqual(casey.blockers, []);
  assert.equal(casey.deductions!.eiEmployeeCents, 163);
  assert.equal(casey.deductions!.cppEmployeeCents, 0);
  assert.equal(casey.deductions!.incomeTaxCents, 0);
  assert.equal(casey.recurring!.find((row) => row.itemId === caseyRrsp)!.amountCents, 8000);
  const cut = casey.recurring!.find((row) => row.itemId === caseyLoan)!;
  assert.equal(cut.amountCents, 1837);
  assert.equal(cut.shortfallCents, 48163);
  assert.equal(cut.limitedBy, "net");
  assert.equal(casey.deductions!.netCashCents, 0);
  assert.ok(short.warnings.some((line) => /Pay advance took \$18\.37 of \$500\.00/.test(line)), "the shortfall is a warning on the run");
  // Without the loan, a $150 RRSP alone is cut to what net pay allows: $100 − $1.63 = $98.37.
  await invoke((ctx) => payroll.changeRecurringItemPortable(ctx, { societyId, id: caseyLoan, action: "pause" }));
  await save(CASEY, { kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "fixed", amountCents: 15000, paused: false }, caseyRrsp);
  const rrspOnly = one(await preview(run([CASEY], "2026-05-01", "2026-05-15")), CASEY);
  assert.equal(rrspOnly.recurring![0].amountCents, 9837);
  assert.equal(rrspOnly.deductions!.netCashCents, 0);

  // ---- 4. A cap is reached mid-run; 10. a finalized run is unchanged after
  // the item is edited; 11. a reversal reverses exactly what was applied.
  // Blake: 5 days of 8 hours ($1,000) each pay. Laptop loan $100 a pay,
  // capped at $250: $100 on 30 April, $100 on 15 May, then the $50 that is left
  // on 15 June, and nothing after. RRSP 5% of gross = $50 a pay.
  const blakeLoan = await save(BLAKE, { kind: "deduction", name: "Laptop loan", deductionType: "otherCashCents", method: "fixed", amountCents: 10000, totalCapCents: 25000, paused: false });
  const blakeRrsp = await save(BLAKE, { kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "percent", percentBps: 500, base: "gross", paused: false });
  const finalize = async (input: CalculationInput, key: string) => {
    const id = await invoke((ctx) => payroll.saveDraftPortable(ctx, { societyId, input }));
    await invoke((ctx) => payroll.approvePortable(ctx, { societyId, id }));
    await invoke((ctx) => payroll.finalizePortable(ctx, { societyId, id, idempotencyKey: key, postToLedger: true }));
    return id;
  };
  const periods = [["2026-04-16", "2026-04-30", "2026-04-20"], ["2026-05-01", "2026-05-15", "2026-05-04"], ["2026-06-01", "2026-06-15", "2026-06-01"]] as const;
  const taken: number[] = [];
  let lastId = "";
  for (const [start, end, firstDay] of periods) {
    await work(BLAKE, weekdays(firstDay, new Date(Date.parse(`${firstDay}T00:00:00Z`) + 4 * 86400000).toISOString().slice(0, 10)));
    const input = run([BLAKE], start, end);
    const draft = one(await preview(input), BLAKE);
    assert.deepEqual(draft.blockers, [], `${start}: ${draft.blockers.join("; ")}`);
    taken.push(draft.recurring!.find((row) => row.itemId === blakeLoan)!.amountCents);
    assert.equal(draft.recurring!.find((row) => row.itemId === blakeRrsp)!.amountCents, 5000);
    lastId = await finalize(input, `blake-${end}`);
  }
  assert.deepEqual(taken, [10000, 10000, 5000], "the third pay takes only the $50 left");
  const lastRecord = await payroll.workspacePortable(tracked(db), { societyId, collection: "calculation", id: lastId });
  const lastLoan = lastRecord.detail!.result.employees[0].recurring!.find((row) => row.itemId === blakeLoan)!;
  assert.equal(lastLoan.limitedBy, "cap");
  assert.equal(lastLoan.completes, true);
  const blakeItems = await items(BLAKE);
  const loanView = blakeItems.items.find((row) => row._id === blakeLoan)!;
  assert.equal(loanView.status, "complete");
  assert.equal(loanView.takenCents, 25000);
  assert.equal(loanView.remainingCents, 0);
  assert.equal(loanView.runs, 3);
  await work(BLAKE, weekdays("2026-06-16", "2026-06-20"));
  const afterCap = one(await preview(run([BLAKE], "2026-06-16", "2026-06-30")), BLAKE);
  assert.equal(afterCap.recurring!.some((row) => row.itemId === blakeLoan), false, "a complete item isn't applied");

  // The journal: the RRSP and the loan sit in the payables their types map to.
  const accrualId = lastRecord.detail!.journalEntryIds![0];
  assert.ok(accrualId, "the June run was posted");
  const accountNames = new Map((await db.query("financialAccounts").collect()).map((row) => [row._id, row.name]));
  const accrualLines = (await db.query("journalLines").collect()).filter((line) => line.journalEntryId === accrualId);
  const credited = (name: string) => accrualLines.filter((line) => accountNames.get(line.accountId) === name && line.side === "credit").reduce((a, line) => a + line.amountCents, 0);
  assert.equal(credited("RRSP and pension deductions payable"), 5000, "RRSP to its payable");
  assert.equal(credited("Other employee deductions payable"), 5000, "loan to other deductions payable");

  // 10. Editing the items doesn't change the finalized run or its statement.
  const frozenBefore = JSON.stringify(lastRecord.detail!.result);
  const runBefore = JSON.stringify(await db.get(String(lastRecord.detail!.payRunId), "payRuns"));
  await save(BLAKE, { kind: "deduction", name: "Laptop loan (renamed)", deductionType: "otherCashCents", method: "fixed", amountCents: 12000, totalCapCents: 30000, paused: false }, blakeLoan);
  await save(BLAKE, { kind: "deduction", name: "Group RRSP", deductionType: "registeredPlanCents", method: "percent", percentBps: 800, base: "gross", paused: false }, blakeRrsp);
  await assert.rejects(() => save(BLAKE, { kind: "deduction", name: "Group RRSP", deductionType: "unionDuesCents", method: "percent", percentBps: 800, base: "gross", paused: false }, blakeRrsp), /type can't change/);
  const reread = await payroll.workspacePortable(tracked(db), { societyId, collection: "calculation", id: lastId });
  assert.equal(JSON.stringify(reread.detail!.result), frozenBefore, "the snapshot is unchanged");
  assert.equal(JSON.stringify(await db.get(String(lastRecord.detail!.payRunId), "payRuns")), runBefore, "the pay run is unchanged");
  const snapshot = reread.detail!.result.employees[0];
  assert.equal(snapshot.recurring!.find((row) => row.itemId === blakeLoan)!.definition.name, "Laptop loan");
  assert.equal(snapshot.statement!.otherDeductions.find((row) => row.label === "Laptop loan")?.amountCents, 5000);

  // 11. Reversing the 15 June run reverses exactly its $50 loan and $50 RRSP.
  const reversalRunId = await invoke((ctx) => payroll.reversePortable(ctx, { societyId, id: lastId, date: "2026-06-15", reason: "Paid twice by mistake", idempotencyKey: "reverse-june" }));
  const loanRow = await db.get(blakeLoan, "payrollRecurringItems");
  assert.deepEqual(loanRow!.applications.at(-1), { calculationId: lastId, payRunId: reversalRunId, payDate: "2026-06-15", amountCents: -5000, reversal: true });
  const rrspRow = await db.get(blakeRrsp, "payrollRecurringItems");
  assert.equal(rrspRow!.applications.at(-1).amountCents, -5000, "the RRSP reversal is the original $50, not 8% recomputed");
  const afterReversal = (await items(BLAKE)).items.find((row) => row._id === blakeLoan)!;
  assert.equal(afterReversal.takenCents, 20000);
  assert.equal(afterReversal.status, "active");
  const reversalRun = await db.get(reversalRunId, "payRuns");
  const originalRun = await db.get(String(lastRecord.detail!.payRunId), "payRuns");
  assert.equal(reversalRun!.lines[0].otherDeductionsCents, -originalRun!.lines[0].otherDeductionsCents);
  assert.equal(reversalRun!.lines[0].incomeTaxCents, -originalRun!.lines[0].incomeTaxCents);
  // Reversing again with the same key changes nothing.
  await invoke((ctx) => payroll.reversePortable(ctx, { societyId, id: lastId, date: "2026-06-15", reason: "Paid twice by mistake", idempotencyKey: "reverse-june" }));
  assert.equal((await db.get(blakeLoan, "payrollRecurringItems"))!.applications.length, loanRow!.applications.length);
  // The replacement (correction) run recalculates with today's definitions:
  // $300 cap − $200 standing = $100 left, so the $120 loan takes $100.
  const replacement = one(await preview(run([BLAKE], "2026-06-01", "2026-06-15", "2026-06-15", { runType: "correction", correctionOfId: lastId })), BLAKE);
  assert.deepEqual(replacement.blockers, []);
  assert.equal(replacement.recurring!.find((row) => row.itemId === blakeLoan)!.amountCents, 10000);

  // Workspace boundaries: another organization's item can't be read or changed.
  await assert.rejects(() => invoke((ctx) => payroll.saveRecurringItemPortable(ctx, { societyId, employeeId: "foreign_employee", fields: { kind: "deduction", name: "X", deductionType: "otherCashCents", method: "fixed", amountCents: 1, paused: false } })));
  // Pay runs with recurring deductions and their reversal: numbered, in the general ledger from the stored totals.
  const postedRuns = await invoke((ctx) => assertStoredTotalsIntact(ctx, societyId, `${runtime} payroll`, entriesBefore));
  console.log(`${runtime}: recurring earnings and deductions flow through CPP, EI and tax correctly; caps, yearly limits, end dates, pauses, net floor, one-run changes, frozen snapshots and exact reversals passed (${postedRuns} entries numbered and kept in the stored totals)`);
}
