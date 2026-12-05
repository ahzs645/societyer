import { defineTable } from "convex/server";
import { v } from "convex/values";
import { transactionLineValidator } from "./financeTags";

/** The rule run that last categorised a bank transaction, and what it replaced (for Undo). */
export const transactionRuleApplicationValidator = v.object({
  ruleName: v.string(),
  batchId: v.string(),
  appliedAtISO: v.string(),
  previous: v.optional(v.any()),
});

/**
 * Accounting & budgeting tables (financial accounts, fiscal periods, journals,
 * transactions, reconciliation, budgets, subscriptions, budget snapshots),
 * extracted from convex/schema.ts (modularization). Spread back into
 * defineSchema({...}); generated data model and runtime are byte-identical.
 */
export const accountingTables = {
  financialAccounts: defineTable({
    cashFlowClass: v.optional(v.string()),
    cashMappingReview: v.optional(v.any()),
    societyId: v.id("societies"),
    connectionId: v.id("financialConnections"),
    externalId: v.string(),
    code: v.optional(v.string()),
    name: v.string(),
    currency: v.string(),
    accountType: v.string(), // Bank | Credit | Income | Expense | Asset | Liability | Equity
    subtype: v.optional(v.string()),
    balanceCents: v.number(),
    isRestricted: v.boolean(),
    restrictedPurpose: v.optional(v.string()),
    sourceSystem: v.optional(v.string()), // societyer | ledgersmb | wave | csv | browser
    // The provider's own subtype (Wave PAYABLE_BILLS, TRANSFERS…); system
    // subtypes merge into one account (shared/providerSystemAccounts.ts).
    providerSubtype: v.optional(v.string()),
    // Other provider ids folded into this account by that rule; syncs resolve them here.
    aliasExternalIds: v.optional(v.array(v.string())),
    normalBalance: v.optional(v.string()), // debit | credit
    // Sub-account of another account in the same statement section and
    // currency (see shared/accountHierarchy.ts); statements roll it up.
    parentAccountId: v.optional(v.id("financialAccounts")),
    // Set when this money account was merged into another on the Accounts
    // page (bankAccountMerges). It stays as an archived tombstone so its
    // provider id keeps resolving: later imports land on the survivor.
    mergedIntoAccountId: v.optional(v.id("financialAccounts")),
    // CRA codes for the year-end worksheets (shared/craCodes.ts): the GIFI
    // code (RC4088) used on the T2 schedules and the T1044, and the T3010
    // Schedule 6 line (T4033). Unset means "suggest from the account type".
    gifiCode: v.optional(v.string()),
    t3010Line: v.optional(v.string()),
    // The subtype picked from the fixed list (shared/accountSubtypes.ts).
    // Unset: statements keep guessing from the free-text `subtype`.
    statementSubtype: v.optional(v.string()),
    // An archived ledger account is hidden from pickers but stays in
    // reports for the periods it has lines in; it can be restored.
    archivedAtISO: v.optional(v.string()),
    archivedByUserId: v.optional(v.id("users")),
  })
    .index("by_society", ["societyId"])
    .index("by_connection", ["connectionId"])
    .index("by_society_code", ["societyId", "code"])
    .index("by_society_type", ["societyId", "accountType"])
    .index("by_society_type_subtype", ["societyId", "accountType", "subtype"])
    .index("by_society_external", ["societyId", "externalId"]),

  accountingFiscalPeriods: defineTable({
    societyId: v.id("societies"),
    fiscalYear: v.string(),
    periodLabel: v.string(),
    startDate: v.string(),
    endDate: v.string(),
    status: v.string(), // open | closed | archived
    closedAtISO: v.optional(v.string()),
    closedByUserId: v.optional(v.id("users")),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_fiscal_year", ["societyId", "fiscalYear"])
    .index("by_society_status", ["societyId", "status"]),

  accountingCounterparties: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    kind: v.string(), // vendor | customer | funder | member | employee | government | other
    provider: v.optional(v.string()), // ledgersmb | wave | societyer
    externalId: v.optional(v.string()),
    email: v.optional(v.string()),
    // Customers: extra addresses copied onto new invoices as CC.
    ccEmails: v.optional(v.array(v.string())),
    taxIdentifier: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Vendor details used by bills (all optional, so existing rows stay valid).
    contactName: v.optional(v.string()),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    defaultAccountId: v.optional(v.id("financialAccounts")),
    defaultTerms: v.optional(v.string()),
    paymentMethod: v.optional(v.string()),
    paymentDetails: v.optional(v.string()),
    // T4A slips (shared/t4aSlips.ts): whether the vendor gets one, for what
    // kind of payment, and the name and address printed on it. The SIN or
    // business number lives in the access vault; only a masked form is here.
    t4aIssue: v.optional(v.boolean()),
    t4aPaymentKind: v.optional(v.string()), // fees_for_services | honorarium | other_income | commissions
    t4aRecipientType: v.optional(v.string()), // individual | business
    t4aLegalName: v.optional(v.string()),
    t4aGivenName: v.optional(v.string()),
    t4aSurname: v.optional(v.string()),
    t4aAddress: v.optional(v.object({
      line1: v.string(),
      line2: v.optional(v.string()),
      city: v.string(),
      province: v.string(),
      country: v.string(),
      postalCode: v.string(),
    })),
    t4aTaxNumberVaultItemId: v.optional(v.id("secretVaultItems")),
    t4aTaxNumberMasked: v.optional(v.string()),
    t4aTaxNumberUpdatedAtISO: v.optional(v.string()),
    // Remittance advice when this vendor is paid: auto | ask | never (absent: the workspace default).
    remittanceAdvice: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_kind", ["societyId", "kind"])
    .index("by_society_external", ["societyId", "externalId"]),

  fundRestrictions: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    purpose: v.string(),
    status: v.string(), // active | released | archived
    linkedGrantId: v.optional(v.id("grants")),
    linkedFinancialAccountId: v.optional(v.id("financialAccounts")),
    // Which column the fund reports in (shared/fundStatements.ts): internally_restricted |
    // externally_restricted | endowment. Absent reads as externally restricted.
    fundClass: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_grant", ["linkedGrantId"]),

  accountingAccountMappings: defineTable({
    societyId: v.id("societies"),
    provider: v.string(), // wave | ledgersmb | csv | browser | societyer
    externalAccountId: v.optional(v.string()),
    externalAccountCode: v.optional(v.string()),
    externalAccountName: v.string(),
    externalCategory: v.optional(v.string()),
    financialAccountId: v.id("financialAccounts"),
    confidence: v.optional(v.string()), // manual | high | medium | low
    status: v.string(), // active | inactive | needs_review
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_provider", ["societyId", "provider"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_account", ["financialAccountId"]),

  journalEntries: defineTable({
    societyId: v.id("societies"),
    connectionId: v.optional(v.id("financialConnections")),
    fiscalPeriodId: v.optional(v.id("accountingFiscalPeriods")),
    // The entry's number ("JE-000123"), given by the ledger writer when the
    // entry is first inserted and never changed (shared/journalNumbers.ts).
    entryNumber: v.optional(v.string()),
    // Its place in the workspace's one run of numbers (123 for JE-000123).
    entrySequence: v.optional(v.number()),
    reference: v.optional(v.string()),
    date: v.string(),
    memo: v.string(),
    source: v.string(), // manual | ledgersmb | wave | csv | browser | receipt | grant | payroll | filing
    sourceExternalId: v.optional(v.string()),
    status: v.string(), // draft | posted | void
    fiscalYear: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    postedAtISO: v.optional(v.string()),
    // Who posted it (set from when this was added; older entries show only the date).
    postedByUserId: v.optional(v.id("users")),
    voidedAtISO: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    rawJson: v.optional(v.string()),
    // Review markers set by imports, e.g. "before_opening_balance" (posted
    // although dated on or before the opening-balance entry) or
    // "unmapped_suspense" (offset posted to the suspense account).
    reviewFlags: v.optional(v.array(v.string())),
    // Which accounting basis the entry belongs to: "both" (default when
    // absent), "accrual-only" (invoice / bill accruals) or "cash-only" (their
    // recognition on payment). See shared/booksReports.ts.
    basis: v.optional(v.string()),
    // A reversing entry points at the entry it reverses, and that entry back
    // at its reversal (shared/functions/accounting.ts reverseJournalEntry).
    reversesEntryId: v.optional(v.id("journalEntries")),
    reversedByEntryId: v.optional(v.id("journalEntries")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "date"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_society_status_date", ["societyId", "status", "date"])
    .index("by_society_source", ["societyId", "source"])
    // Idempotent posting: one live entry per source and source key (invoices, bills).
    .index("by_society_source_external", ["societyId", "source", "sourceExternalId"])
    // Find an entry by its number; entries with a number outside the run
    // (entrySequence missing) are found by `entryNumber` within it.
    .index("by_society_sequence", ["societyId", "entrySequence", "entryNumber"])
    .index("by_connection", ["connectionId"]),

  // Books details: when the books start, the accounting basis reports use,
  // and the close (lock) date on or before which no journal entry can be
  // posted, edited or voided. One row per society.
  booksSettings: defineTable({
    societyId: v.id("societies"),
    booksStartDate: v.optional(v.string()),
    accountingBasis: v.optional(v.string()), // accrual | cash
    closeDate: v.optional(v.string()),
    closeDateSetAtISO: v.optional(v.string()),
    closeDateSetByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  journalLines: defineTable({
    societyId: v.id("societies"),
    journalEntryId: v.id("journalEntries"),
    accountId: v.id("financialAccounts"),
    lineOrder: v.number(),
    amountCents: v.number(),
    side: v.string(), // debit | credit
    description: v.optional(v.string()),
    programCode: v.optional(v.string()), // Organization program/project cost centre
    counterpartyId: v.optional(v.id("accountingCounterparties")),
    grantId: v.optional(v.id("grants")),
    fundRestrictionId: v.optional(v.id("fundRestrictions")),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    transactionCandidateId: v.optional(v.id("transactionCandidates")),
    // Reporting tags carried from the bank transaction line it posts (at most
    // one per tag group); see convex/tables/financeTags.ts.
    tagIds: v.optional(v.array(v.id("financeTags"))),
    documentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalId: v.optional(v.string()),
    rawJson: v.optional(v.string()),
    // The entry's date, status and basis, copied by the ledger writer
    // (shared/functions/ledgerWriter.ts) so reports read a period's lines by
    // date; "closing" marks the year-end closing entry. Absent on lines
    // written before the copy existed until the stored-balances build stamps them.
    entryDate: v.optional(v.string()),
    entryStatus: v.optional(v.string()),
    entryBasis: v.optional(v.string()),
    // The stored-balances build this line is counted in (ledgerBalances.generation).
    rollupGeneration: v.optional(v.number()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_entry", ["journalEntryId"])
    .index("by_account", ["accountId"])
    .index("by_society_status_date", ["societyId", "entryStatus", "entryDate"])
    .index("by_account_status_date", ["accountId", "entryStatus", "entryDate"])
    // Lines a stored-balances build has not counted yet.
    .index("by_society_rollup", ["societyId", "rollupGeneration"])
    .index("by_counterparty", ["counterpartyId"])
    .index("by_grant", ["grantId"])
    .index("by_fund_restriction", ["fundRestrictionId"])
    .index("by_transaction_candidate", ["transactionCandidateId"])
    .index("by_financial_transaction", ["financialTransactionId"]),

  financialTransactions: defineTable({
    societyId: v.id("societies"),
    connectionId: v.id("financialConnections"),
    accountId: v.id("financialAccounts"),
    // The account this line came from before an Accounts-page merge moved it
    // to `accountId` (bankAccountMerges); undoing the merge moves it back.
    mergedFromAccountId: v.optional(v.id("financialAccounts")),
    externalId: v.string(),
    date: v.string(),
    description: v.string(),
    amountCents: v.number(),
    category: v.optional(v.string()),
    categoryAccountExternalId: v.optional(v.string()),
    counterparty: v.optional(v.string()),
    counterpartyExternalId: v.optional(v.string()),
    counterpartyResourceType: v.optional(v.string()), // vendor | customer
    // Reconciliation — match this bank line to an internal record so we can
    // prove the general ledger agrees with the bank statement.
    reconciledAtISO: v.optional(v.string()),
    reconciledByName: v.optional(v.string()),
    matchedKind: v.optional(v.string()), // filing | receipt | payroll | manual
    // Retained historical payment associations released by dated AP corrections.
    billPaymentRelease: v.optional(v.object({ date: v.string(), journalEntryIds: v.array(v.id("journalEntries")) })),
    // Retained historical invoice receipts released by a dated AR correction.
    invoicePaymentRelease: v.optional(v.object({ date: v.string(), journalEntryIds: v.array(v.id("journalEntries")) })),
    matchedId: v.optional(v.string()),
    // One bank line applied to several documents (invoices): each with the
    // amount applied. matchedKind/matchedId still name the first; a line with
    // only those reads as an allocation of one (shared/bankMatching.ts).
    matchAllocations: v.optional(v.array(v.object({ kind: v.string(), id: v.string(), paymentKey: v.optional(v.string()), amountCents: v.number() }))),
    reconciliationNote: v.optional(v.string()),
    // The date a line is reconciled under when the bank put it on another
    // statement than its own date suggests (moved to the previous or next one).
    reconciliationDate: v.optional(v.string()),
    // Categorisation provenance: how the category was set (rule | suggestion |
    // manual) and, for rules, which rule and what it replaced (for undo).
    categorizedBy: v.optional(v.string()),
    ruleId: v.optional(v.id("transactionRules")),
    ruleApplication: v.optional(transactionRuleApplicationValidator),
    accountingAccountId: v.optional(v.id("financialAccounts")),
    fundRestrictionId: v.optional(v.id("fundRestrictions")),
    reviewedAtISO: v.optional(v.string()),
    // Bank-feed detail shown in the transactions table. All optional: imports
    // that don't carry them simply leave the cells empty.
    status: v.optional(v.string()), // posted | pending
    method: v.optional(v.string()), // e.g. "Interac e-Transfer", "Visa ••4417", "Pre-authorized debit"
    memo: v.optional(v.string()), // free-text note on the transaction
    receiptStatus: v.optional(v.string()), // attached | missing
    // The receipt document attached from the transaction panel; receiptStatus
    // follows it (attached while set, missing once removed).
    receiptDocumentId: v.optional(v.id("documents")),
    originalExpense: v.optional(v.object({ amountCents: v.number(), currency: v.string(), rate: v.string() })),
    corporateCardId: v.optional(v.id("corporateCards")),
    // Line items. Absent (or a single line) means one line that mirrors
    // category / accountingAccountId / fundRestrictionId above; two or more
    // lines are a split whose amounts sum to amountCents, and the top-level
    // fields then summarise the largest line (shared/transactionLines.ts).
    lines: v.optional(v.array(transactionLineValidator)),
    // Reporting tags of a single-line transaction (split lines carry their own).
    tagIds: v.optional(v.array(v.id("financeTags"))),
    // The spend budget a money-out line counts against (shared/spendBudgets.ts).
    spendBudgetId: v.optional(v.id("spendBudgets")),
    // The statement import that added this line (bankStatementImports), so the import can be undone.
    importId: v.optional(v.id("bankStatementImports")),
    // A learned category suggestion for an uncategorised line (shared/categorySuggestions.ts):
    // the ledger account most used for this payee. Not a category until someone accepts it.
    suggestion: v.optional(v.object({
      accountingAccountId: v.id("financialAccounts"),
      category: v.string(),
      uses: v.number(),
      of: v.number(),
      computedAtISO: v.string(),
    })),
    // Who accepted the suggestion (categorizedBy is then "suggestion").
    suggestionAcceptedAtISO: v.optional(v.string()),
    suggestionAcceptedByUserId: v.optional(v.id("users")),
    suggestionAcceptedByName: v.optional(v.string()),
    // Pre-authorized debit watch (shared/padAgreements.ts): covered by an
    // agreement, flagged for attention, or resolved (agreement recorded, a
    // confirmed one-off, or disputed), with why and who resolved it.
    padStatus: v.optional(v.string()), // covered | flagged | resolved
    padCheck: v.optional(v.object({
      agreementId: v.optional(v.id("padAgreements")),
      vendorId: v.optional(v.id("accountingCounterparties")),
      vendorName: v.optional(v.string()),
      reasons: v.array(v.string()),
      checkedAtISO: v.string(),
      resolution: v.optional(v.object({ kind: v.string(), note: v.string(), byName: v.string(), byUserId: v.optional(v.id("users")), atISO: v.string() })),
    })),
  })
    .index("by_society", ["societyId"])
    .index("by_import", ["importId"])
    .index("by_account", ["accountId"])
    .index("by_account_match", ["accountId", "matchedKind"])
    .index("by_society_date", ["societyId", "date"])
    .index("by_society_counterparty_external", ["societyId", "counterpartyExternalId"])
    .index("by_society_budget_date", ["societyId", "spendBudgetId", "date"])
    .index("by_society_counterparty_external_type", ["societyId", "counterpartyExternalId", "counterpartyResourceType"])
    .index("by_society_category_account_external", ["societyId", "categoryAccountExternalId"])
    .index("by_society_category", ["societyId", "category"])
    // The To review queue (no reviewedAtISO), counted for "Needs you" (shared/functions/financeHome.ts).
    .index("by_society_reviewed", ["societyId", "reviewedAtISO"])
    // The transactions a receipt document is attached to (the document page links back).
    .index("by_receipt_document", ["receiptDocumentId"])
    // One account's lines by date, and lines moved to another statement by
    // their statement date: a statement reads only its own lines.
    .index("by_account_date", ["accountId", "date"])
    .index("by_account_reconciliation_date", ["accountId", "reconciliationDate"])
    // Lines a merge moved from an account, for Undo.
    .index("by_merged_from", ["mergedFromAccountId"])
    // Debits flagged by the pre-authorized debit watch, for "Debits to check" and "Needs you".
    .index("by_society_pad_status", ["societyId", "padStatus", "date"]),

  reconciliationRuns: defineTable({
    societyId: v.id("societies"),
    financialAccountId: v.id("financialAccounts"),
    statementDate: v.string(),
    statementBalanceCents: v.number(),
    bookBalanceCents: v.optional(v.number()),
    ledgerFingerprint: v.optional(v.string()),
    status: v.string(), // draft | ready | reconciled | reopened
    reconciledAtISO: v.optional(v.string()),
    reconciledByUserId: v.optional(v.id("users")),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_account", ["financialAccountId"])
    .index("by_society_status", ["societyId", "status"]),

  reconciliationRunLines: defineTable({
    societyId: v.id("societies"),
    reconciliationRunId: v.id("reconciliationRuns"),
    journalLineId: v.optional(v.id("journalLines")),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    status: v.string(), // included | excluded | difference | adjustment
    amountCents: v.number(),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_run", ["reconciliationRunId"])
    .index("by_journal_line", ["journalLineId"])
    .index("by_financial_transaction", ["financialTransactionId"]),

  budgets: defineTable({
    societyId: v.id("societies"),
    fiscalYear: v.string(),
    category: v.string(),
    plannedCents: v.number(),
    programCode: v.optional(v.string()),
    accountId: v.optional(v.id("financialAccounts")),
    currency: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Monthly phasing (shared/budgetPhasing.ts): "even" (default when absent),
    // "pattern" (spread by phasingWeights) or "monthly" (entered month by
    // month). monthlyCents holds 12 amounts in fiscal-month order summing to
    // plannedCents; absent means an even spread.
    phasing: v.optional(v.string()),
    monthlyCents: v.optional(v.array(v.number())),
    phasingWeights: v.optional(v.array(v.number())),
    // Budget by fund or grant (with programCode, the budget dimensions).
    fundRestrictionId: v.optional(v.id("fundRestrictions")),
    grantId: v.optional(v.id("grants")),
  }).index("by_society_fy", ["societyId", "fiscalYear"]),

  operatingSubscriptions: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    vendorName: v.optional(v.string()),
    category: v.string(),
    amountCents: v.number(),
    currency: v.string(),
    interval: v.string(), // week | month | quarter | year
    status: v.string(), // Active | Planned | Paused
    nextRenewalDate: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  budgetSnapshots: defineTable({
    programCode: v.optional(v.string()),
    periodStart: v.optional(v.string()),
    periodEnd: v.optional(v.string()),
    sourceIssuedDate: v.optional(v.string()),
    predecessorId: v.optional(v.string()),
    versionReviewSource: v.optional(v.any()),
    societyId: v.id("societies"),
    title: v.string(),
    fiscalYear: v.string(),
    periodLabel: v.optional(v.string()),
    sourceDate: v.optional(v.string()),
    currency: v.string(),
    totalIncomeCents: v.optional(v.number()),
    totalExpenseCents: v.optional(v.number()),
    netCents: v.optional(v.number()),
    endingBalanceCents: v.optional(v.number()),
    preparedByName: v.optional(v.string()),
    lastModifiedDate: v.optional(v.string()),
    sourcePageCount: v.optional(v.number()),
    importGroupKey: v.optional(v.string()),
    status: v.string(), // NeedsReview | Verified | Superseded
    confidence: v.string(),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_fy", ["societyId", "fiscalYear"]),

  budgetSnapshotLines: defineTable({
    sourceCells: v.optional(v.array(v.any())),
    formulaText: v.optional(v.string()),
    cachedResultStatus: v.optional(v.string()),
    societyId: v.id("societies"),
    snapshotId: v.id("budgetSnapshots"),
    lineType: v.string(), // income | expense | balance | note
    category: v.string(),
    parentCategory: v.optional(v.string()),
    rowKind: v.optional(v.string()), // detail | subtotal | tax | total | ytd | note
    sortOrder: v.optional(v.number()),
    description: v.optional(v.string()),
    amountCents: v.optional(v.number()),
    projectedCents: v.optional(v.number()),
    ytdCents: v.optional(v.number()),
    sourcePage: v.optional(v.string()),
    rawLabel: v.optional(v.string()),
    rawAmountText: v.optional(v.string()),
    confidence: v.string(),
    notes: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_snapshot", ["snapshotId"]),

  // Payee rename rules: a raw bank payee (matched exactly or by contained
  // text, ignoring capitals) shows as `displayName` in transaction lists, and
  // new imports store the display name as the counterparty.
  payeeAliases: defineTable({
    societyId: v.id("societies"),
    match: v.string(),
    matchType: v.string(), // exact | contains
    displayName: v.string(),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"]),

  // Stored monthly balances (shared/ledgerRollup.ts): one row per account,
  // month, basis, posted or not, fund and program, kept by the ledger writer.
  // `generation` is the build the row belongs to (a rebuild writes a new one;
  // negative generations are a verification's recount, deleted when it ends).
  ledgerBalances: defineTable({
    societyId: v.id("societies"),
    generation: v.number(),
    accountId: v.string(),
    month: v.string(), // YYYY-MM, or "invalid" for an entry without a valid date
    basis: v.string(), // both | accrual-only | cash-only | closing
    status: v.string(), // posted | other
    fundKey: v.string(), // fund restriction id, or "" for none
    programKey: v.string(), // program code as stored, or "" for none
    debitCents: v.number(),
    creditCents: v.number(),
    rawDebitCents: v.number(),
    rawCreditCents: v.number(),
    lineCount: v.number(),
    invalidLineCount: v.number(),
    updatedAtISO: v.string(),
  })
    .index("by_society_gen_month", ["societyId", "generation", "month"])
    .index("by_account_gen_month", ["accountId", "generation", "month"])
    .index("by_key", ["societyId", "generation", "accountId", "month", "basis", "status", "fundKey", "programKey"]),

  // Stored monthly cash movements (shared/cashFlowRollup.ts): every posted
  // line of an entry that touches a cash or bank account, by account, month,
  // basis, opening-balance or not, the entry's cash accounts, fund and
  // program. The cash flow statement reads them, as the other statements
  // read ledgerBalances; kept by the same writer in the same transaction.
  ledgerCashFlows: defineTable({
    societyId: v.id("societies"),
    generation: v.number(),
    accountId: v.string(),
    month: v.string(), // YYYY-MM
    basis: v.string(), // both | accrual-only | cash-only
    opening: v.string(), // "opening" for an opening-balance entry, else ""
    cashKey: v.string(), // the entry's cash account ids, sorted, joined with ","
    fundKey: v.string(),
    programKey: v.string(),
    debitCents: v.number(),
    creditCents: v.number(),
    lineCount: v.number(),
    updatedAtISO: v.string(),
  })
    .index("by_society_gen_month", ["societyId", "generation", "month"])
    .index("by_key", ["societyId", "generation", "accountId", "month", "basis", "opening", "cashKey", "fundKey", "programKey"]),

  // Whether a workspace's stored balances are built and checked, and the
  // build or check in progress (shared/functions/ledgerRollup.ts). Reports
  // read the balances only while `phase` is "ready".
  ledgerRollupStates: defineTable({
    societyId: v.id("societies"),
    generation: v.number(),
    previousGeneration: v.optional(v.number()),
    phase: v.string(), // building | cleaning | verifying | ready | mismatch | failed
    stage: v.optional(v.string()), // verifying: scan | compare_check | compare_live | cleanup
    driver: v.string(), // server | client
    step: v.number(),
    cursor: v.optional(v.string()),
    linesScanned: v.number(),
    linesCounted: v.number(),
    startedAtISO: v.string(),
    heartbeatAtISO: v.string(),
    builtAtISO: v.optional(v.string()),
    verifyStartedAtISO: v.optional(v.string()),
    verifyRevision: v.optional(v.number()),
    verifyAttempts: v.optional(v.number()),
    verifiedAtISO: v.optional(v.string()),
    differenceCount: v.optional(v.number()),
    differences: v.optional(v.array(v.object({ accountId: v.string(), month: v.string(), basis: v.string(), status: v.string(), fundKey: v.string(), programKey: v.string(), storedDebitCents: v.number(), storedCreditCents: v.number(), countedDebitCents: v.number(), countedCreditCents: v.number(), storedLineCount: v.number(), countedLineCount: v.number() }))),
    stampMismatchCount: v.optional(v.number()),
    error: v.optional(v.string()),
    // The stored cash movements (ledgerCashFlows), built with the balances
    // from CASH_FLOW_VERSION 1 on: absent on a workspace built before them.
    cashFlowVersion: v.optional(v.number()),
    // The cash and bank accounts the movements were attributed with.
    cashAccountIds: v.optional(v.array(v.string())),
    // An account with lines became, or stopped being, a cash account: the
    // cash flow statement reads the lines until the next build.
    cashFlowStale: v.optional(v.boolean()),
    cashDifferenceCount: v.optional(v.number()),
    // When a build was started without anyone asking (once per workspace and version).
    autoBuildVersion: v.optional(v.number()),
    autoBuildAtISO: v.optional(v.string()),
  }).index("by_society", ["societyId"]),

  // Change counters for open finance screens: they move with every write to
  // journal entries and lines, bank lines, or accounts, funds, budgets and
  // counterparties, and list the recent entries and bank lines changed so a
  // screen re-reads just those (shared/functions/ledgerWriter.ts).
  financeRevisions: defineTable({
    societyId: v.id("societies"),
    ledgerRevision: v.number(),
    transactionRevision: v.number(),
    structureRevision: v.number(),
    ledgerChanges: v.optional(v.array(v.object({ revision: v.number(), ids: v.array(v.string()), all: v.optional(v.boolean()) }))),
    transactionChanges: v.optional(v.array(v.object({ revision: v.number(), ids: v.array(v.string()), all: v.optional(v.boolean()) }))),
    // The last journal entry number given (shared/functions/journalNumbering.ts).
    // Kept on this row, which every journal write already updates, so numbering
    // adds no second document for concurrent postings to contend on.
    journalNumberLast: v.optional(v.number()),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),
};
