import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  workspacePortable,
  createSourcePortable,
  importItemsPortable,
  decideMatchPortable,
  removeMatchPortable,
  removeSourcePortable,
} from "../shared/functions/payables";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

// Payables connectors: amounts owed in another app, matched to bank payments.
// docs/payables-connectors/design.md

const itemValidator = v.object({
  externalId: v.string(),
  payeeKey: v.string(),
  payeeName: v.string(),
  payeeEmail: v.optional(v.string()),
  amountCents: v.number(),
  currency: v.string(),
  description: v.string(),
  group: v.optional(v.string()),
  earnedOn: v.optional(v.string()),
  status: v.union(v.literal("owed"), v.literal("paid"), v.literal("void")),
  paidOn: v.optional(v.string()),
  paymentReference: v.optional(v.string()),
  paymentGroupId: v.optional(v.string()),
  parts: v.optional(v.array(v.object({ label: v.string(), amountCents: v.number() }))),
});

export const workspace = authorizedQuery("payables:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const createSource = authorizedMutation("payables:createSource", mutation)({
  args: { societyId: v.id("societies"), adapterId: v.string(), name: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => createSourcePortable(await toPortableMutationCtx(ctx), args),
});

export const importItems = authorizedMutation("payables:importItems", mutation)({
  args: {
    societyId: v.id("societies"),
    sourceId: v.id("payableSources"),
    fileName: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    batchExternalId: v.optional(v.string()),
    skippedCount: v.number(),
    items: v.array(itemValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => importItemsPortable(await toPortableMutationCtx(ctx), args),
});

export const decideMatch = authorizedMutation("payables:decideMatch", mutation)({
  args: {
    societyId: v.id("societies"),
    transactionId: v.id("financialTransactions"),
    itemIds: v.array(v.id("payableItems")),
    decision: v.union(v.literal("confirmed"), v.literal("rejected")),
    kind: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => decideMatchPortable(await toPortableMutationCtx(ctx), args),
});

export const removeMatch = authorizedMutation("payables:removeMatch", mutation)({
  args: { id: v.id("payableMatches") },
  returns: v.any(),
  handler: async (ctx, args) => removeMatchPortable(await toPortableMutationCtx(ctx), args),
});

export const removeSource = authorizedMutation("payables:removeSource", mutation)({
  args: { id: v.id("payableSources") },
  returns: v.any(),
  handler: async (ctx, args) => removeSourcePortable(await toPortableMutationCtx(ctx), args),
});
