/**
 * Payroll controls: ending employment instead of deleting payroll history,
 * separate preparer and approver for a pay run, posting finished runs to the
 * ledger, and one payable per party owed. Runs on the in-memory and indexed
 * local runtimes, as the other payroll checks do.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { LocalStoreDb, MemoryRowStore } from "../shared/portable/localRowStore";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import * as employees from "../shared/functions/employees";
import { employmentState, payRunAwaitingBooks, payRunBooksState, payRunExpectedInBooks, payRunTypeLabel, employmentTypeLabel, payFrequencyLabel, humanizeCode, payRunSourceLabel } from "../shared/payrollLabels";
import { recordedPayRunName } from "../shared/businessRegisters";
import * as payroll from "../shared/functions/payrollCalculation";
import * as signoff from "../shared/functions/payrollSignoff";
import * as posting from "../shared/functions/payrollLedgerPosting";
import { payrollAccrualAmounts, payrollAccrualLines } from "../shared/functions/payrollCalculationLedger";
import { journalImbalance, payableByRole } from "../shared/payrollLedgerAccounts";
import { remittableCents } from "../shared/businessRegisters";
import { buildEmployerCostReport, buildSourceDeductionsReport, payrollCalculationCosts, payrollT4TieOut, type PayrollReportRun } from "../shared/payrollReports";
import { emptyPayrollYtd } from "../shared/payrollDeductions";
import type { CalculationInput, EmployeeProfileFields, EmployerSettingsFields } from "../shared/payrollCalculation";

const societyId = "controls_org";
const owner = { _id: "controls_owner", subject: "controls-owner" };
const issuer = "https://controls.test";
const principalFor = (user: { _id: string; subject: string }) => ({
  kind: "user",
  runtime: "test",
  assurance: "trusted-workspace",
  subject: user.subject,
  issuer,
  userId: user._id,
  societyId,
}) as const;

const baseSeed = {
  societies: [{ _id: societyId, name: "Controls test", jurisdictionCode: "CA-BC" }],
  users: [
    { _id: owner._id, societyId, role: "Owner", status: "Active", authSubject: owner.subject, authIssuer: issuer, displayName: "Olive Owner" },
  ],
  employees: [
    { _id: "emp_paid", societyId, firstName: "Paid", lastName: "Person", role: "Reporter", startDate: "2025-01-06", employmentType: "PartTime", cppExempt: false, eiExempt: false },
    { _id: "emp_new", societyId, firstName: "Mistake", lastName: "Entry", role: "Reporter", startDate: "2026-01-06", employmentType: "Casual", cppExempt: false, eiExempt: false },
    { _id: "emp_statement", societyId, firstName: "Imported", lastName: "Statement", role: "Editor", startDate: "2024-01-06", birthDate: "1990-05-05", employmentType: "FullTime", cppExempt: false, eiExempt: false },
    { _id: "emp_invited", societyId, firstName: "Invited", lastName: "Person", role: "Reporter", startDate: "2025-01-06", birthDate: "1991-02-03", employmentType: "PartTime", cppExempt: false, eiExempt: false },
    { _id: "emp_t4", societyId, firstName: "Slip", lastName: "Holder", role: "Reporter", startDate: "2025-01-06", employmentType: "PartTime", cppExempt: false, eiExempt: false },
  ],
  payRuns: [
    {
      _id: "run_1", societyId, periodStart: "2026-01-01", periodEnd: "2026-01-15", payDate: "2026-01-20",
      grossCents: 100000, cppEmployeeCents: 5000, eiEmployeeCents: 1600, incomeTaxCents: 9000, cppEmployerCents: 5000, eiEmployerCents: 2240, netCents: 84400,
      lines: [{ employeeId: "emp_paid", employeeName: "Paid Person", grossCents: 100000, cppEmployeeCents: 5000, eiEmployeeCents: 1600, incomeTaxCents: 9000, cppEmployerCents: 5000, eiEmployerCents: 2240, netCents: 84400 }],
      source: "manual", createdAtISO: "2026-01-20T00:00:00Z", updatedAtISO: "2026-01-20T00:00:00Z",
    },
  ],
  payStatements: [{ _id: "statement_1", societyId, employeeId: "emp_statement", payDate: "2025-12-15" }],
  payrollEmployeeLinks: [{ _id: "link_1", societyId, employeeId: "emp_invited", tokenHash: "hash_1", createdAtISO: "2026-01-10T00:00:00Z", expiresAtISO: "2026-04-10T00:00:00Z", failedAttempts: 0 }],
  payrollT4EmployeeCopies: [{ _id: "t4copy_1", societyId, employeeId: "emp_t4", year: 2025 }],
};

function contextFor(db: MemoryDb | LocalStoreDb, user = owner): PortableMutationCtx {
  return { db, principal: principalFor(user), capabilities: makeCapabilities({}) } as unknown as PortableMutationCtx;
}

/* ------------------------------------------------------------ labels */

