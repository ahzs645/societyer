// The transactions surface on the portable engine, seeded with the demo
// workspace: notes and receipt attach on a transaction, bulk edits with an
// exact undo, payee rename rules, and the pure helpers behind the "Needs
// attention" view, the rule prompt, "Create rule from selection" and which
// rows the table's grid editing locks.
import assert from "node:assert/strict";
import { tables } from "../src/lib/staticConvexFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import * as hub from "../shared/functions/financialHub";
import * as aliasesFns from "../shared/functions/payeeAliases";
import {
  aliasedCounterparty,
  countPayeeAliasMatches,
  findPayeeAlias,
  payeeDisplayName,
  validatePayeeAlias,
} from "../shared/payeeAliases";
import {
  attentionReasons,
  categorizedByValue,
  RECEIPT_ATTENTION_THRESHOLD_CENTS,
  receiptThresholdCents,
} from "../shared/transactionAttention";
import { draftFromSelection, selectionPayees } from "../src/features/financials/transactions/selectionRuleDraft";
import { categoryAccountOptions, transactionRowLock } from "../src/features/financials/transactions/transactionInlineEditRules";
import { keyBelongsElsewhere, POPUP_SELECTOR, TRANSACTION_PANEL_SELECTOR } from "../src/features/financials/transactions/transactionHotkeyTarget";
import { parseMoneyInput } from "../src/lib/money";

