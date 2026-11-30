/**
 * Imported provider pay runs connect to the money that paid them: the bank
 * draw (gross plus employer CPP, CPP2 and EI, in one debit) and the provider's
 * payroll clearing-account entries. Ambiguous or already-matched lines are
 * left alone, a bounced draw is skipped, and re-running changes nothing.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { drawWindow, payRunDrawCents } from "../shared/payrollDraws";
import { linkProviderDrawsPortable } from "../shared/functions/payrollProviderDraws";

const societyId = "society", ownerId = "owner";
const principal = { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "owner", issuer: "https://payroll-draws.test", userId: ownerId, societyId } as const;

// The formula, against a real Wave run: cost 1,180.96 = gross 1,123.20 + employer CPP/EI 57.76.
assert.equal(payRunDrawCents({ grossCents: 112320, cppEmployerCents: 5000, cpp2EmployerCents: 0, eiEmployerCents: 776 }), 118096);
assert.equal(payRunDrawCents({ grossCents: 100, cppEmployerCents: 5, eiEmployerCents: 2 }), 107, "CPP2 may be absent");
assert.deepEqual(drawWindow({ periodEnd: "2026-05-31", payDate: "2026-06-09" }), { start: "2026-05-21", end: "2026-06-23" });

const run = (id: string, periodEnd: string, payDate: string, grossCents: number, extra: Record<string, unknown> = {}) => ({
  _id: id, societyId, periodStart: `${periodEnd.slice(0, 8)}01`, periodEnd, payDate, grossCents, cppEmployerCents: 100, cpp2EmployerCents: 0, eiEmployerCents: 50,
  cppEmployeeCents: 100, eiEmployeeCents: 30, incomeTaxCents: 200, netCents: grossCents - 330, source: "import", providerName: "Wave", createdAtISO: "2026-01-01T00:00:00Z", ...extra,
});
const line = (id: string, accountId: string, date: string, amountCents: number, description: string, extra: Record<string, unknown> = {}) => ({
  _id: id, societyId, connectionId: "connection", accountId, externalId: id, date, amountCents, description, ...extra,
});

const db = new MemoryDb({ seed: {
  societies: [{ _id: societyId, name: "Sample" }],
  users: [{ _id: ownerId, societyId, role: "Owner", status: "Active", authSubject: principal.subject, authIssuer: principal.issuer }],
  financialConnections: [{ _id: "connection", societyId, provider: "wave", status: "connected" }],
  financialAccounts: [
    { _id: "bank", societyId, connectionId: "connection", externalId: "bank", name: "Vancity", currency: "CAD", accountType: "Bank", balanceCents: 0, isRestricted: false },
    { _id: "clearing", societyId, connectionId: "connection", externalId: "clearing", name: "Wave Payroll Clearing", currency: "CAD", accountType: "Asset", balanceCents: 0, isRestricted: false },
    { _id: "expense", societyId, connectionId: "connection", externalId: "expense", name: "Payroll Gross Pay", currency: "CAD", accountType: "Expense", balanceCents: 0, isRestricted: false },
  ],
  payrollSettings: [{ _id: "settings", societyId, remitterType: "regular", providerName: "Wave", clearingAccountId: "clearing", updatedAtISO: "2026-01-01T00:00:00Z" }],
  payRuns: [
    run("may", "2026-05-31", "2026-06-09", 10000), // draw 10,150
    run("june", "2026-06-30", "2026-07-08", 20000), // draw 20,150; two equal candidates
    run("july", "2026-07-31", "2026-08-07", 30000), // draw 30,150; only line is a bill payment
    run("jan", "2026-01-31", "2026-01-31", 40000), // draw 40,150; first draw bounced, redrawn
    run("zero", "2026-08-31", "2026-09-05", 0, { cppEmployerCents: 0, eiEmployerCents: 0, netCents: 0 }),
    run("manual", "2026-05-31", "2026-06-09", 10000, { source: "manual", providerName: undefined }),
  ],
  financialTransactions: [
    line("may-draw", "bank", "2026-06-05", -10150, "Preauthorized payment Wave PYRL"),
    line("may-other", "expense", "2026-06-05", -10150, "Payroll period ending May 31"), // not a bank account: ranks below
    line("may-in", "clearing", "2026-06-05", 10150, "Wave Payroll"),
    line("may-out", "clearing", "2026-05-31", -10150, "Payroll period ending May 31, 2026"),
    line("june-a", "bank", "2026-07-03", -20150, "Preauthorized payment Wave PYRL"),
    line("june-b", "bank", "2026-07-04", -20150, "Preauthorized payment Wave PYRL"),
    line("july-bill", "bank", "2026-08-04", -30150, "Wave PYRL", { matchedKind: "bill", matchedId: "bill-1" }),
    line("jan-bounced", "bank", "2026-01-28", -40150, "Preauthorized payment Wave PYRL"),
    line("jan-returned", "bank", "2026-01-29", 40150, "Returned item credit Wave PYRL"),
    line("jan-redraw", "bank", "2026-02-06", -40150, "Preauthorized payment Wave PYRL"),
    line("far", "bank", "2026-09-30", -10150, "Wave PYRL"), // outside May's window
  ],
} });
const ctx = { db, principal, capabilities: makeCapabilities({}) } as PortableMutationCtx;
const link = () => db.transaction(() => linkProviderDrawsPortable(ctx, { societyId }));

const first = await link();
assert.deepEqual(first, { linked: 2, alreadyLinked: 0, ambiguous: 1, unmatched: 1, clearingEntries: 2 });
assert.equal((await db.get("may", "payRuns"))?.transactionId, "may-draw", "the bank-account draw wins over an expense line");
const mayDraw = await db.get("may-draw", "financialTransactions");
assert.equal(mayDraw?.matchedKind, "payroll");
assert.equal(mayDraw?.matchedId, "may");
assert.equal((await db.get("jan", "payRuns"))?.transactionId, "jan-redraw", "a returned draw is skipped for the redraw");
assert.equal((await db.get("june", "payRuns"))?.transactionId, undefined, "two equal draws are left for a person");
assert.equal((await db.get("july", "payRuns"))?.transactionId, undefined, "a line matched to a bill is not taken");
assert.equal((await db.get("july-bill", "financialTransactions"))?.matchedKind, "bill");
assert.equal((await db.get("zero", "payRuns"))?.transactionId, undefined, "a zero run has no draw");
assert.equal((await db.get("manual", "payRuns"))?.transactionId, undefined, "manual runs are not provider runs");
for (const id of ["may-in", "may-out"]) {
  const entry = await db.get(id, "financialTransactions");
  assert.equal(entry?.matchedKind, "payroll", `${id} is matched to its run`);
  assert.equal(entry?.matchedId, "may");
}
assert.equal((await db.get("far", "financialTransactions"))?.matchedKind, undefined);

const again = await link();
assert.deepEqual(again, { linked: 0, alreadyLinked: 2, ambiguous: 1, unmatched: 1, clearingEntries: 0 }, "re-running changes nothing");

// A run linked earlier on its side only gets its bank line matched back.
await db.patch("june", { transactionId: "june-b" });
await link();
assert.equal((await db.get("june-b", "financialTransactions"))?.matchedId, "june");
assert.equal((await db.get("june-a", "financialTransactions"))?.matchedKind, undefined);

console.log("Payroll provider draws: draw = gross + employer CPP/CPP2/EI; bank draws and clearing entries link to their runs; ambiguous, matched and bounced lines are left; re-runs are idempotent.");
