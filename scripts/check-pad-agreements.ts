/**
 * Pre-authorized debit agreements (shared/padAgreements.ts,
 * shared/functions/padAgreements.ts, shared/functions/padWatch.ts):
 *
 * - the descriptions banks use for a pre-authorized debit, and matching a
 *   debit to a vendor by name or by how it appears on statements;
 * - a debit inside the agreement is covered; one over the maximum, more often
 *   than agreed, before the start or after the end is flagged; a PAD-looking
 *   debit with no agreement on file is flagged;
 * - recording an agreement or raising its limit waits for approval under the
 *   approval rules, and whoever recorded or changed it can't approve it;
 *   lowering it applies at once;
 * - a flag is cleared by an agreement, a confirmed one-off or a dispute, each
 *   with who and a note; flagged debits are counted in "Needs you" and say
 *   when the 90-day dispute window is closing;
 * - a statement import runs the watch;
 * - a member of another workspace reads and changes none of it.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { disputeWindow, looksLikePad, padDebitReasons, payeeMatches, raisesTerms } from "../shared/padAgreements";
import { addDays } from "../shared/invoicing";

/* ------------------------------------------------------------- the rules */
for (const text of ["PAD BC HYDRO", "PRE-AUTH PAYMENT TELUS", "PREAUTHORIZED DEBIT ICBC", "Pre-authorized debit", "PAP SUN LIFE", "Preauth deb"]) {
  assert.equal(looksLikePad(text), true, `"${text}" reads like a pre-authorized debit`);
}
for (const text of ["iPad purchase", "PADDLE SHOP", "Interac e-Transfer", "CHQ 0123", "Mortgage payment"]) {
  assert.equal(looksLikePad(text), false, `"${text}" is not a pre-authorized debit`);
}
assert.equal(payeeMatches(["BC Hydro"], { description: "PAD BC HYDRO 123456" }), true);
assert.equal(payeeMatches(["BC Hydro and Power Authority", "BC HYDRO"], { description: "PAD BC HYDRO" }), true, "the statement name matches when the legal name doesn't");
assert.equal(payeeMatches(["Telus Communications Inc."], { counterparty: "TELUS COMMUNICATIONS" }), true, "suffixes like Inc. are ignored");
assert.equal(payeeMatches(["Hydro One"], { description: "PAD BC HYDRO" }), false);
const terms = { maxAmountCents: 30_000, frequency: "monthly", startDate: "2026-01-01", endDate: "2026-12-31" };
assert.deepEqual(padDebitReasons(terms, { date: "2026-03-15", amountCents: -25_000 }, ["2026-02-15"]), [], "inside the agreement");
assert.deepEqual(padDebitReasons(terms, { date: "2026-03-15", amountCents: -35_000 }, ["2026-02-15"]), ["over_limit"]);
assert.deepEqual(padDebitReasons(terms, { date: "2026-02-20", amountCents: -25_000 }, ["2026-02-15"]), ["too_frequent"], "two monthly debits five days apart");
assert.deepEqual(padDebitReasons(terms, { date: "2026-03-13", amountCents: -25_000 }, ["2026-02-15"]), [], "a little early (a weekend) is fine");
assert.deepEqual(padDebitReasons(terms, { date: "2027-01-15", amountCents: -25_000 }, []), ["after_end"]);
assert.deepEqual(padDebitReasons(terms, { date: "2025-12-15", amountCents: -25_000 }, []), ["before_start"]);
assert.deepEqual(padDebitReasons({ ...terms, frequency: "as_needed" }, { date: "2026-03-02", amountCents: -100 }, ["2026-03-01"]), [], "as needed has no schedule");
assert.equal(disputeWindow("2026-01-01", "2026-03-15").deadline, "2026-04-01", "90 days to dispute");
assert.equal(disputeWindow("2026-01-01", "2026-03-15").closing, true);
assert.equal(disputeWindow("2026-01-01", "2026-04-02").closed, true);
assert.equal(raisesTerms(terms, { ...terms, maxAmountCents: 40_000 }), true, "a higher maximum is a raise");
assert.equal(raisesTerms(terms, { ...terms, frequency: "weekly" }), true, "more often is a raise");
assert.equal(raisesTerms(terms, { ...terms, endDate: undefined }), true, "no end date is a raise");
assert.equal(raisesTerms(terms, { ...terms, maxAmountCents: 20_000, endDate: "2026-06-30" }), false, "lower and shorter isn't");
console.log("PASS PAD descriptions, payee matching, covered and flagged debits, dispute window and raises");

