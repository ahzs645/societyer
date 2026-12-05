import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Records kept about payments that leave the bank: the cheque register,
 * pre-authorized debit agreements, and remittance advice sent to payees.
 *
 * - `cheques`: every cheque issued (shared/cheques.ts,
 *   shared/functions/cheques.ts), created from each payment recorded with
 *   method cheque, entered by hand, or brought in from earlier payments. The
 *   payment's own journal entry is the cheque in the books; clearing links
 *   its bank-side journal line(s) to the withdrawal, posting nothing new.
 * - `chequeRegisterState`: where the bring-in of earlier cheque payments
 *   stopped (one row per workspace).
 * - `padAgreements`: a vendor's authority to pull money from a bank account
 *   (shared/padAgreements.ts). Creating one or raising its limit is a payment
 *   release approved under the approval rules.
 * - `remittanceAdvices`: the advice sent (or drafted) to a payee for one
 *   payment, keyed by that payment so it is sent once and can be re-sent.
 */
const chequeApplication = v.object({
  kind: v.string(), // bill | claim | payout | batch_item | other
  billId: v.optional(v.id("bills")),
  paymentKey: v.optional(v.string()),
  expenseReportId: v.optional(v.id("expenseReports")),
  batchId: v.optional(v.id("paymentBatches")),
  itemKey: v.optional(v.string()),
  payableItemId: v.optional(v.id("payableItems")),
  // "other" and payouts: the account the cheque was charged to; claims: the expense account.
  accountId: v.optional(v.id("financialAccounts")),
  amountCents: v.number(),
  label: v.optional(v.string()),
});

const signer = v.object({ name: v.string(), userId: v.optional(v.id("users")), title: v.optional(v.string()) });

const approvalVote = v.object({ userId: v.string(), name: v.string(), role: v.optional(v.string()), atISO: v.string() });

const padTerms = v.object({
  bankAccountId: v.id("financialAccounts"),
  maxAmountCents: v.number(),
  expectedAmountCents: v.optional(v.number()),
  frequency: v.string(),
  startDate: v.string(),
  endDate: v.optional(v.string()),
});

