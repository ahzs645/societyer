import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Sending payments (shared/functions/paymentBatches.ts): payees, the
 * workspace's bank-file settings and payment batches of approved bills,
 * expense-claim reimbursements and payroll net pay.
 *
 * Bank details (institution, transit, account) are never stored here. They
 * are encrypted in the access vault (`secretVaultItems`); rows hold the vault
 * id and a masked summary (institution, last two transit digits, last four
 * account digits) for display.
 */
const maskedBanking = v.object({ institution: v.string(), transitMasked: v.string(), accountMasked: v.string() });

export const paymentBatchItemValidator = v.object({
  key: v.string(),
  kind: v.union(v.literal("bill"), v.literal("expense_claim"), v.literal("payroll")),
  billId: v.optional(v.id("bills")),
  expenseReportId: v.optional(v.id("expenseReports")),
  payrollCalculationId: v.optional(v.id("payrollCalculations")),
  employeeId: v.optional(v.id("employees")),
  payeeId: v.optional(v.id("paymentPayees")),
  payeeName: v.string(),
  approvedBankingVersion: v.optional(v.string()),
  approvedBankingMask: v.optional(maskedBanking),
  // Manual runs: the payee's email when the run was submitted, so an edit after approval doesn't redirect an e-Transfer.
  approvedEmail: v.optional(v.string()),
  amountCents: v.number(),
  reference: v.string(),
  // Expense claims: the expense account the reimbursement posts to.
  expenseAccountId: v.optional(v.id("financialAccounts")),
  // pending → paid when the batch is confirmed sent (bills and claims). Payroll
  // net pay is recorded on the payroll when the bank debit is matched. A paid
  // item whose money came back is "returned": its bill or claim is reopened.
  status: v.union(v.literal("pending"), v.literal("paid"), v.literal("removed"), v.literal("returned")),
  // A bill payment's key inside bills.payments.
  billPaymentKey: v.optional(v.string()),
  // Manual payment runs: e_transfer | cheque, and the cheque number or
  // e-Transfer confirmation recorded on "Confirm sent".
  method: v.optional(v.string()),
  paymentReference: v.optional(v.string()),
  returnedAtISO: v.optional(v.string()),
  returnedDate: v.optional(v.string()),
  returnReason: v.optional(v.string()),
  returnedByName: v.optional(v.string()),
  // The remittance advice sent to this item's payee (one per payee per batch).
  remittanceAdviceId: v.optional(v.id("remittanceAdvices")),
});

export const paymentBatchTables = {
  paymentPayees: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    kind: v.union(v.literal("vendor"), v.literal("person"), v.literal("employee"), v.literal("other")),
    counterpartyId: v.optional(v.id("accountingCounterparties")),
    userId: v.optional(v.id("users")),
    employeeId: v.optional(v.id("employees")),
    email: v.optional(v.string()),
    bankingVaultItemId: v.optional(v.id("secretVaultItems")),
    bankingMasked: v.optional(maskedBanking),
    bankingUpdatedAtISO: v.optional(v.string()),
    // Set when a payment to this payee came back; cleared when bank details are saved again.
    bankingNeedsCheckAtISO: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("archived")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_counterparty", ["counterpartyId"])
    .index("by_employee", ["employeeId"]),

  paymentBatchSettings: defineTable({
    societyId: v.id("societies"),
    // From the bank's bulk-payment agreement; not secret but specific to it.
    originatorId: v.optional(v.string()),
    destinationDataCentre: v.optional(v.string()),
    originatorShortName: v.optional(v.string()),
    originatorLongName: v.optional(v.string()),
    // The organization's own account, where rejected payments return: in the vault.
    returnBankingVaultItemId: v.optional(v.id("secretVaultItems")),
    returnBankingMasked: v.optional(maskedBanking),
    // The bank account batches are paid from, and the clearing account between "sent" and the bank debit.
    fundingAccountId: v.optional(v.id("financialAccounts")),
    clearingAccountId: v.optional(v.id("financialAccounts")),
    // CPA-005 file creation numbers run 1–9999 and must not repeat.
    nextFileCreationNumber: v.number(),
    defaultFormat: v.optional(v.string()),
    // Remittance advice when a payment is confirmed, unless the vendor says otherwise: auto | ask | never (absent: ask).
    remittanceDefault: v.optional(v.string()),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  paymentBatches: defineTable({
    societyId: v.id("societies"),
    number: v.string(),
    status: v.union(
      v.literal("draft"), v.literal("awaiting_approval"), v.literal("approved"),
      v.literal("sent"), v.literal("matched"), v.literal("canceled"),
    ),
    paymentDate: v.string(),
    currency: v.string(),
    format: v.string(), // cpa005 | csv | manual (e-Transfers and cheques, no bank file)
    items: v.array(paymentBatchItemValidator),
    totalCents: v.number(),
    fundingAccountId: v.optional(v.id("financialAccounts")),
    approvals: v.array(v.object({ userId: v.string(), name: v.string(), role: v.optional(v.string()), atISO: v.string() })),
    requiredApprovals: v.optional(v.number()),
    makerKey: v.optional(v.string()),
    // Everyone who created, changed or submitted the batch; none of them may approve it.
    preparerKeys: v.optional(v.array(v.string())),
    approvedFileSettings: v.optional(v.string()),
    submittedAtISO: v.optional(v.string()),
    approvedAtISO: v.optional(v.string()),
    declinedReason: v.optional(v.string()),
    files: v.array(v.object({
      format: v.string(),
      fileCreationNumber: v.optional(v.number()),
      fileName: v.string(),
      sha256: v.string(),
      totalCents: v.number(),
      paymentCount: v.number(),
      creationDate: v.optional(v.string()),
      generatedAtISO: v.string(),
      generatedByName: v.string(),
    })),
    sentAtISO: v.optional(v.string()),
    sentByName: v.optional(v.string()),
    // Dr each payable / Cr Payments clearing entries are on the items' own
    // records; matching the bank debit posts Dr Payments clearing / Cr bank.
    financialTransactionId: v.optional(v.id("financialTransactions")),
    clearingJournalEntryId: v.optional(v.id("journalEntries")),
    voidedTransactionEntryId: v.optional(v.id("journalEntries")),
    matchedAtISO: v.optional(v.string()),
    canceledAtISO: v.optional(v.string()),
    timeline: v.array(v.object({ atISO: v.string(), kind: v.string(), label: v.string(), actorName: v.optional(v.string()) })),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),
};
