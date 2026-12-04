/** Small, bounded reads behind the finance home screens (shared/functions/financeHome.ts). */
import { authorizedQuery } from "./lib/authorizedServer";
import { query } from "./_generated/server";
import { v } from "convex/values";
import { toPortableQueryCtx } from "./lib/portable";
import {
  accountHistoryPortable,
  budgetYearPortable,
  needsYouPortable,
  referenceNamesPortable,
  transactionsByIdsPortable,
} from "../shared/functions/financeHome";

/** The "Needs you" counts on Financials › Overview and the dashboard's finance card. */
export const needsYou = authorizedQuery("financeHome:needsYou", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => needsYouPortable(await toPortableQueryCtx(ctx), args),
});

/** The budget fiscal year Financials reports on. */
export const budgetYear = authorizedQuery("financeHome:budgetYear", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({ budgetFiscalYear: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => budgetYearPortable(await toPortableQueryCtx(ctx), args),
});

/** Chart account and fund names for the transactions table. */
export const referenceNames = authorizedQuery("financeHome:referenceNames", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => referenceNamesPortable(await toPortableQueryCtx(ctx), args),
});

/** Fresh copies of a few bank lines, after an edit. */
export const transactionsByIds = authorizedQuery("financeHome:transactionsByIds", query)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("financialTransactions")) },
  returns: v.any(),
  handler: async (ctx, args) => transactionsByIdsPortable(await toPortableQueryCtx(ctx), args),
});

/** One bank account's months, statement imports and reconciliations. */
export const accountHistory = authorizedQuery("financeHome:accountHistory", query)({
  args: { societyId: v.id("societies"), accountId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => accountHistoryPortable(await toPortableQueryCtx(ctx), args),
});
