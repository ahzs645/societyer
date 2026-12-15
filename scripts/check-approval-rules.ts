/**
 * Approval rules that fit bylaws: what a rule applies to (claims, bills,
 * payment releases or everything), "at least one approval must come from" a
 * group (workspace roles, officer positions from the governance registers,
 * named people), a payee condition, the plain-language summary, whether the
 * people in the workspace can meet a rule, and what removing or demoting
 * someone does to the rules. Stored rules without the new fields behave as
 * they always have.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import {
  DEFAULT_APPROVAL_RULES,
  approvalProgress,
  approverEligibility,
  approverImpact,
  capacityAmong,
  describeApprovalRule,
  diffApprovalRules,
  payeeKey,
  titleKey,
  ruleForAmount,
  ruleForItem,
  validateApprovalRules,
  type ApprovalRule,
  type ApproverPerson,
} from "../shared/expenseApprovals";
import { normalizeVendorName } from "../shared/payeeNames";
import { payeeKey as t4aPayeeKey } from "../shared/t4aSlips";

const base = { approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true } satisfies Partial<ApprovalRule>;

/* ---------------------------------------------- old rules read as before */
for (const kind of ["claim", "bill", "payment"] as const) {
  assert.equal(ruleForItem(DEFAULT_APPROVAL_RULES, { kind, amountCents: 4999_99 })?.requiredApprovals, 1, `${kind}: default below $5,000`);
  assert.equal(ruleForItem(DEFAULT_APPROVAL_RULES, { kind, amountCents: 5000_00 })?.requiredApprovals, 2, `${kind}: default at $5,000`);
}
assert.equal(ruleForAmount(DEFAULT_APPROVAL_RULES, 5000_00)?.requiredApprovals, 2);
assert.deepEqual(validateApprovalRules(DEFAULT_APPROVAL_RULES), []);
assert.ok(validateApprovalRules([{ ...DEFAULT_APPROVAL_RULES[1] }]).some((error) => /\$0/.test(error)), "a $0 rule is still required");

/* ------------------------------------------------------------ applies to */
const twoSignaturesOnRelease: ApprovalRule[] = [
  { ...base, minAmountCents: 0, requiredApprovals: 1 },
  { ...base, minAmountCents: 0, requiredApprovals: 2, appliesTo: "payments" },
];
assert.equal(ruleForItem(twoSignaturesOnRelease, { kind: "bill", amountCents: 250_000 })?.requiredApprovals, 1, "the bill stage keeps one approval");
assert.equal(ruleForItem(twoSignaturesOnRelease, { kind: "claim", amountCents: 250_000 })?.requiredApprovals, 1);
assert.equal(ruleForItem(twoSignaturesOnRelease, { kind: "payment", amountCents: 250_000 })?.requiredApprovals, 2, "payment release needs two signatures");
assert.deepEqual(validateApprovalRules(twoSignaturesOnRelease), []);
// A bills-only rule set leaves claims and payments without a $0 rule.
assert.match(validateApprovalRules([{ ...base, minAmountCents: 0, requiredApprovals: 1, appliesTo: "bills" }]).join(" "), /expense claims and payment releases/);
// A kind-specific rule wins over an everything rule at the same threshold, the higher threshold still wins across them.
const mixed: ApprovalRule[] = [
  { ...base, minAmountCents: 0, requiredApprovals: 1 },
  { ...base, minAmountCents: 100_000, requiredApprovals: 3 },
  { ...base, minAmountCents: 100_000, requiredApprovals: 2, appliesTo: "bills" },
];
assert.equal(ruleForItem(mixed, { kind: "bill", amountCents: 150_000 })?.requiredApprovals, 2);
assert.equal(ruleForItem(mixed, { kind: "payment", amountCents: 150_000 })?.requiredApprovals, 3);

