import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  upsertTemplatePortable, upsertPriceListPortable, upsertRepairJobPortable, setRepairStatusPortable, invoiceRepairJobPortable,
  workspacePortable,
  documentTemplatesPortable,
  documentPortable,
  previousDocumentPortable,
  returnToDraftPortable,
  upsertPortable,
  issuePortable,
  markSentPortable,
  recordClientResponsePortable,
  voidInvoicesPortable,
  restoreVoidedPortable,
  duplicatePortable,
  removePortable,
  recordPaymentPortable, recordAdjustmentPortable, reverseAdjustmentPortable, revaluePortable,
  removePaymentPortable,
  revertToUnpaidPortable,
  sendRemindersPortable,
  billMemberDuesPortable,
  generateDuesInvoicesPortable,
  undoDuesBatchPortable,
  upsertCatalogItemPortable,
  upsertCustomerPortable,
  setCatalogItemActivePortable,
  removeCatalogItemPortable,
  upsertSeriesPortable,
  setSeriesStatusPortable,
  issueFromSeriesPortable,
  saveSettingsPortable,
  linkDepositPortable,
  skipSeriesOccurrencePortable,
  saveAccountMappingPortable,
  postingPreviewPortable,
  postExistingPortable,
} from "../shared/functions/invoices";
import { bankMatchPortable, matchBankLinePortable, unmatchBankLinePortable } from "../shared/functions/bankMatching";
import { customerCreditsPortable, recordCustomerCreditPortable, keepOverpaymentAsCreditPortable, applyCustomerCreditPortable, refundCustomerCreditPortable, reverseCreditRefundPortable, reverseCustomerCreditPortable } from "../shared/functions/customerCredits";
import { setAutoRemindersPortable, reminderPlanPortable, sendDraftPortable, sendInvoicePortable, cancelScheduledSendPortable } from "../shared/functions/invoiceReminders";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { buildConvexCapabilities } from "./providers/capabilities";
import { taxAssessmentValidator } from "./validators/taxAssessment";
import { invoiceMoneyValidator, invoiceDocumentExtrasValidator, invoiceTaxModeValidator } from "./tables/invoiceMoney";
import { invoiceReceivingMethodValidator, invoiceTemplateValidator, invoicePriceEntryValidator, repairStatusValidator, invoiceDiscountValidator, invoiceDeliveryMethodValidator, invoiceClientResponseKindValidator } from "./tables/invoices";

// Lines arrive from the builder; the handler normalises and validates them.
const clientLineValidator = v.object({
  taxAssessment: v.optional(taxAssessmentValidator),
  key: v.optional(v.string()),
  catalogItemId: v.optional(v.id("invoiceCatalogItems")),
  item: v.string(),
  description: v.optional(v.string()),
  sku: v.optional(v.string()),
  taxMode: v.optional(invoiceTaxModeValidator), rateOverridden: v.optional(v.boolean()),
  imageUrl: v.optional(v.string()), manufacturer: v.optional(v.string()), partNumber: v.optional(v.string()), upc: v.optional(v.string()), ean: v.optional(v.string()), isbn: v.optional(v.string()), customField: v.optional(v.string()), batchNumber: v.optional(v.string()), serialNumbers: v.optional(v.array(v.string())),
  unit: v.optional(v.string()),
  quantity: v.number(),
  unitPriceCents: v.number(),
  taxRatePercent: v.optional(v.number()),
  taxLabel: v.optional(v.string()),
  additionalTaxes: v.optional(v.array(v.object({ label: v.string(), ratePercent: v.number() }))),
  tagIds: v.optional(v.array(v.id("financeTags"))),
});

const partyArgs = {
  partyKind: v.string(),
  memberId: v.optional(v.id("members")),
  counterpartyId: v.optional(v.id("accountingCounterparties")),
  billToName: v.string(),
  billToEmail: v.optional(v.string()),
  billToAddress: v.optional(v.string()),
};

