import { authorizedQuery } from "./lib/authorizedServer";
import { query } from "./lib/untypedServer";
import { v } from "convex/values";
import { toPortableQueryCtx } from "./lib/portable";
import { budgetVsActualPortable, drillLinesPortable, fundStatementPortable, generalLedgerPortable, ledgerFiguresPortable, statementPortable, trialBalanceReportPortable } from "../shared/functions/storedReports";

// Finished books reports from the stored monthly balances and cash movements
// (shared/functions/storedReports.ts). Each answers `{ available: false }`
// when the stored totals can't serve the request; the page then reads the lines.

const reportFilter = v.optional(v.object({
  fund: v.optional(v.string()),
  dimensions: v.optional(v.array(v.object({ kind: v.string(), values: v.array(v.string()) }))),
}));
const range = v.object({ start: v.string(), end: v.string(), label: v.string() });

export const statement = authorizedQuery("storedReports:statement", query)({
  args: {
    societyId: v.id("societies"),
    report: v.string(),
    from: v.string(),
    to: v.string(),
    frequency: v.string(),
    basis: v.optional(v.string()),
    currency: v.optional(v.string()),
    filter: reportFilter,
    asOf: v.optional(v.string()),
    compare: v.optional(v.object({ current: range, prior: range })),
    period: v.optional(range),
  },
  returns: v.any(),
  handler: async (ctx, args) => statementPortable(await toPortableQueryCtx(ctx), args),
});

export const trialBalance = authorizedQuery("storedReports:trialBalance", query)({
  args: { societyId: v.id("societies"), from: v.string(), to: v.string(), basis: v.optional(v.string()), currency: v.optional(v.string()), filter: reportFilter },
  returns: v.any(),
  handler: async (ctx, args) => trialBalanceReportPortable(await toPortableQueryCtx(ctx), args),
});

export const budgetVsActual = authorizedQuery("storedReports:budgetVsActual", query)({
  args: {
    societyId: v.id("societies"),
    ranges: v.array(v.object({ id: v.string(), label: v.string(), start: v.string(), end: v.string() })),
    annual: v.optional(range),
    groupBy: v.optional(v.string()),
    basis: v.optional(v.string()),
    currency: v.optional(v.string()),
    filter: reportFilter,
  },
  returns: v.any(),
  handler: async (ctx, args) => budgetVsActualPortable(await toPortableQueryCtx(ctx), args),
});

export const fundStatement = authorizedQuery("storedReports:fundStatement", query)({
  args: { societyId: v.id("societies"), kind: v.string(), mode: v.optional(v.string()), from: v.string(), to: v.string(), basis: v.optional(v.string()), currency: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => fundStatementPortable(await toPortableQueryCtx(ctx), args),
});

export const ledgerFigures = authorizedQuery("storedReports:ledgerFigures", query)({
  args: { societyId: v.id("societies"), from: v.string(), to: v.string(), asOf: v.optional(v.string()), basis: v.optional(v.string()), currency: v.optional(v.string()), notable: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx, args) => ledgerFiguresPortable(await toPortableQueryCtx(ctx), args),
});

export const drillLines =authorizedQuery("storedReports:drillLines", query)({
  args: {
    societyId: v.id("societies"),
    accountIds: v.array(v.id("financialAccounts")),
    scope: v.string(),
    from: v.optional(v.string()),
    to: v.string(),
    basis: v.optional(v.string()),
    currency: v.optional(v.string()),
    filter: reportFilter,
    through: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => drillLinesPortable(await toPortableQueryCtx(ctx), args),
});

export const generalLedger = authorizedQuery("storedReports:generalLedger", query)({
  args: {
    societyId: v.id("societies"),
    from: v.string(),
    to: v.string(),
    basis: v.optional(v.string()),
    currency: v.optional(v.string()),
    filter: reportFilter,
    accountIds: v.optional(v.array(v.id("financialAccounts"))),
    counterpartyIds: v.optional(v.array(v.id("accountingCounterparties"))),
    sources: v.optional(v.array(v.string())),
    minAmountCents: v.optional(v.number()),
    maxAmountCents: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => generalLedgerPortable(await toPortableQueryCtx(ctx), args),
});