/* ------------------------------------------------------------- payee */
const payeeRules: ApprovalRule[] = [
  { ...base, minAmountCents: 0, requiredApprovals: 1 },
  { ...base, minAmountCents: 0, requiredApprovals: 2, appliesTo: "bills", payee: { ids: [], names: ["Coastal Hydro Ltd."] } },
];
assert.equal(ruleForItem(payeeRules, { kind: "bill", amountCents: 5_00, payeeNames: ["coastal hydro ltd"] })?.requiredApprovals, 2, "names match without case or punctuation");
assert.equal(ruleForItem(payeeRules, { kind: "bill", amountCents: 5_00, payeeNames: ["Printer Co"] })?.requiredApprovals, 1, "other payees keep the general rule");
assert.equal(ruleForItem(payeeRules, { kind: "payment", amountCents: 5_00, payeeNames: ["Coastal Hydro Ltd."] })?.requiredApprovals, 1, "the payee rule is for bills only");
const batchPayees = ruleForItem([...payeeRules, { ...base, minAmountCents: 0, requiredApprovals: 3, appliesTo: "payments", payee: { ids: ["paymentPayees_x"], names: [] } }], { kind: "payment", amountCents: 1, payeeIds: ["paymentPayees_a", "paymentPayees_x"] });
assert.equal(batchPayees?.requiredApprovals, 3, "a batch that pays the payee falls under the payee's rule");
// One name comparison everywhere: the rule's payee condition matches names the way bills are matched to
// vendors and payouts to T4A vendors ("Inc.", "Ltd.", "&" and accents don't matter).
assert.equal(ruleForItem(payeeRules, { kind: "bill", amountCents: 5_00, payeeNames: ["COASTAL HYDRO INC."] })?.requiredApprovals, 2, "Coastal Hydro Ltd. and COASTAL HYDRO INC. are the same payee");
for (const name of ["Coastal Hydro Inc.", "Smith & Sons Ltd.", "Café Rémy", "The Print Shop Co."]) {
  assert.equal(payeeKey(name), normalizeVendorName(name), `approval rules compare ${name} as vendor matching does`);
  assert.equal(t4aPayeeKey(name), normalizeVendorName(name), `T4A matching compares ${name} as vendor matching does`);
}
// Officer positions keep their own comparison: a Co-Chair is not the Chair.
assert.notEqual(titleKey("Co-Chair"), titleKey("Chair"));
// A manual run of e-Transfers and cheques is a payment release: the summary says so.
assert.match(describeApprovalRule({ ...base, minAmountCents: 0, requiredApprovals: 2, appliesTo: "payments" }), /^All payment releases \(bank files, e-Transfers and cheques\) need 2 approvals/);

