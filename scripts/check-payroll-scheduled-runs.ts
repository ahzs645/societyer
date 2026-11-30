/**
 * Pay runs dated after today are scheduled, not paid (an imported provider
 * register can already hold the next run). They stay in the register but stay
 * out of the paid-to-date figures: gross pay, source deductions and CPP2 for
 * the year, and what is owed to the CRA now (the summary's outstanding amount
 * and next remittance). Their remittance deadlines stay, with real due dates.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import * as fns from "../shared/functions/businessRegisters";
import { isScheduledPayRun, payrollYearTotals, remittableCents } from "../shared/businessRegisters";
import { addDays } from "../shared/invoicing";

const amounts = { grossCents: 300000, cppEmployeeCents: 17850, cpp2EmployeeCents: 500, eiEmployeeCents: 4920, incomeTaxCents: 30000, cppEmployerCents: 17850, cpp2EmployerCents: 500, eiEmployerCents: 6888, netCents: 246730 };

/* ------------------------------------------------------------ pure rules */
assert.equal(isScheduledPayRun({ payDate: "2026-11-30" }, "2026-11-30"), false, "a run paid today is paid");
assert.equal(isScheduledPayRun({ payDate: "2026-12-01" }, "2026-11-30"), true, "a run dated tomorrow is scheduled");

const register = [
  { payDate: "2026-11-15", ...amounts },
  { payDate: "2026-11-30", ...amounts },
  { payDate: "2026-12-31", ...amounts, grossCents: 450000 },
  { payDate: "2027-01-15", ...amounts },
  { payDate: "2025-12-31", ...amounts },
];
const totals = payrollYearTotals(register, 2026, "2026-11-30");
assert.equal(totals.runCount, 2, "only runs paid on or before today count as paid");
assert.equal(totals.grossCents, 600000, "the scheduled December run adds nothing to gross pay to date");
assert.equal(totals.remittableCents, 2 * remittableCents(amounts), "nor to source deductions");
assert.equal(totals.cpp2EmployeeCents + totals.cpp2EmployerCents, 2000, "nor to CPP2");
assert.equal(totals.scheduledRunCount, 1, "this year's scheduled run is counted separately");
assert.equal(totals.scheduledGrossCents, 450000);
assert.equal(payrollYearTotals(register, 2026, "2027-01-01").runCount, 3, "once its pay date passes, the run counts as paid");

/* ------------------------------------------- the payroll workspace summary */
const societyId = "society";
const db = new MemoryDb({ seed: {
  societies: [{ _id: societyId, name: "Scheduled payroll test" }],
  users: [{ _id: "owner", societyId, role: "Owner", status: "Active", displayName: "Owner", authIssuer: "https://issuer.test", authSubject: "sub-owner" }],
} });
const ctx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "verified-jwt", subject: "sub-owner", issuer: "https://issuer.test", userId: "owner", societyId },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("Unexpected nested query"); },
} as unknown as PortableMutationCtx;

// The workspace's own calendar day (the organization's time zone).
const { today } = await fns.payrollWorkspacePortable(ctx, { societyId });
const year = Number(today.slice(0, 4));
const tomorrow = addDays(today, 1);
const nextYear = `${year + 1}-01-15`;
const run = (payDate: string, providerRunId: string) => ({ periodStart: payDate, periodEnd: payDate, payDate, providerRunId, ...amounts });
await fns.payrollImportPayRunsPortable(ctx, { societyId, providerName: "Test payroll", runs: [run(today, "paid"), run(tomorrow, "tomorrow"), run(nextYear, "next-year")] });

const workspace = await fns.payrollWorkspacePortable(ctx, { societyId });
assert.equal(workspace.runs.length, 3, "scheduled runs stay in the register");
const tomorrowThisYear = tomorrow.startsWith(String(year));
assert.equal(workspace.summary.ytdRunCount, 1, "one run is paid so far");
assert.equal(workspace.summary.ytdGrossCents, amounts.grossCents, "gross pay to date leaves out scheduled runs");
assert.equal(workspace.summary.ytdRemittableCents, remittableCents(amounts), "source deductions to date leave out scheduled runs");
assert.equal(workspace.summary.ytdCpp2EmployeeCents + workspace.summary.ytdCpp2EmployerCents, 1000);
assert.equal(workspace.summary.scheduledRunCount, tomorrowThisYear ? 1 : 0, "this year's scheduled runs are counted separately");
assert.equal(workspace.summary.scheduledGrossCents, tomorrowThisYear ? amounts.grossCents : 0);
assert.equal(workspace.summary.outstandingCents, remittableCents(amounts), "only the paid run's deductions are owed to the CRA now");
assert.equal(workspace.summary.nextRemittance?.amountCents, remittableCents(amounts), "the next remittance shows what is owed now");
assert.ok(workspace.remittances.some((row) => row.periodStart <= nextYear && row.periodEnd >= nextYear), "the scheduled run's remittance stays in the register");

// The Deadlines page still lists what a scheduled run will owe, with its real
// due date, so nothing waits on a later sync to appear.
const deadlineKeys = ((await db.query("deadlines").collect()) as Array<{ sourceKey?: string }>).map((row) => String(row.sourceKey ?? ""));
assert.ok(deadlineKeys.includes(`payroll:slips:T4:${year}`), "a year with a paid run owes T4 slips");
assert.ok(deadlineKeys.some((key) => key.startsWith(`payroll:remit:${year + 1}-01`)), "the scheduled run's remittance keeps its deadline");

console.log("Scheduled pay run checks passed.");
