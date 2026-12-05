/**
 * Sending payments in batches (shared/functions/paymentBatches.ts holds the
 * workflow). This module adds what only the hosted server may do:
 *
 * - `savePayeeBanking` / `saveReturnBanking`: bank details go into the access
 *   vault (Admin). Only a masked summary is kept on the payee.
 * - `generateFile`: reads the bank details from the vault, builds the CPA-005
 *   or CSV file and hands it to the browser to download. The file itself is
 *   never stored; the batch keeps its name and SHA-256 hash.
 *
 * Bank details are never logged and never leave this module except inside
 * the file the Admin asked for.
 */
import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { openVaultValue, writeIntegrationCredentialToVault } from "./secrets";
import { requireRole } from "./users";
import { requirePermissionPortable } from "../shared/functions/permissions";
import {
  approveBatchPortable,
  cancelBatchPortable,
  confirmSentPortable,
  createBatchPortable,
  declineBatchPortable,
  fileRequestFor,
  markItemReturnedPortable,
  matchBankDebitPortable,
  recordFileMade,
  savePayeePortable,
  saveSettingsPortable,
  setItemMethodPortable,
  setPayeeStatusPortable,
  submitBatchPortable,
  unmatchBankDebitPortable,
  updateBatchPortable,
  workspacePortable,
  type FileRequest,
  type ItemInput,
} from "../shared/functions/paymentBatches";
import { bankingIssues, buildCpa005File, CPA_TRANSACTION_CODES, maskBanking, normalizeBanking, type Cpa005Banking } from "../shared/cpa005";
import { buildPaymentCsv } from "../shared/paymentFiles";
import { notifyPayeeBankChanged } from "../shared/functions/financeNotifications";

const itemInput = v.object({
  kind: v.union(v.literal("bill"), v.literal("expense_claim"), v.literal("payroll")),
  billId: v.optional(v.id("bills")),
  expenseReportId: v.optional(v.id("expenseReports")),
  payrollCalculationId: v.optional(v.id("payrollCalculations")),
  employeeId: v.optional(v.id("employees")),
  payeeId: v.optional(v.id("paymentPayees")),
  amountCents: v.optional(v.number()),
  expenseAccountId: v.optional(v.id("financialAccounts")),
});

export const workspace = authorizedQuery("paymentBatches:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { societyId: Id<"societies"> }) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const savePayee = authorizedMutation("paymentBatches:savePayee", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.optional(v.id("paymentPayees")),
    name: v.string(),
    kind: v.string(),
    counterpartyId: v.optional(v.id("accountingCounterparties")),
    userId: v.optional(v.id("users")),
    employeeId: v.optional(v.id("employees")),
    email: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: Parameters<typeof savePayeePortable>[1]) => savePayeePortable(await toPortableMutationCtx(ctx), args),
});

export const setPayeeStatus = authorizedMutation("paymentBatches:setPayeeStatus", mutation)({
  args: { id: v.id("paymentPayees"), status: v.string() },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; status: string }) => setPayeeStatusPortable(await toPortableMutationCtx(ctx), args),
});

export const saveSettings = authorizedMutation("paymentBatches:saveSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    originatorId: v.optional(v.string()),
    destinationDataCentre: v.optional(v.string()),
    originatorShortName: v.optional(v.string()),
    originatorLongName: v.optional(v.string()),
    fundingAccountId: v.optional(v.union(v.id("financialAccounts"), v.null())),
    nextFileCreationNumber: v.optional(v.number()),
    defaultFormat: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: Parameters<typeof saveSettingsPortable>[1]) => saveSettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const createBatch = authorizedMutation("paymentBatches:createBatch", mutation)({
  args: { societyId: v.id("societies"), paymentDate: v.string(), format: v.string(), items: v.array(itemInput), paymentMethod: v.optional(v.string()), fundingAccountId: v.optional(v.id("financialAccounts")) },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { societyId: string; paymentDate: string; format: string; items: ItemInput[]; paymentMethod?: string; fundingAccountId?: string }) => createBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const updateBatch = authorizedMutation("paymentBatches:updateBatch", mutation)({
  args: { id: v.id("paymentBatches"), paymentDate: v.optional(v.string()), format: v.optional(v.string()), items: v.optional(v.array(itemInput)), paymentMethod: v.optional(v.string()), fundingAccountId: v.optional(v.id("financialAccounts")) },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; paymentDate?: string; format?: string; items?: ItemInput[]; paymentMethod?: string; fundingAccountId?: string }) => updateBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const setItemMethod = authorizedMutation("paymentBatches:setItemMethod", mutation)({
  args: { id: v.id("paymentBatches"), itemKey: v.string(), method: v.string() },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; itemKey: string; method: string }) => setItemMethodPortable(await toPortableMutationCtx(ctx), args),
});

