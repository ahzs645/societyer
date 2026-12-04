/**
 * Separation of duties and other money controls, read as someone trying to
 * get around them (second-wave security review, December 2026):
 *
 * - payment batches: whoever made, changed or submitted a batch can't approve
 *   it, and a bill is paid only to a payee linked to its vendor: not a
 *   person's or an employee's own payee, nor one linked to nothing ("Other");
 *   a vendor's payee never takes someone's reimbursement;
 * - bills: whoever entered a bill, or changed it (as a draft or while it
 *   waited), can't approve it under a rule that blocks self-approval;
 * - expense claims: whoever sent a claim for approval, or changed what it pays,
 *   can't approve it; changing the claimant of an approved claim clears its
 *   approvals like changing the amount does;
 * - API tokens stop the day after a finance seat's "access ends on" date;
 * - the manual payment run CSV defuses formula-looking payee names.
 *
 * Every case here was first written as a failing test against the merged code.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { escapeCsvCell } from "../src/lib/csv";

const societyId = "societies_sod";
const now = "2026-11-01T00:00:00.000Z";
const user = (key: string, role: string) => ({ _id: `users_${key}`, societyId, role, status: "Active", displayName: key, email: `${key}@example.test` });
const account = (key: string, name: string, accountType: string) => ({ _id: `financialAccounts_${key}`, societyId, connectionId: "financialConnections_books", externalId: key, name, accountType, currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" });
const approvedBill = (key: string, totalCents: number) => ({
  _id: `bills_${key}`, societyId, vendorId: "accountingCounterparties_printer", vendorName: "Harbour Printing", billNumber: key, billDate: "2026-10-01", dueDate: "2026-10-31", terms: "net_30",
  status: "approved", currency: "CAD", lines: [{ key: "l1", accountId: "financialAccounts_expense", amountCents: totalCents }], totalCents, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now,
});
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Separation Society", fiscalYearEnd: "12-31", timeZone: "America/Vancouver" }],
    users: [user("owner", "Owner"), user("admin", "Admin"), user("treasurer", "Treasurer"), user("bookkeeper", "Bookkeeper")],
    financialConnections: [{ _id: "financialConnections_books", societyId, provider: "societyer", accountLabel: "Books", status: "connected", connectedAtISO: now, demo: false }],
    financialAccounts: [account("expense", "Printing", "Expense"), account("bank", "Chequing", "Bank")],
    accountingCounterparties: [{ _id: "accountingCounterparties_printer", societyId, kind: "vendor", name: "Harbour Printing", provider: "societyer", createdAtISO: now, updatedAtISO: now }],
    paymentPayees: [
      { _id: "paymentPayees_printer", societyId, name: "Harbour Printing", kind: "vendor", counterpartyId: "accountingCounterparties_printer", email: "ap@harbour.test", status: "active", createdAtISO: now, updatedAtISO: now },
      // The Treasurer's own payee, as for their reimbursements.
      { _id: "paymentPayees_treasurer", societyId, name: "Harbour Printing Ltd", kind: "person", userId: "users_treasurer", status: "active", createdAtISO: now, updatedAtISO: now },
      { _id: "paymentPayees_employee", societyId, name: "Ana Lee", kind: "employee", employeeId: "employees_ana", status: "active", createdAtISO: now, updatedAtISO: now },
      // Linked to nothing: a payee of kind "Other".
      { _id: "paymentPayees_other", societyId, name: "Harbour Printing (new account)", kind: "other", email: "pay@elsewhere.test", status: "active", createdAtISO: now, updatedAtISO: now },
    ],
    employees: [{ _id: "employees_ana", societyId, firstName: "Ana", lastName: "Lee", role: "Editor", startDate: "2025-01-01", employmentType: "PartTime", cppExempt: false, eiExempt: false }],
    bills: [approvedBill("A-1", 120_000), approvedBill("A-2", 80_000), approvedBill("A-3", 50_000), { ...approvedBill("A-4", 30_000), vendorId: undefined, vendorName: "Unlinked vendor" }],
  },
});
const runtime = (key: string) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: key, userId: `users_${key}`, societyId }),
}).registerAll(PORTABLE_FUNCTIONS);
const owner = runtime("owner");
const admin = runtime("admin");
const treasurer = runtime("treasurer");
const bookkeeper = runtime("bookkeeper");
type Row = Record<string, unknown>;
const row = async (table: string, id: string) => (await db.get(id, table)) as Row;

/* ------------------------------------------------------------ payment batches */
{
  const today = (await owner.runQuery("paymentBatches:workspace", { societyId }) as { today: string }).today;
  const manual = { societyId, format: "manual", paymentMethod: "cheque", fundingAccountId: "financialAccounts_bank", paymentDate: today };

  // A person's own payee can't take a vendor's bill, even when it is named like the vendor.
  await assert.rejects(
    () => treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-3", payeeId: "paymentPayees_treasurer" }] }),
    /payee linked to this bill/,
    "the Treasurer's own payee can't be paid a vendor's bill",
  );
  await assert.rejects(
    () => treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-3", payeeId: "paymentPayees_employee" }] }),
    /payee linked to this bill/,
    "an employee's payee can't be paid a vendor's bill",
  );

  await assert.rejects(
    () => treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-3", payeeId: "paymentPayees_other" }] }),
    /payee linked to this bill/,
    "a payee linked to nothing can't be paid a vendor's bill",
  );
  await assert.rejects(
    () => treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-4", payeeId: "paymentPayees_other" }] }),
    /vendor on the bill/,
    "a bill without a vendor gets one before a payee is chosen",
  );
  // A draft that already holds an unlinked payee is refused when it is submitted (items are re-checked).
  const sneaky = await treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-3" }] }) as string;
  const sneakyRow = await row("paymentBatches", sneaky);
  await db.transaction(() => db.patch(sneaky, { items: (sneakyRow.items as Row[]).map((item) => ({ ...item, payeeId: "paymentPayees_other", payeeName: "Harbour Printing (new account)" })) }));
  await assert.rejects(() => treasurer.runMutation("paymentBatches:submit", { id: sneaky }), /payee linked to this bill/, "submitting re-checks the payee");
  await treasurer.runMutation("paymentBatches:cancel", { id: sneaky });
  // The vendor's own payee, and no payee at all on a manual run, still pay the bill.
  const linked = await treasurer.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-3", payeeId: "paymentPayees_printer" }] }) as string;
  await treasurer.runMutation("paymentBatches:cancel", { id: linked });

  // The Bookkeeper prepares a run; the Treasurer changes it, submits it and tries to approve it alone.
  const batchId = await bookkeeper.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-1" }] }) as string;
  await treasurer.runMutation("paymentBatches:updateBatch", { id: batchId, paymentMethod: "e_transfer" });
  await treasurer.runMutation("paymentBatches:submit", { id: batchId });
  await assert.rejects(() => treasurer.runMutation("paymentBatches:approve", { id: batchId }), /prepared or changed this batch/, "whoever changed and submitted a batch can't approve it");
  await assert.rejects(() => bookkeeper.runMutation("paymentBatches:approve", { id: batchId }), /./, "the maker still can't approve it");
  assert.equal(await owner.runMutation("paymentBatches:approve", { id: batchId }), "approved", "someone who didn't touch it approves it");

  // Sending an approved batch back to draft and changing it doesn't make it the changer's to approve either.
  await treasurer.runMutation("paymentBatches:decline", { id: batchId, reason: "Pay by cheque after all" });
  await treasurer.runMutation("paymentBatches:updateBatch", { id: batchId, paymentMethod: "cheque" });
  await treasurer.runMutation("paymentBatches:submit", { id: batchId });
  await assert.rejects(() => treasurer.runMutation("paymentBatches:approve", { id: batchId }), /prepared or changed this batch/);
  const workspace = await treasurer.runQuery("paymentBatches:workspace", { societyId }) as { batches: Array<{ _id: string; canApprove: boolean; cannotApproveReason?: string }> };
  const view = workspace.batches.find((batch) => batch._id === batchId)!;
  assert.equal(view.canApprove, false, "the screen doesn't offer approval to someone who changed the batch");
  assert.match(view.cannotApproveReason ?? "", /prepared or changed/);

  // The normal flow still works: the Bookkeeper prepares and submits, the Treasurer approves.
  const second = await bookkeeper.runMutation("paymentBatches:createBatch", { ...manual, items: [{ kind: "bill", billId: "bills_A-2" }] }) as string;
  await bookkeeper.runMutation("paymentBatches:submit", { id: second });
  assert.equal(await treasurer.runMutation("paymentBatches:approve", { id: second }), "approved", "a reviewer who didn't prepare it approves it");
  const stored = await row("paymentBatches", second);
  assert.deepEqual(stored.preparerKeys, ["users_bookkeeper"], "the batch records who prepared it");

  // An e-Transfer goes to the email the run was approved with: editing the payee afterwards doesn't redirect it.
  await bookkeeper.runMutation("paymentBatches:savePayee", { societyId, id: "paymentPayees_printer", name: "Harbour Printing", kind: "vendor", counterpartyId: "accountingCounterparties_printer", email: "me@elsewhere.test" });
  const approvedRun = (await treasurer.runQuery("paymentBatches:workspace", { societyId }) as { batches: Array<{ _id: string; items: Array<{ payeeEmail?: string }> }> }).batches.find((batch) => batch._id === second)!;
  assert.equal(approvedRun.items[0].payeeEmail, "ap@harbour.test", "an approved manual run keeps the payee email it was approved with");
}

