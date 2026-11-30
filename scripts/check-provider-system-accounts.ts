/**
 * Provider "system" accounts (Wave makes one "Accounts Payable" per bill and
 * one "Transfer Clearing" per transfer) fold into one account per connection,
 * and later syncs resolve the folded provider ids to it instead of adding
 * rows again. Ordinary accounts that share a name are never merged.
 */
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { refreshFinancialProviderDataPortable, type ProviderAccountInput } from "../shared/functions/financialProviderRefresh";
import { systemAccountKey } from "../shared/providerSystemAccounts";

const societyId = "society", connectionId = "connection", ownerId = "owner";
const principal = { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "owner", issuer: "https://system-accounts.test", userId: ownerId, societyId } as const;
const payable = (id: string, balanceCents = 0): ProviderAccountInput => ({ externalId: id, name: "Accounts Payable", currency: "CAD", accountType: "Liability", balanceCents, isRestricted: false, providerSubtype: "PAYABLE_BILLS" });
const chequing = (id: string): ProviderAccountInput => ({ externalId: id, name: "Chequing", currency: "CAD", accountType: "Bank", balanceCents: 100, isRestricted: false, providerSubtype: "CASH_AND_BANK" });

assert.equal(systemAccountKey({ providerSubtype: "CASH_AND_BANK", name: "Chequing", accountType: "Bank", currency: "CAD" }), null);
assert.ok(systemAccountKey({ providerSubtype: "payable_bills", name: " Accounts  Payable ", accountType: "Liability", currency: "cad" }));

const db = new MemoryDb({ seed: {
  societies: [{ _id: societyId, name: "Sample" }],
  users: [{ _id: ownerId, societyId, role: "Owner", status: "Active", authSubject: principal.subject, authIssuer: principal.issuer }],
  financialConnections: [{ _id: connectionId, societyId, provider: "wave", status: "connected" }],
} });
const ctx = { db, principal, capabilities: makeCapabilities({}) } as PortableMutationCtx;
const refresh = (accounts: ProviderAccountInput[], transactions: Parameters<typeof refreshFinancialProviderDataPortable>[1]["transactions"] = []) =>
  db.transaction(() => refreshFinancialProviderDataPortable(ctx, { societyId, connectionId, accounts, transactions }));
const accounts = async () => db.query("financialAccounts").withIndex("by_connection", (q) => q.eq("connectionId", connectionId)).collect();

const first = await refresh([payable("ap-1"), payable("ap-2", 2500), payable("ap-3"), chequing("bank-1"), chequing("bank-2")]);
assert.equal(first.foldedAccounts, 2, "three payable system accounts become one");
let rows = await accounts();
const ap = rows.filter((row) => row.name === "Accounts Payable");
assert.equal(ap.length, 1);
assert.deepEqual(ap[0].aliasExternalIds, ["ap-2", "ap-3"]);
assert.equal(ap[0].balanceCents, 2500, "the folded account carries the others' balances");
assert.equal(rows.filter((row) => row.name === "Chequing").length, 2, "ordinary accounts with one name stay separate");

// The next sync: Wave still sends every id, plus a new bill's account, and a transaction on an alias.
const second = await refresh(
  [payable("ap-1"), payable("ap-2", 1000), payable("ap-3"), payable("ap-4", 500), chequing("bank-1"), chequing("bank-2")],
  [{ externalId: "txn-1", accountExternalId: "ap-3", date: "2026-06-01", description: "Bill payment", amountCents: -500 }],
);
assert.equal(second.insertedAccounts, 1, "only the new provider id is added before it folds");
assert.equal(second.foldedAccounts, 1);
rows = await accounts();
const apAgain = rows.filter((row) => row.name === "Accounts Payable");
assert.equal(apAgain.length, 1, "no duplicates come back on later syncs");
assert.deepEqual(apAgain[0].aliasExternalIds, ["ap-2", "ap-3", "ap-4"]);
assert.equal(apAgain[0].balanceCents, 1500, "balance is the current sum across every folded provider account");
const txn = (await db.query("financialTransactions").collect())[0];
assert.equal(txn.accountId, apAgain[0]._id, "a transaction on a folded provider id lands on the kept account");

// A duplicate something was recorded against keeps its own row.
const kept = await db.insert("financialAccounts", { societyId, connectionId, externalId: "ap-5", name: "Accounts Payable", currency: "CAD", accountType: "Liability", balanceCents: 0, isRestricted: false, providerSubtype: "PAYABLE_BILLS" });
await db.insert("journalLines", { societyId, accountId: kept, journalEntryId: "entry", amountCents: 1 });
const third = await refresh([payable("ap-1"), payable("ap-5"), chequing("bank-1")]);
assert.equal(third.foldedAccounts, 0);
assert.ok(await db.get(kept, "financialAccounts"), "a referenced duplicate is not removed");

console.log("Provider system accounts: duplicates fold into one account with aliases; later syncs reuse it; ordinary and referenced accounts stay.");