assert.equal(payRunTypeLabel("off_cycle"), "Off-cycle");
assert.equal(payRunTypeLabel(undefined), "Regular");
assert.equal(employmentTypeLabel("FullTime"), "Full-time");
assert.equal(payFrequencyLabel("biweekly"), "Every two weeks");
assert.equal(humanizeCode("someNewValue"), "Some new value");
assert.equal(payRunSourceLabel({ source: "native" }), "Calculated in Societyer");
assert.equal(payRunSourceLabel({ source: "manual" }), "Entered");
assert.equal(payRunSourceLabel({ source: "import", providerName: "Wave" }), "Wave");
// Which runs the pay runs list marks "Not posted" and the payroll home lists as a to-do.
assert.equal(payRunAwaitingBooks("finalized", false), true);
assert.equal(payRunAwaitingBooks("paid", false), true, "an entered run paid from the bank still needs its journal");
assert.equal(payRunAwaitingBooks("finalized", true), false);
assert.equal(payRunAwaitingBooks("scheduled", false), false, "a run with its pay date ahead isn't due in the books yet");
assert.equal(payRunAwaitingBooks("reversal", false), false, "a reversal follows its original");
assert.equal(payRunAwaitingBooks("reversed", false), false, "a run reversed before posting needs nothing");
// Imported history isn't a to-do until the workspace starts posting payroll; then later imported runs are.
assert.equal(payRunExpectedInBooks({ source: "import", payDate: "2026-11-30" }, null), false, "imported history before any posting");
assert.equal(payRunExpectedInBooks({ source: "import", payDate: "2026-11-13" }, "2026-11-30"), false, "imported before the first posted run");
assert.equal(payRunExpectedInBooks({ source: "import", payDate: "2026-11-30" }, "2026-11-13"), true, "imported after posting began");
assert.equal(payRunExpectedInBooks({ source: "manual", payDate: "2025-01-15" }, null), true, "entered by hand is always expected");
assert.equal(payRunExpectedInBooks({ source: "native", calculationId: "calc", payDate: "2025-01-15" }, null), true, "calculated is always expected");
const ledgerNone = { runs: {}, calculations: {}, postingStart: null };
assert.equal(payRunBooksState({ _id: "a", source: "import", payDate: "2026-11-30" }, "2026-12-04", ledgerNone), "not_expected");
assert.equal(payRunBooksState({ _id: "a", source: "import", payDate: "2026-11-30" }, "2026-12-04", { runs: {}, calculations: {}, postingStart: "2026-11-13" }), "awaiting");
assert.equal(payRunBooksState({ _id: "a", source: "import", payDate: "2026-11-30" }, "2026-12-04", { runs: { a: "entry" }, calculations: {}, postingStart: "2026-11-30" }), "posted");
assert.equal(payRunBooksState({ _id: "b", source: "manual", payDate: "2026-12-20" }, "2026-12-04", ledgerNone), "not_expected", "a scheduled run isn't due yet");
assert.equal(recordedPayRunName({ _id: "pay_run_1", payDate: "2026-11-13", source: "import", providerName: "Brightwave Payroll" }), "Nov 13, 2026 pay run (imported from Brightwave Payroll)", "messages name runs by date, never by id");
assert.equal(employmentState({}, "2026-03-01"), "current");
assert.equal(employmentState({ endDate: "2026-03-01" }, "2026-03-01"), "leaving", "still working on their last day");
assert.equal(employmentState({ endDate: "2026-02-28" }, "2026-03-01"), "former");

/* ------------------------------------------------- ending employment */

