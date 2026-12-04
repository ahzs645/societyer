// Notification settings: per-person channel × kind switches, role-gated kinds,
// workspace alert thresholds and the digests. The checks run the real portable
// handlers (with the application action policy) on a MemoryDb, so they cover
// what both the server and the in-browser workspace do.
//
//   npx tsx scripts/check-notification-settings.ts

import assert from "node:assert/strict";
import { MemoryDb, PortableRuntime, makeCapabilities } from "../shared/portable/index";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { buildDigestPlan, scanSocietyAlerts } from "../shared/functions/notifications";
import { preferenceKindFor, prefAllows, resolveNotificationRules } from "../shared/notificationCatalog";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { notifyApprovalRuleChangePending, notifyBatchChange, notifyClaimStatus, notifyEditAfterClose, notifyPayeeBankChanged, notifyPaymentReturned } from "../shared/functions/financeNotifications";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const iso = (offsetDays: number) => new Date(now + offsetDays * DAY).toISOString();
const date = (offsetDays: number) => iso(offsetDays).slice(0, 10);

const db = new MemoryDb();
const caps = makeCapabilities({});
const as = (userId: string, societyId: string) =>
  new PortableRuntime({
    db,
    capabilities: caps,
    principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `user:${userId}`, userId, societyId }),
  }).registerAll(PORTABLE_FUNCTIONS);

// --- Fixture: one workspace with an owner, a director (no finance edit) and a member.
const today = new Date(now).toISOString().slice(0, 10);
const fyEndYear = Number(today.slice(0, 4)) + (today.slice(5) > "03-31" ? 1 : 0);
const societyId = await db.insert("societies", { name: "Harbour Rowing Club", fiscalYearEnd: "03-31" });
const ownerId = await db.insert("users", { societyId, role: "Owner", status: "Active", displayName: "Olive Owner", email: "olive@example.org", phone: "+15550001111" });
const directorId = await db.insert("users", { societyId, role: "Director", status: "Active", displayName: "Dana Director", email: "dana@example.org" });
const memberId = await db.insert("users", { societyId, role: "Member", status: "Active", displayName: "Max Member", email: "max@example.org" });
const connection = await db.insert("financialConnections", { societyId, provider: "demo", status: "connected" });
const operating = await db.insert("financialAccounts", { societyId, connectionId: connection, externalId: "op", name: "Operating chequing", currency: "CAD", accountType: "Bank", subtype: "cash", balanceCents: 320_000, isRestricted: false });
await db.insert("financialAccounts", { societyId, connectionId: connection, externalId: "grant", name: "Grant fund", currency: "CAD", accountType: "Bank", balanceCents: 9_000_000, isRestricted: true });
// Travel: $150 planned, $180 spent (over). Rent: half spent. Donations: a revenue line.
for (const [category, plannedCents] of [["Travel", 15_000], ["Rent", 100_000], ["Donations", 100_000]] as const) {
  await db.insert("budgets", { societyId, fiscalYear: String(fyEndYear), category, plannedCents });
}
const txn = (externalId: string, amountCents: number, extra: Record<string, unknown>) =>
  db.insert("financialTransactions", { societyId, connectionId: connection, accountId: operating, externalId, date: today, description: externalId, amountCents, ...extra });
await txn("ferry", -18_000, { category: "Travel", receiptStatus: "missing" });
await txn("hall", -50_000, { category: "Rent", receiptStatus: "attached" });
await txn("gift", 95_000, { category: "Donations" });
await txn("mystery", -2_000, {});
await txn("card-payment", -40_000, { category: "Transfer" });
await db.insert("deadlines", { societyId, title: "Annual report", dueDate: date(10), category: "Filing" });
await db.insert("deadlines", { societyId, title: "Insurance renewal", dueDate: date(25), category: "Insurance" });
await db.insert("expenseReports", { societyId, claimantName: "Pat", title: "Oars", category: "Equipment", amountCents: 42_000, currency: "CAD", incurredAtISO: iso(-9), submittedAtISO: iso(-5), status: "Submitted", requiredApprovals: 2, approvals: [], createdAtISO: iso(-9), updatedAtISO: iso(-5) });
await db.insert("expenseReports", { societyId, claimantName: "Sam", title: "Snacks", category: "Events", amountCents: 3_000, currency: "CAD", incurredAtISO: iso(-1), submittedAtISO: iso(-1), status: "Submitted", createdAtISO: iso(-1), updatedAtISO: iso(-1) });

