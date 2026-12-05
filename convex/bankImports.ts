import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  previewStatementPortable,
  importStatementPortable,
  recentImportsPortable,
  csvMappingsPortable,
  saveCsvMappingPortable,
  removeCsvMappingPortable,
  undoImportPortable,
} from "../shared/functions/bankImports";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { continueOnServer } from "./lib/transactionJobScheduling";
import { bankCsvMappingValidator } from "./tables/financeImports";

// Bank and card statement files (OFX, QFX, QBO, CSV, and a statement PDF's lines) read in the browser and
// imported into a money account through the bank-line pipeline
// (shared/functions/bankImports.ts).
const statementLine = v.object({
  date: v.string(),
  amountCents: v.number(),
  description: v.string(),
  fitId: v.optional(v.string()),
  reference: v.optional(v.string()),
  payee: v.optional(v.string()),
  checkNumber: v.optional(v.string()),
  type: v.optional(v.string()),
});

export const previewStatement = authorizedQuery("bankImports:previewStatement", query)({
  args: {
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    lines: v.array(statementLine),
    currency: v.optional(v.string()),
    fileHash: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => previewStatementPortable(await toPortableQueryCtx(ctx), args),
});

export const importStatement = authorizedMutation("bankImports:importStatement", mutation)({
  args: {
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    format: v.union(v.literal("ofx"), v.literal("qfx"), v.literal("qbo"), v.literal("csv"), v.literal("pdf")),
    fileName: v.string(),
    fileHash: v.optional(v.string()),
    layout: v.optional(v.string()),
    currency: v.optional(v.string()),
    lines: v.array(statementLine),
    includePossibleDuplicates: v.optional(v.boolean()),
    statementBalanceCents: v.optional(v.number()),
    statementBalanceDate: v.optional(v.string()),
    // Lines added from a reconciliation's statement PDF: they must fall in that open statement.
    reconciliationPeriodId: v.optional(v.id("reconciliationPeriods")),
  },
  returns: v.any(),
  handler: async (ctx, args) => importStatementPortable(await toPortableMutationCtx(ctx), args),
});

export const recentImports = authorizedQuery("bankImports:recentImports", query)({
  args: { societyId: v.id("societies"), accountId: v.optional(v.id("financialAccounts")), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => recentImportsPortable(await toPortableQueryCtx(ctx), args),
});

// Remove every line a statement import added, in batches; nothing is removed if any line is held.
export const undoImport = authorizedMutation("bankImports:undoImport", mutation)({
  args: { importId: v.id("bankStatementImports") },
  returns: v.any(),
  handler: async (ctx, args) => continueOnServer(ctx, await undoImportPortable(await toPortableMutationCtx(ctx), args)),
});

export const csvMappings = authorizedQuery("bankImports:csvMappings", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => csvMappingsPortable(await toPortableQueryCtx(ctx), args),
});

export const saveCsvMapping = authorizedMutation("bankImports:saveCsvMapping", mutation)({
  args: {
    societyId: v.id("societies"),
    name: v.string(),
    institution: v.optional(v.string()),
    signature: v.string(),
    mapping: bankCsvMappingValidator,
    accountId: v.optional(v.id("financialAccounts")),
    columnCount: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveCsvMappingPortable(await toPortableMutationCtx(ctx), args),
});

export const removeCsvMapping = authorizedMutation("bankImports:removeCsvMapping", mutation)({
  args: { id: v.id("bankCsvMappings") },
  returns: v.any(),
  handler: async (ctx, args) => removeCsvMappingPortable(await toPortableMutationCtx(ctx), args),
});
