import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import {
  approvePortable,
  discardChangePortable,
  endPortable,
  forTransactionPortable,
  forVendorPortable,
  resolvePortable,
  savePortable,
  scanPortable,
  workspacePortable,
} from "../shared/functions/padAgreements";

// Pre-authorized debit agreements and "Debits to check" (shared/functions/padAgreements.ts).

export const workspace = authorizedQuery("padAgreements:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const forVendor = authorizedQuery("padAgreements:forVendor", query)({
  args: { vendorId: v.id("accountingCounterparties") },
  returns: v.any(),
  handler: async (ctx, args) => forVendorPortable(await toPortableQueryCtx(ctx), args),
});

export const forTransaction = authorizedQuery("padAgreements:forTransaction", query)({
  args: { id: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => forTransactionPortable(await toPortableQueryCtx(ctx), args),
});

export const save = authorizedMutation("padAgreements:save", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.optional(v.id("padAgreements")),
    vendorId: v.id("accountingCounterparties"),
    bankAccountId: v.id("financialAccounts"),
    maxAmountCents: v.number(),
    expectedAmountCents: v.optional(v.number()),
    frequency: v.string(),
    startDate: v.string(),
    endDate: v.optional(v.string()),
    statementName: v.optional(v.string()),
    documentId: v.optional(v.id("documents")),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => savePortable(await toPortableMutationCtx(ctx), args),
});

export const approve = authorizedMutation("padAgreements:approve", mutation)({
  args: { id: v.id("padAgreements") },
  returns: v.any(),
  handler: async (ctx, args) => approvePortable(await toPortableMutationCtx(ctx), args),
});

export const discardChange = authorizedMutation("padAgreements:discardChange", mutation)({
  args: { id: v.id("padAgreements") },
  returns: v.null(),
  handler: async (ctx, args) => discardChangePortable(await toPortableMutationCtx(ctx), args),
});

export const end = authorizedMutation("padAgreements:end", mutation)({
  args: { id: v.id("padAgreements"), endDate: v.string(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => endPortable(await toPortableMutationCtx(ctx), args),
});

export const scan = authorizedMutation("padAgreements:scan", mutation)({
  args: { societyId: v.id("societies"), from: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => scanPortable(await toPortableMutationCtx(ctx), args),
});

export const resolve = authorizedMutation("padAgreements:resolve", mutation)({
  args: { id: v.id("financialTransactions"), kind: v.string(), note: v.string(), agreementId: v.optional(v.id("padAgreements")) },
  returns: v.null(),
  handler: async (ctx, args) => resolvePortable(await toPortableMutationCtx(ctx), args),
});