const owner = as(ownerId, societyId);
const director = as(directorId, societyId);
const member = as(memberId, societyId);

// --- Catalogue helpers -------------------------------------------------------------
assert.equal(preferenceKindFor({ kind: "general", linkHref: "/grants/abc" }), "grant", "legacy grant rows map to the grant kind");
assert.equal(preferenceKindFor({ kind: "general", linkHref: "/app/commitments" }), "commitment");
assert.equal(preferenceKindFor({ kind: "renewal" }), "notice", "campaign kinds map to notices");
assert.equal(preferenceKindFor({ kind: "something-new" }), "general");
assert.equal(prefAllows([], "inApp", "deadline"), true, "in-app defaults on");
assert.equal(prefAllows([], "sms", "deadline"), false, "text messages default off");
assert.equal(prefAllows([{ channel: "email", kind: "all", enabled: false }, { channel: "email", kind: "budget", enabled: true }], "email", "budget"), true, "an exact switch beats the wildcard");
assert.equal(resolveNotificationRules([]).deadline_lead.value, 14, "deadline lead defaults to 14 days");
console.log("✓ catalogue: legacy kind mapping, channel defaults, rule defaults");

// --- Thresholds: who may change them -------------------------------------------------
await owner.runMutation("notifications:setRule", { societyId, rule: "low_balance", enabled: true, value: 500_000, accountId: operating });
await owner.runMutation("notifications:setRule", { societyId, rule: "deadline_lead", enabled: true, value: 21 });
await assert.rejects(director.runMutation("notifications:setRule", { societyId, rule: "budget_line", enabled: false, value: 50 }), /Permission/, "a director can't change workspace thresholds");
await assert.rejects(owner.runMutation("notifications:setRule", { societyId, rule: "nope", enabled: true, value: 1 }), /Unknown alert threshold/);
await owner.runMutation("notifications:setRule", { societyId, rule: "claim_waiting", enabled: true, value: 9999 });
const clamped: any = (await db.query("notificationRules").collect()).find((row: any) => row.rule === "claim_waiting");
assert.equal(clamped.value, 90, "threshold values are clamped to the rule's range");
await owner.runMutation("notifications:setRule", { societyId, rule: "claim_waiting", enabled: true, value: 3 });
console.log("✓ thresholds: finance edit access required, unknown rules rejected, values clamped");