/* ---------------------------------------------------------------- live */
const societyId = "societies_pad";
const otherSociety = "societies_other";
const now = "2026-11-01T00:00:00.000Z";
const user = (key: string, role: string) => ({ _id: `users_${key}`, societyId, role, status: "Active", displayName: key, email: `${key}@example.test` });
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Debit Society", fiscalYearEnd: "12-31", timeZone: "America/Vancouver" }, { _id: otherSociety, name: "Elsewhere" }],
    users: [user("owner", "Owner"), user("treasurer", "Treasurer"), user("admin", "Admin"), { _id: "users_outsider", societyId: otherSociety, role: "Owner", status: "Active", displayName: "outsider", authSubject: "outsider", authIssuer: "https://pad.example.test" }],
    financialConnections: [{ _id: "financialConnections_books", societyId, provider: "societyer", accountLabel: "Books", status: "connected", connectedAtISO: now, demo: false }],
    financialAccounts: [{ _id: "financialAccounts_bank", societyId, connectionId: "financialConnections_books", externalId: "bank", name: "Chequing", accountType: "Bank", currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" }],
    accountingCounterparties: [
      { _id: "accountingCounterparties_hydro", societyId, kind: "vendor", name: "BC Hydro and Power Authority", provider: "societyer", createdAtISO: now, updatedAtISO: now },
      { _id: "accountingCounterparties_telus", societyId, kind: "vendor", name: "Telus", provider: "societyer", createdAtISO: now, updatedAtISO: now },
    ],
  },
});
const runtime = (key: string) => new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: key, userId: `users_${key}`, societyId }) }).registerAll(PORTABLE_FUNCTIONS);
const owner = runtime("owner");
const treasurer = runtime("treasurer");
const admin = runtime("admin");
const outsider = new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: "outsider", issuer: "https://pad.example.test" }) }).registerAll(PORTABLE_FUNCTIONS);
type Row = Record<string, any>;
type Workspace = { today: string; agreements: Row[]; flagged: Row[]; covered: Row[]; resolved: Row[] };
const workspace = async () => (await treasurer.runQuery("padAgreements:workspace", { societyId })) as Workspace;
const today = (await workspace()).today;
const d = (days: number) => addDays(today, days);
const txn = (id: string, date: string, description: string, amountCents: number) => db.transaction(() => db.insert("financialTransactions", { _id: id, societyId, connectionId: "financialConnections_books", accountId: "financialAccounts_bank", externalId: id, date, description, amountCents }));
const line = async (id: string) => (await db.get(id, "financialTransactions")) as Row;

// Recording an agreement is a payment release: it waits for approval, and its recorder can't approve it.
const agreementId = await treasurer.runMutation("padAgreements:save", { societyId, vendorId: "accountingCounterparties_hydro", bankAccountId: "financialAccounts_bank", maxAmountCents: 30_000, expectedAmountCents: 25_000, frequency: "monthly", startDate: d(-200), statementName: "BC HYDRO" }) as string;
let agreement = (await workspace()).agreements.find((row) => row._id === agreementId)!;
assert.equal(agreement.status, "awaiting_approval");
assert.equal(agreement.canApprove, false);
assert.match(agreement.cannotApproveReason ?? "", /recorded or changed/);
await assert.rejects(() => treasurer.runMutation("padAgreements:approve", { id: agreementId }), /recorded or changed this agreement/, "whoever recorded an agreement can't approve it");

