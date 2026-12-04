import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { internalMutation, internalQuery, mutation, query } from "./lib/untypedServer";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  addFromPaperlessInternal,
  addFromPaperlessPortable,
  aiReadingInputInternal,
  beginInboundInternal,
  confirmPortable,
  finishInboundInternal,
  forDocumentPortable,
  paperlessTargetPortable,
  recordAiReadingInternal,
  recordInboundFileInternal,
  recordReadingPortable,
  requireReceiptDocument,
  setAiReadingPortable,
  setAllowedSendersPortable,
  setEmailAddressInternal,
  settingsPortable,
  receiptRulePortable,
  turnOffEmailInPortable,
} from "../shared/functions/receiptCapture";
import { requirePermissionPortable } from "../shared/functions/permissions";
import { emailInProviders } from "../shared/receiptEmailIn";
import { workspaceStorage } from "./providers/env";
import { paperlessReceiptImportValidator, receiptFieldsValidator, receiptReadingValidator, receiptValuesValidator } from "./tables/receiptCapture";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";

// Receipt capture: what was read from a receipt or bill, its confirmation,
// and the email-in settings. Network work (Paperless, AI, address creation)
// is in receiptCaptureActions.ts; the webhook routes in receiptEmailHttp.ts.

const paperlessTargetValidator = v.union(v.null(), v.object({
  paperlessDocumentId: v.number(),
  mode: v.union(v.literal("server"), v.literal("browser")),
  baseUrl: v.optional(v.string()),
}));

const receiptMessageValidator = v.object({
  _id: v.id("receiptEmailMessages"),
  fromAddress: v.optional(v.string()),
  subject: v.optional(v.string()),
  receivedAtISO: v.string(),
  status: v.union(v.literal("receiving"), v.literal("accepted"), v.literal("rejected")),
  reason: v.optional(v.string()),
  acceptedCount: v.number(),
  attachmentCount: v.number(),
});

export const forDocument = authorizedQuery("receiptCapture:forDocument", query)({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: v.union(v.null(), receiptReadingValidator),
  handler: async (ctx, args) => forDocumentPortable(await toPortableQueryCtx(ctx), args),
});

export const recordReading = authorizedMutation("receiptCapture:recordReading", mutation)({
  args: { societyId: v.id("societies"), documentId: v.id("documents"), source: v.union(v.literal("paperless"), v.literal("pdf-text"), v.literal("email"), v.literal("text")), text: v.string(), fileName: v.optional(v.string()) },
  returns: receiptReadingValidator,
  handler: async (ctx, args) => recordReadingPortable(await toPortableMutationCtx(ctx), args),
});

export const confirm = authorizedMutation("receiptCapture:confirm", mutation)({
  args: { societyId: v.id("societies"), documentId: v.id("documents"), values: receiptValuesValidator },
  returns: receiptReadingValidator,
  handler: async (ctx, args) => confirmPortable(await toPortableMutationCtx(ctx), args),
});

export const paperlessTarget = authorizedQuery("receiptCapture:paperlessTarget", query)({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: paperlessTargetValidator,
  handler: async (ctx, args) => paperlessTargetPortable(await toPortableQueryCtx(ctx), args),
});

const paperlessImportArgs = {
  societyId: v.id("societies"),
  paperlessDocumentId: v.number(),
  title: v.optional(v.string()),
  fileName: v.optional(v.string()),
  text: v.string(),
};

export const addFromPaperless = authorizedMutation("receiptCapture:addFromPaperless", mutation)({
  args: paperlessImportArgs,
  returns: paperlessReceiptImportValidator,
  handler: async (ctx, args) => addFromPaperlessPortable(await toPortableMutationCtx(ctx), args),
});

/** Settings plus whether this deployment can receive email at all. */
// One receipt rule: the amount at which bank and card lines (and claims) need a receipt.
export const receiptRule = authorizedQuery("receiptCapture:receiptRule", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({ thresholdCents: v.number(), fromClaimPolicy: v.boolean() }),
  handler: async (ctx, args) => receiptRulePortable(await toPortableQueryCtx(ctx), args),
});

export const settings = authorizedQuery("receiptCapture:settings", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({
    aiReadingEnabled: v.boolean(), emailInEnabled: v.boolean(), address: v.union(v.null(), v.string()),
    allowedSenders: v.array(v.string()), addressCreatedAtISO: v.optional(v.string()), canManage: v.boolean(),
    recentMessages: v.array(receiptMessageValidator), deploymentEmailIn: v.boolean(), emailStorageAvailable: v.boolean(),
  }),
  handler: async (ctx, args) => ({
    ...(await settingsPortable(await toPortableQueryCtx(ctx), args)),
    deploymentEmailIn: emailInProviders(process.env).length > 0,
    emailStorageAvailable: (await workspaceStorage(ctx.db, args.societyId)).nativeUploads,
  }),
});