// --- The scan raises each alert once --------------------------------------------------
const first = await owner.runMutation<{ created: number }>("notifications:evaluateAlerts", { societyId });
const titles = (await db.query("notifications").collect()).map((row: any) => row.title).sort();
assert.deepEqual(titles, [
  "Claim waiting over 3 days: Oars",
  "Due soon: Annual report",
  "Operating chequing is below $5,000",
  `Travel is over budget (FY ${fyEndYear})`,
], "deadline inside the 21-day lead, Travel over plan, the low balance and the 5-day-old claim (not revenue, not a half-spent line, not a 1-day-old claim, not a deadline 25 days out)");
assert.equal(first.created, 4);
assert.equal((await owner.runMutation<{ created: number }>("notifications:evaluateAlerts", { societyId })).created, 0, "a second scan raises nothing new");
await assert.rejects(director.runMutation("notifications:evaluateAlerts", { societyId }), /Permission/, "running the scan needs task edit access");
// A week later the balance is still low: it comes back; the deadline doesn't repeat.
const later = await scanSocietyAlerts({ db } as any, societyId, now + 8 * DAY);
const balanceRows = (await db.query("notifications").collect()).filter((row: any) => row.kind === "balance");
assert.equal(balanceRows.length, 2, "a low balance is raised again after a week");
assert.ok(later.created >= 1);
// Rent crosses 90% (one alert), then goes over plan (a second alert).
await txn("hall-2", -42_000, { category: "Rent", receiptStatus: "attached" });
await scanSocietyAlerts({ db } as any, societyId, now);
await txn("hall-3", -10_000, { category: "Rent", receiptStatus: "attached" });
await scanSocietyAlerts({ db } as any, societyId, now);
const rentTitles = (await db.query("notifications").collect()).map((row: any) => row.title).filter((title: string) => title.startsWith("Rent")).sort();
assert.deepEqual(rentTitles, [`Rent is over budget (FY ${fyEndYear})`, `Rent passed 90% of budget (FY ${fyEndYear})`], "crossing the threshold, then going over plan, raises one alert each");
const claimBody = (await db.query("notifications").collect()).find((row: any) => row.kind === "approval")?.body;
assert.match(String(claimBody), /0 of 2 approvals so far\./);
console.log("✓ scan: thresholds evaluated, deduped, low balance repeats weekly");

// --- Who sees what in the app ------------------------------------------------------------
const list = (runtime: PortableRuntime) => runtime.runQuery<any[]>("notifications:list", { societyId, limit: 200 });
const memberKinds = new Set((await list(member)).map((row) => row.kind));
assert.ok(!memberKinds.has("budget") && !memberKinds.has("balance") && !memberKinds.has("approval") && !memberKinds.has("deadline"), "a member never sees finance or deadline alerts");
assert.ok((await list(director)).some((row) => row.kind === "budget"), "a director (finance read) sees budget alerts");
await owner.runMutation("notifications:setMyPref", { societyId, channel: "inApp", kind: "budget", enabled: false });
assert.ok(!(await list(owner)).some((row) => row.kind === "budget"), "turning budget alerts off in-app hides them from the owner");
assert.ok((await list(director)).some((row) => row.kind === "budget"), "…but only for the owner");
const unread = await owner.runQuery<number>("notifications:unreadCount", { societyId });
assert.equal(unread, (await list(owner)).length, "the unread count follows the same switches");
console.log("✓ in-app: role-gated kinds and personal in-app switches apply to the list and the count");

