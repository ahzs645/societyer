import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  listPortable,
  upsertPortable,
  setStatusPortable,
  removePortable,
  approvalQueuePortable,
  decidePortable,
  bulkApprovePortable,
  saveApprovalRulesPortable,
  saveApproverAccessPortable,
  saveClaimPolicyPortable,
  attachReceiptPortable,
  setSupportingDocumentPortable,
  remindApproversPortable,
  setRulesChangeControlPortable,
  setClaimSetupApprovalsPortable,
  decidePolicyChangePortable,
  approvalRulePeoplePortable,
  waitingForMePortable,
} from "../shared/functions/expenseReports";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { expenseReportLineValidator, reimbursementHistoryState } from "./validators/reimbursements";
import {
  dismissReimbursementHistoryBeforePortable,
  importReimbursementHistoryPortable,
  reimbursementHistoryPortable,
  updateReimbursementHistoryPortable,
} from "../shared/functions/reimbursementHistory";

export const list = authorizedQuery("expenseReports:list", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => listPortable(await toPortableQueryCtx(ctx), args),
});

export const history = authorizedQuery("expenseReports:history", query)({
  args: { societyId: v.id("societies"), state: reimbursementHistoryState, cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ entries: v.array(v.any()), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => reimbursementHistoryPortable(await toPortableQueryCtx(ctx), args),
});

export const importHistory = authorizedMutation("expenseReports:importHistory", mutation)({
  args: {
    societyId: v.id("societies"), accountId: v.id("financialAccounts"), claimantName: v.string(),
    claimantUserId: v.optional(v.id("users")), dismissBefore: v.optional(v.string()), cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ added: v.number(), dismissed: v.number(), existing: v.number(), skipped: v.number(), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => importReimbursementHistoryPortable(await toPortableMutationCtx(ctx), args),
});

export const dismissHistoryBefore = authorizedMutation("expenseReports:dismissHistoryBefore", mutation)({
  args: { societyId: v.id("societies"), date: v.string() },
  returns: v.object({ count: v.number(), hasMore: v.boolean() }),
  handler: async (ctx, args) => dismissReimbursementHistoryBeforePortable(await toPortableMutationCtx(ctx), args),
});

export const updateHistory = authorizedMutation("expenseReports:updateHistory", mutation)({
  args: {
    id: v.id("reimbursementImportEntries"),
    action: v.union(v.literal("dismiss"), v.literal("restore"), v.literal("link"), v.literal("unlink")),
    claimId: v.optional(v.id("expenseReports")),
  },
  returns: v.null(),
  handler: async (ctx, args) => updateReimbursementHistoryPortable(await toPortableMutationCtx(ctx), args),
});

export const upsert = authorizedMutation("expenseReports:upsert", mutation)({
  args: {
    id: v.optional(v.id("expenseReports")),
    societyId: v.id("societies"),
    claimantName: v.string(),
    claimantUserId: v.optional(v.id("users")),
    title: v.string(),
    category: v.string(),
    amountCents: v.number(),
    lines: v.optional(v.array(expenseReportLineValidator)),
    currency: v.string(),
    conversion: v.optional(v.union(v.null(), v.object({ currency: v.string(), rate: v.string() }))),
    incurredAtISO: v.string(),
    submittedAtISO: v.optional(v.string()),
    status: v.string(),
    receiptDocumentId: v.optional(v.id("documents")),
    receiptInboxItemId: v.optional(v.id("receiptInboxItems")),
    historyEntryId: v.optional(v.id("reimbursementImportEntries")),
    paymentReference: v.optional(v.string()),
    notes: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
    // Required to submit a claim that misses a blocking claim policy.
    policyExceptionReason: v.optional(v.string()),
    // Mileage claims are priced on the server at the claim policy's rate.
    claimType: v.optional(v.union(v.literal("expense"), v.literal("mileage"))),
    mileage: v.optional(v.object({
      distanceKm: v.number(),
      fromLocation: v.optional(v.string()),
      toLocation: v.optional(v.string()),
      tripDescription: v.optional(v.string()),
    })),
    spendBudgetId: v.optional(v.id("spendBudgets")),
    // Sales tax on the receipt; "" clears it.
    taxCode: v.optional(v.string()),
    noItc: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertPortable(await toPortableMutationCtx(ctx), args),
});

export const setStatus = authorizedMutation("expenseReports:setStatus", mutation)({
  args: {
    id: v.id("expenseReports"),
    status: v.string(),
    actingUserId: v.optional(v.id("users")),
    paymentReference: v.optional(v.string()),
    // When marking Paid, supplying both accounts posts the reimbursement to the
    // double-entry ledger (debit expense, credit the bank/cash account it was
    // paid from). Omit them to just record the payment without a journal entry.
    expenseAccountId: v.optional(v.id("financialAccounts")),
    bankAccountId: v.optional(v.id("financialAccounts")),
    policyExceptionReason: v.optional(v.string()),
    // How it was paid; a cheque (its number as the reference) goes into the cheque register.
    paymentMethod: v.optional(v.string()),
    chequeSigners: v.optional(v.array(v.object({ name: v.string(), userId: v.optional(v.id("users")), title: v.optional(v.string()) }))),
  },
  returns: v.any(),
  handler: async (ctx, args) => setStatusPortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("expenseReports:remove", mutation)({
  args: { id: v.id("expenseReports") },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});

// Approvals queue: every claim with its applicable approval rule, progress and
// whether the current person may approve it.
export const approvalQueue = authorizedQuery("expenseReports:approvalQueue", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => approvalQueuePortable(await toPortableQueryCtx(ctx), args),
});

// How many claims, bills and payment batches wait for the current person's
// approval (bounded), for a "needs you" card.
export const waitingForMe = authorizedQuery("expenseReports:waitingForMe", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({ claims: v.number(), bills: v.number(), payments: v.number(), total: v.number(), capped: v.boolean() }),
  handler: async (ctx, args) => waitingForMePortable(await toPortableQueryCtx(ctx), args),
});

// The approval rules with the people they depend on (Users page warnings).
export const approvalRulePeople = authorizedQuery("expenseReports:approvalRulePeople", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => approvalRulePeoplePortable(await toPortableQueryCtx(ctx), args),
});

// Approve (a vote under the approval rules) or decline (reason required).
export const decide = authorizedMutation("expenseReports:decide", mutation)({
  args: {
    id: v.id("expenseReports"),
    decision: v.union(v.literal("approve"), v.literal("decline"), v.literal("request_changes")),
    reason: v.optional(v.string()),
    setupApproval: v.optional(v.object({ untilISO: v.string(), updatedAtISO: v.string(), amountCents: v.number() })),
  },
  returns: v.any(),
  handler: async (ctx, args) => decidePortable(await toPortableMutationCtx(ctx), args),
});

export const bulkApprove = authorizedMutation("expenseReports:bulkApprove", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("expenseReports")) },
  returns: v.any(),
  handler: async (ctx, args) => bulkApprovePortable(await toPortableMutationCtx(ctx), args),
});

