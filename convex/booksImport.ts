import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { contextPortable, existingKeysPortable, startPortable, postEntriesPortable, finishPortable, undoPortable } from "../shared/functions/booksImport";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

// Books from QuickBooks Online, Xero and Wave: chart of accounts, opening
// balances and journal history (shared/functions/booksImport.ts). The export
// is read and previewed in the browser; entries post in batches and a
// re-import skips what is already there.
const system = v.union(v.literal("quickbooks"), v.literal("xero"), v.literal("wave"));

export const context = authorizedQuery("booksImport:context", query)({
  args: { societyId: v.id("societies"), system },
  returns: v.any(),
  handler: async (ctx, args) => contextPortable(await toPortableQueryCtx(ctx), args),
});

export const existingKeys = authorizedQuery("booksImport:existingKeys", query)({
  args: { societyId: v.id("societies"), system, keys: v.array(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => existingKeysPortable(await toPortableQueryCtx(ctx), args),
});

export const start = authorizedMutation("booksImport:start", mutation)({
  args: {
    societyId: v.id("societies"),
    system,
    fileName: v.string(),
    fileHash: v.optional(v.string()),
    kind: v.union(v.literal("ledger"), v.literal("chart")),
    dates: v.array(v.string()),
    mappings: v.array(
      v.object({
        sourceKey: v.string(),
        sourceCode: v.optional(v.string()),
        accountId: v.optional(v.id("financialAccounts")),
        create: v.optional(v.object({ name: v.string(), code: v.optional(v.string()), section: v.string() })),
      }),
    ),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => startPortable(await toPortableMutationCtx(ctx), args),
});

export const postEntries = authorizedMutation("booksImport:postEntries", mutation)({
  args: {
    societyId: v.id("societies"),
    importId: v.id("booksImports"),
    entries: v.array(
      v.object({
        key: v.string(),
        date: v.string(),
        memo: v.string(),
        reference: v.optional(v.string()),
        type: v.optional(v.string()),
        opening: v.optional(v.boolean()),
        lines: v.array(
          v.object({
            accountId: v.id("financialAccounts"),
            side: v.union(v.literal("debit"), v.literal("credit")),
            amountCents: v.number(),
            description: v.optional(v.string()),
            currency: v.optional(v.string()),
          }),
        ),
      }),
    ),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => postEntriesPortable(await toPortableMutationCtx(ctx), args),
});

export const finish = authorizedMutation("booksImport:finish", mutation)({
  args: { societyId: v.id("societies"), importId: v.id("booksImports"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => finishPortable(await toPortableMutationCtx(ctx), args),
});

export const undo = authorizedMutation("booksImport:undo", mutation)({
  args: { societyId: v.id("societies"), importId: v.id("booksImports"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => undoPortable(await toPortableMutationCtx(ctx), args),
});
