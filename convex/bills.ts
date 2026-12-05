import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  workspacePortable,
  upsertPortable,
  submitPortable,
  recallPortable,
  decidePortable,
  bulkApprovePortable,
  setSchedulePortable,
  recordPaymentPortable,
  recordAdjustmentPortable,
  reverseAdjustmentPortable,
  removePaymentPortable,
  linkBankPaymentPortable,
  markPaidPortable,
  cancelPortable,
  removePortable,
  attachDocumentPortable,
  upsertVendorPortable,
  saveVendorT4aPortable,
  t4aYearPortable,
} from "../shared/functions/bills";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { writeIntegrationCredentialToVault } from "./secrets";
import { requirePermissionPortable } from "../shared/functions/permissions";
import { requireSocietyMembership } from "../shared/functions/access";
import { maskTaxNumber, taxNumberProblem, type T4aRecipientType } from "../shared/t4aSlips";

// Lines arrive from the bill drawer; the handler normalises and validates them.
const clientLineValidator = v.object({
  key: v.optional(v.string()),
  accountId: v.optional(v.id("financialAccounts")),
  amountCents: v.number(),
  memo: v.optional(v.string()),
  fundRestrictionId: v.optional(v.id("fundRestrictions")),
  tagIds: v.optional(v.array(v.id("financeTags"))),
  taxCode: v.optional(v.string()),
  taxIncluded: v.optional(v.boolean()),
  noItc: v.optional(v.boolean()),
  spendBudgetId: v.optional(v.id("spendBudgets")),
});

export const workspace = authorizedQuery("bills:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const upsert = authorizedMutation("bills:upsert", mutation)({
  args: {
    id: v.optional(v.id("bills")),
    societyId: v.id("societies"),
    billNumber: v.optional(v.string()),
    vendorId: v.optional(v.id("accountingCounterparties")),
    billDate: v.string(),
    terms: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    currency: v.optional(v.string()),
    lines: v.array(clientLineValidator),
    notes: v.optional(v.string()),
    documentId: v.optional(v.id("documents")),
    source: v.optional(v.string()),
    provider: v.optional(v.string()),
    externalId: v.optional(v.string()),
    receiptInboxItemId: v.optional(v.id("receiptInboxItems")),
    duplicateAcknowledged: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertPortable(await toPortableMutationCtx(ctx), args),
});

export const submit = authorizedMutation("bills:submit", mutation)({
  args: { id: v.id("bills") },
  returns: v.any(),
  handler: async (ctx, args) => submitPortable(await toPortableMutationCtx(ctx), args),
});

export const recall = authorizedMutation("bills:recall", mutation)({
  args: { id: v.id("bills") },
  returns: v.any(),
  handler: async (ctx, args) => recallPortable(await toPortableMutationCtx(ctx), args),
});

export const decide = authorizedMutation("bills:decide", mutation)({
  args: { id: v.id("bills"), decision: v.string(), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => decidePortable(await toPortableMutationCtx(ctx), args),
});

export const bulkApprove = authorizedMutation("bills:bulkApprove", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("bills")) },
  returns: v.any(),
  handler: async (ctx, args) => bulkApprovePortable(await toPortableMutationCtx(ctx), args),
});

