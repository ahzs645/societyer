import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * The append-only history of changes to the books (shared/functions/
 * ledgerChangeLog.ts). One row per change to a ledger-affecting record:
 * journal entries and their lines, bill and invoice postings, transaction
 * categorization and splits, chart accounts, fiscal periods and the books
 * lock. Rows are only ever inserted; nothing edits or deletes them except a
 * whole-workspace deletion.
 */
export const ledgerChangeTables = {
  ledgerChanges: defineTable({
    societyId: v.id("societies"),
    // journalEntries | financialTransactions | financialAccounts |
    // accountingFiscalPeriods | booksSettings | adjustingEntries | yearEndCloses
    recordTable: v.string(),
    recordId: v.string(),
    recordLabel: v.optional(v.string()),
    // The business record behind a posting (a bill or invoice), when there is one.
    subjectTable: v.optional(v.string()),
    subjectId: v.optional(v.string()),
    // created | edited | posted | voided | reversed | categorized | split |
    // closed | reopened | locked | unlocked | proposed | approved | rejected
    action: v.string(),
    actorUserId: v.optional(v.id("users")),
    actorName: v.string(),
    atISO: v.string(),
    reason: v.optional(v.string()),
    summary: v.string(),
    // The ledger dates the change touched (old and new), for the close report.
    ledgerDates: v.array(v.string()),
    // JSON snapshots, size-capped, without raw provider payloads.
    before: v.optional(v.string()),
    after: v.optional(v.string()),
    changedFields: v.optional(v.array(v.string())),
    // What was already closed or reported for those dates when the change was made.
    closedContext: v.optional(v.array(v.object({
      kind: v.string(), // closed-period | books-lock | reported | reopened-period
      label: v.string(),
      endDate: v.string(),
    }))),
    afterClose: v.boolean(),
    // A deleted journal entry's place in the number run, so the gap it leaves
    // can be explained (shared/functions/journalNumbering.ts).
    entrySequence: v.optional(v.number()),
  })
    .index("by_society", ["societyId"])
    .index("by_society_record", ["societyId", "recordTable", "recordId"])
    .index("by_society_subject", ["societyId", "subjectTable", "subjectId"])
    .index("by_society_after_close", ["societyId", "afterClose", "atISO"])
    .index("by_society_at", ["societyId", "atISO"])
    .index("by_society_entry_sequence", ["societyId", "entrySequence"]),
};