const byId = { id: v.id("paymentBatches") };
type ById = { id: string };

export const submit = authorizedMutation("paymentBatches:submit", mutation)({
  args: byId,
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: ById) => submitBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const approve = authorizedMutation("paymentBatches:approve", mutation)({
  args: byId,
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: ById) => approveBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const decline = authorizedMutation("paymentBatches:decline", mutation)({
  args: { id: v.id("paymentBatches"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; reason: string }) => declineBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const cancel = authorizedMutation("paymentBatches:cancel", mutation)({
  args: byId,
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: ById) => cancelBatchPortable(await toPortableMutationCtx(ctx), args),
});

export const confirmSent = authorizedMutation("paymentBatches:confirmSent", mutation)({
  // Manual runs: each payment's method and cheque number or e-Transfer confirmation.
  args: { id: v.id("paymentBatches"), payments: v.optional(v.array(v.object({ key: v.string(), method: v.optional(v.string()), reference: v.string() }))) },
  // The remittance advice offered to each payee ({ remittance }), or null when already sent.
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: ById & { payments?: Array<{ key: string; method?: string; reference: string }> }) => confirmSentPortable(await toPortableMutationCtx(ctx), args),
});

export const markItemReturned = authorizedMutation("paymentBatches:markItemReturned", mutation)({
  args: { id: v.id("paymentBatches"), itemKey: v.string(), reason: v.string(), date: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; itemKey: string; reason: string; date?: string }) => markItemReturnedPortable(await toPortableMutationCtx(ctx), args),
});

export const matchBankDebit = authorizedMutation("paymentBatches:matchBankDebit", mutation)({
  args: { id: v.id("paymentBatches"), financialTransactionId: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: string; financialTransactionId: string }) => matchBankDebitPortable(await toPortableMutationCtx(ctx), args),
});

export const unmatchBankDebit = authorizedMutation("paymentBatches:unmatchBankDebit", mutation)({
  args: byId,
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: ById) => unmatchBankDebitPortable(await toPortableMutationCtx(ctx), args),
});

/* ------------------------------------------- bank details (hosted, Admin) */

type BankingArgs = { institution: string; transit: string; account: string; actingUserId?: Id<"users"> };
const bankingArgs = { institution: v.string(), transit: v.string(), account: v.string(), actingUserId: v.optional(v.id("users")) };

function checkedBanking(args: BankingArgs): { banking: Cpa005Banking; masked: { institution: string; transitMasked: string; accountMasked: string }; summary: string } {
  const banking = normalizeBanking(args);
  const issue = bankingIssues(banking)[0];
  if (issue) throw new Error(issue.message);
  const { summary, ...masked } = maskBanking(banking);
  return { banking, masked, summary };
}