export const workspace = authorizedQuery("invoices:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => workspacePortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const documentTemplates = authorizedQuery("invoices:documentTemplates", query)({
  args: { societyId: v.id("societies"), templateId: v.optional(v.id("invoiceTemplates")) },
  returns: v.any(),
  handler: async (ctx, args) => documentTemplatesPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const document = authorizedQuery("invoices:document", query)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => documentPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const upsert = authorizedMutation("invoices:upsert", mutation)({
  args: {
    id: v.optional(v.id("invoices")),
    societyId: v.id("societies"),
    ...partyArgs,
    shipToName: v.optional(v.string()),
    shipToAddress: v.optional(v.string()),
    documentTemplate: v.optional(invoiceTemplateValidator),
    paymentMethodIds: v.optional(v.array(v.string())),
    money: v.optional(invoiceMoneyValidator), documentExtras: v.optional(invoiceDocumentExtrasValidator),
    priceListId: v.optional(v.union(v.id("invoicePriceLists"), v.null())),
    repairJobId: v.optional(v.id("repairJobs")),
    issueDate: v.string(),
    terms: v.string(),
    dueDate: v.optional(v.string()),
    reference: v.optional(v.string()),
    currency: v.optional(v.string()),
    lines: v.array(clientLineValidator),
    discount: v.optional(invoiceDiscountValidator),
    memo: v.optional(v.string()),
    ccEmails: v.optional(v.array(v.string())),
    autoReminders: v.optional(v.boolean()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertPortable(await toPortableMutationCtx(ctx), args),
});

export const issue = authorizedMutation("invoices:issue", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("invoices")) },
  returns: v.object({ issued: v.number(), skipped: v.number(), posted: v.number(), creditAppliedCents: v.optional(v.number()) }),
  handler: async (ctx, args) => issuePortable(await toPortableMutationCtx(ctx), args),
});

export const returnToDraft = authorizedMutation("invoices:returnToDraft", mutation)({
  args: { id: v.id("invoices"), reason: v.string() },
  returns: v.id("invoices"),
  handler: async (ctx, args) => returnToDraftPortable(await toPortableMutationCtx(ctx), args),
});

export const previousDocument = authorizedQuery("invoices:previousDocument", query)({
  args: { id: v.id("invoiceDocumentRevisions") },
  returns: v.any(),
  handler: async (ctx, args) => previousDocumentPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const markSent = authorizedMutation("invoices:markSent", mutation)({
  args: {
    societyId: v.id("societies"), ids: v.array(v.id("invoices")), draftEmail: v.optional(v.boolean()),
    sentDate: v.optional(v.string()), method: v.optional(invoiceDeliveryMethodValidator),
    recipient: v.optional(v.string()), reference: v.optional(v.string()), note: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => markSentPortable(await toPortableMutationCtx(ctx), args),
});

export const recordClientResponse = authorizedMutation("invoices:recordClientResponse", mutation)({
  args: {
    id: v.id("invoices"), response: invoiceClientResponseKindValidator, date: v.string(), customerName: v.string(),
    note: v.optional(v.string()), reference: v.optional(v.string()), idempotencyKey: v.string(),
  },
  returns: v.id("invoices"),
  handler: async (ctx, args) => recordClientResponsePortable(await toPortableMutationCtx(ctx), args),
});

export const voidInvoices = authorizedMutation("invoices:voidInvoices", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("invoices")), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => voidInvoicesPortable(await toPortableMutationCtx(ctx), args),
});

export const restoreVoided = authorizedMutation("invoices:restoreVoided", mutation)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => restoreVoidedPortable(await toPortableMutationCtx(ctx), args),
});

export const duplicate = authorizedMutation("invoices:duplicate", mutation)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => duplicatePortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("invoices:remove", mutation)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});

export const recordPayment = authorizedMutation("invoices:recordPayment", mutation)({
  args: {
    id: v.id("invoices"),
    date: v.string(),
    amountCents: v.number(),
    method: v.string(),
    idempotencyKey: v.optional(v.string()), fxRateMicros: v.optional(v.number()), fxSource: v.optional(v.string()),
    reference: v.optional(v.string()),
    note: v.optional(v.string()),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    depositAccountId: v.optional(v.id("financialAccounts")),
  },
  returns: v.any(),
  handler: async (ctx, args) => recordPaymentPortable(await toPortableMutationCtx(ctx), args),
});