for (const runtime of ["memory", "indexed-local"] as const) {
  const db = runtime === "memory"
    ? new MemoryDb({ seed: structuredClone(baseSeed) })
    : new LocalStoreDb(new MemoryRowStore(structuredClone(baseSeed), { indexed: true }));
  const run = <T>(fn: (ctx: PortableMutationCtx) => Promise<T>) => db.transaction(() => fn(contextFor(db)));

  const paid = await employees.employeePayrollHistory(contextFor(db), { id: "emp_paid" });
  assert.deepEqual(paid?.kinds, ["payRuns"], `${runtime}: a pay run line is payroll history`);
  assert.equal(paid?.canDelete, false);
  const statement = await employees.employeePayrollHistory(contextFor(db), { id: "emp_statement" });
  assert.deepEqual(statement?.kinds, ["payStatements"], `${runtime}: an imported pay statement is payroll history`);
  const invited = await employees.employeePayrollHistory(contextFor(db), { id: "emp_invited" });
  assert.deepEqual(invited?.kinds, ["payPage"], `${runtime}: a pay page link is kept with the employee`);
  const slip = await employees.employeePayrollHistory(contextFor(db), { id: "emp_t4" });
  assert.deepEqual(slip?.kinds, ["t4Copies"], `${runtime}: a published T4 employee copy is payroll history`);
  const fresh = await employees.employeePayrollHistory(contextFor(db), { id: "emp_new" });
  assert.deepEqual(fresh, { kinds: [], labels: [], canDelete: true });

  await assert.rejects(
    () => run((ctx) => employees.employeeRemove(ctx, { id: "emp_paid" })),
    /Paid Person can't be deleted because they have pay runs\. Payroll records must be kept for six years, so end their employment instead\./,
    `${runtime}: the server refuses to delete someone with pay runs`,
  );
  await assert.rejects(() => run((ctx) => employees.employeeRemove(ctx, { id: "emp_statement" })), /pay statements/);
  assert.ok(await db.get("emp_paid", "employees"), "the refused employee is still there");

  const entry = await run((ctx) => employees.employeeRemove(ctx, { id: "emp_new" }));
  assert.ok(entry);
  assert.equal((await db.get("emp_new", "employees"))?.recycleEntryId, entry, `${runtime}: employees with no history can be recovered`);

  await assert.rejects(() => run((ctx) => employees.employeeEndEmployment(ctx, { id: "emp_paid", lastDay: "2026-02-27", reason: "vanished" })), /Reason/);
  await assert.rejects(() => run((ctx) => employees.employeeEndEmployment(ctx, { id: "emp_paid", lastDay: "2024-12-31", reason: "resigned" })), /on or after their start date/);
  const ended = await run((ctx) => employees.employeeEndEmployment(ctx, { id: "emp_paid", lastDay: "2026-02-27", reason: "resigned", notes: "Moved away", addRecordOfEmployment: true }));
  assert.ok(ended.recordOfEmploymentId, "a record of employment to issue was added");
  const employee = await db.get("emp_paid", "employees");
  assert.equal(employee?.endDate, "2026-02-27");
  assert.equal(employee?.endReason, "resigned");
  assert.match(String(employee?.notes), /Employment ended 2026-02-27: Moved away/);
  const roe = await db.get(ended.recordOfEmploymentId!, "recordsOfEmployment");
  assert.equal(roe?.reasonCode, "E", "resigning suggests ROE code E (quit)");
  assert.equal(roe?.status, "to_issue");
  assert.equal(roe?.lastDayPaid, "2026-02-27");
  const again = await run((ctx) => employees.employeeEndEmployment(ctx, { id: "emp_paid", lastDay: "2026-02-27", reason: "resigned", addRecordOfEmployment: true }));
  assert.equal(again.recordOfEmploymentId, ended.recordOfEmploymentId, "ending again doesn't add a second ROE");
  assert.equal((await db.query("recordsOfEmployment").collect()).length, 1);
  // Clearing the last day (a rehire) clears the reason too.
  await run((ctx) => employees.employeeUpdate(ctx, { id: "emp_paid", patch: { endDate: "" } }));
  assert.equal((await db.get("emp_paid", "employees"))?.endReason, undefined);
}

/* ------------------------------- sign-off, accrual split and register posting */