const seed: Record<string, any[]> = {};
for (const [k, v] of Object.entries(tables as Record<string, any[]>)) seed[k] = JSON.parse(JSON.stringify(v));
seed.users = seed.users.map((u: any) => ({ ...u, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${u._id}` }));
const db = new MemoryDb({ seed });
const S = seed.users[0].societyId;
const ctxFor = (userId: string): any => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
});
const owner = ctxFor(seed.users[0]._id);

// ---- notes and receipt on one transaction
const txnId = "static_tx_space";
const docId = seed.documents.find((doc: any) => doc.societyId === S)._id;
await hub.updateTransactionPortable(owner, { id: txnId, patch: { memo: "  Saturday booking  " } });
assert.equal((await db.get<any>(txnId))!.memo, "Saturday booking", "notes are trimmed and saved");
await hub.updateTransactionPortable(owner, { id: txnId, patch: { receiptDocumentId: docId } });
let row = await db.get<any>(txnId);
assert.equal(row!.receiptDocumentId, docId);
assert.equal(row!.receiptStatus, "attached", "attaching a document marks the receipt attached");
await hub.updateTransactionPortable(owner, { id: txnId, patch: { receiptDocumentId: null } });
row = await db.get<any>(txnId);
assert.equal(row!.receiptDocumentId, undefined);
assert.equal(row!.receiptStatus, "missing", "removing the document marks the receipt missing");
const foreignDoc = await db.insert("documents", { societyId: "static_society_other", title: "Other org receipt", category: "Receipt", tags: [], createdAtISO: "2026-01-01T00:00:00.000Z" });
await assert.rejects(
  hub.updateTransactionPortable(owner, { id: txnId, patch: { receiptDocumentId: foreignDoc } }),
  "another organization's document cannot be attached",
);

// ---- bulk edit + undo restores every touched field exactly
const ruleRow = seed.financialTransactions.find((t: any) => t.categorizedBy === "rule" && t.ruleApplication);
const plainRows = seed.financialTransactions.filter((t: any) => !t.categorizedBy && t.category).slice(0, 2);
const ids = [ruleRow._id, ...plainRows.map((t: any) => t._id)];
const before = await Promise.all(ids.map((id) => db.get<any>(id)));
const foreignTxn = await db.insert("financialTransactions", { societyId: "static_society_other", connectionId: "x", accountId: "y", externalId: "z", date: "2026-01-01", description: "Other org", amountCents: -100 });
const result = await hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids: [...ids, foreignTxn], patch: { category: "Bulk test", reviewed: true } });
assert.equal(result.updated, 3);
assert.equal(result.skipped, 1, "another organization's line is skipped");
assert.ok(!JSON.stringify(result).includes(foreignTxn), "the skipped line is counted, never named");
for (const id of ids) {
  const after = await db.get<any>(id);
  assert.equal(after!.category, "Bulk test");
  assert.equal(after!.categorizedBy, "manual", "a bulk category is a manual category");
  assert.equal(after!.ruleApplication, undefined);
  assert.ok(after!.reviewedAtISO, "marked reviewed");
}
const undone = await hub.restoreTransactionsPortable(owner, { societyId: S, rows: result.previous });
assert.equal(undone.restored, 3);
for (const [index, id] of ids.entries()) {
  const after = await db.get<any>(id);
  for (const field of ["category", "categorizedBy", "ruleId", "reviewedAtISO", "fundRestrictionId"]) {
    assert.deepEqual(after![field], before[index]![field], `undo restores ${field}`);
  }
  assert.deepEqual(after!.ruleApplication, before[index]!.ruleApplication, "undo restores the rule application");
}
const fund = seed.fundRestrictions[0]._id;
const funded = await hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids: plainRows.map((t: any) => t._id), patch: { fundRestrictionId: fund } });
assert.equal(funded.updated, 2);
assert.equal((await db.get<any>(plainRows[0]._id))!.fundRestrictionId, fund);
// Bulk "Set category…" picks a ledger account: the line takes the account and its name, never text that names another account.
const ledgerAccount = seed.financialAccounts.find((a: any) => a.societyId === S && a.accountType === "Expense");
assert.ok(ledgerAccount, "the demo chart has an expense account");
const byAccount = await hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids: plainRows.map((t: any) => t._id), patch: { category: "ignored text", accountingAccountId: ledgerAccount._id } });
assert.equal(byAccount.updated, 2);
for (const row of plainRows) {
  const after = await db.get<any>(row._id);
  assert.equal(after!.accountingAccountId, ledgerAccount._id, "the bulk category sets the ledger account");
  assert.equal(after!.category, ledgerAccount.name, "the category text is the account's name");
}
const accountUndo = await hub.restoreTransactionsPortable(owner, { societyId: S, rows: byAccount.previous });
assert.equal(accountUndo.restored, 2);
assert.equal((await db.get<any>(plainRows[0]._id))!.accountingAccountId, plainRows[0].accountingAccountId, "undo puts the previous account back");
const otherOrgAccount = seed.financialAccounts.find((a: any) => a.societyId !== S);
if (otherOrgAccount) await assert.rejects(hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids: [plainRows[0]._id], patch: { accountingAccountId: otherOrgAccount._id } }), undefined, "another organization's account is refused");
await assert.rejects(hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids: [], patch: { reviewed: true } }));
await assert.rejects(hub.bulkUpdateTransactionsPortable(owner, { societyId: S, ids, patch: { category: "  " } }));

// ---- payee rename rules
const created = await aliasesFns.upsertPortable(owner, { societyId: S, match: "greenway market", matchType: "exact", displayName: "Greenway Market Co-op" });
const again = await aliasesFns.upsertPortable(owner, { societyId: S, match: "Greenway  Market", matchType: "exact", displayName: "Greenway Co-op" });
assert.equal(String(again), String(created), "renaming the same payee again replaces the earlier name");
let list = await aliasesFns.listPortable(owner, { societyId: S });
assert.equal(list.length, 1);
assert.equal(list[0].displayName, "Greenway Co-op");
await assert.rejects(aliasesFns.upsertPortable(owner, { societyId: S, match: "", matchType: "exact", displayName: "x" }));
await aliasesFns.removePortable(owner, { id: String(created) });
list = await aliasesFns.listPortable(owner, { societyId: S });
assert.equal(list.length, 0);

const aliases = [
  { match: "e-transfer", matchType: "contains", displayName: "Interac e-Transfer" },
  { match: "E-TRANSFER DEPOSIT N AHMADI", matchType: "exact", displayName: "Noor Ahmadi" },
  { match: "e-transfer deposit", matchType: "contains", displayName: "Member deposit" },
];
assert.equal(findPayeeAlias(aliases, "E-TRANSFER DEPOSIT N AHMADI")?.displayName, "Noor Ahmadi", "an exact rename wins");
assert.equal(findPayeeAlias(aliases, "E-TRANSFER DEPOSIT B LEE")?.displayName, "Member deposit", "the longest contained match wins");
assert.equal(payeeDisplayName(aliases, { description: "Coffee", amountCents: -500 }), "Coffee");
assert.equal(aliasedCounterparty(aliases, { description: "E-TRANSFER WESTSIDE", counterparty: "", amountCents: 100 }), "Interac e-Transfer");
assert.equal(countPayeeAliasMatches(aliases[0], [{ description: "E-TRANSFER A", amountCents: 1 }, { description: "Cheque", amountCents: 1 }]), 1);
assert.deepEqual(validatePayeeAlias({ match: "a", matchType: "exact", displayName: "A" }), ["The new name is the same as the payee."]);

// ---- needs attention + categorised by
assert.deepEqual(attentionReasons({ amountCents: -100, category: "" }), ["uncategorized"]);
assert.deepEqual(attentionReasons({ amountCents: -RECEIPT_ATTENTION_THRESHOLD_CENTS, category: "Supplies", receiptStatus: "missing" }), ["receipt"]);
assert.deepEqual(attentionReasons({ amountCents: -100, category: "Supplies", receiptStatus: "missing" }), [], "small purchases do not need a receipt");
// One receipt rule: the claim policy's receipt threshold also applies to bank and card lines; $75 without one.
assert.equal(receiptThresholdCents(null), 75_00);
assert.equal(receiptThresholdCents({ receiptOverCents: null }), 75_00, "a policy with receipts off keeps the default for bank lines");
assert.equal(receiptThresholdCents({ receiptOverCents: 25_00 }), 25_00);
assert.deepEqual(attentionReasons({ amountCents: -30_00, category: "Supplies", receiptStatus: "missing" }, { receiptThresholdCents: 25_00 }), ["receipt"], "a lower threshold asks for more receipts");
assert.deepEqual(attentionReasons({ amountCents: -80_00, category: "Supplies", receiptStatus: "missing" }, { receiptThresholdCents: 100_00 }), [], "a higher one asks for fewer");
assert.deepEqual(attentionReasons({ amountCents: -100, category: "Fees", categorizedBy: "rule" }), ["unreviewed"]);
assert.deepEqual(attentionReasons({ amountCents: -100, category: "Fees", categorizedBy: "rule", reviewedAtISO: "2026-01-01" }), []);
assert.equal(categorizedByValue({ amountCents: 1, category: "Grants" }), "imported");
assert.equal(categorizedByValue({ amountCents: 1, category: "" }), undefined);
assert.equal(categorizedByValue({ amountCents: 1, category: "Grants", categorizedBy: "manual" }), "manual");

// ---- create rule from selection
const one = draftFromSelection([{ counterparty: "Coastal Hydro", description: "COASTAL HYDRO 0042", amountCents: -4200, category: "Utilities" }]);
assert.equal(one!.actions.category, "Utilities");
assert.deepEqual(one!.conditions.find((c) => c.field === "payee"), { field: "payee", operator: "equals", value: "Coastal Hydro" });
assert.deepEqual(one!.conditions.find((c) => c.field === "direction"), { field: "direction", value: "out" });
const many = draftFromSelection([
  { counterparty: "Ticketbay", description: "", amountCents: -900 },
  { counterparty: "ticketbay", description: "", amountCents: -800 },
  { counterparty: "Metro Transit fares", description: "", amountCents: 300 },
]);
assert.deepEqual(selectionPayees([{ counterparty: "A", amountCents: 1 }, { counterparty: "a", amountCents: 1 }]), ["A"]);
const payeeCondition: any = many!.conditions.find((c) => c.field === "payee");
assert.equal(payeeCondition.operator, "in", "several payees become payee is any of");
assert.deepEqual(payeeCondition.values, ["Ticketbay", "Metro Transit fares"]);
assert.ok(!many!.conditions.some((c) => c.field === "direction"), "mixed directions drop the direction condition");

// ---- grid editing on the transactions table: locked rows and the ledger-account choices
{
  const plain = { date: "2026-05-02", amountCents: -1000 };
  assert.equal(transactionRowLock(plain, null), null, "an ordinary row edits in place");
  assert.equal(transactionRowLock(plain, "2026-04-30"), null, "after the close date it still does");
  assert.match(transactionRowLock({ ...plain, date: "2026-04-30" }, "2026-04-30")!, /closed through 2026-04-30/, "on the close date it is locked");
  assert.match(transactionRowLock({ ...plain, reconciledAtISO: "2026-05-03T00:00:00.000Z" }, null)!, /Reconciled/);
  assert.match(transactionRowLock({ ...plain, lines: [{ id: "a", amountCents: -400 }, { id: "b", amountCents: -600 }] }, null)!, /panel/, "a split is edited in the panel");
  const demoSplit = seed.financialTransactions.find((t: any) => Array.isArray(t.lines) && t.lines.length > 1);
  assert.ok(demoSplit && transactionRowLock(demoSplit, null), "the demo's split rows are read-only in the grid");
  const options = categoryAccountOptions(seed.financialAccounts.filter((a: any) => a.societyId === S));
  assert.ok(options.length > 5, "the chart offers ledger accounts");
  const bankIds = new Set(seed.financialAccounts.filter((a: any) => a.accountType === "Bank" || a.accountType === "Credit").map((a: any) => a._id));
  assert.ok(options.every((option) => !bankIds.has(option.value)), "bank and card accounts are not categories");
  assert.ok(options.every((option) => option.keywords?.length), "typing an account's name or code finds it");
}

// ---- where R / U / ? act: only the transaction panel among dialogs, never an open popup
{
  // A stand-in for DOM elements: each matches the selectors it lists, and
  // `closest` walks up its parents like Element.closest.
  type FakeNode = { matches: string[]; parent: FakeNode | null; closest(selector: string): FakeNode | null };
  const node = (matches: string[], parent: FakeNode | null = null): FakeNode => ({
    matches,
    parent,
    closest(selector) {
      const wanted = selector.split(",").map((part) => part.trim());
      for (let at: FakeNode | null = this; at; at = at.parent) if (at.matches.some((match) => wanted.includes(match))) return at;
      return null;
    },
  });
  const popupParts = POPUP_SELECTOR.split(",").map((part) => part.trim());
  const body = node([]);
  const grid = node([], body);
  const txnPanel = node(['[role="dialog"]', TRANSACTION_PANEL_SELECTOR], body);
  const panelButton = node([], txnPanel);
  const ruleDrawer = node(['[role="dialog"]', ".inspector-panel"], body);
  const ruleField = node([], ruleDrawer);
  const renameDialog = node(['[role="dialog"]'], txnPanel);
  const menu = node([popupParts[0]], body);
  const menuItem = node([], menu);
  const listboxOption = node([], node([popupParts[1]], body));
  const openTrigger = node([popupParts[3]], txnPanel);
  assert.equal(keyBelongsElsewhere(grid), false, "the table's grid keeps R / U");
  assert.equal(keyBelongsElsewhere(panelButton), false, "the transaction panel keeps R / U");
  assert.equal(keyBelongsElsewhere(null), false, "nothing focused keeps R / U");
  assert.equal(keyBelongsElsewhere(ruleField), true, "another drawer (the rule editor) does not");
  assert.equal(keyBelongsElsewhere(renameDialog), true, "a dialog opened from the panel does not");
  assert.equal(keyBelongsElsewhere(menuItem), true, "an open menu does not");
  assert.equal(keyBelongsElsewhere(listboxOption), true, "an open listbox does not");
  assert.equal(keyBelongsElsewhere(openTrigger), true, "a trigger whose popup is open does not");
}

// ---- split line amounts parse like every other amount input
assert.equal(parseMoneyInput("(12.00)"), -1200, "accounting negatives");
assert.equal(parseMoneyInput("−5"), -500, "a typographic minus");
assert.equal(parseMoneyInput("CAD 5"), 500, "a currency code");
assert.equal(parseMoneyInput("$1,250.50"), 125050);
assert.equal(parseMoneyInput("-"), undefined, "a lone minus is not an amount");

console.log("transactions surface checks passed: receipt attach, bulk edit + undo, payee names, attention, selection rules, hotkey targets");
