import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Receipt capture: reading receipts and bills, and the email-in address.
 *
 * - `receiptCaptureSettings`: at most one row per workspace. Whether the
 *   optional AI reading may send receipt text (never files) to the workspace's
 *   AI provider (off unless turned on), and the email-in address: a secret
 *   `receipts-<token>@<inbound domain>`. `tokenHash` (SHA-256 of the token) is
 *   what the webhook looks up; the address itself is shown to finance editors
 *   and stripped from backups and transfers.
 * - `receiptExtractions`: what was read from one document (a receipt in the
 *   inbox, an uploaded bill, a forwarded email's file). `layers` keeps each
 *   source's reading (Paperless OCR, PDF text, email body, AI, file name, and
 *   what a person confirmed); `fields` is their field-by-field merge
 *   (shared/receiptExtraction.ts). `text` is the best text read, card numbers
 *   masked, kept so the AI reading can run later without the file.
 * - `receiptEmailMessages`: one row per message that reached the address,
 *   accepted or not: the dedup key, rate limit window and the log shown on
 *   the inbox's email card.
 */
const extractedTextField = v.object({ value: v.string(), confidence: v.number(), source: v.string() });
const extractedAmountField = v.object({ value: v.number(), confidence: v.number(), source: v.string() });

export const receiptFieldsValidator = v.object({
  vendor: v.optional(extractedTextField),
  date: v.optional(extractedTextField),
  invoiceNumber: v.optional(extractedTextField),
  currency: v.optional(extractedTextField),
  subtotalCents: v.optional(extractedAmountField),
  gstCents: v.optional(extractedAmountField),
  hstCents: v.optional(extractedAmountField),
  pstCents: v.optional(extractedAmountField),
  totalCents: v.optional(extractedAmountField),
});

export const receiptValuesValidator = v.object({
  vendor: v.optional(v.string()),
  date: v.optional(v.string()),
  invoiceNumber: v.optional(v.string()),
  currency: v.optional(v.string()),
  subtotalCents: v.optional(v.number()),
  gstCents: v.optional(v.number()),
  hstCents: v.optional(v.number()),
  pstCents: v.optional(v.number()),
  totalCents: v.optional(v.number()),
});

export const receiptReadingValidator = v.object({
  documentId: v.id("documents"),
  fields: receiptFieldsValidator,
  values: receiptValuesValidator,
  taxIncluded: v.boolean(),
  balanced: v.boolean(),
  notes: v.array(v.string()),
  sources: v.array(v.string()),
  status: v.union(v.literal("read"), v.literal("no_text")),
  hasText: v.boolean(),
  confirmedAtISO: v.optional(v.string()),
  confirmedByName: v.optional(v.string()),
  suggestion: v.union(v.null(), v.object({
    category: v.optional(v.string()),
    accountingAccountId: v.optional(v.id("financialAccounts")),
    source: v.union(v.literal("rule"), v.literal("history")),
    ruleId: v.optional(v.id("transactionRules")),
    reason: v.string(),
    confidence: v.number(),
  })),
  // For a bill: what its kept text says beyond the receipt fields (shared/billReading.ts).
  bill: v.optional(v.object({
    issueDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    termsDays: v.optional(v.number()),
    gstNumber: v.optional(v.string()),
    email: v.optional(v.string()),
    lineItems: v.optional(v.array(v.object({ description: v.string(), amountCents: v.number() }))),
  })),
});

export const paperlessReceiptImportValidator = v.object({
  documentId: v.id("documents"),
  itemId: v.id("receiptInboxItems"),
  reading: receiptReadingValidator,
});

export const receiptCaptureTables = {
  receiptCaptureSettings: defineTable({
    societyId: v.id("societies"),
    aiReadingEnabled: v.boolean(),
    emailInEnabled: v.boolean(),
    tokenHash: v.optional(v.string()),
    inboundAddress: v.optional(v.string()),
    // "a@b.c" or "@b.c"; empty means anyone who has the address.
    allowedSenders: v.array(v.string()),
    addressCreatedAtISO: v.optional(v.string()),
    updatedByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_token_hash", ["tokenHash"]),

  receiptExtractions: defineTable({
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    fields: receiptFieldsValidator,
    layers: v.array(v.object({
      source: v.string(), // manual | paperless | pdf-text | email | text | ai | file-name
      fields: receiptFieldsValidator,
      taxIncluded: v.optional(v.boolean()),
      engine: v.optional(v.string()),
      readAtISO: v.string(),
    })),
    taxIncluded: v.boolean(),
    balanced: v.boolean(),
    notes: v.array(v.string()),
    text: v.optional(v.string()),
    textSource: v.optional(v.string()),
    status: v.string(), // read | no_text
    confirmedAtISO: v.optional(v.string()),
    confirmedByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_document", ["documentId"]),

  receiptEmailMessages: defineTable({
    societyId: v.id("societies"),
    provider: v.string(), // resend | generic
    providerMessageId: v.string(),
    fromAddress: v.optional(v.string()),
    subject: v.optional(v.string()),
    receivedAtISO: v.string(),
    status: v.string(), // receiving | accepted | rejected
    reason: v.optional(v.string()),
    attachmentCount: v.number(),
    acceptedCount: v.number(),
    documentIds: v.array(v.id("documents")),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_received", ["societyId", "receivedAtISO"])
    .index("by_society_provider_message", ["societyId", "provider", "providerMessageId"]),
};