export const setSchedule = authorizedMutation("bills:setSchedule", mutation)({
  args: { id: v.id("bills"), scheduledDate: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => setSchedulePortable(await toPortableMutationCtx(ctx), args),
});

export const recordPayment = authorizedMutation("bills:recordPayment", mutation)({
  args: {
    id: v.id("bills"),
    date: v.string(),
    amountCents: v.number(),
    method: v.string(),
    reference: v.optional(v.string()),
    note: v.optional(v.string()),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    cashAccountId: v.optional(v.id("financialAccounts")),
    // A cheque's signing officers, kept in the cheque register.
    chequeSigners: v.optional(v.array(v.object({ name: v.string(), userId: v.optional(v.id("users")), title: v.optional(v.string()) }))),
  },
  returns: v.any(),
  handler: async (ctx, args) => recordPaymentPortable(await toPortableMutationCtx(ctx), args),
});

// The payment is addressed by its key inside the bill (named `paymentKey`, not an id: it is not a row).
export const removePayment = authorizedMutation("bills:removePayment", mutation)({
  args: { id: v.id("bills"), paymentKey: v.string(), date: v.optional(v.string()), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => removePaymentPortable(await toPortableMutationCtx(ctx), args),
});

// Imported, never-posted bills only: links the bank line that paid it without journal entries.
export const linkBankPayment = authorizedMutation("bills:linkBankPayment", mutation)({
  args: { id: v.id("bills"), financialTransactionId: v.id("financialTransactions"), method: v.optional(v.string()), reference: v.optional(v.string()) },
  returns: v.object({ key: v.string(), created: v.boolean(), remainingCents: v.number() }),
  handler: async (ctx, args) => linkBankPaymentPortable(await toPortableMutationCtx(ctx), args),
});

export const markPaid = authorizedMutation("bills:markPaid", mutation)({
  args: {
    societyId: v.id("societies"),
    ids: v.array(v.id("bills")),
    date: v.string(),
    method: v.string(),
    cashAccountId: v.id("financialAccounts"),
    reference: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => markPaidPortable(await toPortableMutationCtx(ctx), args),
});

export const cancel = authorizedMutation("bills:cancel", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("bills")), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => cancelPortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("bills:remove", mutation)({
  args: { id: v.id("bills") },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});

export const attachDocument = authorizedMutation("bills:attachDocument", mutation)({
  args: { id: v.id("bills"), documentId: v.optional(v.id("documents")) },
  returns: v.any(),
  handler: async (ctx, args) => attachDocumentPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertVendor = authorizedMutation("bills:upsertVendor", mutation)({
  args: {
    id: v.optional(v.id("accountingCounterparties")),
    societyId: v.id("societies"),
    name: v.string(),
    email: v.optional(v.string()),
    contactName: v.optional(v.string()),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    taxIdentifier: v.optional(v.string()),
    defaultAccountId: v.optional(v.id("financialAccounts")),
    defaultTerms: v.optional(v.string()),
    paymentMethod: v.optional(v.string()),
    paymentDetails: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertVendorPortable(await toPortableMutationCtx(ctx), args),
});

const t4aAddressValidator = v.object({
  line1: v.string(),
  line2: v.optional(v.string()),
  city: v.string(),
  province: v.string(),
  country: v.string(),
  postalCode: v.string(),
});

export const saveVendorT4a = authorizedMutation("bills:saveVendorT4a", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.id("accountingCounterparties"),
    issue: v.boolean(),
    paymentKind: v.optional(v.string()),
    recipientType: v.optional(v.string()),
    legalName: v.optional(v.string()),
    givenName: v.optional(v.string()),
    surname: v.optional(v.string()),
    address: v.optional(t4aAddressValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveVendorT4aPortable(await toPortableMutationCtx(ctx), args),
});

export const t4aYear = authorizedQuery("bills:t4aYear", query)({
  args: { societyId: v.id("societies"), year: v.number() },
  returns: v.any(),
  handler: async (ctx, args) => t4aYearPortable(await toPortableQueryCtx(ctx), args),
});

/**
 * A vendor's SIN or business number for its T4A slip, saved into the access
 * vault (Admin). Only a masked form ("SIN ••• ••• 789") is kept on the
 * vendor; the number itself is never returned to the page.
 */
export const saveVendorTaxNumber = authorizedMutation("bills:saveVendorTaxNumber", mutation)({
  args: { id: v.id("accountingCounterparties"), recipientType: v.string(), value: v.string(), actingUserId: v.optional(v.id("users")) },
  returns: v.object({ masked: v.string() }),
  handler: async (ctx: MutationCtx, args: { id: Id<"accountingCounterparties">; recipientType: string; value: string; actingUserId?: Id<"users"> }) => {
    const vendor = await ctx.db.get(args.id);
    if (!vendor || vendor.kind !== "vendor") throw new Error("Vendor not found.");
    await requirePermissionPortable(await toPortableQueryCtx(ctx), String(vendor.societyId), "financials:write");
    const kind: T4aRecipientType = args.recipientType === "business" ? "business" : "individual";
    const clean = args.value.replace(/[\s-]/g, "").toUpperCase();
    const problem = taxNumberProblem(kind, clean);
    if (problem) throw new Error(problem);
    const masked = maskTaxNumber(kind, clean);
    const vaultItemId = await writeIntegrationCredentialToVault(ctx, {
      societyId: vendor.societyId,
      actingUserId: args.actingUserId,
      existingVaultItemId: vendor.t4aTaxNumberVaultItemId,
      name: `T4A ${kind === "individual" ? "SIN" : "business number"}: ${vendor.name}`.slice(0, 120),
      service: "T4A slip",
      value: clean,
      preview: masked,
      credentialType: kind === "individual" ? "sin" : "business_number",
    });
    const now = new Date().toISOString();
    await ctx.db.patch(vendor._id, { t4aTaxNumberVaultItemId: vaultItemId, t4aTaxNumberMasked: masked, t4aRecipientType: kind, t4aTaxNumberUpdatedAtISO: now, updatedAtISO: now });
    // Audit log, through the portable writer so the row carries the acting user and channel.
    // Only the masked form is ever recorded; the number itself stays in the vault.
    const portable = await toPortableMutationCtx(ctx);
    const actor = await requireSocietyMembership(portable, String(vendor.societyId));
    await portable.db.insert("activity", {
      societyId: String(vendor.societyId),
      actor: String(actor.displayName ?? actor.email ?? "Workspace owner"),
      entityType: "accountingCounterparties",
      subjectId: String(vendor._id),
      entityId: String(vendor._id),
      action: vendor.t4aTaxNumberVaultItemId ? "t4a-tax-number-changed" : "t4a-tax-number-added",
      summary: `${vendor.t4aTaxNumberVaultItemId ? "Changed" : "Added"} the T4A ${kind === "individual" ? "SIN" : "business number"} for vendor ${vendor.name} (${masked}).`.slice(0, 300),
      createdAtISO: now,
    });
    return { masked };
  },
});

export const recordAdjustment = authorizedMutation("bills:recordAdjustment", mutation)({args:{id:v.id("bills"),kind:v.union(v.literal("credit"),v.literal("write_off"),v.literal("refund")),date:v.string(),amountCents:v.number(),reason:v.string(),idempotencyKey:v.string(),adjustmentAccountId:v.optional(v.id("financialAccounts")),sourcePaymentKey:v.optional(v.string()),cashAccountId:v.optional(v.id("financialAccounts")),reference:v.optional(v.string())},returns:v.string(),handler:async(ctx,args)=>recordAdjustmentPortable(await toPortableMutationCtx(ctx),args)});
export const reverseAdjustment = authorizedMutation("bills:reverseAdjustment", mutation)({args:{id:v.id("bills"),paymentKey:v.string(),date:v.string(),reason:v.string()},returns:v.string(),handler:async(ctx,args)=>reverseAdjustmentPortable(await toPortableMutationCtx(ctx),args)});
