import { defineTable } from "convex/server";
import { v } from "convex/values";

const statementLineValidator = v.object({
  date: v.string(),
  description: v.string(),
  amountCents: v.number(),
  balanceCents: v.optional(v.number()),
});

/** The figures a statement PDF gives, as sent with "Start reconciliation" (shared/statementPdf/stored.ts). */
export const statementReadInputValidator = v.object({
  fileName: v.string(),
  kind: v.string(),
  institution: v.optional(v.string()),
  accountDigits: v.optional(v.string()),
  periodStart: v.optional(v.string()),
  periodEnd: v.optional(v.string()),
  openingBalanceCents: v.optional(v.number()),
  closingBalanceCents: v.optional(v.number()),
  depositsTotalCents: v.optional(v.number()),
  withdrawalsTotalCents: v.optional(v.number()),
  lines: v.optional(v.array(statementLineValidator)),
});

const statementReadValidator = v.object({
  fileName: v.string(),
  readAtISO: v.string(),
  kind: v.string(), // bank | card
  institution: v.optional(v.string()),
  accountDigits: v.optional(v.string()),
  periodStart: v.optional(v.string()),
  periodEnd: v.optional(v.string()),
  openingBalanceCents: v.optional(v.number()),
  closingBalanceCents: v.optional(v.number()),
  depositsTotalCents: v.optional(v.number()),
  withdrawalsTotalCents: v.optional(v.number()),
  checkStatus: v.string(), // balanced | off | no_lines | no_balances
  checkDifferenceCents: v.optional(v.number()),
  lineCount: v.number(),
  lines: v.optional(v.array(statementLineValidator)),
});

/**
 * Finance workflow tables: transaction categorisation rules, bank statement
 * reconciliation periods, expense-claim approval rules and approval settings.
 */

export const transactionRuleConditionValidator = v.object({
  field: v.string(), // description | payee | amount | direction | account | category
  operator: v.optional(v.string()), // contains | equals | starts_with | in | lt | lte | eq | gte | gt | between
  value: v.optional(v.string()),
  values: v.optional(v.array(v.string())), // "in" (is any of): up to 25 exact values
  amountCents: v.optional(v.number()),
  amountMaxCents: v.optional(v.number()),
  accountId: v.optional(v.id("financialAccounts")),
});

export const transactionRuleActionsValidator = v.object({
  // Derived from accountingAccountId (the account's name) on save; older
  // rules may hold only this text until someone chooses their account.
  category: v.optional(v.string()),
  accountingAccountId: v.optional(v.id("financialAccounts")),
  fundRestrictionId: v.optional(v.id("fundRestrictions")),
  // At most one tag per tag group.
  tagIds: v.optional(v.array(v.id("financeTags"))),
  spendBudgetId: v.optional(v.id("spendBudgets")),
  markReviewed: v.optional(v.boolean()),
});