// Debits while it waits are flagged: the agreement isn't approved yet.
await txn("financialTransactions_h1", d(-110), "PAD BC HYDRO 0042", -25_000);
await treasurer.runMutation("padAgreements:scan", { societyId });
assert.deepEqual((await line("financialTransactions_h1")).padCheck.reasons, ["not_approved"]);
assert.equal(await owner.runMutation("padAgreements:approve", { id: agreementId }), "active", "someone else approves it");
assert.equal((await line("financialTransactions_h1")).padStatus, "covered", "approving it covers the debit");

// Debits inside, over and outside the agreement.
await txn("financialTransactions_h2", d(-79), "PAD BC HYDRO 0043", -24_000);
await txn("financialTransactions_h3", d(-75), "PAD BC HYDRO 0044", -10_000);
await txn("financialTransactions_h4", d(-34), "BC HYDRO PREAUTH", -45_000);
await txn("financialTransactions_t1", d(-20), "PRE-AUTHORIZED DEBIT TELUS MOBILITY", -9_000);
await txn("financialTransactions_x1", d(-10), "Interac e-Transfer to Sam", -5_000);
await treasurer.runMutation("padAgreements:scan", { societyId });
assert.equal((await line("financialTransactions_h2")).padStatus, "covered", "inside the agreement");
assert.deepEqual((await line("financialTransactions_h3")).padCheck.reasons, ["too_frequent"], "four days after the last is more often than monthly");
assert.deepEqual((await line("financialTransactions_h4")).padCheck.reasons, ["over_limit"], "over the maximum per debit");
assert.deepEqual((await line("financialTransactions_t1")).padCheck.reasons, ["no_agreement"], "a PAD from a vendor with no agreement on file");
assert.equal((await line("financialTransactions_x1")).padStatus, undefined, "other withdrawals are left alone");
const flagged = (await workspace()).flagged;
assert.deepEqual(flagged.map((row) => row._id).sort(), ["financialTransactions_h3", "financialTransactions_h4", "financialTransactions_t1"].sort());
assert.equal(flagged.find((row) => row._id === "financialTransactions_h3")!.disputeClosing, true, "a flagged debit 75 days old is approaching the 90-day dispute window");
const needs = (await treasurer.runQuery("financeHome:needsYou", { societyId })) as { counts: Record<string, { count: number }> };
assert.equal(needs.counts.debitsToCheck?.count, 3, "flagged debits are counted in Needs you");

// Lowering the terms applies at once; a debit after the new end date is flagged.
await treasurer.runMutation("padAgreements:save", { societyId, id: agreementId, vendorId: "accountingCounterparties_hydro", bankAccountId: "financialAccounts_bank", maxAmountCents: 30_000, frequency: "monthly", startDate: d(-200), endDate: d(-40), statementName: "BC HYDRO" });
agreement = (await workspace()).agreements.find((row) => row._id === agreementId)!;
assert.equal(agreement.pending, undefined, "an earlier end date applies without approval");
assert.equal(agreement.endDate, d(-40));
assert.deepEqual((await line("financialTransactions_h4")).padCheck.reasons, ["over_limit", "after_end"]);