const treasurer = { _id: "controls_treasurer", subject: "controls-treasurer" };
const nativeAccounts = [
  ["wages", "Expense"],
  ["employer_cost", "Expense"],
  ["netpay", "Liability"],
  ["cra", "Liability"],
  ["bank", "Bank"],
  ["clearing", "Liability"],
].map(([id, accountType]) => ({ _id: id, societyId, name: id, accountType, currency: "CAD", connectionId: "connection", externalId: id, balanceCents: 0, isRestricted: false }));
const nativeSeed = {
  ...structuredClone(baseSeed),
  users: [
    ...baseSeed.users,
    { _id: treasurer._id, societyId, role: "Treasurer", status: "Active", authSubject: treasurer.subject, authIssuer: issuer, displayName: "Tara Treasurer" },
    { _id: "controls_bookkeeper", societyId, role: "Bookkeeper", status: "Active", displayName: "Bo Bookkeeper" },
  ],
  financialAccounts: nativeAccounts,
  // Entered runs come later in the scenario, after the calculated ones.
  payRuns: [],
  payrollSettings: [{ _id: "settings", societyId, remitterType: "regular", clearingAccountId: "clearing", updatedAtISO: "2026-01-01T00:00:00Z" }],
};
const employer: EmployerSettingsFields = {
  year: 2026,
  payFrequency: "semimonthly",
  payDates: Array.from({ length: 12 }, (_, i) => {
    const month = String(i + 1).padStart(2, "0");
    return [`2026-${month}-15`, new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10)];
  }).flat(),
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
  employerBenefitsCentsPerPay: 1000,
  employerPensionPercent: 0,
  uniformEmployerAssumptionsConfirmed: true,
};
const profile: EmployeeProfileFields = {
  effectiveFrom: "2025-01-01",
  provinceOfEmployment: "BC",
  employmentKind: "ordinary",
  compensation: "hourly",
  rateCents: 3000,
  normalWeeklyMinutes: 2400,
  averageWeeklyMinutes: 2400,
  policy: "ordinary_bc",
  restPeriodsConfirmed: true,
  historyCompleteFrom: "2025-01-01",
  historyCompleteThrough: "2026-12-31",
  ytdConfirmed: true,
  vacationMode: "accrue",
  td1: { confirmed: true, declarationReference: "Employer recorded signed current TD1" },
  cpp: { exempt: false },
  eiExempt: false,
  // Withholdings owed to four different parties besides the CRA.
  deductions: { registeredPlanCents: 2000, unionDuesCents: 1500, maintenanceCents: 700, otherCashCents: 300 },
};
const ytdZero = emptyPayrollYtd();
delete ytdZero.regularFederalTaxCents;
delete ytdZero.regularProvincialTaxCents;
delete ytdZero.bonusFederalTaxCents;
delete ytdZero.bonusProvincialTaxCents;