export const financeWorkflowTables = {
  transactionRules: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    // True when nobody typed a name: `name` was generated from the rule and is regenerated on save.
    autoNamed: v.optional(v.boolean()),
    priority: v.number(), // 1 = evaluated first
    enabled: v.boolean(),
    conditions: v.array(transactionRuleConditionValidator),
    actions: transactionRuleActionsValidator,
    createdByUserId: v.optional(v.id("users")),
    lastAppliedAtISO: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_priority", ["societyId", "priority"]),

  /**
   * Long-running work on bank lines, done a page at a time
   * (shared/functions/transactionJobs.ts): applying rules to past lines,
   * undoing such a run, suggesting categories for existing lines, and undoing
   * a statement import. A job first counts what it will touch, then writes;
   * each step records where it stopped (`cursor`), so a stopped job resumes
   * without doing anything twice. Hosted Convex continues it with the
   * scheduler (`driver` "server"); the local runtimes continue it from the
   * screen that shows its progress (`driver` "client").
   */
  transactionBatchJobs: defineTable({
    societyId: v.id("societies"),
    kind: v.string(), // apply_rules | undo_rules | suggest | undo_import
    status: v.string(), // running | done | blocked | failed
    phase: v.string(), // count | write
    driver: v.string(), // server | client
    step: v.number(),
    cursor: v.optional(v.string()),
    ruleId: v.optional(v.id("transactionRules")),
    // apply_rules: the batch stamped on each line's ruleApplication; undo_rules: the batch restored.
    batchId: v.optional(v.string()),
    undoesJobId: v.optional(v.id("transactionBatchJobs")),
    undoneByJobId: v.optional(v.id("transactionBatchJobs")),
    importId: v.optional(v.id("bankStatementImports")),
    total: v.number(),
    scanned: v.number(),
    processed: v.number(),
    changed: v.number(),
    skippedLocked: v.number(),
    byRule: v.optional(v.array(v.object({ ruleId: v.string(), name: v.string(), count: v.number() }))),
    skippedRules: v.optional(v.array(v.object({ name: v.string(), problem: v.string() }))),
    // undo_import: the lines that keep the import from being undone (at most 25 listed).
    blockers: v.optional(v.array(v.object({
      transactionId: v.id("financialTransactions"),
      date: v.string(),
      description: v.string(),
      amountCents: v.number(),
      reason: v.string(),
    }))),
    blockedCount: v.optional(v.number()),
    error: v.optional(v.string()),
    startedByUserId: v.optional(v.id("users")),
    startedByName: v.string(),
    startedAtISO: v.string(),
    heartbeatAtISO: v.string(),
    finishedAtISO: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_import", ["importId"]),

  /**
   * One row per document a finance record cites from an array the documents
   * grant can't search by index: journal entry attachments, journal line
   * documents and the receipts on a claim's expense items
   * (shared/functions/financeCitations.ts). `societyId` is the citing
   * record's workspace; the grant looks up by the document's workspace.
   */
  financeDocumentCitations: defineTable({
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    recordTable: v.string(), // journalEntries | journalLines | expenseReports
    recordId: v.string(),
    createdAtISO: v.string(),
  })
    .index("by_society_document", ["societyId", "documentId"])
    .index("by_record", ["recordTable", "recordId"])
    .index("by_society", ["societyId"]),

  reconciliationPeriods: defineTable({
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    startDate: v.string(),
    endDate: v.string(),
    // Only the first period for an account stores its opening balance; later
    // periods begin at the previous period's statement ending balance.
    openingBalanceCents: v.optional(v.number()),
    endingBalanceCents: v.number(),
    statementDocumentId: v.optional(v.id("documents")),
    status: v.string(), // in_progress | completed | auto_reconciled | out_of_balance
    completedAtISO: v.optional(v.string()),
    completedByUserId: v.optional(v.id("users")),
    completedByName: v.optional(v.string()),
    // Snapshot taken at completion; a later difference flags the period.
    clearedFingerprint: v.optional(v.string()),
    clearedCount: v.optional(v.number()),
    clearedBalanceCents: v.optional(v.number()),
    outOfBalanceAtISO: v.optional(v.string()),
    // Who changed a line inside the completed statement, and what they did.
    outOfBalanceByName: v.optional(v.string()),
    outOfBalanceNote: v.optional(v.string()),
    // Book entries marked cleared on this statement without a bank line.
    clearedBookLineIds: v.optional(v.array(v.string())),
    // The reconciliation report kept when the statement was completed
    // (statements completed before reports existed have none).
    report: v.optional(v.object({
      generatedAtISO: v.string(),
      completedByName: v.string(),
      beginningBalanceCents: v.number(),
      clearedDepositsCents: v.number(),
      clearedPaymentsCents: v.number(),
      clearedBalanceCents: v.number(),
      statementEndingBalanceCents: v.number(),
      statementDifferenceCents: v.number(),
      transactionCount: v.number(),
      ledgerAccountId: v.optional(v.string()),
      ledgerAccountLabel: v.optional(v.string()),
      booksCompared: v.boolean(),
      outstandingPaymentsCents: v.optional(v.number()),
      depositsInTransitCents: v.optional(v.number()),
      adjustedBankBalanceCents: v.optional(v.number()),
      bookBalanceCents: v.optional(v.number()),
      differenceCents: v.optional(v.number()),
      bookFingerprint: v.optional(v.string()),
      outstanding: v.optional(v.array(v.object({
        journalLineId: v.string(),
        journalEntryId: v.string(),
        date: v.string(),
        description: v.string(),
        amountCents: v.number(),
      }))),
      outstandingCount: v.optional(v.number()),
    })),
    notes: v.optional(v.string()),
    // The statement PDF the reconciliation was started from, as confirmed:
    // its figures, the reader's arithmetic check, and its lines only when
    // they add up (shared/statementPdf/stored.ts).
    statementRead: v.optional(statementReadValidator),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_account", ["accountId"])
    .index("by_society_status", ["societyId", "status"])
    // The statement a reconciliation cites, so a finance seat's grant to open
    // it is one indexed read (shared/functions/documents.ts).
    .index("by_statement_document", ["statementDocumentId"]),

  expenseApprovalRules: defineTable({
    societyId: v.id("societies"),
    order: v.number(),
    minAmountCents: v.number(),
    requiredApprovals: v.number(),
    approverRoles: v.array(v.string()),
    approverUserIds: v.array(v.id("users")),
    blockSelfApproval: v.boolean(),
    enabled: v.boolean(),
    label: v.optional(v.string()),
    // What the rule governs: all (absent, as older rules) | claims | bills | payments (batches and payouts).
    appliesTo: v.optional(v.string()),
    // At least one approval must come from these roles, officer positions or people.
    requiredFrom: v.optional(v.object({ roles: v.array(v.string()), officerTitles: v.array(v.string()), userIds: v.array(v.id("users")) })),
    // Only items for these payees (vendor, payee or claimant ids, or names).
    payee: v.optional(v.object({ ids: v.array(v.string()), names: v.array(v.string()) })),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  // One row per workspace at most; no row means the defaults
  // (approverAccess "finance_writers": approving needs finance edit access).
  expenseApprovalSettings: defineTable({
    societyId: v.id("societies"),
    approverAccess: v.string(), // finance_writers | rule_roles
    // Approval-rule changes need a second approver (approvalPolicyChanges).
    rulesChangeControl: v.optional(v.boolean()),
    // Temporary exception for a single, reasoned claim vote at a time.
    claimSetupUntilISO: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    updatedByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),
};