/* ------------------------------- any two, one of whom is Treasurer or President */
const bylaw: ApprovalRule = {
  ...base, minAmountCents: 0, requiredApprovals: 2, appliesTo: "payments",
  requiredFrom: { roles: [], officerTitles: ["Treasurer", "President"], userIds: [] },
  requiredFromUserIds: ["users_tre", "users_pres"],
};
const item = (approvals: { userId: string; role?: string }[] = [], claimantUserId?: string) => ({ amountCents: 10_000, claimantUserId, approvals: approvals.map((vote) => ({ ...vote, name: vote.userId, atISO: "2026-12-01" })) });
const dirA = { _id: "users_dirA", role: "Director" };
const dirB = { _id: "users_dirB", role: "Director" };
const tre = { _id: "users_tre", role: "Director" };
const pres = { _id: "users_pres", role: "Admin" };
assert.equal(approverEligibility(bylaw, dirA, item()).eligible, true, "a signing officer outside the group may cast the first approval");
const afterDirA = item([{ userId: "users_dirA", role: "Director" }]);
const refused = approverEligibility(bylaw, dirB, afterDirA);
assert.equal(refused.eligible, false, "the second approval must come from the Treasurer or President");
assert.match(refused.eligible ? "" : refused.reason, /Treasurer or President/);
assert.equal(approverEligibility(bylaw, tre, afterDirA).eligible, true);
assert.equal(approverEligibility(bylaw, pres, afterDirA).eligible, true);
assert.deepEqual(approvalProgress(bylaw, item([{ userId: "users_dirA" }, { userId: "users_dirB" }])).complete, false, "two approvals without the group are not complete");
assert.equal(approvalProgress(bylaw, item([{ userId: "users_dirA" }, { userId: "users_tre" }])).complete, true);
assert.equal(approverEligibility(bylaw, dirB, item([{ userId: "users_tre", role: "Director" }])).eligible, true, "once the Treasurer approved, any signing officer completes it");
// Self-approval: the Treasurer who prepared the payment can't approve it, so the President must.
assert.equal(approverEligibility(bylaw, tre, item([], "users_tre")).eligible, false);
assert.equal(approverEligibility(bylaw, dirA, item([], "users_tre")).eligible, true);
assert.equal(approverEligibility(bylaw, dirB, item([{ userId: "users_dirA", role: "Director" }], "users_tre")).eligible, false);
assert.equal(approverEligibility({ ...bylaw, blockSelfApproval: false }, tre, item([], "users_tre")).eligible, true, "self-approval only when the rule allows it");
// A group member may approve even when the rule's pool leaves them out.
assert.equal(approverEligibility({ ...bylaw, approverRoles: ["Owner"] }, tre, item()).eligible, true);
assert.equal(approverEligibility({ ...bylaw, approverRoles: ["Owner"] }, dirA, item()).eligible, false);
// A one-approval rule with a group: only the group can approve.
assert.equal(approverEligibility({ ...bylaw, requiredApprovals: 1 }, dirA, item()).eligible, false);

/* ------------------------------------------------------- plain language */
assert.equal(
  describeApprovalRule({ ...base, minAmountCents: 100_000, requiredApprovals: 2, appliesTo: "bills", requiredFrom: { roles: [], officerTitles: ["Treasurer", "President"], userIds: [] } }),
  "Bills of $1,000 or more need 2 approvals, including the Treasurer or President; the person who entered it can't approve",
);
assert.equal(describeApprovalRule({ ...base, minAmountCents: 0, requiredApprovals: 1 }), "All claims, bills and payments need 1 approval; the person who entered it can't approve");
assert.equal(describeApprovalRule({ ...base, minAmountCents: 0, requiredApprovals: 1, appliesTo: "claims", blockSelfApproval: false }), "All expense claims need 1 approval; the person who submitted it may approve");
assert.equal(
  describeApprovalRule({ ...base, minAmountCents: 0, requiredApprovals: 2, appliesTo: "payments", payee: { ids: [], names: ["Coastal Hydro"] }, approverRoles: ["Director"] }),
  "Payment releases (bank files, e-Transfers and cheques) for Coastal Hydro of any amount need 2 approvals from directors; the person who prepared it can't approve",
);
// The change diff tells apart rules at the same threshold for different records.
assert.deepEqual(diffApprovalRules(twoSignaturesOnRelease.slice(0, 1), twoSignaturesOnRelease).map((line) => line.kind), ["added"]);

/* --------------------------------------------- can the rule be met now */
const person = (id: string, role: string, officerTitles: string[] = []): ApproverPerson => ({ _id: id, name: id, role, status: "Active", officerTitles, canApproveFinance: ["Owner", "Admin", "Treasurer"].includes(role) });
const people = [person("users_owner", "Owner"), person("users_tre", "Treasurer", ["Treasurer"]), person("users_dirA", "Director")];
const groupRule: ApprovalRule = { ...base, minAmountCents: 0, requiredApprovals: 2, requiredFrom: { roles: [], officerTitles: ["Treasurer", "President"], userIds: [] } };
assert.equal(capacityAmong(groupRule, people, "rule_roles").level, "warn", "only one group member: items they enter can't be approved");
assert.equal(capacityAmong(groupRule, people.filter((p) => p._id !== "users_tre"), "rule_roles").level, "err", "nobody in the group");
assert.equal(capacityAmong({ ...base, minAmountCents: 0, requiredApprovals: 3 }, people, "finance_writers").level, "err", "finance writers: only two can approve");
assert.equal(capacityAmong({ ...base, minAmountCents: 0, requiredApprovals: 2 }, people, "finance_writers").level, "warn", "exactly two approvers with self-approval blocked");
assert.equal(capacityAmong({ ...base, minAmountCents: 0, requiredApprovals: 2 }, people, "rule_roles").level, "ok");