/* ---------------------------------------------------------------------- bills */
{
  const line = [{ key: "l1", accountId: "financialAccounts_expense", amountCents: 40_000 }];
  const base = { societyId, vendorId: "accountingCounterparties_printer", billDate: "2026-10-05", currency: "CAD", lines: line };

  // The Treasurer enters a bill and has the Bookkeeper send it on.
  const entered = (await treasurer.runMutation("bills:upsert", { ...base, billNumber: "B-1" }) as { id: string }).id;
  await bookkeeper.runMutation("bills:submit", { id: entered });
  await assert.rejects(() => treasurer.runMutation("bills:decide", { id: entered, decision: "approve" }), /entered this bill/, "whoever entered a bill can't approve it");
  const bulk = await treasurer.runMutation("bills:bulkApprove", { societyId, ids: [entered] }) as { skipped: Array<{ error: string }> };
  assert.match(bulk.skipped[0]?.error ?? "", /entered this bill/, "bulk approval applies the same rule");
  assert.equal((await owner.runMutation("bills:decide", { id: entered, decision: "approve" }) as { status: string }).status, "approved");

  // The Treasurer rewrites the Bookkeeper's draft; the Bookkeeper sends it on.
  const draft = (await bookkeeper.runMutation("bills:upsert", { ...base, billNumber: "B-2" }) as { id: string }).id;
  await treasurer.runMutation("bills:upsert", { ...base, id: draft, billNumber: "B-2", lines: [{ ...line[0], amountCents: 49_000 }] });
  await bookkeeper.runMutation("bills:submit", { id: draft });
  await assert.rejects(() => treasurer.runMutation("bills:decide", { id: draft, decision: "approve" }), /edited this bill/, "whoever changed a draft can't approve it");
  // Asking for changes and resubmitting doesn't wash the edit out.
  await owner.runMutation("bills:decide", { id: draft, decision: "decline", reason: "Check the amount" });
  await bookkeeper.runMutation("bills:submit", { id: draft });
  await assert.rejects(() => treasurer.runMutation("bills:decide", { id: draft, decision: "approve" }), /edited this bill/);
  // Taking it back to draft doesn't either.
  await bookkeeper.runMutation("bills:recall", { id: draft });
  await bookkeeper.runMutation("bills:submit", { id: draft });
  await assert.rejects(() => treasurer.runMutation("bills:decide", { id: draft, decision: "approve" }), /edited this bill/);
  assert.equal((await admin.runMutation("bills:decide", { id: draft, decision: "approve" }) as { status: string }).status, "approved");

  // Approved bills can't be edited (so nobody changes the amount or vendor after approval).
  await assert.rejects(() => treasurer.runMutation("bills:upsert", { ...base, id: draft, billNumber: "B-2", lines: [{ ...line[0], amountCents: 99_000 }] }), /Approved bills/);

  // The normal flow: the Bookkeeper enters and submits, the Treasurer approves.
  const normal = (await bookkeeper.runMutation("bills:upsert", { ...base, billNumber: "B-3" }) as { id: string }).id;
  await bookkeeper.runMutation("bills:submit", { id: normal });
  assert.equal((await treasurer.runMutation("bills:decide", { id: normal, decision: "approve" }) as { status: string }).status, "approved");
}

