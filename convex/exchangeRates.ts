import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { quotePortable, ratesPortable, saveBankOfCanadaRatesPortable, storeRates } from "../shared/functions/exchangeRates";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { isDeletionPending } from "../shared/workspaceDeletionLock";

// Bank of Canada daily exchange rates per workspace (shared/functions/exchangeRates.ts).
const dailyRate = v.object({ currency: v.string(), date: v.string(), rate: v.string() });

export const rates = authorizedQuery("exchangeRates:rates", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => ratesPortable(await toPortableQueryCtx(ctx), args),
});

export const quote = authorizedQuery("exchangeRates:quote", query)({
  args: { societyId: v.id("societies"), from: v.string(), to: v.string(), date: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => quotePortable(await toPortableQueryCtx(ctx), args),
});

// Rates the browser fetched from the Bank of Canada's Valet API.
export const saveBankOfCanadaRates = authorizedMutation("exchangeRates:saveBankOfCanadaRates", mutation)({
  args: { societyId: v.id("societies"), rates: v.array(dailyRate) },
  returns: v.any(),
  handler: async (ctx, args) => saveBankOfCanadaRatesPortable(await toPortableMutationCtx(ctx), args),
});

// The daily refresh keeps rates current for workspaces that already use them
// (have at least one stored rate) and aren't waiting to be deleted.
export const _workspacesWithRates = internalQuery({
  args: {},
  returns: v.array(v.id("societies")),
  handler: async (ctx) => {
    const societies = await ctx.db.query("societies").take(500);
    const ids: Id<"societies">[] = [];
    for (const society of societies) {
      if (isDeletionPending(society)) continue;
      const row = await ctx.db.query("exchangeRates").withIndex("by_society", (q) => q.eq("societyId", society._id)).first();
      if (row) ids.push(society._id);
    }
    return ids;
  },
});

export const _storeForWorkspace = internalMutation({
  args: { societyId: v.id("societies"), rates: v.array(dailyRate) },
  returns: v.object({ inserted: v.number(), updated: v.number(), received: v.number() }),
  handler: async (ctx, args) => {
    const society = await ctx.db.get(args.societyId);
    if (!society || isDeletionPending(society)) return { inserted: 0, updated: 0, received: 0 };
    return storeRates(await toPortableMutationCtx(ctx), String(args.societyId), args.rates);
  },
});