export const paymentRecordTables = {
  cheques: defineTable({
    societyId: v.id("societies"),
    // The bank account's ledger account the cheque is drawn on.
    bankAccountId: v.id("financialAccounts"),
    number: v.string(),
    numberValue: v.number(),
    date: v.string(),
    payeeName: v.string(),
    vendorId: v.optional(v.id("accountingCounterparties")),
    payeeId: v.optional(v.id("paymentPayees")),
    claimantUserId: v.optional(v.id("users")),
    amountCents: v.number(),
    currency: v.string(),
    memo: v.optional(v.string()),
    pays: v.string(), // bill | claim | payout | batch_item | other
    applications: v.array(chequeApplication),
    // The bank-side journal lines of the payment (credit to the bank account).
    journalLineIds: v.optional(v.array(v.id("journalLines"))),
    // "other" and payouts: the entry this register posted, and its reversal on void.
    postedEntryId: v.optional(v.id("journalEntries")),
    voidEntryId: v.optional(v.id("journalEntries")),
    signers: v.optional(v.array(signer)),
    status: v.string(), // issued | cleared | void | stopped
    clearedTransactionId: v.optional(v.id("financialTransactions")),
    clearedDate: v.optional(v.string()),
    clearedAtISO: v.optional(v.string()),
    clearedByName: v.optional(v.string()),
    voidedAtISO: v.optional(v.string()),
    voidDate: v.optional(v.string()),
    voidReason: v.optional(v.string()),
    voidedByName: v.optional(v.string()),
    reissuedAsId: v.optional(v.id("cheques")),
    reissueOfId: v.optional(v.id("cheques")),
    source: v.string(), // bill_payment | payment_run | claim | manual | backfill
    // One cheque per payment: bill payments `billpay:<bill>:<payment key>`, claims `claim:<id>:<paid at>`, hand entries `manual:<random>`.
    sourceKey: v.string(),
    timeline: v.optional(v.array(v.object({ atISO: v.string(), kind: v.string(), label: v.string(), actorName: v.optional(v.string()) }))),
    createdByName: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "date"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_account_number", ["bankAccountId", "numberValue"])
    .index("by_society_source", ["societyId", "sourceKey"])
    .index("by_cleared_transaction", ["clearedTransactionId"]),

  chequeRegisterState: defineTable({
    societyId: v.id("societies"),
    backfillPhase: v.string(), // batches | claims | bills | done
    backfillCursor: v.optional(v.string()),
    backfillScanned: v.number(),
    backfillCreated: v.number(),
    backfillSkipped: v.number(),
    backfillStartedAtISO: v.optional(v.string()),
    backfillDoneAtISO: v.optional(v.string()),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  padAgreements: defineTable({
    societyId: v.id("societies"),
    vendorId: v.id("accountingCounterparties"),
    vendorName: v.string(),
    // How the vendor's debits read on the bank statement, when not by its name.
    statementName: v.optional(v.string()),
    bankAccountId: v.id("financialAccounts"),
    maxAmountCents: v.number(),
    expectedAmountCents: v.optional(v.number()),
    frequency: v.string(), // weekly | biweekly | monthly | quarterly | annually | as_needed
    startDate: v.string(),
    endDate: v.optional(v.string()),
    documentId: v.optional(v.id("documents")),
    notes: v.optional(v.string()),
    status: v.string(), // awaiting_approval | active | canceled
    // A raised limit or longer term waiting for approval; the current terms apply until then.
    pending: v.optional(padTerms),
    approvals: v.array(approvalVote),
    requiredApprovals: v.number(),
    makerKey: v.string(),
    preparerKeys: v.array(v.string()),
    approvedAtISO: v.optional(v.string()),
    canceledAtISO: v.optional(v.string()),
    cancelReason: v.optional(v.string()),
    timeline: v.array(v.object({ atISO: v.string(), kind: v.string(), label: v.string(), actorName: v.optional(v.string()) })),
    createdByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_vendor", ["vendorId"]),

  remittanceAdvices: defineTable({
    societyId: v.id("societies"),
    payeeName: v.string(),
    payeeKind: v.string(), // vendor | claimant | payee
    vendorId: v.optional(v.id("accountingCounterparties")),
    claimantUserId: v.optional(v.id("users")),
    payeeId: v.optional(v.id("paymentPayees")),
    source: v.string(), // bill_payment | payment_run | claim
    // The payment it describes: `billpay:<bill>:<payment key>`, `run:<batch>:<payee>`, `claim:<id>:<paid at>`.
    sourceKey: v.string(),
    paymentDate: v.string(),
    method: v.string(),
    reference: v.optional(v.string()),
    totalCents: v.number(),
    currency: v.string(),
    lines: v.array(v.object({ kind: v.string(), label: v.string(), number: v.optional(v.string()), date: v.optional(v.string()), amountCents: v.number() })),
    billIds: v.optional(v.array(v.id("bills"))),
    expenseReportId: v.optional(v.id("expenseReports")),
    batchId: v.optional(v.id("paymentBatches")),
    chequeId: v.optional(v.id("cheques")),
    // The last few digits of the payee's account, when paid to one (never more).
    accountLastDigits: v.optional(v.string()),
    status: v.string(), // offered | queued | sent | drafted | skipped
    deliveries: v.array(v.object({
      to: v.string(),
      atISO: v.string(),
      byName: v.string(),
      byUserId: v.optional(v.id("users")),
      channel: v.string(), // email | outbox
      scheduleId: v.optional(v.id("billingAutomationSchedules")),
      pendingEmailId: v.optional(v.id("pendingEmails")),
    })),
    lastSentTo: v.optional(v.string()),
    lastSentAtISO: v.optional(v.string()),
    lastSentByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_source", ["societyId", "sourceKey"])
    .index("by_society_status", ["societyId", "status"]),
};