/* -------------------------------------------------------------- expense claims */
{
  const claim = { societyId, title: "Ink", category: "Office", amountCents: 12_000, currency: "CAD", incurredAtISO: "2026-10-03" };

  // The Treasurer enters a claim for someone without an account and tries to approve it alone.
  const forVolunteer = await treasurer.runMutation("expenseReports:upsert", { ...claim, claimantName: "Volunteer Vic", status: "Submitted" }) as string;
  await assert.rejects(() => treasurer.runMutation("expenseReports:decide", { id: forVolunteer, decision: "approve" }), /sent or changed this claim/, "whoever sent a claim can't approve it");
  await assert.rejects(() => treasurer.runMutation("expenseReports:setStatus", { id: forVolunteer, status: "Approved" }), /sent or changed this claim/, "the status path applies the same rule");
  await owner.runMutation("expenseReports:decide", { id: forVolunteer, decision: "approve" });
  assert.equal((await row("expenseReports", forVolunteer)).status, "Approved");

  // After approval, the claimant can't be swapped without a new approval.
  await bookkeeper.runMutation("expenseReports:upsert", { ...claim, id: forVolunteer, claimantName: "Bob Bookkeeper", claimantUserId: "users_bookkeeper", status: "Approved" });
  const swapped = await row("expenseReports", forVolunteer);
  assert.equal(swapped.status, "Submitted", "changing who is paid sends an approved claim back for approval");
  assert.deepEqual(swapped.approvals, [], "and clears its approvals");

  // Someone who changes what a submitted claim pays can't then approve it.
  const admins = await admin.runMutation("expenseReports:upsert", { ...claim, claimantName: "admin", claimantUserId: "users_admin", status: "Submitted" }) as string;
  await treasurer.runMutation("expenseReports:upsert", { ...claim, id: admins, claimantName: "admin", claimantUserId: "users_admin", amountCents: 19_000, status: "Submitted" });
  await assert.rejects(() => treasurer.runMutation("expenseReports:decide", { id: admins, decision: "approve" }), /sent or changed this claim/);
  await owner.runMutation("expenseReports:decide", { id: admins, decision: "approve" });

  // The normal flow: a member of staff submits their own claim and the Treasurer approves it.
  const own = await admin.runMutation("expenseReports:upsert", { ...claim, title: "Stamps", claimantName: "admin", claimantUserId: "users_admin", status: "Submitted" }) as string;
  await treasurer.runMutation("expenseReports:decide", { id: own, decision: "approve" });
  assert.equal((await row("expenseReports", own)).status, "Approved");
  await assert.rejects(() => admin.runMutation("expenseReports:decide", { id: own, decision: "approve" }), /./, "a claimant never approves their own claim");

  // A claim's payment can't go to a vendor's or an employee's payee.
  const today = (await owner.runQuery("paymentBatches:workspace", { societyId }) as { today: string }).today;
  for (const payeeId of ["paymentPayees_printer", "paymentPayees_employee"]) {
    await assert.rejects(
      () => bookkeeper.runMutation("paymentBatches:createBatch", { societyId, format: "manual", paymentMethod: "cheque", fundingAccountId: "financialAccounts_bank", paymentDate: today, items: [{ kind: "expense_claim", expenseReportId: own, payeeId, expenseAccountId: "financialAccounts_expense" }] }),
      /payee linked to this claimant/,
      `a reimbursement can't be paid to ${payeeId}`,
    );
  }
}

