import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { acceptSuggestionsPortable, deleteLinePortable, dismissSuggestionsPortable, lineDeletionPortable } from "../shared/functions/bankLines";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

// Removing a bank line, and accepting or dismissing learned category
// suggestions (shared/functions/bankLines.ts).

export const lineDeletion = authorizedQuery("bankLines:lineDeletion", query)({
  args: { id: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => lineDeletionPortable(await toPortableQueryCtx(ctx), args),
});

export const deleteLine = authorizedMutation("bankLines:deleteLine", mutation)({
  args: { id: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => deleteLinePortable(await toPortableMutationCtx(ctx), args),
});

export const acceptSuggestions = authorizedMutation("bankLines:acceptSuggestions", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("financialTransactions")) },
  returns: v.any(),
  handler: async (ctx, args) => acceptSuggestionsPortable(await toPortableMutationCtx(ctx), args),
});

export const dismissSuggestions = authorizedMutation("bankLines:dismissSuggestions", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("financialTransactions")) },
  returns: v.any(),
  handler: async (ctx, args) => dismissSuggestionsPortable(await toPortableMutationCtx(ctx), args),
});