export const recordAdjustment = authorizedMutation("invoices:recordAdjustment", mutation)({
  args: { id: v.id("invoices"), kind: v.union(v.literal("credit"), v.literal("write_off"), v.literal("refund")), date: v.string(), amountCents: v.number(), method: v.optional(v.string()), note: v.string(), reference: v.optional(v.string()), idempotencyKey: v.string(), sourcePaymentKey: v.optional(v.string()), fxRateMicros: v.optional(v.number()), fxSource: v.optional(v.string()), financialTransactionId: v.optional(v.id("financialTransactions")), depositAccountId: v.optional(v.id("financialAccounts")) },
  returns: v.any(), handler: async (ctx, args) => recordAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});
export const reverseAdjustment = authorizedMutation("invoices:reverseAdjustment", mutation)({
  args: { id: v.id("invoices"), paymentKey: v.string(), date: v.optional(v.string()), reason: v.optional(v.string()) }, returns: v.any(), handler: async (ctx, args) => reverseAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});
export const revalue = authorizedMutation("invoices:revalue", mutation)({
  args: { id: v.id("invoices"), date: v.string(), rateMicros: v.number(), source: v.string(), idempotencyKey: v.string() }, returns: v.any(), handler: async (ctx, args) => revaluePortable(await toPortableMutationCtx(ctx), args),
});

export const removePayment = authorizedMutation("invoices:removePayment", mutation)({
  args: { id: v.id("invoices"), paymentKey: v.string(), date: v.optional(v.string()), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => removePaymentPortable(await toPortableMutationCtx(ctx), args),
});

export const revertToUnpaid = authorizedMutation("invoices:revertToUnpaid", mutation)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => revertToUnpaidPortable(await toPortableMutationCtx(ctx), args),
});

export const sendReminders = authorizedMutation("invoices:sendReminders", mutation)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("invoices")) },
  returns: v.any(),
  handler: async (ctx, args) => sendRemindersPortable(await toPortableMutationCtx(ctx), args),
});

export const billMemberDues = authorizedMutation("invoices:billMemberDues", mutation)({
  args: { societyId: v.id("societies"), memberId: v.id("members") },
  returns: v.any(),
  handler: async (ctx, args) => billMemberDuesPortable(await toPortableMutationCtx(ctx), args),
});

export const generateDuesInvoices = authorizedMutation("invoices:generateDuesInvoices", mutation)({
  args: { societyId: v.id("societies"), subscriptionIds: v.array(v.id("memberSubscriptions")) },
  returns: v.any(),
  handler: async (ctx, args) => generateDuesInvoicesPortable(await toPortableMutationCtx(ctx), args),
});

