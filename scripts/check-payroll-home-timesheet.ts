/**
 * Payroll home summary and period timesheets on both local runtimes:
 * - home: the next pay date and its period from a generated schedule, the
 *   to-do counts (drafts the viewer may approve, drafts waiting for someone
 *   else under the preparer rule, approved), employees
 *   without a confirmed TD1, and a finance-only reader getting no employee
 *   detail;
 * - timesheet: one save writes many work days, keeps what a day already had,
 *   skips unchanged days, records zero-hour statutory holidays and refuses
 *   (as a whole) a change to a day already in a finalized calculation;
 * - timesheet CSV and paste parsing.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { LocalStoreDb, MemoryRowStore } from "../shared/portable/localRowStore";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import type { EmployeeProfileFields, EmployerSettingsFields } from "../shared/payrollCalculation";
import { generatePaySchedule, payScheduleDates } from "../shared/payrollPaySchedule";
import { applyPastedHours, parsePastedBlock, parseTimesheetCsv, parseTimesheetHours, timesheetChanges, timesheetDays, timesheetTotals } from "../shared/payrollTimesheet";
import * as payroll from "../shared/functions/payrollCalculation";

const societyId = "home_org";
const owner = { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "home-owner", issuer: "https://home.test", userId: "home_owner", societyId } as const;
const accountant = { ...owner, subject: "home-accountant", userId: "home_accountant" } as const;
const employee = (id: string, firstName: string, extra: Record<string, unknown> = {}) => ({ _id: id, societyId, firstName, lastName: "Tester", role: "Reporter", startDate: "2025-01-01", employmentType: "PartTime", cppExempt: false, eiExempt: false, ...extra });
const seed = {
  societies: [{ _id: societyId, name: "Home test", jurisdictionCode: "CA-BC" }],
  users: [
    { _id: owner.userId, societyId, role: "Owner", status: "Active", authSubject: owner.subject, authIssuer: owner.issuer },
    { _id: accountant.userId, societyId, role: "Accountant", status: "Active", authSubject: accountant.subject, authIssuer: accountant.issuer },
    { _id: "home_admin", societyId, role: "Admin", status: "Active", authSubject: "home-admin", authIssuer: owner.issuer },
  ],
  employees: [employee("emp_a", "Avery"), employee("emp_b", "Blake"), employee("emp_c", "Casey"), employee("emp_gone", "Gone", { endDate: "2025-06-30" })],
  financialAccounts: [
    { _id: "netpay", societyId, name: "Net pay", accountType: "Liability", currency: "CAD", isRestricted: false, balanceCents: 0 },
  ],
  payrollCalculations: [
    { _id: "calc_draft", societyId, year: 2026, payDate: "2026-05-29", status: "draft", employeeIds: ["emp_a"] },
    { _id: "calc_draft_old", societyId, year: 2026, payDate: "2026-05-15", status: "draft", employeeIds: ["emp_a"] },
    { _id: "calc_draft_mine", societyId, year: 2026, payDate: "2026-05-01", status: "draft", employeeIds: ["emp_a"], preparedByUserId: "home_owner" },
    { _id: "calc_approved", societyId, year: 2026, payDate: "2026-04-30", status: "approved", employeeIds: ["emp_a"] },
    { _id: "calc_unposted", societyId, year: 2026, payDate: "2026-04-15", status: "finalized", employeeIds: ["emp_a"] },
    { _id: "calc_posted", societyId, year: 2026, payDate: "2026-03-31", status: "finalized", employeeIds: ["emp_a"], journalEntryIds: ["je_1"] },
  ],
  payrollWorkDays: [
    { _id: "day_finalized", societyId, employeeId: "emp_c", date: "2026-06-02", minutes: 240, workedOrEarned: true, postedCalculationId: "calc_posted", version: 1 },
  ],
};
const paySchedule = { firstPayDate: "2026-01-15", payLagDays: 0, shiftNonBusinessDays: true };
const employer: EmployerSettingsFields = {
  year: 2026,
  payFrequency: "semimonthly",
  payDates: payScheduleDates(generatePaySchedule("semimonthly", paySchedule, 2026)),
  paySchedule,
  eiEmployerMultiplier: 1.4,
  ehtEmployerClass: "ordinary",
  ehtOpeningRemunerationCents: 0,
  ehtOpeningThroughDate: "2025-12-31",
  ehtOpeningConfirmed: true,
  ehtOpeningSourceReference: "Confirmed zero opening",
  ehtOpeningRepresentedPayRunIds: [],
  ehtAssociated: false,
  ehtPermanentEstablishmentDays: 365,
  workSafeRatePer100Dollars: 1.2,
  workSafeAssessableLimitCents: 12750000,
  workSafeClassificationCode: "reviewed",
  workSafeRateEvidence: "Actual reviewed annual net rate",
  employerBenefitsCentsPerPay: 0,
  employerPensionPercent: 0,
  ledger: { netPayLiabilityAccountId: "netpay" },
};
const profile = (confirmed: boolean): EmployeeProfileFields => ({
  effectiveFrom: "2025-01-01",
  provinceOfEmployment: "BC",
  employmentKind: "ordinary",
  compensation: "hourly",
  rateCents: 2500,
  normalWeeklyMinutes: 2400,
  averageWeeklyMinutes: 2400,
  policy: "ordinary_bc",
  restPeriodsConfirmed: true,
  historyCompleteFrom: "2025-01-01",
  historyCompleteThrough: "2026-12-31",
  ytdConfirmed: true,
  vacationMode: "accrue",
  td1: { confirmed, declarationReference: confirmed ? "Signed TD1 on file" : "Waiting for TD1" },
  cpp: { exempt: false },
  eiExempt: false,
});

const realNow = Date.now;
Date.now = () => Date.parse("2026-06-03T18:00:00Z");
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args: ConstructorParameters<typeof Date>) {
    if (args.length) super(...args);
    else super(Date.parse("2026-06-03T18:00:00Z"));
  }
}
globalThis.Date = FixedDate as DateConstructor;

for (const runtime of ["memory", "indexed-local"] as const) {
  const db = runtime === "memory" ? new MemoryDb({ seed: structuredClone(seed) }) : new LocalStoreDb(new MemoryRowStore(structuredClone(seed), { indexed: true }));
  const ctxFor = (principal: PortableMutationCtx["principal"]) => ({ db, principal, capabilities: makeCapabilities({}) }) as PortableMutationCtx;
  const invoke = <T>(fn: (ctx: PortableMutationCtx) => Promise<T>, principal: PortableMutationCtx["principal"] = owner) => db.transaction(() => fn(ctxFor(principal)));

  await invoke((ctx) => payroll.saveEmployerSettingsPortable(ctx, { societyId, fields: employer }));
  await invoke((ctx) => payroll.saveProfilePortable(ctx, { societyId, employeeId: "emp_a", fields: profile(true) }));
  await invoke((ctx) => payroll.saveProfilePortable(ctx, { societyId, employeeId: "emp_b", fields: profile(false) }));

  /* home */
  const home = await payroll.homePortable(ctxFor(owner), { societyId });
  assert.equal(home.today, "2026-06-03", `${runtime}: organization today`);
  assert.equal(home.nextPay?.payDate, "2026-06-15", "the next pay date");
  assert.equal(home.nextPay?.periodStart, "2026-06-01", "with its period from the schedule");
  assert.equal(home.nextPay?.periodEnd, "2026-06-15");
  assert.equal(home.previousPayDate, "2026-05-29", "May 31 is a Sunday, so the last pay was the 29th");
  assert.equal(home.scheduleMissing, false);
  assert.equal(home.calculations?.drafts.count, 2, "two drafts waiting for approval");
  assert.equal(home.calculations?.drafts.latestId, "calc_draft", "the link goes to the most recent draft");
  assert.equal(home.calculations?.awaitingOthers.count, 1, "the owner prepared one draft and an administrator can approve it, so it waits for them");
  assert.equal(home.calculations?.awaitingOthers.latestId, "calc_draft_mine");
  const admin = { ...owner, subject: "home-admin", userId: "home_admin" } as const;
  const adminHome = await payroll.homePortable(ctxFor(admin), { societyId });
  assert.equal(adminHome.calculations?.drafts.count, 3, "the administrator can approve all three drafts, the owner's included");
  assert.equal(adminHome.calculations?.awaitingOthers.count, 0);
  assert.equal(home.calculations?.approved.count, 1);
  assert.equal(home.td1?.count, 2, "Blake's TD1 is unconfirmed and Casey has no payroll profile; Gone has left");
  assert.deepEqual(home.td1?.names.sort(), ["Blake Tester", "Casey Tester"]);
  const financeOnly = await payroll.homePortable(ctxFor(accountant), { societyId });
  assert.equal(financeOnly.nextPay?.payDate, "2026-06-15", "a finance-only reader still sees the pay date");
  assert.equal(financeOnly.calculations, null, "but no employee payroll records");
  assert.equal(financeOnly.td1, null, "and no names");

  /* timesheet */
  const first = await invoke((ctx) =>
    payroll.saveTimesheetPortable(ctx, {
      societyId,
      entries: [
        { employeeId: "emp_a", date: "2026-06-01", minutes: 450, kind: "work" },
        { employeeId: "emp_a", date: "2026-06-02", minutes: 0, kind: "work" },
        { employeeId: "emp_b", date: "2026-06-01", minutes: 480, kind: "work" },
        { employeeId: "emp_b", date: "2026-06-02", minutes: 0, kind: "sick_paid" },
      ],
    }),
  );
  assert.deepEqual(first, { saved: 3, unchanged: 1 }, "an empty day is not created");
  const days = async () => (await db.query<Record<string, any>>("payrollWorkDays").collect()).filter((row) => row.societyId === societyId);
  let rows = await days();
  const averyMonday = rows.find((row) => row.employeeId === "emp_a" && row.date === "2026-06-01")!;
  assert.equal(averyMonday.minutes, 450);
  assert.equal(averyMonday.workedOrEarned, true);
  assert.equal(rows.find((row) => row.employeeId === "emp_b" && row.date === "2026-06-02")!.sickLeave, "paid");
  await invoke((ctx) => payroll.saveWorkDayPortable(ctx, { societyId, id: averyMonday._id, employeeId: "emp_a", fields: { date: "2026-06-01", minutes: 450, restPremiumMinutes: 60, notes: "Production night" } }));
  const second = await invoke((ctx) =>
    payroll.saveTimesheetPortable(ctx, {
      societyId,
      entries: [
        { employeeId: "emp_a", date: "2026-06-01", minutes: 480, kind: "work" },
        { employeeId: "emp_b", date: "2026-06-01", minutes: 480, kind: "work" },
        { employeeId: "emp_a", date: "2026-07-01", minutes: 0, kind: "holiday" },
      ],
    }),
  );
  assert.deepEqual(second, { saved: 2, unchanged: 1 }, "unchanged days are left alone");
  rows = await days();
  const updated = rows.find((row) => row.employeeId === "emp_a" && row.date === "2026-06-01")!;
  assert.equal(updated.minutes, 480);
  assert.equal(updated.restPremiumMinutes, 60, "detail entered on the one-day form is kept");
  assert.equal(updated.notes, "Production night");
  const canadaDay = rows.find((row) => row.employeeId === "emp_a" && row.date === "2026-07-01")!;
  assert.equal(canadaDay.holiday, true, "a zero-hour statutory holiday is recorded");
  assert.equal(canadaDay.minutes, 0);
  const before = (await days()).length;
  await assert.rejects(
    invoke((ctx) =>
      payroll.saveTimesheetPortable(ctx, {
        societyId,
        entries: [
          { employeeId: "emp_a", date: "2026-06-03", minutes: 300, kind: "work" },
          { employeeId: "emp_c", date: "2026-06-02", minutes: 480, kind: "work" },
        ],
      }),
    ),
    /finalized/,
    "a day in a finalized calculation can't be changed",
  );
  assert.equal((await days()).length, before, "and nothing in that save is kept");
  await assert.rejects(invoke((ctx) => payroll.saveTimesheetPortable(ctx, { societyId, entries: [{ employeeId: "emp_a", date: "2026-06-04", minutes: 60, kind: "work" }] }), accountant), /required/, "a finance-only reader can't save hours");
  await assert.rejects(invoke((ctx) => payroll.saveTimesheetPortable(ctx, { societyId, entries: [{ employeeId: "emp_a", date: "2026-06-04", minutes: 60, kind: "work" }, { employeeId: "emp_a", date: "2026-06-04", minutes: 90, kind: "work" }] })), /only once/);
}
globalThis.Date = RealDate;
Date.now = realNow;