for (const runtime of ["memory", "indexed-local"] as const) {
  const db = runtime === "memory"
    ? new MemoryDb({ seed: structuredClone(nativeSeed) })
    : new LocalStoreDb(new MemoryRowStore(structuredClone(nativeSeed), { indexed: true }));
  const as = (user: { _id: string; subject: string }) => <T>(fn: (ctx: PortableMutationCtx) => Promise<T>) => db.transaction(() => fn(contextFor(db, user)));
  const asOwner = as(owner), asTreasurer = as(treasurer);

  await asOwner((ctx) => payroll.saveEmployerSettingsPortable(ctx, { societyId, fields: employer }));
  await asOwner((ctx) => payroll.saveProfilePortable(ctx, { societyId, employeeId: "emp_statement", fields: profile }));
  await asOwner((ctx) =>
    payroll.saveOpeningBalancePortable(ctx, {
      societyId,
      employeeId: "emp_statement",
      fields: {
        year: 2026, coveredThroughDate: "2025-12-31", sameEmployerConfirmed: true, ytd: ytdZero, insurableHours: 0, cashPaidCents: 0, netPaidCents: 0,
        vacationBalanceCents: 0, workSafeAssessableCents: 0, sickPaidDaysUsed: 0, sickUnpaidDaysUsed: 0,
        sourceReference: "Confirmed same-employer zero opening", representedPayRunIds: [], provinceOfEmployment: "BC", employerCppCents: 0, employerCpp2Cents: 0,
      },
    }),
  );
  for (const date of ["2026-05-04", "2026-05-05", "2026-05-06", "2026-05-20", "2026-05-21"])
    await asOwner((ctx) => payroll.saveWorkDayPortable(ctx, { societyId, employeeId: "emp_statement", fields: { date, minutes: 480, historicalNonOvertimeWagesCents: 24000, workedOrEarned: true } }));

  // The workspace chooses its four core accounts; every other payable is created when first needed.
  await assert.rejects(
    () => asOwner((ctx) => posting.saveLedgerAccountsPortable(ctx, { societyId, accounts: { netPayLiabilityAccountId: "wages" } })),
    /Net wages payable: choose one of this workspace's CAD liability accounts/,
  );
  await asOwner((ctx) => posting.saveLedgerAccountsPortable(ctx, { societyId, accounts: { wagesExpenseAccountId: "wages", employerExpenseAccountId: "employer_cost", netPayLiabilityAccountId: "netpay", deductionsLiabilityAccountId: "cra" } }));
  const status0 = await posting.ledgerStatusPortable(contextFor(db), { societyId, year: 2026 });
  assert.equal(status0.readiness.ready, true, `${runtime}: calculated runs post by default once the core accounts are chosen`);
  const mapping = await posting.ledgerAccountsPortable(contextFor(db), { societyId });
  assert.equal(mapping.states.find((state) => state.key === "unionDuesLiabilityAccountId")?.source, "new", "an unchosen payable shows as created when first posted");
  assert.equal(mapping.states.find((state) => state.key === "wagesExpenseAccountId")?.source, "chosen");
  await assert.rejects(() => asOwner((ctx) => posting.saveEhtAccountPortable(ctx, { societyId, ehtAccountNumber: "<script>" })), /letters, numbers/);
  await asOwner((ctx) => posting.saveEhtAccountPortable(ctx, { societyId, ehtAccountNumber: " 1234-5678 " }));
  assert.equal((await posting.ledgerAccountsPortable(contextFor(db), { societyId })).agencyAccounts.eht, "1234-5678");

  const input: CalculationInput = { periodStart: "2026-05-01", periodEnd: "2026-05-15", payDate: "2026-05-15", runType: "regular", employeeIds: ["emp_statement"], method: "option1" };
  const id = await asOwner((ctx) => payroll.saveDraftPortable(ctx, { societyId, input }));
  const draft = await db.get(id, "payrollCalculations");
  assert.equal(draft?.preparedByUserId, owner._id, "the preparer is recorded");
  const draftResult = JSON.parse(String(draft?.resultJson));
  assert.deepEqual([draftResult.blockers, draftResult.employees.map((e: { blockers: string[] }) => e.blockers)], [[], [[]]], `${runtime}: the sample run calculates`);

  // Separate approver: the preparer is refused while a treasurer can approve.
  await assert.rejects(
    () => asOwner((ctx) => payroll.approvePortable(ctx, { societyId, id })),
    /You can't approve your own pay run\. You prepared it, and 1 other person in this workspace can approve payroll/,
    `${runtime}: the preparer can't approve their own run`,
  );
  const ownerView = await signoff.signoffPortable(contextFor(db, owner), { societyId, id });
  assert.equal(ownerView.viewer.canApprove, false);
  assert.match(String(ownerView.viewer.reason), /can't approve your own pay run/);
  assert.equal(ownerView.preparedBy?.name, "Olive Owner");
  // A colleague who only opens and saves the draft (figures unchanged) doesn't become its preparer,
  // so the person who prepared the figures still can't approve them (security review).
  await asTreasurer((ctx) => payroll.saveDraftPortable(ctx, { societyId, id, input }));
  assert.equal((await db.get(id, "payrollCalculations"))?.preparedByUserId, owner._id, `${runtime}: an unchanged re-save keeps the preparer`);
  await assert.rejects(
    () => asOwner((ctx) => payroll.approvePortable(ctx, { societyId, id })),
    /You can't approve your own pay run/,
    `${runtime}: the preparer still can't approve after someone else re-saves the same figures`,
  );
  const treasurerView = await signoff.signoffPortable(contextFor(db, treasurer), { societyId, id });
  assert.equal(treasurerView.viewer.canApprove, true);
  assert.equal(treasurerView.rule.approverCount, 2, "owners, admins and treasurers approve payroll; bookkeepers don't");
  await asTreasurer((ctx) => payroll.approvePortable(ctx, { societyId, id }));
  const approved = await db.get(id, "payrollCalculations");
  assert.equal(approved?.approvedByUserId, treasurer._id);
  assert.equal(approved?.selfApproved, undefined);

  const runId = await asOwner((ctx) => payroll.finalizePortable(ctx, { societyId, id, idempotencyKey: "controls-final", postToLedger: true }));
  const done = await signoff.signoffPortable(contextFor(db), { societyId, id });
  assert.deepEqual([done.preparedBy?.name, done.approvedBy?.name, done.finalizedBy?.name], ["Olive Owner", "Tara Treasurer", "Olive Owner"]);

  // Each payable equals what's owed to that party.
  const calc = await db.get(id, "payrollCalculations");
  const result = JSON.parse(String(calc?.resultJson));
  const employee = result.employees[0];
  const d = employee.deductions, c = employee.employerCosts;
  const lines = await db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", calc!.journalEntryIds[0])).collect();
  assert.equal(journalImbalance(lines as Array<{ amountCents: number; side: "debit" | "credit" }>), 0, `${runtime}: the accrual balances`);
  const chart = await db.query("financialAccounts").collect();
  const accountFor = (subtype: string) => chart.find((account) => account.subtype === subtype)?._id;
  const credited = (accountId: string | undefined) =>
    lines.filter((line) => line.accountId === accountId).reduce((sum, line) => sum + (line.side === "credit" ? line.amountCents : -line.amountCents), 0);
  const run = await db.get(runId, "payRuns");
  assert.equal(credited("cra"), remittableCents(run as Parameters<typeof remittableCents>[0]), "CRA payable = what the CRA remittance clears");
  assert.equal(credited("netpay"), d.netCashCents, "net wages payable = take-home pay");
  assert.equal(credited(accountFor("payroll_registered_plan")), 2000, "RRSP payable = RRSP withheld");
  assert.equal(credited(accountFor("payroll_union_dues")), 1500, "union dues payable = dues withheld");
  assert.equal(credited(accountFor("payroll_garnishments")), 700, "garnishments payable = support withheld");
  assert.equal(credited(accountFor("payroll_other_deductions")), 300, "other deductions payable = other withholdings");
  assert.equal(credited(accountFor("payroll_vacation")), c.vacationAccrualCents, "vacation payable = vacation earned");
  assert.ok(c.workSafeCents > 0);
  assert.equal(credited(accountFor("payroll_worksafe")), c.workSafeCents, "WorkSafeBC payable = premium owed");
  assert.equal(credited(accountFor("payroll_benefits")), c.benefitsCents + c.pensionCents, "benefits payable = employer benefits");
  assert.equal(accountFor("payroll_eht"), undefined, "no EHT owed under the exemption, so no EHT account is created");
  assert.equal(chart.filter((account) => account.subtype === "payroll_union_dues").length, 1);
  assert.deepEqual(Object.keys(calc!.ledgerSnapshot).sort(), ["deductionsLiabilityAccountId", "employerExpenseAccountId", "garnishmentLiabilityAccountId", "netPayLiabilityAccountId", "otherDeductionsLiabilityAccountId", "registeredPlanLiabilityAccountId", "unionDuesLiabilityAccountId", "vacationLiabilityAccountId", "wagesExpenseAccountId", "workSafeLiabilityAccountId", "benefitsLiabilityAccountId"].sort());

  // The pure accrual matches what was posted, per party.
  const owed = payableByRole(payrollAccrualAmounts(result));
  assert.equal(owed.deductionsLiabilityAccountId, credited("cra"));
  assert.equal(owed.unionDuesLiabilityAccountId, 1500);

  // The payroll reports agree with the separate payables for this run: the
  // source-deductions report's "Total to remit" is the CRA payable credit, the
  // employer cost report's WorkSafeBC, vacation, benefits and EHT are their own
  // payables, and the T4 boxes plus the employer's CPP and EI make up the CRA payable.
  const reportRun = run as unknown as PayrollReportRun;
  const runRange = { from: reportRun.payDate, to: reportRun.payDate };
  const deductionRow = buildSourceDeductionsReport([reportRun], [], runRange, "run").rows.find((row) => row.key === `run:${runId}`);
  assert.equal(deductionRow?.cells.remittableCents, credited("cra"), `${runtime}: the source-deductions report's CRA amount is what the journal credits to the CRA payable`);
  const costRow = buildEmployerCostReport([reportRun], new Map([[id, payrollCalculationCosts(result)]]), runRange).rows.find((row) => row.key === `run:${runId}`);
  assert.equal(costRow?.cells.workSafeCents, credited(accountFor("payroll_worksafe")), "employer cost report WorkSafeBC = WorkSafeBC payable");
  assert.equal(costRow?.cells.vacationCents, credited(accountFor("payroll_vacation")), "employer cost report vacation = vacation payable");
  assert.equal(costRow?.cells.benefitsCents, credited(accountFor("payroll_benefits")), "employer cost report benefits = benefits payable");
  assert.equal(costRow?.cells.ehtCents, credited(accountFor("payroll_eht")), "employer cost report EHT = EHT payable (none under the exemption)");
  const tie = payrollT4TieOut([reportRun], Number(reportRun.payDate.slice(0, 4)), []);
  assert.equal(tie.length, 1);
  const boxes = tie[0].basis;
  assert.equal(
    boxes.cppCents + boxes.cpp2Cents + boxes.eiCents + boxes.incomeTaxCents + (reportRun.cppEmployerCents ?? 0) + (reportRun.cpp2EmployerCents ?? 0) + (reportRun.eiEmployerCents ?? 0),
    credited("cra"),
    "T4 boxes 16, 16A, 18 and 22 plus the employer's CPP and EI = the CRA payable",
  );

  // An older five-account snapshot still lumps the payables as it did.
  const legacy = payrollAccrualLines(result, { wagesExpenseAccountId: "w", employerExpenseAccountId: "e", netPayLiabilityAccountId: "n", deductionsLiabilityAccountId: "d", benefitsLiabilityAccountId: "b" });
  assert.equal(new Set(legacy.map((line) => line.accountId)).size, 5);
  assert.equal(journalImbalance(legacy), 0);

  // A second run: the rule off lets the preparer approve; it's marked self-approved.
  const second: CalculationInput = { ...input, periodStart: "2026-05-16", periodEnd: "2026-05-31", payDate: "2026-05-31" };
  const secondId = await asOwner((ctx) => payroll.saveDraftPortable(ctx, { societyId, input: second }));
  await assert.rejects(() => asTreasurer((ctx) => signoff.saveSelfApprovalPortable(ctx, { societyId, allowPayrollSelfApproval: true })), /settings:manage/, "only an owner changes the rule");
  await asOwner((ctx) => signoff.saveSelfApprovalPortable(ctx, { societyId, allowPayrollSelfApproval: true }));
  await asOwner((ctx) => payroll.approvePortable(ctx, { societyId, id: secondId }));
  assert.equal((await db.get(secondId, "payrollCalculations"))?.selfApproved, true);
  await asOwner((ctx) => signoff.saveSelfApprovalPortable(ctx, { societyId, allowPayrollSelfApproval: false }));
  // The owner the rule constrains can turn it off, so each change is in the audit log.
  const ruleChanges = (await db.query("activity").collect()).filter((row) => row.entityType === "payrollSettings").map((row) => row.action);
  assert.deepEqual(ruleChanges, ["payroll-self-approval-allowed", "payroll-self-approval-blocked"], `${runtime}: turning the separate-approver rule off and on is audited`);

  // Finalized without posting, then posted afterwards.
  await asOwner((ctx) => payroll.finalizePortable(ctx, { societyId, id: secondId, idempotencyKey: "controls-second" }));
  assert.equal((await posting.ledgerStatusPortable(contextFor(db), { societyId })).calculations[secondId], undefined, "not in the books yet");
  const later = await asOwner((ctx) => payroll.postToLedgerPortable(ctx, { societyId, id: secondId }));
  assert.equal(await asOwner((ctx) => payroll.postToLedgerPortable(ctx, { societyId, id: secondId })), later, "posting again returns the same journal");
  const status = await posting.ledgerStatusPortable(contextFor(db), { societyId });
  assert.equal(status.calculations[secondId], later);
  assert.equal(status.calculations[id], calc!.journalEntryIds[0]);

  // A one-person office: with nobody else to approve, the preparer may, even with the rule on.
  await db.transaction(() => db.patch(treasurer._id, { status: "Disabled" }));
  const third = await asOwner((ctx) => payroll.saveDraftPortable(ctx, { societyId, input: { ...input, periodStart: "2026-06-01", periodEnd: "2026-06-15", payDate: "2026-06-15" } }));
  const alone = await signoff.signoffPortable(contextFor(db), { societyId, id: third });
  assert.equal(alone.viewer.reason, null, "no one else can approve, so the preparer may");
  assert.equal(alone.viewer.isPreparer, true);
  await db.transaction(() => db.patch(treasurer._id, { status: "Active" }));
  const withTreasurer = await signoff.signoffPortable(contextFor(db), { societyId, id: third });
  assert.match(String(withTreasurer.viewer.reason), /can't approve your own pay run/);

  /* Entered and imported runs. */
  const manualId = await db.transaction(() =>
    db.insert("payRuns", {
      societyId, periodStart: "2026-06-01", periodEnd: "2026-06-15", payDate: "2026-06-19", source: "manual",
      grossCents: 200000, cppEmployeeCents: 10000, cpp2EmployeeCents: 0, eiEmployeeCents: 3300, incomeTaxCents: 25000, otherDeductionsCents: 1200,
      cppEmployerCents: 10000, cpp2EmployerCents: 0, eiEmployerCents: 4620, netCents: 160500, createdAtISO: "2026-06-19T00:00:00Z", updatedAtISO: "2026-06-19T00:00:00Z",
    }),
  );
  const preview = await posting.registerRunPostingPortable(contextFor(db), { societyId, id: manualId });
  assert.equal(preview.canPost, true);
  assert.deepEqual(preview.risks, []);
  const manualEntry = await asOwner((ctx) => posting.postRegisterRunPortable(ctx, { societyId, id: manualId }));
  const manualLines = await db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", manualEntry)).collect();
  assert.equal(journalImbalance(manualLines as Array<{ amountCents: number; side: "debit" | "credit" }>), 0, "an entered run's journal balances");
  const manualCredit = (accountId: string | undefined) => manualLines.filter((line) => line.accountId === accountId).reduce((sum, line) => sum + (line.side === "credit" ? line.amountCents : -line.amountCents), 0);
  assert.equal(manualCredit("cra"), 10000 + 3300 + 25000 + 10000 + 4620, "CRA payable from the entered totals");
  assert.equal(manualCredit("netpay"), 160500);
  assert.equal(manualCredit((await db.query("financialAccounts").collect()).find((a) => a.subtype === "payroll_other_deductions")?._id), 1200);
  assert.equal(await asOwner((ctx) => posting.postRegisterRunPortable(ctx, { societyId, id: manualId })), manualEntry, "posting twice returns the first journal");
  assert.equal((await posting.ledgerStatusPortable(contextFor(db), { societyId })).runs[manualId], manualEntry);

  const unbalanced = await db.transaction(() => db.insert("payRuns", { societyId, periodStart: "2026-06-16", periodEnd: "2026-06-30", payDate: "2026-07-03", source: "manual", grossCents: 1000, cppEmployeeCents: 0, eiEmployeeCents: 0, incomeTaxCents: 0, cppEmployerCents: 0, eiEmployerCents: 0, netCents: 900, createdAtISO: "x", updatedAtISO: "x" }));
  assert.equal((await posting.registerRunPostingPortable(contextFor(db), { societyId, id: unbalanced })).canPost, false);
  await assert.rejects(() => asOwner((ctx) => posting.postRegisterRunPortable(ctx, { societyId, id: unbalanced })), /don't add up/);

  // An imported run whose bank draw is already booked to wages: refused until confirmed, then through the clearing account.
  const draw = await db.transaction(() => db.insert("financialTransactions", { societyId, accountId: "bank", date: "2026-07-17", description: "Provider payroll draw", amountCents: -95000, status: "posted" }));
  const booked = await db.transaction(() => db.insert("journalEntries", { societyId, date: "2026-07-17", source: "financialTransactionBackfill", status: "posted", memo: "Bank classification", basis: "both" }));
  await db.transaction(async () => {
    await db.insert("journalLines", { societyId, journalEntryId: booked, accountId: "wages", amountCents: 95000, side: "debit", financialTransactionId: draw });
    await db.insert("journalLines", { societyId, journalEntryId: booked, accountId: "bank", amountCents: 95000, side: "credit", financialTransactionId: draw });
  });
  const importedId = await db.transaction(() =>
    db.insert("payRuns", {
      societyId, periodStart: "2026-07-01", periodEnd: "2026-07-15", payDate: "2026-07-17", source: "import", providerName: "Wave", providerRunId: "wave-1", providerHandles: { remittances: true, slips: false }, transactionId: draw,
      grossCents: 100000, cppEmployeeCents: 5000, eiEmployeeCents: 1600, incomeTaxCents: 8000, cppEmployerCents: 5000, eiEmployerCents: 2240, netCents: 85400, createdAtISO: "x", updatedAtISO: "x",
    }),
  );
  const importedPreview = await posting.registerRunPostingPortable(contextFor(db), { societyId, id: importedId });
  assert.deepEqual(importedPreview.risks.map((risk) => risk.kind).sort(), ["bank_draw_booked", "books_entry", "imported"]);
  await assert.rejects(() => asOwner((ctx) => posting.postRegisterRunPortable(ctx, { societyId, id: importedId })), /imported from Wave.*Confirm you've checked/s, "imported runs never post without a deliberate confirmation");
  const importedEntry = await asOwner((ctx) => posting.postRegisterRunPortable(ctx, { societyId, id: importedId, confirmNotInBooks: true }));
  const importedLines = await db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", importedEntry)).collect();
  assert.equal(journalImbalance(importedLines as Array<{ amountCents: number; side: "debit" | "credit" }>), 0);
  const clearingCredit = importedLines.filter((line) => line.accountId === "clearing").reduce((sum, line) => sum + (line.side === "credit" ? line.amountCents : -line.amountCents), 0);
  assert.equal(clearingCredit, 85400 + 5000 + 1600 + 8000 + 5000 + 2240, "net pay and the CRA amounts the provider remits clear through the provider's clearing account");
  assert.ok(!importedLines.some((line) => line.accountId === "cra"), "the provider remitted, so nothing is owed to the CRA here");
}

console.log("Payroll controls: employment history, labels, separate approver, one payable per party, posting entered, imported and calculated runs.");