export const savePayeeBanking = authorizedMutation("paymentBatches:savePayeeBanking", mutation)({
  args: { id: v.id("paymentPayees"), ...bankingArgs },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: BankingArgs & { id: Id<"paymentPayees"> }) => {
    const payee = await ctx.db.get(args.id);
    if (!payee) throw new Error("Payee not found.");
    const { banking, masked, summary } = checkedBanking(args);
    const vaultItemId = await writeIntegrationCredentialToVault(ctx, {
      societyId: payee.societyId,
      actingUserId: args.actingUserId,
      existingVaultItemId: payee.bankingVaultItemId,
      name: `Bank details: ${payee.name}`.slice(0, 120),
      service: "Bank account",
      value: JSON.stringify(banking),
      preview: summary,
      credentialType: "bank_account",
    });
    const now = new Date().toISOString();
    await ctx.db.patch(payee._id, { bankingVaultItemId: vaultItemId, bankingMasked: masked, bankingUpdatedAtISO: now, bankingNeedsCheckAtISO: undefined, updatedAtISO: now });
    await notifyPayeeBankChanged(await toPortableMutationCtx(ctx), { societyId: String(payee.societyId), payeeName: payee.name });
    return null;
  },
});

export const saveReturnBanking = authorizedMutation("paymentBatches:saveReturnBanking", mutation)({
  args: { societyId: v.id("societies"), ...bankingArgs },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: BankingArgs & { societyId: Id<"societies"> }) => {
    const settings = await ctx.db.query("paymentBatchSettings").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).first();
    const { banking, masked, summary } = checkedBanking(args);
    const vaultItemId = await writeIntegrationCredentialToVault(ctx, {
      societyId: args.societyId,
      actingUserId: args.actingUserId,
      existingVaultItemId: settings?.returnBankingVaultItemId,
      name: "Bank details: payment batch account",
      service: "Bank account",
      value: JSON.stringify(banking),
      preview: summary,
      credentialType: "bank_account",
    });
    const now = new Date().toISOString();
    if (settings) await ctx.db.patch(settings._id, { returnBankingVaultItemId: vaultItemId, returnBankingMasked: masked, updatedAtISO: now });
    else await ctx.db.insert("paymentBatchSettings", { societyId: args.societyId, returnBankingVaultItemId: vaultItemId, returnBankingMasked: masked, nextFileCreationNumber: 1, updatedAtISO: now });
    return null;
  },
});

