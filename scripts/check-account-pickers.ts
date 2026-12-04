/**
 * Archived chart accounts in pickers (shared/accountPicker.ts): every finance
 * account picker leaves out accounts archived in the chart of accounts, but a
 * record that already uses one still shows it, named and marked archived.
 * The rule lives in one helper; this checks the helper, the server lists
 * that feed pickers, and that each picker uses it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableQueryCtx } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import { accountChoiceLabel, isArchivedAccount, pickableAccounts, sameNamedAccount } from "../shared/accountPicker";
import { referenceNamesPortable } from "../shared/functions/financeHome";
import { ledgerAccountsPortable } from "../shared/functions/payrollLedgerPosting";

const accounts = [
  { _id: "rent", name: "Rent", code: "5300" },
  { _id: "old", name: "Old supplies", code: "5400", archivedAtISO: "2026-11-01T00:00:00.000Z" },
  { _id: "bank", name: "Chequing", archived: true },
  { _id: "travel", name: "Travel", archivedAtISO: null },
];
assert.deepEqual(pickableAccounts(accounts).map((row) => row._id), ["rent", "travel"], "archived accounts leave the picker");
assert.deepEqual(pickableAccounts(accounts, "old").map((row) => row._id), ["rent", "old", "travel"], "an archived account the record uses stays, in place");
assert.deepEqual(pickableAccounts(accounts, ["old", "bank", null, undefined, ""]).map((row) => row._id), ["rent", "old", "bank", "travel"], "several chosen ids (split lines, mappings)");
assert.deepEqual(pickableAccounts(accounts, new Set(["missing"])).map((row) => row._id), ["rent", "travel"], "an id that is not in the list adds nothing");
assert.equal(isArchivedAccount(accounts[1]), true);
assert.equal(isArchivedAccount(accounts[2]), true, "a flag works as well as a date");
assert.equal(isArchivedAccount(accounts[3]), false);
assert.equal(isArchivedAccount(undefined), false);
assert.equal(accountChoiceLabel(accounts[0]), "5300 Rent");
assert.equal(accountChoiceLabel(accounts[1]), "5400 Old supplies (archived)", "a kept archived account says so");
assert.equal(accountChoiceLabel(accounts[1], "5400 · Old supplies"), "5400 · Old supplies (archived)", "a picker's own label format is kept");
assert.deepEqual(sameNamedAccount(accounts, "  rent "), { account: accounts[0], archived: false }, "+ New account: a same-named account (case and spaces aside)");
assert.deepEqual(sameNamedAccount(accounts, "old   SUPPLIES"), { account: accounts[1], archived: true }, "an archived twin is reported as archived, to restore instead");
assert.equal(sameNamedAccount(accounts, "Office"), null);
assert.equal(sameNamedAccount(accounts, "   "), null);
console.log("PASS the picker rule: archived accounts out, chosen ones kept and labelled, twins found");

/* ---------------------------------------------- server lists that feed pickers */

const S = "society_main";
const issuer = "https://issuer.test";
const db = new MemoryDb({
  seed: {
    societies: [{ _id: S, name: "Synthetic Society" }],
    users: [{ _id: "u_owner", societyId: S, role: "Owner", status: "Active", displayName: "Oz", authIssuer: issuer, authSubject: "sub-u_owner" }],
    financialAccounts: [
      { _id: "acc_wages", societyId: S, name: "Wages", code: "6000", accountType: "Expense", currency: "CAD" },
      { _id: "acc_wages_old", societyId: S, name: "Old wages", code: "6001", accountType: "Expense", currency: "CAD", archivedAtISO: "2026-10-01T00:00:00.000Z" },
      { _id: "acc_cpp_old", societyId: S, name: "Old CPP payable", code: "2201", accountType: "Liability", currency: "CAD", archivedAtISO: "2026-10-01T00:00:00.000Z" },
      { _id: "acc_cpp", societyId: S, name: "CPP payable", code: "2200", accountType: "Liability", currency: "CAD" },
    ],
    payrollSettings: [{ _id: "ps", societyId: S, remitterType: "regular", ledgerAccounts: { wagesExpenseAccountId: "acc_wages_old" } }],
  },
});
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ctx: PortableQueryCtx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "sub-u_owner", issuer, userId: "u_owner", societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: nested,
};
const names = await referenceNamesPortable(ctx, { societyId: S });
assert.equal(names.accounts.find((row) => row._id === "acc_wages_old")?.archivedAtISO, "2026-10-01T00:00:00.000Z", "the transactions table's accounts say which are archived");
assert.equal(names.accounts.find((row) => row._id === "acc_wages")?.archivedAtISO, undefined);
const payroll = await ledgerAccountsPortable(ctx, { societyId: S });
const offered = payroll.options.map((row) => row._id).sort();
assert.deepEqual(offered, ["acc_cpp", "acc_wages", "acc_wages_old"], "payroll mapping: the archived account a role uses stays; the unused archived one is not offered");
assert.ok(payroll.options.find((row) => row._id === "acc_wages_old")?.archivedAtISO, "and it is marked archived");
console.log("PASS server lists carry the archive and the payroll mapping keeps its chosen account");

/* ---------------------------------------------- every picker uses the one rule */

const PICKERS: Record<string, string> = {
  "transaction category cell": "src/features/financials/transactions/useTransactionInlineEdit.ts",
  "category labels": "src/features/financials/transactions/transactionInlineEditRules.ts",
  "panel picker, rule editor, bulk Set category (LedgerAccountSelect) and + New account": "src/features/financials/rules/NewLedgerAccountDialog.tsx",
  "split lines in the panel": "src/features/financials/transactions/TransactionLinesEditor.tsx",
  "bill lines": "src/features/bills/BillDrawer.tsx",
  "vendor default account": "src/features/bills/VendorDrawer.tsx",
  "bill credits and refunds": "src/features/bills/BillAdjustments.tsx",
  "invoice account mapping": "src/features/invoicing/InvoiceGlMappingDrawer.tsx",
  "journal entry grid": "src/features/financials/components/JournalLinesGrid.tsx",
  "journal entry editor": "src/features/financials/registers/JournalEntryEditor.tsx",
  "accounting workbench": "src/features/financials/pages/AccountingWorkbenchPage.tsx",
  "payroll ledger accounts": "shared/functions/payrollLedgerPosting.ts",
  "payroll ledger account labels": "src/features/payrollCalculation/PayrollControlsSettings.tsx",
  "payroll clearing account": "src/features/businessRegisters/PayrollSettingsDrawer.tsx",
  "budget lines": "src/features/financials/budgets/BudgetLineDrawer.tsx",
  "recurring schedules, online payments (AccountSelect)": "src/features/financials/automation/financeWorkflow.tsx",
  "claim reimbursement posting": "src/features/financials/approvals/ClaimDetailDrawer.tsx",
  "year-end adjustments": "src/features/financials/pages/YearEndClosePage.tsx",
  "new statement": "src/features/financials/reconciliation/StartReconciliationModal.tsx",
};
for (const [picker, file] of Object.entries(PICKERS)) {
  const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.ok(/accountPicker|usePickableAccounts/.test(text), `${picker} (${file}) uses shared/accountPicker.ts`);
  assert.ok(!/!account\.archivedAtISO \|\|/.test(text), `${picker} has no hand-written archive rule left`);
}
console.log(`PASS ${Object.keys(PICKERS).length} pickers use the shared rule`);