/* ---------------------------- removing or demoting someone the rules need */
const named: ApprovalRule = { ...base, minAmountCents: 0, requiredApprovals: 1, approverUserIds: ["users_tre"] };
const impact = approverImpact([named, groupRule], people, "rule_roles", "users_tre", null, { users_tre: "Pat Treasurer" });
assert.equal(impact.namedIn.length, 1);
assert.match(impact.namedIn[0], /Pat Treasurer/);
assert.ok(impact.breaks.some((entry) => /can't be met|Nobody/.test(entry.message)), "removing the only Treasurer breaks the group rule");
assert.deepEqual(approverImpact([named, groupRule], people, "rule_roles", "users_dirA", "Member").breaks.map((entry) => entry.message).length, 0, "demoting someone the rules don't need is fine");
const demoted = approverImpact([{ ...base, minAmountCents: 0, requiredApprovals: 2 }], people, "finance_writers", "users_tre", "Director");
assert.ok(demoted.breaks.length === 1, "demoting the Treasurer leaves one finance approver for a two-approval rule");

/* ----------------------- the server: stored rules, officer positions, votes */
const societyId = "societies_bylaw";
const now = "2026-12-01T00:00:00.000Z";
const users = [
  { _id: "users_owner", societyId, role: "Owner", status: "Active", displayName: "Olive Owner", email: "o@x" },
  { _id: "users_tre", societyId, role: "Director", status: "Active", displayName: "Pat Treasurer", email: "t@x", directorId: "directors_tre" },
  { _id: "users_pres", societyId, role: "Director", status: "Active", displayName: "Rae President", email: "p@x", directorId: "directors_pres" },
  { _id: "users_dirA", societyId, role: "Director", status: "Active", displayName: "Dana Director", email: "d@x", directorId: "directors_dirA" },
  { _id: "users_dirB", societyId, role: "Director", status: "Active", displayName: "Bo Director", email: "b@x" },
  { _id: "users_member", societyId, role: "Member", status: "Active", displayName: "Mo Member", email: "m@x" },
];
const director = (id: string, position: string) => ({ _id: `directors_${id}`, societyId, firstName: id, lastName: "X", position, isBCResident: true, termStart: "2026-01-01", consentOnFile: true, status: "Active" });
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Bylaw society", fiscalYearEnd: "12-31" }],
    users,
    directors: [director("tre", "Treasurer"), director("pres", "President"), director("dirA", "Director")],
    // An old stored rule: no appliesTo, no group, no payee.
    expenseApprovalRules: [{ _id: "expenseApprovalRules_old", societyId, order: 0, minAmountCents: 0, requiredApprovals: 1, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, createdAtISO: now, updatedAtISO: now }],
    expenseApprovalSettings: [{ _id: "expenseApprovalSettings_1", societyId, approverAccess: "rule_roles", createdAtISO: now, updatedAtISO: now }],
    expenseReports: [{ _id: "expenseReports_1", societyId, claimantName: "Mo Member", claimantUserId: "users_member", title: "Printer ink", category: "Office", amountCents: 12_000, currency: "CAD", incurredAtISO: "2026-11-20", submittedAtISO: now, status: "Submitted", approvals: [], createdAtISO: now, updatedAtISO: now }],
  },
});
const runtime = (userId: string, actingAsFromUserId?: string) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId, actingAsFromUserId }),
}).registerAll(PORTABLE_FUNCTIONS);
const owner = runtime("users_owner");