// --- Personal switches are personal ---------------------------------------------------------
await member.runMutation("notifications:setMyPref", { societyId, channel: "email", kind: "general", enabled: false });
await assert.rejects(member.runMutation("notifications:setMyPref", { societyId, channel: "email", kind: "budget", enabled: true }), /don't receive/, "can't subscribe to a kind your role can't receive");
await assert.rejects(member.runMutation("notifications:setMyPref", { societyId, channel: "pigeon", kind: "general", enabled: true }), /Unknown notification channel/);
await assert.rejects(member.runMutation("notifications:setMyPref", { societyId, channel: "sms", kind: "digest:weekly", enabled: true }), /Digests are sent by email/);
await assert.rejects(director.runQuery("notifications:listPrefs", { userId: ownerId }), /Admin|role|Permission/i, "someone else's switches need an admin");
const memberPrefs: any[] = await db.query("notificationPrefs").collect();
assert.ok(memberPrefs.every((row) => row.userId !== memberId || row.kind === "general"), "a member's save lands on their own row only");
console.log("✓ switches: saved for the signed-in person only, validated against role and channel");

// --- Settings payload --------------------------------------------------------------------
const memberSettings: any = await member.runQuery("notifications:settings", { societyId });
assert.ok(!memberSettings.kinds.includes("budget") && memberSettings.kinds.includes("general"), "members are offered only kinds they can receive");
assert.equal(memberSettings.rules.length, 0, "members see no finance or deadline thresholds");
assert.equal(memberSettings.accounts.length, 0, "no account balances without finance read");
const ownerSettings: any = await owner.runQuery("notifications:settings", { societyId });
const budgetRule = ownerSettings.rules.find((rule: any) => rule.rule === "budget_line");
assert.equal(budgetRule.canEdit, true);
assert.equal(budgetRule.preview.matches, 2, "two expense lines (Travel, Rent) are past 90%; Donations is revenue");
const directorSettings: any = await director.runQuery("notifications:settings", { societyId });
assert.ok(directorSettings.rules.every((rule: any) => rule.canEdit === false), "directors can read but not edit thresholds");
console.log("✓ settings: kinds, thresholds and accounts follow the viewer's role");

// --- Digests -----------------------------------------------------------------------------
await owner.runMutation("notifications:setMyPref", { societyId, channel: "email", kind: "digest:weekly", enabled: true });
await owner.runMutation("notifications:setMyPref", { societyId, channel: "sms", kind: "deadline", enabled: true });
const daily = await buildDigestPlan({ db } as any, societyId, "daily", now);
const ownerDaily = daily.find((row) => row.userId === ownerId)!;
assert.ok(ownerDaily.email && ownerDaily.emailLines.length > 0, "the owner gets a daily digest by default");
assert.ok(ownerDaily.phone && ownerDaily.smsSummary, "the owner opted in to texts for deadlines");
assert.ok(!daily.some((row) => row.userId === memberId), "nothing a member can see is unread, so no digest");
const weekly = await buildDigestPlan({ db } as any, societyId, "weekly", now);
assert.deepEqual(weekly.map((row) => row.userId), [ownerId], "only people who opted in get the weekly summary");
const lines = weekly[0].emailLines.join("\n");
assert.match(lines, /1 deadline due in the next 21 days\./);
assert.match(lines, /2 claims awaiting approval \(oldest waiting 5 days\)\./);
assert.match(lines, /2 transactions need attention this fiscal year: 1 uncategorized, 1 missing receipt\./, "transfers never need attention");
await owner.runMutation("notifications:setMyPref", { societyId, channel: "email", kind: "digest:daily", enabled: false });
assert.ok(!(await buildDigestPlan({ db } as any, societyId, "daily", now)).some((row) => row.userId === ownerId && row.email), "the daily digest can be turned off");
console.log("✓ digests: daily honours switches and opt-in texts; weekly is opt-in with deadlines, claims and transactions needing attention");

// --- Finance: who hears about approvals, bank details, changes after close and access ----------
{
  const fin = await db.insert("societies", { name: "Finance Notices Society", fiscalYearEnd: "12-31" });
  const user = (role: string, displayName: string) => db.insert("users", { societyId: fin, role, status: "Active", displayName, email: `${displayName.split(" ")[0].toLowerCase()}@example.org` });
  const fOwner = await user("Owner", "Fay Owner");
  const fAdmin = await user("Admin", "Abe Admin");
  const fTreasurer = await user("Treasurer", "Tess Treasurer");
  const fDirector = await user("Director", "Dov Director");
  const fBookkeeper = await user("Bookkeeper", "Ben Bookkeeper");
  const fMember = await user("Member", "Mia Member");
  const ctxAs = (userId: string): PortableMutationCtx => ({
    db, capabilities: caps,
    principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `user:${userId}`, userId, societyId: fin },
    runQuery: async () => { throw new Error("not used"); },
    runMutation: async () => { throw new Error("not used"); },
  });
  const rowsFor = async (userId: string, kind?: string) =>
    (await db.query("notifications").collect()).filter((row: any) => row.societyId === fin && row.userId === userId && (!kind || row.kind === kind));
  const recipients = async (kind: string) =>
    new Set((await db.query("notifications").collect()).filter((row: any) => row.societyId === fin && row.kind === kind).map((row: any) => row.userId));
  const clear = async () => { for (const row of await db.query("notifications").collect()) if ((row as any).societyId === fin) await db.delete((row as any)._id); };

  // A member's claim is submitted: the people who can approve it now hear, the member doesn't.
  const claimId = await db.insert("expenseReports", { societyId: fin, claimantName: "Mia Member", claimantUserId: fMember, title: "Paint", category: "Supplies", amountCents: 12_000, currency: "CAD", incurredAtISO: iso(-2), submittedAtISO: iso(0), status: "Submitted", approvals: [], createdAtISO: iso(-2), updatedAtISO: iso(0) });
  assert.equal(await notifyClaimStatus(ctxAs(fMember), claimId, "Draft"), 3);
  assert.deepEqual([...await recipients("approval_waiting")].sort(), [fAdmin, fOwner, fTreasurer].sort(), "owner, admin and treasurer (finance approval access); not the director, the bookkeeper or the claimant");
  // Declined through the real mutation: the claimant hears the outcome and the reason; the decider doesn't.
  await as(fOwner, fin).runMutation("expenseReports:decide", { id: claimId, decision: "decline", reason: "Missing receipt" });
  const outcome = await rowsFor(fMember, "approval_outcome");
  assert.equal(outcome.length, 1);
  assert.match(String((outcome[0] as any).title), /Expense claim declined: Paint/, "a declined claim reads declined, not sent back for changes");
  assert.match(String((outcome[0] as any).body), /Missing receipt/);
  assert.equal((await rowsFor(fOwner, "approval_outcome")).length, 0);
  await clear();

  // "Ask for changes" is a third decision: the claimant reads "sent back for changes" with what to change.
  const changesId = await db.insert("expenseReports", { societyId: fin, claimantName: "Mia Member", claimantUserId: fMember, title: "Mileage", category: "Travel", amountCents: 8_000, currency: "CAD", incurredAtISO: iso(-2), submittedAtISO: iso(0), status: "Submitted", approvals: [], createdAtISO: iso(-2), updatedAtISO: iso(0) });
  await as(fOwner, fin).runMutation("expenseReports:decide", { id: changesId, decision: "request_changes", reason: "Add the trip's start and end" });
  const sentBack = await rowsFor(fMember, "approval_outcome");
  assert.equal(sentBack.length, 1);
  assert.match(String((sentBack[0] as any).title), /Expense claim sent back for changes: Mileage/);
  assert.doesNotMatch(String((sentBack[0] as any).title), /declined/);
  assert.match(String((sentBack[0] as any).body), /What to change: Add the trip's start and end/);
  await clear();
  // Resubmitted: waiting again for everyone who can approve it now, from scratch (the claimant never, earlier marks cleared).
  await as(fBookkeeper, fin).runMutation("expenseReports:setStatus", { id: changesId, status: "Submitted" });
  assert.deepEqual([...await recipients("approval_waiting")].sort(), [fAdmin, fOwner, fTreasurer].sort(), "a claim sent back and resubmitted goes to the approvers again");
  const resubmitted: any = await db.get(changesId, "expenseReports");
  assert.equal(resubmitted.changesRequested, undefined);
  assert.equal(resubmitted.declinedReason, undefined);
  assert.deepEqual(resubmitted.approvals, []);
  // Approving it needs a fresh round: the owner who sent it back approves under the rules like anyone else.
  await as(fOwner, fin).runMutation("expenseReports:decide", { id: changesId, decision: "approve" });
  assert.equal(((await db.get(changesId, "expenseReports")) as any).status, "Approved");
  await clear();

  // Payment release needs two signatures, one from the Treasurer: approvers are told; once a non-Treasurer approved, only the Treasurer can finish, so only they are told again.
  await db.insert("expenseApprovalRules", { societyId: fin, order: 0, minAmountCents: 0, requiredApprovals: 1, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, createdAtISO: iso(0), updatedAtISO: iso(0) });
  await db.insert("expenseApprovalRules", { societyId: fin, order: 1, minAmountCents: 0, requiredApprovals: 2, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, appliesTo: "payments", requiredFrom: { roles: ["Treasurer"], officerTitles: [], userIds: [] }, createdAtISO: iso(0), updatedAtISO: iso(0) });
  const batchId = await db.insert("paymentBatches", { societyId: fin, number: "7", status: "awaiting_approval", totalCents: 90_000, makerKey: fAdmin, approvals: [{ userId: fOwner, name: "Fay Owner", role: "Owner", atISO: iso(0) }], items: [{ payeeName: "Printer", status: "pending" }], createdAtISO: iso(0), updatedAtISO: iso(0) });
  await notifyBatchChange(ctxAs(fAdmin), batchId, "draft");
  assert.deepEqual([...await recipients("approval_waiting")], [fTreasurer], "the maker never approves; the owner already voted; the last approval must be the treasurer's");
  // A manual run of e-Transfers and cheques is a payment release too: the same rule, the same people, named as a run.
  const runId = await db.insert("paymentBatches", { societyId: fin, number: "8", format: "manual", status: "awaiting_approval", totalCents: 40_000, makerKey: fAdmin, approvals: [{ userId: fOwner, name: "Fay Owner", role: "Owner", atISO: iso(0) }], items: [{ payeeName: "Printer", status: "pending" }], createdAtISO: iso(0), updatedAtISO: iso(0) });
  await clear();
  await notifyBatchChange(ctxAs(fAdmin), runId, "draft");
  assert.deepEqual([...await recipients("approval_waiting")], [fTreasurer], "a manual run follows the payment-release rule exactly like a bank-file batch");
  assert.match(String((await rowsFor(fTreasurer, "approval_waiting"))[0]?.title), /Payment run waiting for your approval: Run 8 \(e-Transfers and cheques\)/);
  assert.equal((await as(fTreasurer, fin).runQuery<{ payments: number }>("expenseReports:waitingForMe", { societyId: fin })).payments, 2, "the needs-you count includes the manual run");
  await db.patch(runId, { status: "approved" });
  await notifyBatchChange(ctxAs(fTreasurer), runId, "awaiting_approval");
  assert.match(String((await rowsFor(fAdmin, "approval_outcome"))[0]?.title), /Payment run approved: Run 8/, "the run's maker hears it was approved");
  await db.delete(runId);
  const waiting = await as(fTreasurer, fin).runQuery<{ payments: number; total: number }>("expenseReports:waitingForMe", { societyId: fin });
  assert.equal(waiting.payments, 1, "the needs-you count matches who was told");
  await clear();

  // A paid bill's money came back: the person who submitted it, and the treasurer and owners, are told.
  const billId = await db.insert("bills", { societyId: fin, vendorName: "Printer", billNumber: "P-9", billDate: date(-10), dueDate: date(10), status: "approved", terms: "net_30", currency: "CAD", lines: [], totalCents: 25_000, paidCents: 0, payments: [], approvals: [], timeline: [], submittedByUserId: fBookkeeper, createdAtISO: iso(-10), updatedAtISO: iso(0) });
  await notifyPaymentReturned(ctxAs(fAdmin), { societyId: fin, batch: { _id: runId, number: "8", format: "manual" }, item: { kind: "bill", billId, payeeName: "Printer", amountCents: 25_000 }, reason: "Cheque cancelled.", bankDetailsFlagged: false });
  const back = await rowsFor(fBookkeeper, "approval_outcome");
  assert.equal(back.length, 1);
  assert.match(String((back[0] as any).title), /Bill payment came back: Printer bill P-9/);
  assert.match(String((back[0] as any).body), /Cheque cancelled\. It can be paid again/);
  assert.deepEqual([...await recipients("payment_returned")].sort(), [fOwner, fTreasurer].sort(), "the treasurer and owners, never the person who marked it");
  assert.match(String((await rowsFor(fTreasurer, "payment_returned"))[0]?.body), /Run 8 \(e-Transfers and cheques\): Cheque cancelled\./);
  assert.equal((await as(fOwner, fin).runQuery<{ total: number }>("expenseReports:waitingForMe", { societyId: fin })).total, 0);
  assert.equal((await as(fDirector, fin).runQuery<{ total: number }>("expenseReports:waitingForMe", { societyId: fin })).total, 0, "a director without finance approval access has nothing waiting");
  await clear();

  // The treasurer and owners: payee bank details, a change after close (once per six hours), a pending rule change (not to the proposer).
  assert.equal(await notifyPayeeBankChanged(ctxAs(fAdmin), { societyId: fin, payeeName: "Printer" }), 2);
  assert.deepEqual([...await recipients("payee_bank_changed")].sort(), [fOwner, fTreasurer].sort());
  assert.equal(await notifyEditAfterClose(ctxAs(fBookkeeper), { societyId: fin, summary: "Edited a journal entry dated in a closed period", actorName: "Ben Bookkeeper" }), 2);
  assert.equal(await notifyEditAfterClose(ctxAs(fBookkeeper), { societyId: fin, summary: "Another edit", actorName: "Ben Bookkeeper" }), 0, "a second change in the same hours doesn't flood the bell");
  assert.equal(await notifyApprovalRuleChangePending(ctxAs(fTreasurer), { societyId: fin, proposedByName: "Tess Treasurer", proposedByUserId: fTreasurer }), 1);
  assert.deepEqual([...await recipients("approval_rule_change")], [fOwner]);

  // Finance access: owners only, and only for finance roles.
  await as(fOwner, fin).runMutation("users:setRole", { id: fDirector, role: "Accountant" });
  assert.deepEqual([...await recipients("finance_role")], [], "the owner made the change, so no owner is told about their own action");
  await as(fAdmin, fin).runMutation("users:setRole", { id: fMember, role: "Bookkeeper" });
  assert.deepEqual([...await recipients("finance_role")], [fOwner], "an admin granting a finance role tells the owners");
  assert.match(String((await rowsFor(fOwner, "finance_role"))[0]?.title), /changed from Member to Bookkeeper/);
  const before = (await recipients("finance_role")).size;
  await as(fAdmin, fin).runMutation("users:setRole", { id: fBookkeeper, role: "Viewer" });
  assert.equal((await rowsFor(fOwner, "finance_role")).length, 2, "losing a finance role is reported too");
  assert.equal(before, 1);

  // Role gating and personal switches apply to the new kinds.
  const memberFin = as(await user("Member", "Moe Member"), fin);
  const memberSettingsFin: any = await memberFin.runQuery("notifications:settings", { societyId: fin });
  assert.ok(memberSettingsFin.kinds.includes("approval_outcome") && !memberSettingsFin.kinds.includes("approval_waiting") && !memberSettingsFin.kinds.includes("finance_role"), "a member hears outcomes of what they submitted, never approval or access notices");
  const ownerSettingsFin: any = await as(fOwner, fin).runQuery("notifications:settings", { societyId: fin });
  for (const kind of ["approval_waiting", "approval_outcome", "payee_bank_changed", "payment_returned", "edit_after_close", "approval_rule_change", "finance_role", "budget"]) assert.ok(ownerSettingsFin.kinds.includes(kind), `the owner can switch ${kind}`);
  assert.ok(!memberSettingsFin.kinds.includes("payment_returned"), "a member never hears about returned payments to others");
  await assert.rejects(memberFin.runMutation("notifications:setMyPref", { societyId: fin, channel: "inApp", kind: "approval_waiting", enabled: true }), /don't receive/);
  const ownerFin = as(fOwner, fin);
  assert.ok((await ownerFin.runQuery<any[]>("notifications:list", { societyId: fin, limit: 200 })).some((row) => row.kind === "payee_bank_changed"));
  await ownerFin.runMutation("notifications:setMyPref", { societyId: fin, channel: "inApp", kind: "payee_bank_changed", enabled: false });
  assert.ok(!(await ownerFin.runQuery<any[]>("notifications:list", { societyId: fin, limit: 200 })).some((row) => row.kind === "payee_bank_changed"), "the switch hides it");
  console.log("✓ finance: approvers, outcomes, treasurer and owner notices, finance access, needs-you count, gating and switches");
}

console.log("\nNotification settings checks passed.");