/* ------------------------------------------ approval rule changes are audited */
{
  // Without second-approver review a rule change applies at once; it must still leave a trace.
  await treasurer.runMutation("expenseReports:saveApprovalRules", { societyId, rules: [{ minAmountCents: 0, requiredApprovals: 1, approverRoles: [], approverUserIds: [], blockSelfApproval: false, enabled: true, label: "Anyone" }] });
  const logged = (await db.query("activity").collect()).filter((entry) => entry.action === "approval-rules-changed");
  assert.equal(logged.length, 1, "a direct change to the approval rules is in the audit log");
  assert.equal(logged[0].actorUserId, "users_treasurer", "stamped with who made it");
  assert.match(String(logged[0].summary), /\$0/, "and says what changed");
}

/* --------------------------------------------- spreadsheet formulas in exports */
{
  const name = '=HYPERLINK("https://example.test/x","Pay me")';
  const cell = escapeCsvCell(name);
  assert.ok(cell.startsWith('"‌='), `a quoted formula is still defused: ${cell}`);
  for (const value of ["+1", "-cmd", "@SUM(A1)", "\tx"]) assert.ok(!/^"?[=+\-@\t]/.test(escapeCsvCell(value)), `defused: ${value}`);
  const panel = readFileSync(new URL("../src/features/financials/automation/PaymentBatchPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /const quote = \(value: string\) => escapeCsvCell\(value\)/, "the manual run CSV uses the shared spreadsheet-safe cell");
  // The pay page's link token is in the address: the page sets a no-referrer policy in the document head.
  const payPage = readFileSync(new URL("../src/features/payrollSelfService/EmployeePayPage.tsx", import.meta.url), "utf8");
  assert.match(payPage, /meta\.name = "referrer";\s*meta\.content = "no-referrer";\s*document\.head\.appendChild\(meta\)/, "the employee pay page sets no-referrer in the head");
}

/* ------------------------------ API tokens end with a finance seat's access */
{
  const issuer = "https://security-fixture.test";
  process.env.SOCIETYER_API_PLATFORM_TOKEN = "security-fixture-service-token";
  const t = convexTest(schema, {
    "./_generated/server.js": () => import("../convex/_generated/server"),
    "./apiPlatform.js": () => import("../convex/apiPlatform"),
  });
  const yesterday = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const ids = await t.run(async ({ db: convexDb }) => {
    const society = await convexDb.insert("societies", { name: "Token Society", isCharity: false, isMemberFunded: false, updatedAt: 0, fiscalYearEnd: "12-31" });
    const ended = await convexDb.insert("users", { societyId: society, displayName: "Ended accountant", role: "Accountant", status: "Active", email: "e@example.test", authSubject: "ended", authIssuer: issuer, accessEndsOn: yesterday, createdAtISO: now });
    const current = await convexDb.insert("users", { societyId: society, displayName: "Current accountant", role: "Accountant", status: "Active", email: "c@example.test", authSubject: "current", authIssuer: issuer, accessEndsOn: later, createdAtISO: now });
    const client = await convexDb.insert("apiClients", { societyId: society, name: "Books sync", kind: "integration", status: "active", createdAtISO: now, updatedAtISO: now });
    for (const [hash, owner] of [["hash_ended", ended], ["hash_current", current]] as const) {
      await convexDb.insert("apiTokens", { societyId: society, clientId: client, name: hash, tokenHash: hash, tokenStart: "sk_", scopes: ["financials:read"], status: "active", createdByUserId: owner, createdAtISO: now });
    }
    return { society };
  });
  const verify = (tokenHash: string) => t.mutation(api.apiPlatform.verifyToken, { tokenHash, requiredScope: "financials:read", serviceToken: "security-fixture-service-token" }) as Promise<{ valid: boolean; reason?: string }>;
  assert.deepEqual(await verify("hash_ended"), { valid: false, reason: "principal_access_ended" }, "an ended finance seat's API token stops working");
  assert.equal((await verify("hash_current")).valid, true, "a finance seat inside its dates keeps its token");
  assert.ok(ids.society);
}

/* ----------- the pay page's bank details on the hosted runtime (vault, Convex) */
{
  const issuer = "https://pay-page-fixture.clerk.accounts.dev";
  process.env.AUTH_MODE = "clerk";
  process.env.CLERK_JWT_ISSUER_DOMAIN = issuer;
  process.env.SECRET_VAULT_ENCRYPTION_KEY = "pay-page-fixture-only";
  const t = convexTest(schema, {
    "./_generated/server.js": () => import("../convex/_generated/server"),
    "./employeePay.js": () => import("../convex/employeePay"),
    "./employeePayBanking.js": () => import("../convex/employeePayBanking"),
    "./payrollSelfService.js": () => import("../convex/payrollSelfService"),
    "./payrollSelfServiceActions.js": () => import("../convex/payrollSelfServiceActions"),
  });
  const { society, employee } = await t.run(async ({ db: convexDb }) => {
    const society = await convexDb.insert("societies", { name: "Pay Page Society", isCharity: false, isMemberFunded: false, updatedAt: 0, fiscalYearEnd: "12-31" });
    for (const [subject, role] of [["owner", "Owner"], ["treasurer", "Treasurer"], ["director", "Director"]]) {
      await convexDb.insert("users", { societyId: society, displayName: subject, role, status: "Active", email: `${subject}@example.test`, authSubject: subject, authIssuer: issuer, authProvider: "clerk", createdAtISO: now });
    }
    const employee = await convexDb.insert("employees", { societyId: society, firstName: "Ana", lastName: "Lee", birthDate: "1990-04-02", role: "Editor", startDate: "2025-01-01", employmentType: "PartTime", cppExempt: false, eiExempt: false });
    return { society, employee };
  });
  const payOwner = t.withIdentity({ issuer, subject: "owner" });
  const payTreasurer = t.withIdentity({ issuer, subject: "treasurer" });
  const issued = await payOwner.mutation(api.payrollSelfService.invite, { societyId: society, employeeId: employee, sendEmail: false }) as { token: string };
  const opened = await t.mutation(api.employeePay.verify, { token: issued.token, birthDate: "1990-04-02" }) as { ok: true; session: string };
  assert.ok(opened.ok);
  const fullAccount = "987654321012";
  await assert.rejects(() => t.mutation(api.employeePayBanking.submit, { token: issued.token, session: "f".repeat(64), institution: "003", transit: "12345", account: fullAccount, ownAccountConfirmed: true }), /session ended/, "a made-up session sends nothing");
  const sent = await t.mutation(api.employeePayBanking.submit, { token: issued.token, session: opened.session, institution: "003", transit: "12345", account: fullAccount, ownAccountConfirmed: true });
  assert.equal(JSON.stringify(sent).includes(fullAccount), false, "the employee gets back a masked summary");
  const stored = await t.run(async ({ db: convexDb }) => ({
    requests: await convexDb.query("payrollEmployeeRequests").collect(),
    vault: await convexDb.query("secretVaultItems").collect(),
    payees: await convexDb.query("paymentPayees").collect(),
    notifications: await convexDb.query("notifications").collect(),
  }));
  assert.equal(JSON.stringify(stored).includes(fullAccount), false, "the account number is stored only sealed");
  assert.equal(stored.payees.length, 0, "nothing about the payee changes until approval");
  const requestId = stored.requests[0]._id;
  // Only a payroll administrator approves; finance and governance roles can't.
  await assert.rejects(() => payTreasurer.mutation(api.employeePayBanking.approve, { societyId: society, requestId }), /Permission|employees:write/i, "a Treasurer can't approve an employee's bank change");
  const pending = await payOwner.query(api.payrollSelfService.pendingRequests, { societyId: society }) as { requests: unknown[] };
  assert.equal(JSON.stringify(pending).includes(fullAccount), false, "the administrator's queue shows the masked account only");
  await payOwner.mutation(api.employeePayBanking.approve, { societyId: society, requestId });
  await assert.rejects(() => payOwner.mutation(api.employeePayBanking.approve, { societyId: society, requestId }), /already decided/, "a request is applied once");
  const after = await t.run(async ({ db: convexDb }) => ({
    payee: (await convexDb.query("paymentPayees").collect())[0],
    requestVault: await convexDb.get(stored.requests[0].bankVaultItemId!),
    request: await convexDb.get(requestId),
  }));
  assert.equal(after.payee?.bankingMasked?.accountMasked, "••••1012", "the approved account is on the payee, masked");
  assert.equal(after.requestVault?.secretEncrypted, undefined, "the request's own sealed copy is dropped once applied");
  assert.equal(after.request?.bankVaultItemId, undefined);
  const page = await t.query(api.employeePay.page, { token: issued.token, session: opened.session });
  assert.equal(JSON.stringify(page).includes(fullAccount), false, "the pay page shows the new account masked");
}

console.log("Finance security checks passed: batch, bill and claim separation of duties, payees, CSV formulas and API token access windows.");