/* parsing */
assert.equal(parseTimesheetHours("7.5"), 450);
assert.equal(parseTimesheetHours("7:30"), 450);
assert.equal(parseTimesheetHours("7h30"), 450);
assert.equal(parseTimesheetHours(""), 0);
assert.equal(parseTimesheetHours("25"), null);
assert.equal(parseTimesheetHours("abc"), null);
assert.equal(timesheetDays("2026-06-01", "2026-06-15").length, 15);
assert.equal(timesheetDays("2026-01-01", "2026-12-31").length, 31, "a grid shows at most a month");
const pasted = applyPastedHours(parsePastedBlock("8\t7.5\t\n6\tx\t4\n"), 0, 1, 2, 3);
assert.deepEqual(pasted.cells, [{ row: 0, column: 1, minutes: 480 }, { row: 0, column: 2, minutes: 450 }, { row: 1, column: 1, minutes: 360 }], "cells outside the grid are dropped");
assert.deepEqual(pasted.unreadable, ["x"]);
const pastedSick = applyPastedHours(parsePastedBlock("7.5\tS\tu\n"), 0, 0, 1, 3);
assert.deepEqual(pastedSick.cells, [{ row: 0, column: 0, minutes: 450 }, { row: 0, column: 1, minutes: 0, sick: "sick_paid" }, { row: 0, column: 2, minutes: 0, sick: "sick_unpaid" }], "S and U paste as sick days, as they type");
assert.deepEqual(pastedSick.unreadable, []);
const people = [{ _id: "emp_a", name: "Avery Tester", employeeNumber: "E1" }, { _id: "emp_b", name: "Blake Tester" }];
const csv = parseTimesheetCsv(
  'Employee,Date,Hours,Type\nAvery Tester,2026-06-01,7.5,\nE1,2026-06-02,8,worked\n"Blake Tester",2026-06-01,0,unpaid sick\nNobody,2026-06-01,8,\nBlake Tester,2026-07-20,8,\nAvery Tester,2026-06-01,4,\nBlake Tester,2026-06-03,30,\n',
  people,
  { start: "2026-06-01", end: "2026-06-15" },
);
assert.equal(csv.error, null);
assert.deepEqual(csv.rows.map((row) => row.problem === null), [true, true, true, false, false, false, false]);
assert.equal(csv.rows[1].employeeId, "emp_a", "an employee number matches");
assert.equal(csv.rows[2].kind, "sick_unpaid");
assert.match(csv.rows[5].problem!, /twice/);
assert.match(parseTimesheetCsv("Name,When\nA,B", people).error!, /employee, date and hours/);
const totals = timesheetTotals([{ employeeId: "emp_a", date: "2026-06-01", minutes: 450, kind: "work" }, { employeeId: "emp_a", date: "2026-06-02", minutes: 480, kind: "work" }, { employeeId: "emp_b", date: "2026-06-01", minutes: 60, kind: "work" }]);
assert.equal(totals.byEmployee.get("emp_a"), 930);
assert.equal(totals.byDate.get("2026-06-01"), 510);
assert.equal(totals.total, 990);
const changes = timesheetChanges(
  [{ employeeId: "emp_a", date: "2026-06-01", minutes: 450, kind: "work" }, { employeeId: "emp_a", date: "2026-06-02", minutes: 0, kind: "work" }, { employeeId: "emp_b", date: "2026-06-01", minutes: 0, kind: "work" }],
  new Map([["emp_a:2026-06-01", { minutes: 450, kind: "work" as const }], ["emp_b:2026-06-01", { minutes: 60, kind: "work" as const }]]),
);
assert.deepEqual(changes.map((entry) => `${entry.employeeId}:${entry.date}`), ["emp_b:2026-06-01"], "only a cleared saved day changes");

console.log("payroll home summary and period timesheets ok");
