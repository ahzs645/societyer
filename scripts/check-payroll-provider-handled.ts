/**
 * Pay runs the external provider already handled (imported Wave history):
 * their CRA remittances and year-end slips were done by the provider, so they
 * create no remittance rows, no remittance or slip deadlines and no draft
 * T4s. A native run in the same year still does.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import * as fns from "../shared/functions/businessRegisters";
import { remittableCents, remittancesFromPayRuns, slipTotalsFromPayRuns } from "../shared/businessRegisters";

const societyId = "society";
const db = new MemoryDb({ seed: {
  societies: [{ _id: societyId, name: "Provider-handled payroll test" }],
  users: [{ _id: "owner", societyId, role: "Owner", status: "Active", displayName: "Owner", authIssuer: "https://issuer.test", authSubject: "sub-owner" }],
  employees: [{ _id: "sam", societyId, firstName: "Sam", lastName: "Payee", providerEmployeeId: "W-1", role: "Staff", startDate: "2025-01-01", employmentType: "FullTime", cppExempt: false, eiExempt: false }],
} });
const ctx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "verified-jwt", subject: "sub-owner", issuer: "https://issuer.test", userId: "owner", societyId },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("Unexpected nested query"); },
} as unknown as PortableMutationCtx;

const amounts = { grossCents: 300000, cppEmployeeCents: 17850, eiEmployeeCents: 4920, incomeTaxCents: 30000, cppEmployerCents: 17850, eiEmployerCents: 6888, netCents: 247230 };
const line = { employeeName: "Sam Payee", providerEmployeeId: "W-1", ...amounts };
const waveRun = (month: string, runId: string) => ({ periodStart: `2026-${month}-01`, periodEnd: `2026-${month}-15`, payDate: `2026-${month}-15`, providerRunId: runId, lines: [line] });
const both = { remittances: true, slips: true };

const remittances = async () => (await db.query("payrollRemittances").collect()) as Array<Record<string, any>>;
const generatedKeys = async () => ((await db.query("deadlines").collect()) as Array<Record<string, any>>).map((row) => String(row.sourceKey ?? "")).filter((key) => key.startsWith("payroll:")).sort();
const slips = async () => (await db.query("payrollSlips").collect()) as Array<Record<string, any>>;

/* ------------------------------------------------------------ pure rules */
const handled = { payDate: "2026-01-15", ...amounts, providerHandles: both, lines: [line] };
const native = { payDate: "2026-01-20", ...amounts, lines: [line] };
assert.deepEqual(remittancesFromPayRuns([handled], { remitterType: "regular" }), [], "a provider-remitted run owes the CRA nothing here");
assert.equal(remittancesFromPayRuns([handled, native], { remitterType: "regular" })[0].amountDueCents, remittableCents(native), "only the native run is owed");
assert.equal(slipTotalsFromPayRuns([handled], 2026).size, 0, "no slip totals from a run whose slips the provider filed");
assert.equal(remittancesFromPayRuns([{ ...handled, providerHandles: { remittances: false, slips: true } }], { remitterType: "regular" }).length, 1, "slips-only handling still leaves the remittance here");

/* -------------------------------- imported Wave history: nothing generated */
const imported = await fns.payrollImportPayRunsPortable(ctx, { societyId, providerName: "Wave", providerHandles: both, runs: [waveRun("01", "W-2026-01"), waveRun("02", "W-2026-02")] });
assert.deepEqual(imported, { created: 2, skipped: 0 });
const importedRuns = (await db.query("payRuns").collect()) as Array<Record<string, any>>;
assert.ok(importedRuns.every((run) => run.source === "import" && run.providerName === "Wave" && run.providerHandles?.remittances && run.providerHandles?.slips), "imported runs record what Wave handled");
assert.deepEqual(await remittances(), [], "no (overdue) CRA remittances from provider-handled runs");
assert.deepEqual(await generatedKeys(), [], "no remittance or T4 deadlines from provider-handled runs");
await assert.rejects(() => fns.payrollGenerateSlipsPortable(ctx, { societyId, year: 2026 }), /provider filed the 2026 slips/, "no draft T4s for slips the provider filed");
assert.deepEqual(await slips(), []);
const workspace = await fns.payrollWorkspacePortable(ctx, { societyId });
assert.equal(workspace.runs.length, 2, "the runs stay in the register");
assert.equal(workspace.summary.outstandingCents, 0, "nothing is owed to the CRA");
assert.equal(workspace.summary.openRemittanceCount, 0);