type Queue = { policy: { rules: ApprovalRule[]; officerTitles: string[] }; approvers: ApproverPerson[]; ruleCapacity: { level: string }[] };
let queue = await owner.runQuery("expenseReports:approvalQueue", { societyId }) as Queue;
assert.equal(queue.policy.rules.length, 1);
assert.equal(queue.policy.rules[0].appliesTo, undefined, "an old rule reads with no scope (applies to everything)");
assert.equal(queue.policy.rules[0].requiredFrom, undefined);
assert.equal(queue.policy.rules[0].payee, undefined);
assert.deepEqual(queue.policy.officerTitles, ["President", "Treasurer"], "officer positions come from the director register");
assert.deepEqual(queue.approvers.find((p) => p._id === "users_tre")?.officerTitles, ["Treasurer"]);

await owner.runMutation("expenseReports:saveApprovalRules", {
  societyId,
  rules: [
    { minAmountCents: 0, requiredApprovals: 1, appliesTo: "all" },
    { minAmountCents: 10_000, requiredApprovals: 2, appliesTo: "claims", requiredFrom: { roles: [], officerTitles: ["Treasurer", "President"], userIds: [] } },
    { minAmountCents: 0, requiredApprovals: 2, appliesTo: "bills", payee: { ids: [], names: ["Coastal Hydro"] } },
  ],
});
const stored = db.dump("expenseApprovalRules") as Array<Record<string, unknown>>;
assert.equal(stored.length, 3);
assert.equal(stored.find((row) => row.appliesTo === "claims")?.minAmountCents, 10_000);
assert.equal(stored.some((row) => "appliesTo" in row && row.appliesTo === "all"), false, "\"all\" is stored as no scope, like older rules");
queue = await owner.runQuery("expenseReports:approvalQueue", { societyId }) as Queue;
const claimRule = queue.policy.rules.find((rule) => rule.appliesTo === "claims")!;
assert.deepEqual([...(claimRule.requiredFromUserIds ?? [])].sort(), ["users_pres", "users_tre"], "the group resolves to the people holding those officer positions");
assert.equal(queue.ruleCapacity.length, 3);

// End to end on a claim: Dana (a director, not an officer) approves first; Bo can't complete it; Pat (Treasurer) can.
await runtime("users_dirA").runMutation("expenseReports:decide", { id: "expenseReports_1", decision: "approve" });
const receiptId = await owner.runMutation("documents:create", { societyId, title: "Original receipt", category: "Receipt", tags: [] });
const supportingId = await owner.runMutation("documents:create", { societyId, title: "Reconciliation evidence", category: "Other", tags: [] });
await owner.runMutation("expenseReports:attachReceipt", { id: "expenseReports_1", receiptDocumentId: receiptId });
await owner.runMutation("expenseReports:setSupportingDocument", { id: "expenseReports_1", documentId: supportingId, attached: true });
await owner.runMutation("expenseReports:setSupportingDocument", { id: "expenseReports_1", documentId: supportingId, attached: true });
const [claimWithEvidence] = db.dump("expenseReports") as any[];
assert.equal(claimWithEvidence.receiptDocumentId, receiptId);
assert.equal(claimWithEvidence.status, "Submitted");
assert.equal(claimWithEvidence.amountCents, 12_000);
assert.equal(claimWithEvidence.approvals.length, 1);
assert.deepEqual(claimWithEvidence.supportingDocumentIds, [supportingId]);
assert.equal(db.dump("financeDocumentCitations").length, 1);
await owner.runMutation("expenseReports:setSupportingDocument", { id: "expenseReports_1", documentId: supportingId, attached: false });
assert.equal(db.dump("financeDocumentCitations").length, 0);
await assert.rejects(() => runtime("users_dirB").runMutation("expenseReports:decide", { id: "expenseReports_1", decision: "approve" }), /Treasurer or President/);
await runtime("users_tre").runMutation("expenseReports:decide", { id: "expenseReports_1", decision: "approve" });
assert.equal((db.dump("expenseReports") as Array<{ status: string }>)[0].status, "Approved");