// The batch key is opaque (named `batch`, not `batchId`): it is not a row reference.
export const undoDuesBatch = authorizedMutation("invoices:undoDuesBatch", mutation)({
  args: { societyId: v.id("societies"), batch: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => undoDuesBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertCatalogItem = authorizedMutation("invoices:upsertCatalogItem", mutation)({
  args: {
    taxAssessment: v.optional(taxAssessmentValidator),
    id: v.optional(v.id("invoiceCatalogItems")),
    societyId: v.id("societies"),
    name: v.string(),
    description: v.optional(v.string()),
    kind: v.optional(v.union(v.literal("item"), v.literal("service"))),
    sku: v.optional(v.string()),
    taxMode: v.optional(invoiceTaxModeValidator),
    imageUrl: v.optional(v.string()), manufacturer: v.optional(v.string()), partNumber: v.optional(v.string()), upc: v.optional(v.string()), ean: v.optional(v.string()), isbn: v.optional(v.string()), customField: v.optional(v.string()), batchNumber: v.optional(v.string()), serialNumbers: v.optional(v.array(v.string())), unit: v.optional(v.string()), currency: v.optional(v.string()),
    unitPriceCents: v.number(),
    openPrice: v.optional(v.boolean()),
    taxRatePercent: v.optional(v.number()),
    taxLabel: v.optional(v.string()),
    additionalTaxes: v.optional(v.array(v.object({ label: v.string(), ratePercent: v.number() }))),
    category: v.optional(v.string()),
    accountingAccountId: v.optional(v.id("financialAccounts")),
    active: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertCatalogItemPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertCustomer = authorizedMutation("invoices:upsertCustomer", mutation)({
  args: {
    id: v.optional(v.id("accountingCounterparties")),
    societyId: v.id("societies"),
    name: v.string(),
    contactName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    notes: v.optional(v.string()),
    oneOffName: v.optional(v.string()),
    updateSentInvoices: v.optional(v.boolean()),
    ccEmails: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertCustomerPortable(await toPortableMutationCtx(ctx), args),
});

export const setCatalogItemActive = authorizedMutation("invoices:setCatalogItemActive", mutation)({
  args: { id: v.id("invoiceCatalogItems"), active: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setCatalogItemActivePortable(await toPortableMutationCtx(ctx), args),
});

export const removeCatalogItem = authorizedMutation("invoices:removeCatalogItem", mutation)({
  args: { id: v.id("invoiceCatalogItems") },
  returns: v.any(),
  handler: async (ctx, args) => removeCatalogItemPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertSeries = authorizedMutation("invoices:upsertSeries", mutation)({
  args: {
    id: v.optional(v.id("invoiceSeries")),
    societyId: v.id("societies"),
    name: v.string(),
    frequency: v.string(),
    startDate: v.string(),
    endKind: v.string(),
    endAfterCount: v.optional(v.number()),
    endDate: v.optional(v.string()),
    autoSend: v.optional(v.boolean()),
    ...partyArgs,
    terms: v.string(),
    reference: v.optional(v.string()),
    currency: v.optional(v.string()),
    lines: v.array(clientLineValidator),
    discount: v.optional(invoiceDiscountValidator),
    memo: v.optional(v.string()),
    fromInvoiceId: v.optional(v.id("invoices")),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertSeriesPortable(await toPortableMutationCtx(ctx), args),
});

export const setSeriesStatus = authorizedMutation("invoices:setSeriesStatus", mutation)({
  args: { id: v.id("invoiceSeries"), status: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => setSeriesStatusPortable(await toPortableMutationCtx(ctx), args),
});

export const issueFromSeries = authorizedMutation("invoices:issueFromSeries", mutation)({
  args: { id: v.id("invoiceSeries") },
  returns: v.any(),
  handler: async (ctx, args) => issueFromSeriesPortable(await toPortableMutationCtx(ctx), args),
});

export const saveSettings = authorizedMutation("invoices:saveSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    prefix: v.string(),
    nextNumber: v.number(),
    defaultTerms: v.string(),
    paymentInstructions: v.optional(v.string()),
    paymentMethods: v.optional(v.array(invoiceReceivingMethodValidator)),
    defaultPaymentMethodIds: v.optional(v.array(v.string())),
    defaultMemo: v.optional(v.string()),
    replyToEmail: v.optional(v.string()),
    askPaymentReference: v.optional(v.boolean()),
    autoRemindersDefault: v.optional(v.boolean()),
    reminderOffsets: v.optional(v.array(v.number())),
    // Apply a customer's available credit to their new invoices when finalized.
    autoApplyCredit: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveSettingsPortable(await toPortableMutationCtx(ctx), args),
});

// The payment is addressed by its key inside the invoice (named `paymentKey`, not an id: it is not a row).
export const linkDeposit = authorizedMutation("invoices:linkDeposit", mutation)({
  args: {
    id: v.id("invoices"),
    paymentKey: v.string(),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    depositAccountId: v.optional(v.id("financialAccounts")),
  },
  returns: v.any(),
  handler: async (ctx, args) => linkDepositPortable(await toPortableMutationCtx(ctx), args),
});

export const saveAccountMapping = authorizedMutation("invoices:saveAccountMapping", mutation)({
  args: {
    societyId: v.id("societies"),
    receivableAccountId: v.optional(v.id("financialAccounts")),
    taxPayableAccountId: v.optional(v.id("financialAccounts")),
    defaultRevenueAccountId: v.optional(v.id("financialAccounts")),
    depositAccountId: v.optional(v.id("financialAccounts")),
    categoryAccounts: v.array(v.object({ category: v.string(), accountId: v.optional(v.id("financialAccounts")) })),
    taxAccounts: v.optional(v.array(v.object({ taxLabel: v.string(), accountId: v.optional(v.id("financialAccounts")) }))),
    itemAccounts: v.optional(v.array(v.object({ catalogItemId: v.id("invoiceCatalogItems"), accountId: v.optional(v.id("financialAccounts")) }))),
    // The liability customer credits post to; "" clears it (Customer credits and deposits, created on first use).
    customerCreditAccountId: v.optional(v.union(v.id("financialAccounts"), v.literal(""))),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveAccountMappingPortable(await toPortableMutationCtx(ctx), args),
});

export const postingPreview = authorizedQuery("invoices:postingPreview", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => postingPreviewPortable(await toPortableQueryCtx(ctx), args),
});

export const postExisting = authorizedMutation("invoices:postExisting", mutation)({
  args: { societyId: v.id("societies"), ids: v.optional(v.array(v.id("invoices"))), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => postExistingPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertTemplate = authorizedMutation("invoices:upsertTemplate", mutation)({
  args: { societyId: v.id("societies"), id: v.optional(v.id("invoiceTemplates")), config: invoiceTemplateValidator, active: v.optional(v.boolean()), makeDefault: v.optional(v.boolean()) },
  returns: v.any(), handler: async (ctx, args) => upsertTemplatePortable(await toPortableMutationCtx(ctx), args),
});
export const upsertPriceList = authorizedMutation("invoices:upsertPriceList", mutation)({
  args: { societyId: v.id("societies"), id: v.optional(v.id("invoicePriceLists")), name: v.string(), currency: v.string(), active: v.optional(v.boolean()), entries: v.array(invoicePriceEntryValidator) },
  returns: v.any(), handler: async (ctx, args) => upsertPriceListPortable(await toPortableMutationCtx(ctx), args),
});
export const upsertRepairJob = authorizedMutation("invoices:upsertRepairJob", mutation)({
  args: { societyId: v.id("societies"), id: v.optional(v.id("repairJobs")), ...partyArgs, asset: v.string(), serialNumber: v.optional(v.string()), problem: v.string(), notes: v.optional(v.string()), receivedDate: v.string(), targetDate: v.optional(v.string()), currency: v.string(), lines: v.array(clientLineValidator) },
  returns: v.any(), handler: async (ctx, args) => upsertRepairJobPortable(await toPortableMutationCtx(ctx), args),
});
export const setRepairStatus = authorizedMutation("invoices:setRepairStatus", mutation)({
  args: { id: v.id("repairJobs"), status: repairStatusValidator },
  returns: v.any(), handler: async (ctx, args) => setRepairStatusPortable(await toPortableMutationCtx(ctx), args),
});
export const invoiceRepairJob = authorizedMutation("invoices:invoiceRepairJob", mutation)({
  args: { id: v.id("repairJobs") }, returns: v.any(),
  handler: async (ctx, args) => invoiceRepairJobPortable(await toPortableMutationCtx(ctx), args),
});

// Matching from the bank line (the transaction panel's "Match to…" section; shared/functions/bankMatching.ts).
export const bankMatch = authorizedQuery("invoices:bankMatch", query)({
  args: { id: v.id("financialTransactions"), search: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx, args) => bankMatchPortable(await toPortableQueryCtx(ctx), args),
});
// A customer a credit belongs to: a member, a saved customer, or a name.
const creditCustomerValidator = v.object({
  partyKind: v.string(),
  memberId: v.optional(v.id("members")),
  counterpartyId: v.optional(v.id("accountingCounterparties")),
  name: v.optional(v.string()),
});

export const matchBankLine = authorizedMutation("invoices:matchBankLine", mutation)({
  args: {
    id: v.id("financialTransactions"),
    allocations: v.array(v.object({ kind: v.string(), id: v.string(), amountCents: v.number() })),
    // The rest of a deposit: kept as a customer's credit, or recorded to an income account.
    remainder: v.optional(v.object({ kind: v.union(v.literal("credit"), v.literal("income")), customer: v.optional(creditCustomerValidator), accountId: v.optional(v.id("financialAccounts")) })),
  },
  returns: v.any(),
  handler: async (ctx, args) => matchBankLinePortable(await toPortableMutationCtx(ctx), args),
});
export const unmatchBankLine = authorizedMutation("invoices:unmatchBankLine", mutation)({
  args: { id: v.id("financialTransactions"), kind: v.string(), documentId: v.string(), paymentKey: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => unmatchBankLinePortable(await toPortableMutationCtx(ctx), args),
});

// Customer credits (shared/functions/customerCredits.ts).
export const customerCredits = authorizedQuery("invoices:customerCredits", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => customerCreditsPortable(await toPortableQueryCtx(ctx), args),
});
export const recordCustomerCredit = authorizedMutation("invoices:recordCustomerCredit", mutation)({
  args: { societyId: v.id("societies"), customer: creditCustomerValidator, amountCents: v.number(), date: v.string(), reason: v.string(), reference: v.optional(v.string()), offsetAccountId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => recordCustomerCreditPortable(await toPortableMutationCtx(ctx), args),
});
export const keepOverpaymentAsCredit = authorizedMutation("invoices:keepOverpaymentAsCredit", mutation)({
  args: { id: v.id("invoices"), date: v.string(), amountCents: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => keepOverpaymentAsCreditPortable(await toPortableMutationCtx(ctx), args),
});
export const applyCustomerCredit = authorizedMutation("invoices:applyCustomerCredit", mutation)({
  args: { id: v.id("invoices"), amountCents: v.number(), date: v.string(), note: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => applyCustomerCreditPortable(await toPortableMutationCtx(ctx), args),
});
export const refundCustomerCredit = authorizedMutation("invoices:refundCustomerCredit", mutation)({
  args: { id: v.id("customerCredits"), amountCents: v.number(), date: v.string(), method: v.string(), reference: v.optional(v.string()), note: v.optional(v.string()), cashAccountId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => refundCustomerCreditPortable(await toPortableMutationCtx(ctx), args),
});
// The refund is addressed by its key inside the credit (named `refundKey`, not an id: it is not a row).
export const reverseCreditRefund = authorizedMutation("invoices:reverseCreditRefund", mutation)({
  args: { id: v.id("customerCredits"), refundKey: v.string(), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => reverseCreditRefundPortable(await toPortableMutationCtx(ctx), args),
});
export const reverseCustomerCredit = authorizedMutation("invoices:reverseCustomerCredit", mutation)({
  args: { id: v.id("customerCredits"), reason: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => reverseCustomerCreditPortable(await toPortableMutationCtx(ctx), args),
});

// Automatic reminders and "Finalize and send" (shared/functions/invoiceReminders.ts).
export const setAutoReminders = authorizedMutation("invoices:setAutoReminders", mutation)({
  args: { id: v.id("invoices"), enabled: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setAutoRemindersPortable(await toPortableMutationCtx(ctx), args),
});
export const reminderPlan = authorizedQuery("invoices:reminderPlan", query)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => reminderPlanPortable(await toPortableQueryCtx(ctx), args),
});
export const sendDraft = authorizedQuery("invoices:sendDraft", query)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => sendDraftPortable(await toPortableQueryCtx(ctx), args),
});
export const send = authorizedMutation("invoices:send", mutation)({
  args: { id: v.id("invoices"), to: v.string(), cc: v.optional(v.array(v.string())), subject: v.string(), message: v.string(), sendDate: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => sendInvoicePortable(await toPortableMutationCtx(ctx), args),
});
export const skipSeriesOccurrence = authorizedMutation("invoices:skipSeriesOccurrence", mutation)({
  args: { id: v.id("invoiceSeries") },
  returns: v.any(),
  handler: async (ctx, args) => skipSeriesOccurrencePortable(await toPortableMutationCtx(ctx), args),
});
export const cancelScheduledSend = authorizedMutation("invoices:cancelScheduledSend", mutation)({
  args: { id: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx, args) => cancelScheduledSendPortable(await toPortableMutationCtx(ctx), args),
});
