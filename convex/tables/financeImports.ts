import { defineTable } from "convex/server";
import { v } from "convex/values";

/** A saved CSV column layout (shared/financeImport/bankCsv.ts BankCsvMapping). */
export const bankCsvMappingValidator = v.object({
  skipRows: v.number(),
  hasHeaderRow: v.boolean(),
  dateColumn: v.number(),
  dateOrder: v.string(), // auto | ymd | mdy | dmy
  descriptionColumns: v.array(v.number()),
  amountMode: v.string(), // signed | split | typed
  amountColumn: v.optional(v.number()),
  fallbackAmountColumn: v.optional(v.number()),
  debitColumn: v.optional(v.number()),
  creditColumn: v.optional(v.number()),
  typeColumn: v.optional(v.number()),
  invertSign: v.optional(v.boolean()),
  referenceColumn: v.optional(v.number()),
});

/**
 * Getting bank data and old books in (shared/functions/bankImports.ts,
 * shared/functions/booksImport.ts, shared/functions/exchangeRates.ts).
 *
 * - `bankCsvMappings`: a bank's CSV layout mapped once and reused. Keyed by
 *   the file's signature (its header row, or its shape when the bank's
 *   download has no header), optionally remembering the account it fed.
 * - `bankStatementImports`: one row per statement file imported into a money
 *   account (OFX, QFX, QBO or CSV): counts, dates, the statement's closing
 *   balance when the file had one, and a hash of the file so a second import
 *   of the same file is recognised.
 * - `booksImports`: one row per QuickBooks Online, Xero or Wave books import:
 *   what was posted (journal entries carry source "books_import" with
 *   sourceExternalId `<system>:<entry key>`, so re-importing skips them), and
 *   whether it was undone.
 * - `exchangeRates`: Bank of Canada daily rates (Canadian dollars per unit of
 *   a foreign currency), kept per workspace so the local and offline runtimes
 *   have them too.
 */
export const financeImportTables = {
  bankCsvMappings: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    institution: v.optional(v.string()),
    signature: v.string(),
    mapping: bankCsvMappingValidator,
    accountId: v.optional(v.id("financialAccounts")),
    createdByName: v.optional(v.string()),
    lastUsedAtISO: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_signature", ["societyId", "signature"]),

  bankStatementImports: defineTable({
    societyId: v.id("societies"),
    // The account chosen and, after merge routing, the account the lines landed on.
    accountId: v.id("financialAccounts"),
    requestedAccountId: v.optional(v.id("financialAccounts")),
    format: v.string(), // ofx | qfx | qbo | csv | pdf
    fileName: v.string(),
    fileHash: v.optional(v.string()),
    layout: v.optional(v.string()), // known layout id or "saved" / "mapped"
    firstDate: v.optional(v.string()),
    lastDate: v.optional(v.string()),
    inserted: v.number(),
    duplicates: v.number(),
    possibleDuplicates: v.number(),
    closedBooks: v.number(),
    invalid: v.number(),
    categorized: v.number(),
    statementBalanceCents: v.optional(v.number()),
    statementBalanceDate: v.optional(v.string()),
    // Lines added from a reconciliation's statement PDF ("Compared with the statement PDF").
    reconciliationPeriodId: v.optional(v.id("reconciliationPeriods")),
    importedByName: v.string(),
    importedByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    // Undo import: the lines it added were removed (lines carry importId).
    undoneAtISO: v.optional(v.string()),
    undoneByName: v.optional(v.string()),
    removed: v.optional(v.number()),
  })
    .index("by_society", ["societyId"])
    .index("by_account", ["accountId"]),

  booksImports: defineTable({
    societyId: v.id("societies"),
    system: v.string(), // quickbooks | xero | wave
    fileName: v.string(),
    fileHash: v.optional(v.string()),
    kind: v.string(), // ledger | chart
    status: v.string(), // in_progress | completed | undone
    firstDate: v.optional(v.string()),
    lastDate: v.optional(v.string()),
    accountsCreated: v.number(),
    accountsMapped: v.number(),
    entriesPosted: v.number(),
    entriesSkipped: v.number(),
    openingBalancesPosted: v.optional(v.boolean()),
    convertedLines: v.optional(v.number()),
    importedByName: v.string(),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
    undoneAtISO: v.optional(v.string()),
    undoneByName: v.optional(v.string()),
  })
    .index("by_society", ["societyId"]),

  exchangeRates: defineTable({
    societyId: v.id("societies"),
    currency: v.string(), // the foreign currency; rates are CAD per one unit
    date: v.string(),
    rate: v.string(), // as published, e.g. "1.3954"
    rateMicros: v.number(),
    source: v.string(), // bankofcanada
    fetchedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_currency_date", ["societyId", "currency", "date"])
    .index("by_society_date", ["societyId", "date"]),
};