// The Users page sees who the rules depend on.
const rulePeople = await owner.runQuery("expenseReports:approvalRulePeople", { societyId }) as { rules: ApprovalRule[]; people: ApproverPerson[]; approverAccess: "finance_writers" | "rule_roles"; names: Record<string, string> };
const loseTreasurer = approverImpact(rulePeople.rules, rulePeople.people, rulePeople.approverAccess, "users_tre", null, rulePeople.names);
const losePresident = approverImpact(rulePeople.rules, rulePeople.people.filter((p) => p._id !== "users_tre"), rulePeople.approverAccess, "users_pres", null, rulePeople.names);
assert.equal(loseTreasurer.breaks.length, 1, "losing the Treasurer leaves only the President: newly fragile");
assert.ok(losePresident.breaks.some((entry) => /can't be met/.test(entry.message)), "losing both officers makes the rule impossible");

// Setup uses a separate, temporary approval path. Use the real transaction
// handlers and both built-in thresholds, including a submitted legacy claim.
await owner.runMutation("expenseReports:saveApprovalRules", { societyId, rules: [] });
const adminId = await db.insert("users", { societyId, role: "Admin", status: "Active", displayName: "Ari Admin", email: "admin@example.test" });
const admin = runtime(adminId);
const preview = runtime(adminId, "users_owner");
const treasurer = runtime(await db.insert("users", { societyId, role: "Treasurer", status: "Active", displayName: "Terry", email: "terry@example.test" }));
const setupClaim = (claimantUserId: string, amountCents = 457_244) => db.insert("expenseReports", {
  societyId, claimantUserId, claimantName: "Fixture claimant", title: "Migration claim", category: "Other", amountCents, currency: "CAD",
  incurredAtISO: "2026-11-30", submittedAtISO: now, status: "Submitted", approvals: [], createdAtISO: now, updatedAtISO: now,
});
const ownId = await setupClaim(adminId);
const getClaim = async (who: PortableRuntime, id: string) => {
  const result = await who.runQuery("expenseReports:approvalQueue", { societyId }) as any;
  return result.rows.find((row: any) => row._id === id);
};
const toggleSetup = (who: PortableRuntime, enabled: boolean) =>
  who.runMutation("expenseReports:setClaimSetupApprovals", { societyId, enabled });
const reason = "Reviewed the migration records";
const selfVote = (who: PortableRuntime, id: string, setupApproval: unknown, note = reason) =>
  who.runMutation("expenseReports:decide", { id, decision: "approve", setupApproval, reason: note });
assert.equal((await getClaim(admin, ownId)).setupApproval, undefined);
await assert.rejects(() => toggleSetup(treasurer, true), /owner or admin/);
await assert.rejects(() => toggleSetup(preview, true), /owner or admin/);
await toggleSetup(admin, true);
const offered = await getClaim(admin, ownId);
assert.equal(offered.canApprove, false, "self-approval never enters the quick/bulk approval set");
const confirmation = offered.setupApproval;
assert.ok(Date.parse(confirmation.untilISO) > Date.now());
assert.ok(Date.parse(confirmation.untilISO) <= Date.now() + 86_400_000);
await toggleSetup(owner, true);
assert.deepEqual((await getClaim(admin, ownId)).setupApproval, confirmation, "retrying does not extend the window");
assert.equal(db.dump("expenseApprovalRules").length, 0, "standing rules are untouched");
await assert.rejects(() => admin.runMutation("expenseReports:decide", { id: ownId, decision: "approve" }), /own claim/);
await assert.rejects(() => admin.runMutation("expenseReports:setStatus", { id: ownId, status: "Approved" }), /own claim/);
const batch = await admin.runMutation("expenseReports:bulkApprove", { societyId, ids: [ownId] }) as any;
assert.equal(batch.skipped.length, 1);
await assert.rejects(() => selfVote(admin, ownId, confirmation, "  "), /reason/);
await assert.rejects(() => selfVote(preview, ownId, confirmation), /cannot use/);
await db.patch(adminId, { role: "Treasurer" });
await assert.rejects(() => selfVote(admin, ownId, confirmation), /cannot use/);
await db.patch(adminId, { role: "Admin" });
await assert.rejects(() => selfVote(admin, ownId, { ...confirmation, amountCents: 10 }), /changed/);
await assert.rejects(() => selfVote(admin, ownId, { ...confirmation, updatedAtISO: "old" }), /changed/);
await assert.rejects(() => selfVote(owner, ownId, confirmation), /cannot use/);
await assert.rejects(() => admin.runMutation("expenseReports:decide", { id: ownId, decision: "decline", setupApproval: confirmation, reason }), /only for approving/);
const journalsBefore = db.dump("journalEntries");
await selfVote(admin, ownId, confirmation);
const approved = await getClaim(admin, ownId);
assert.equal(approved.status, "Approved");
assert.equal(approved.approvals.length, 1);
assert.equal(approved.trail.at(-1).actorUserId, adminId);
assert.match(approved.trail.at(-1).note, /Setup self-approval .*Reviewed the migration records/);
assert.ok(db.dump("activity").some(row => row.action === "claim-setup-self-approval" && row.actorUserId === adminId && row.entityId === ownId));
assert.equal(approved.paidAtISO, undefined);
assert.deepEqual(db.dump("journalEntries"), journalsBefore);
await assert.rejects(() => selfVote(admin, ownId, confirmation), /Only submitted/);

const dualId = await setupClaim("users_owner", 500_000);
await selfVote(owner, dualId, (await getClaim(owner, dualId)).setupApproval);
const partial = await getClaim(owner, dualId);
assert.equal(partial.status, "Submitted");
assert.equal(partial.approvalsRemaining, 1);
assert.equal(partial.setupApproval, undefined, "the same owner cannot vote twice");
await admin.runMutation("expenseReports:decide", { id: dualId, decision: "approve" });
assert.equal((await getClaim(owner, dualId)).status, "Approved");

const nextId = await setupClaim(adminId);
const next = (await getClaim(admin, nextId)).setupApproval;
await owner.runMutation("expenseReports:saveApprovalRules", {
  societyId, rules: [{ minAmountCents: 0, requiredApprovals: 1, requiredFrom: { roles: ["Treasurer"] } }],
});
assert.equal((await getClaim(admin, nextId)).setupApproval, undefined);
await assert.rejects(() => selfVote(admin, nextId, next), /cannot use/);
await owner.runMutation("expenseReports:saveApprovalRules", { societyId, rules: [] });
await db.patch("expenseApprovalSettings_1", { claimSetupUntilISO: new Date(Date.now() - 1).toISOString() });
await assert.rejects(() => selfVote(admin, nextId, next), /expired/);
assert.equal((await getClaim(admin, nextId)).setupApproval, undefined);
await owner.runMutation("expenseReports:setRulesChangeControl", { societyId, enabled: true });
const proposal = await toggleSetup(admin, true) as any;
assert.equal(proposal.pending, true);
assert.equal((await getClaim(admin, nextId)).setupApproval, undefined);
const accept = (who: PortableRuntime) => who.runMutation("expenseReports:decidePolicyChange", { id: proposal.changeId, decision: "approve" });
await assert.rejects(() => accept(admin), /another/);
await assert.rejects(() => accept(runtime("users_owner", adminId)), /Sign in as yourself/);
await accept(owner);
const reviewed = (await getClaim(admin, nextId)).setupApproval;
assert.ok(reviewed);
await toggleSetup(admin, false);
await assert.rejects(() => selfVote(admin, nextId, reviewed), /off or expired/);

console.log("Approval rules, capacity, people impact and temporary admin setup approvals passed.");
