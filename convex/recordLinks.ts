import { v } from "convex/values";
import { authorizedQuery } from "./lib/authorizedServer";
import { query } from "./lib/untypedServer";
import { toPortableQueryCtx } from "./lib/portable";
import { documentLinksPortable, importedLinesPortable, importedSourcesPortable, sourceRecordsPortable, transactionLinksPortable } from "../shared/functions/recordLinks";

// Where a record came from (its imported source rows) and what it links to.
// The handlers apply each target's own read rule; restricted payloads are
// withheld without payroll access.

const sourceRecord = v.object({
  _id: v.string(),
  externalSystem: v.string(),
  externalId: v.optional(v.string()),
  sourceTitle: v.string(),
  sourceDate: v.optional(v.string()),
  evidenceKind: v.string(),
  status: v.string(),
  summary: v.string(),
  sensitivity: v.string(),
  excerpt: v.optional(v.string()),
  excerptWithheld: v.boolean(),
  notes: v.optional(v.string()),
  createdAtISO: v.string(),
  sourceDocument: v.union(v.null(), v.object({ _id: v.string(), title: v.string() })),
  sourceDocumentWithheld: v.boolean(),
});

export const sourceRecords = authorizedQuery("recordLinks:sourceRecords", query)({
  args: { societyId: v.id("societies"), targetTable: v.string(), targetId: v.string() },
  returns: v.array(sourceRecord),
  handler: async (ctx, args) => sourceRecordsPortable(await toPortableQueryCtx(ctx), args),
});

const matchedRecord = v.union(
  v.object({ kind: v.literal("bill"), id: v.string(), label: v.string(), date: v.string(), imported: v.boolean() }),
  v.object({ kind: v.literal("payRun"), id: v.string(), label: v.string(), date: v.string() }),
  v.object({ kind: v.literal("employee"), id: v.string(), label: v.string() }),
);

export const transactionLinks = authorizedQuery("recordLinks:transactionLinks", query)({
  args: { id: v.id("financialTransactions") },
  returns: v.object({ matched: v.union(v.null(), matchedRecord) }),
  handler: async (ctx, args) => transactionLinksPortable(await toPortableQueryCtx(ctx), args),
});

export const documentLinks = authorizedQuery("recordLinks:documentLinks", query)({
  args: { id: v.id("documents") },
  returns: v.object({
    transactions: v.array(v.object({ _id: v.string(), date: v.string(), payee: v.string(), amountCents: v.number(), method: v.optional(v.string()) })),
    moreTransactions: v.boolean(),
    payStubs: v.array(v.object({
      _id: v.string(),
      provider: v.string(),
      periodStart: v.string(),
      periodEnd: v.string(),
      payDate: v.string(),
      netCents: v.number(),
      payRun: v.union(v.null(), v.object({ _id: v.string(), label: v.string() })),
      employee: v.union(v.null(), v.object({ _id: v.string(), name: v.string() })),
    })),
  }),
  handler: async (ctx, args) => documentLinksPortable(await toPortableQueryCtx(ctx), args),
});

// Every finance import (Wave history, a Vancity statement, a CSV…), one entry
// per source document, and one import's rows. Finance read; rows follow each
// target's own read rule and restricted payloads are withheld.
export const importedSources = authorizedQuery("recordLinks:importedSources", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({
    sources: v.array(v.object({
      key: v.string(),
      externalSystem: v.string(),
      title: v.string(),
      sourceDocument: v.union(v.null(), v.object({ _id: v.string(), title: v.string() })),
      rows: v.number(),
      linked: v.number(),
      needsReview: v.number(),
      firstDate: v.optional(v.string()),
      lastDate: v.optional(v.string()),
      tables: v.record(v.string(), v.number()),
    })),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => importedSourcesPortable(await toPortableQueryCtx(ctx), args),
});

export const importedLines = authorizedQuery("recordLinks:importedLines", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({
    rows: v.array(v.object({
      _id: v.string(),
      externalSystem: v.string(),
      sourceFile: v.union(v.null(), v.object({ _id: v.string(), title: v.string() })),
      externalId: v.optional(v.string()),
      sourceTitle: v.string(),
      sourceDate: v.optional(v.string()),
      targetTable: v.optional(v.string()),
      targetId: v.optional(v.string()),
      status: v.string(),
      summary: v.string(),
      excerpt: v.optional(v.string()),
      excerptWithheld: v.boolean(),
      notes: v.optional(v.string()),
    })),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => importedLinesPortable(await toPortableQueryCtx(ctx), args),
});