// A correction of a provider-handled run is handled by the provider too.
await fns.payrollImportPayRunsPortable(ctx, { societyId, providerName: "Wave", runs: [{ ...waveRun("02", "W-2026-02-C"), runType: "correction", correctionOfProviderRunId: "W-2026-02", lines: [{ ...line, grossCents: -10000, incomeTaxCents: -1000, netCents: -9000, cppEmployeeCents: 0, eiEmployeeCents: 0, cppEmployerCents: 0, eiEmployerCents: 0 }] }] });
assert.deepEqual(await remittances(), [], "the provider's correction run creates no remittance either");

/* --------------------------------------- a native run still does */
const nativeId = await fns.payrollSavePayRunPortable(ctx, { societyId, periodStart: "2026-10-01", periodEnd: "2026-10-15", payDate: "2026-10-15", lines: [{ employeeId: "sam", employeeName: "Sam Payee", ...amounts }] });
assert.deepEqual((await remittances()).map((row) => [row.periodStart, row.amountDueCents]), [["2026-10-01", remittableCents(amounts)]], "the native run's remittance alone");
assert.deepEqual(await generatedKeys(), ["payroll:remit:2026-10-01", "payroll:slips:T4:2026"], "native remittance and T4 deadlines");
const generatedSlips = await fns.payrollGenerateSlipsPortable(ctx, { societyId, year: 2026 });
assert.equal(generatedSlips.created, 1);
const [draft] = await slips();
assert.deepEqual([draft.status, draft.employmentIncomeCents, draft.incomeTaxCents], ["draft", amounts.grossCents, amounts.incomeTaxCents], "the draft T4 counts only the native run");

/* ------------------------------------------- operators set and clear it */
// The operator records the native run as provider-handled: its remittance and deadline go.
await fns.payrollSavePayRunPortable(ctx, { id: String(nativeId), societyId, periodStart: "2026-10-01", periodEnd: "2026-10-15", payDate: "2026-10-15", providerName: "Wave", providerHandles: { remittances: true, slips: false } });
assert.deepEqual(await remittances(), [], "marking a run provider-remitted removes its unpaid remittance");
assert.ok(!(await generatedKeys()).includes("payroll:remit:2026-10-01"), "and its open deadline");
assert.ok((await generatedKeys()).includes("payroll:slips:T4:2026"), "its slips are still prepared here");
await fns.payrollSavePayRunPortable(ctx, { id: String(nativeId), societyId, periodStart: "2026-10-01", periodEnd: "2026-10-15", payDate: "2026-10-15", providerHandles: { remittances: false, slips: false } });
assert.equal((await db.get(String(nativeId)))?.providerHandles, undefined, "clearing both stores nothing");
assert.equal((await remittances()).length, 1, "clearing it brings the remittance back");
await assert.rejects(() => fns.payrollSavePayRunPortable(ctx, { id: String(nativeId), societyId, periodStart: "2026-10-01", periodEnd: "2026-10-15", payDate: "2026-10-15", providerName: "", providerHandles: both }), /Name the payroll provider/, "a provider must be named");

// Re-importing an already recorded run can record what the provider handled.
await fns.payrollImportPayRunsPortable(ctx, { societyId, providerName: "Wave", runs: [waveRun("11", "W-2026-11")] });
assert.ok((await remittances()).some((row) => row.periodStart === "2026-11-01"), "an unmarked import is remitted here");
assert.deepEqual(await fns.payrollImportPayRunsPortable(ctx, { societyId, providerName: "Wave", providerHandles: both, runs: [waveRun("11", "W-2026-11")] }), { created: 0, skipped: 1 });
assert.ok(!(await remittances()).some((row) => row.periodStart === "2026-11-01"), "re-importing with the flag removes the unpaid remittance");

console.log("Provider-handled pay run checks passed: imported runs the provider remitted and filed create no remittances, deadlines or draft T4s; native runs still do; the flag is set, inherited by corrections and cleared explicitly.");