export const saveApprovalRules = authorizedMutation("expenseReports:saveApprovalRules", mutation)({
  args: {
    societyId: v.id("societies"),
    rules: v.array(
      v.object({
        minAmountCents: v.number(),
        requiredApprovals: v.number(),
        approverRoles: v.optional(v.array(v.string())),
        approverUserIds: v.optional(v.array(v.id("users"))),
        blockSelfApproval: v.optional(v.boolean()),
        enabled: v.optional(v.boolean()),
        label: v.optional(v.string()),
        appliesTo: v.optional(v.union(v.literal("all"), v.literal("claims"), v.literal("bills"), v.literal("payments"))),
        requiredFrom: v.optional(v.union(v.null(), v.object({ roles: v.optional(v.array(v.string())), officerTitles: v.optional(v.array(v.string())), userIds: v.optional(v.array(v.id("users"))) }))),
        payee: v.optional(v.union(v.null(), v.object({ ids: v.optional(v.array(v.string())), names: v.optional(v.array(v.string())) }))),
      }),
    ),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveApprovalRulesPortable(await toPortableMutationCtx(ctx), args),
});

// Who may approve claims: people with finance edit access (the default) or
// anyone named in the matching approval rule. Needs finance edit access; the
// change is recorded in the workspace activity log.
export const saveApproverAccess = authorizedMutation("expenseReports:saveApproverAccess", mutation)({
  args: {
    societyId: v.id("societies"),
    approverAccess: v.union(v.literal("finance_writers"), v.literal("rule_roles")),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveApproverAccessPortable(await toPortableMutationCtx(ctx), args),
});

// Expense-claim policy: receipt and note thresholds and a submission window,
// warning approvers or blocking submission. Needs finance edit access; the
// change is recorded in the workspace activity log.
export const saveClaimPolicy = authorizedMutation("expenseReports:saveClaimPolicy", mutation)({
  args: {
    societyId: v.id("societies"),
    receiptOverCents: v.optional(v.number()),
    noteOverCents: v.optional(v.number()),
    maxAgeDays: v.optional(v.number()),
    enforcement: v.union(v.literal("warn"), v.literal("block")),
    mileageRateCentsPerKm: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveClaimPolicyPortable(await toPortableMutationCtx(ctx), args),
});

// Link an uploaded receipt document to a claim without resetting its approvals.
export const attachReceipt = authorizedMutation("expenseReports:attachReceipt", mutation)({
  args: { id: v.id("expenseReports"), receiptDocumentId: v.id("documents") },
  returns: v.any(),
  handler: async (ctx, args) => attachReceiptPortable(await toPortableMutationCtx(ctx), args),
});

export const setSupportingDocument = authorizedMutation("expenseReports:setSupportingDocument", mutation)({
  args: { id: v.id("expenseReports"), documentId: v.id("documents"), attached: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => setSupportingDocumentPortable(await toPortableMutationCtx(ctx), args),
});

// Notify the remaining approvers of a submitted claim (in-app and an Outbox
// draft), at most once per claim per 24 hours.
export const remindApprovers = authorizedMutation("expenseReports:remindApprovers", mutation)({
  args: { id: v.id("expenseReports") },
  returns: v.any(),
  handler: async (ctx, args) => remindApproversPortable(await toPortableMutationCtx(ctx), args),
});

// "Changes to approval rules need a second approver". Turning it off while it
// is on is itself a change another approver must accept.
export const setRulesChangeControl = authorizedMutation("expenseReports:setRulesChangeControl", mutation)({
  args: { societyId: v.id("societies"), enabled: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setRulesChangeControlPortable(await toPortableMutationCtx(ctx), args),
});

export const setClaimSetupApprovals = authorizedMutation("expenseReports:setClaimSetupApprovals", mutation)({
  args: { societyId: v.id("societies"), enabled: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setClaimSetupApprovalsPortable(await toPortableMutationCtx(ctx), args),
});

// Approve or decline a pending approval-policy change (never the proposer's
// own), or withdraw your own proposal.
export const decidePolicyChange = authorizedMutation("expenseReports:decidePolicyChange", mutation)({
  args: {
    id: v.id("approvalPolicyChanges"),
    decision: v.union(v.literal("approve"), v.literal("decline"), v.literal("withdraw")),
    reason: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => decidePolicyChangePortable(await toPortableMutationCtx(ctx), args),
});
