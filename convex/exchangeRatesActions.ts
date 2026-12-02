import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { parseValetRates, valetUrl } from "../shared/exchangeRates";

// Daily: fetch the last week of Bank of Canada rates once and store them for
// every workspace that keeps rates. A failed fetch leaves stored rates as they
// were; the next run catches up.
export const refreshDaily = internalAction({
  args: {},
  returns: v.object({ workspaces: v.number(), rates: v.number() }),
  handler: async (ctx): Promise<{ workspaces: number; rates: number }> => {
    const societyIds: string[] = await ctx.runQuery(internal.exchangeRates._workspacesWithRates, {});
    if (!societyIds.length) return { workspaces: 0, rates: 0 };
    const end = new Date();
    const start = new Date(end.getTime() - 7 * 86_400_000);
    const response = await fetch(valetUrl(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Bank of Canada rates request failed (${response.status}).`);
    const text = await response.text();
    if (text.length > 2_000_000) throw new Error("The Bank of Canada response was unexpectedly large.");
    const rates = parseValetRates(JSON.parse(text));
    for (const societyId of societyIds) await ctx.runMutation(internal.exchangeRates._storeForWorkspace, { societyId, rates });
    return { workspaces: societyIds.length, rates: rates.length };
  },
});