export const setAiReading = authorizedMutation("receiptCapture:setAiReading", mutation)({
  args: { societyId: v.id("societies"), enabled: v.boolean() },
  returns: v.object({ aiReadingEnabled: v.boolean() }),
  handler: async (ctx, args) => setAiReadingPortable(await toPortableMutationCtx(ctx), args),
});

export const setAllowedSenders = authorizedMutation("receiptCapture:setAllowedSenders", mutation)({
  args: { societyId: v.id("societies"), senders: v.array(v.string()) },
  returns: v.object({ allowedSenders: v.array(v.string()) }),
  handler: async (ctx, args) => setAllowedSendersPortable(await toPortableMutationCtx(ctx), args),
});

export const turnOffEmailIn = authorizedMutation("receiptCapture:turnOffEmailIn", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.object({ emailInEnabled: v.literal(false) }),
  handler: async (ctx, args) => turnOffEmailInPortable(await toPortableMutationCtx(ctx), args),
});

/* ------------------------------------------------------------- internal */

export const _authorizePaperlessRead = internalQuery({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: paperlessTargetValidator,
  handler: async (ctx, args) => {
    const portable = await toPortableQueryCtx(ctx);
    await requirePermissionPortable(portable, args.societyId, "financials:write");
    await requireReceiptDocument(portable, args.societyId, args.documentId, "edit", "download");
    return paperlessTargetPortable(portable, args);
  },
});

export const _authorizePaperlessImport = internalQuery({
  args: { societyId: v.id("societies") },
  returns: v.null(),
  handler: async (ctx, { societyId }) => {
    await requirePermissionPortable(await toPortableQueryCtx(ctx), societyId, "documents:write");
    return null;
  },
});

export const _addFromServerPaperless = internalMutation({
  args: { ...paperlessImportArgs, documentUrl: v.optional(v.string()) },
  returns: paperlessReceiptImportValidator,
  handler: async (ctx, args) => addFromPaperlessInternal(await toPortableMutationCtx(ctx), args),
});

export const _setEmailAddress = internalMutation({
  args: { societyId: v.id("societies"), tokenHash: v.string(), address: v.string() },
  returns: v.object({ address: v.string() }),
  handler: async (ctx, args) => {
    if (!(await workspaceStorage(ctx.db, args.societyId)).nativeUploads) throw new Error("This workspace doesn't store uploaded files.");
    return setEmailAddressInternal(await toPortableMutationCtx(ctx), args);
  },
});

export const _beginInbound = internalMutation({
  args: {
    tokenHash: v.string(),
    provider: v.union(v.literal("resend"), v.literal("generic")),
    providerMessageId: v.string(),
    from: v.union(v.string(), v.null()),
    subject: v.string(),
    attachmentCount: v.number(),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), societyId: v.id("societies"), messageId: v.id("receiptEmailMessages"), senderListed: v.boolean() }),
    v.object({ ok: v.literal(false), reason: v.string(), known: v.boolean() }),
  ),
  handler: async (ctx, args) => beginInboundInternal(await toPortableMutationCtx(ctx), {
    ...args,
    nativeUploadsAllowed: async (societyId) => (await workspaceStorage(ctx.db, societyId as Id<"societies">)).nativeUploads,
  }),
});

export const _recordInboundFile = internalMutation({
  args: {
    messageId: v.id("receiptEmailMessages"),
    tokenHash: v.string(),
    storageId: v.id("_storage"),
    fileName: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    bodyText: v.string(),
    subject: v.string(),
    senderVerified: v.optional(v.boolean()),
  },
  returns: v.object({ documentId: v.id("documents") }),
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.messageId);
    // The workspace's policy is checked again inside this transaction: a change since the message began wins.
    if (!message || !(await workspaceStorage(ctx.db, message.societyId)).nativeUploads) {
      throw new Error("This workspace doesn't store uploaded files.");
    }
    return recordInboundFileInternal(await toPortableMutationCtx(ctx), args);
  },
});

export const _finishInbound = internalMutation({
  args: { messageId: v.id("receiptEmailMessages"), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => finishInboundInternal(await toPortableMutationCtx(ctx), args),
});

export const _aiReadingInput = internalQuery({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: v.object({ enabled: v.boolean(), text: v.union(v.null(), v.string()) }),
  handler: async (ctx, args) => aiReadingInputInternal(await toPortableQueryCtx(ctx), args),
});

export const _recordAiReading = internalMutation({
  args: { societyId: v.id("societies"), documentId: v.id("documents"), fields: receiptFieldsValidator, taxIncluded: v.boolean(), engine: v.string() },
  returns: receiptReadingValidator,
  handler: async (ctx, args) => recordAiReadingInternal(await toPortableMutationCtx(ctx), args),
});