async function readBanking(ctx: MutationCtx, societyId: string, vaultItemId: string): Promise<Cpa005Banking> {
  const id = ctx.db.normalizeId("secretVaultItems", vaultItemId);
  const row = id ? await ctx.db.get(id) : null;
  if (!row || String(row.societyId) !== societyId || !row.secretEncrypted || row.status === "Revoked") throw new Error("Bank details are missing; enter them again.");
  const parsed: unknown = JSON.parse(await openVaultValue(row.secretEncrypted));
  const value = parsed && typeof parsed === "object" ? (parsed as Partial<Cpa005Banking>) : {};
  return normalizeBanking({ institution: String(value.institution ?? ""), transit: String(value.transit ?? ""), account: String(value.account ?? "") });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type GeneratedFile = { fileName: string; content: string; mimeType: string; format: "cpa005" | "csv"; fileCreationNumber?: number; totalCents: number; paymentCount: number };

/** Build the bank file of an approved batch (Admin). Returned once; never stored. */
export const generateFile = authorizedMutation("paymentBatches:generateFile", mutation)({
  args: { id: v.id("paymentBatches"), format: v.optional(v.string()), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: Id<"paymentBatches">; format?: string; actingUserId?: Id<"users"> }): Promise<GeneratedFile> => {
    const batchRow = await ctx.db.get(args.id);
    if (!batchRow) throw new Error("Batch not found.");
    const { user } = await requireRole(ctx, { societyId: batchRow.societyId, actingUserId: args.actingUserId, required: "Admin" });
    const portable = await toPortableMutationCtx(ctx);
    await requirePermissionPortable(portable, String(batchRow.societyId), "exports:download");
    const request = await fileRequestFor(portable, { id: args.id, ...(args.format ? { format: args.format } : {}) });
    const societyId = String(batchRow.societyId);
    const payments: Array<{ item: FileRequest["items"][number]; banking: Cpa005Banking }> = [];
    for (const item of request.items) {
      const banking = await readBanking(ctx, societyId, item.payeeVaultItemId);
      const masked = maskBanking(banking);
      if (!item.approvedBankingMask || masked.institution !== item.approvedBankingMask.institution ||
          masked.transitMasked !== item.approvedBankingMask.transitMasked || masked.accountMasked !== item.approvedBankingMask.accountMasked) {
        throw new Error(`Re-enter ${item.payeeName}'s bank details and submit the batch for a new review.`);
      }
      payments.push({ item, banking });
    }
    const number = String(request.batch.number);
    let file: GeneratedFile;
    if (request.format === "cpa005") {
      const settings = request.settings;
      if (!/^\d{10}$/.test(String(settings.originatorId)) || !["86900", "86920"].includes(String(settings.destinationDataCentre))) {
        throw new Error("The PaymentStream AFT profile requires a 10-digit originator ID and destination data centre 86900 or 86920.");
      }
      const returnBanking = await readBanking(ctx, societyId, String(settings.returnBankingVaultItemId));
      const currency = String(request.batch.currency);
      if (currency !== "CAD" && currency !== "USD") throw new Error("CPA-005 files carry Canadian or US dollars only.");
      const built = buildCpa005File(
        {
          originatorId: String(settings.originatorId),
          fileCreationNumber: Number(request.fileCreationNumber),
          creationDate: request.today,
          dueDate: String(request.batch.paymentDate),
          destinationDataCentre: String(settings.destinationDataCentre),
          currency,
          originatorShortName: String(settings.originatorShortName),
          originatorLongName: String(settings.originatorLongName),
          returnBanking,
          transactionCode: request.transactionCode,
        },
        payments.map(({ item, banking }) => ({ amountCents: item.amountCents, payeeName: item.payeeName, banking, transactionCode: item.kind === "expense_claim" ? CPA_TRANSACTION_CODES.expensePayment : item.kind === "payroll" ? CPA_TRANSACTION_CODES.payroll : CPA_TRANSACTION_CODES.accountsPayable, crossReference: `${number} ${item.reference}`.slice(0, 19), sundry: number })),
      );
      file = {
        fileName: `${number}-cpa005-${String(request.fileCreationNumber).padStart(4, "0")}.txt`,
        content: built.content,
        mimeType: "text/plain",
        format: "cpa005",
        fileCreationNumber: request.fileCreationNumber,
        totalCents: built.totalCents,
        paymentCount: built.creditCount,
      };
    } else {
      const built = buildPaymentCsv({
        currency: String(request.batch.currency),
        paymentDate: String(request.batch.paymentDate),
        payments: payments.map(({ item, banking }) => ({ payeeName: item.payeeName, banking, amountCents: item.amountCents, reference: `${number} ${item.reference}`, ...(item.payeeEmail ? { email: item.payeeEmail } : {}) })),
      });
      file = { fileName: `${number}-payments.csv`, content: built.content, mimeType: "text/csv", format: "csv", totalCents: built.totalCents, paymentCount: payments.length };
    }
    const firstDownload = await recordFileMade(portable, { id: String(args.id), format: file.format, ...(file.fileCreationNumber ? { fileCreationNumber: file.fileCreationNumber } : {}), fileName: file.fileName, creationDate: request.today, sha256: await sha256Hex(file.content), totalCents: file.totalCents, paymentCount: file.paymentCount });
    // Through the portable writer, so the row carries who made the bank file and how.
    if (firstDownload) await portable.db.insert("activity", {
      societyId: batchRow.societyId,
      actor: String(user?.displayName ?? user?.name ?? "Admin"),
      entityType: "paymentBatch",
      subjectId: String(args.id),
      entityId: String(args.id),
      action: "bank_file",
      summary: `Made the bank file for payment batch ${number} (${file.paymentCount} payments) from stored bank details.`,
      createdAtISO: new Date().toISOString(),
    });
    return file;
  },
});