// Raising the limit waits for approval; the current terms stay in force; the changer can't approve it.
await admin.runMutation("padAgreements:save", { societyId, id: agreementId, vendorId: "accountingCounterparties_hydro", bankAccountId: "financialAccounts_bank", maxAmountCents: 50_000, frequency: "monthly", startDate: d(-200), statementName: "BC HYDRO" });
agreement = (await workspace()).agreements.find((row) => row._id === agreementId)!;
assert.equal(agreement.pending.maxAmountCents, 50_000);
assert.equal(agreement.maxAmountCents, 30_000, "the current limit stays until the raise is approved");
await assert.rejects(() => admin.runMutation("padAgreements:approve", { id: agreementId }), /recorded or changed/, "whoever raised it can't approve it");
await assert.rejects(() => treasurer.runMutation("padAgreements:approve", { id: agreementId }), /recorded or changed/, "nor can whoever recorded it");
assert.equal(await owner.runMutation("padAgreements:approve", { id: agreementId }), "active");
agreement = (await workspace()).agreements.find((row) => row._id === agreementId)!;
assert.equal(agreement.maxAmountCents, 50_000);
assert.equal(agreement.endDate, undefined, "the raise's open end is in force");
assert.deepEqual((await line("financialTransactions_h4")).padStatus, "covered", "the raised limit covers the larger debit");

// Clearing a flag: a confirmed one-off and a dispute, each with who and a note.
await assert.rejects(() => treasurer.runMutation("padAgreements:resolve", { id: "financialTransactions_t1", kind: "one_off", note: " " }), /note/);
await treasurer.runMutation("padAgreements:resolve", { id: "financialTransactions_t1", kind: "one_off", note: "Phone bill paid once by PAD while the card was replaced" });
await treasurer.runMutation("padAgreements:resolve", { id: "financialTransactions_h3", kind: "disputed", note: "Called the bank; reversal requested" });
const resolved = await line("financialTransactions_t1");
assert.equal(resolved.padStatus, "resolved");
assert.equal(resolved.padCheck.resolution.byName, "treasurer");
assert.equal((await line("financialTransactions_h3")).padCheck.resolution.kind, "disputed");
await treasurer.runMutation("padAgreements:scan", { societyId });
assert.equal((await line("financialTransactions_t1")).padStatus, "resolved", "a resolved debit stays resolved when the watch runs again");
assert.equal(((await treasurer.runQuery("financeHome:needsYou", { societyId })) as { counts: Record<string, { count: number } | undefined> }).counts.debitsToCheck?.count ?? 0, 0);
console.log("PASS agreements wait for approval, debits inside, over and outside, flags cleared with who and why, Needs you");

// A statement import runs the watch.
await treasurer.runMutation("bankImports:importStatement", {
  societyId, accountId: "financialAccounts_bank", fileName: "december.csv", format: "csv",
  lines: [{ date: d(-2), description: "PAD UNKNOWN GYM", amountCents: -4_500 }],
});
const gym = (await db.query("financialTransactions").collect()).find((row) => row.description === "PAD UNKNOWN GYM");
assert.equal(gym?.padStatus, "flagged", "an imported PAD with no agreement is flagged on import");
console.log("PASS a statement import checks new withdrawals");

// Another workspace reads and changes none of it.
await assert.rejects(() => outsider.runQuery("padAgreements:workspace", { societyId }), /./);
await assert.rejects(() => outsider.runQuery("padAgreements:forVendor", { vendorId: "accountingCounterparties_hydro" }), /./);
await assert.rejects(() => outsider.runQuery("padAgreements:forTransaction", { id: "financialTransactions_h4" }), /./);
await assert.rejects(() => outsider.runMutation("padAgreements:approve", { id: agreementId }), /./);
await assert.rejects(() => outsider.runMutation("padAgreements:end", { id: agreementId, endDate: today, reason: "Mine" }), /./);
await assert.rejects(() => outsider.runMutation("padAgreements:resolve", { id: "financialTransactions_h4", kind: "one_off", note: "x" }), /./);
await assert.rejects(() => outsider.runMutation("padAgreements:scan", { societyId }), /./);
await assert.rejects(() => outsider.runMutation("padAgreements:save", { societyId, vendorId: "accountingCounterparties_telus", bankAccountId: "financialAccounts_bank", maxAmountCents: 1, frequency: "monthly", startDate: today }), /./);
assert.equal((await workspace()).agreements.length, 1, "nothing was added");
console.log("PASS another workspace reads and changes none of it");
