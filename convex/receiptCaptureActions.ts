import { authorizedAction } from "./lib/authorizedServer";
import { action } from "./lib/untypedServer";
import type { ActionCtx } from "./_generated/server";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { paperlessDocumentText } from "./providers/paperless";
import { paperlessReceiptImportValidator, receiptReadingValidator } from "./tables/receiptCapture";
import { paperlessServerAccess } from "./paperless";
import { completeStructuredJson, endpointLabel, resolveWorkspaceAiEndpoint } from "./providers/llm";
import { emailInProviders, inboundAddress, inboundDomain, newInboundToken, sha256Hex } from "../shared/receiptEmailIn";
import { parseAiReceiptReply, receiptAiMessages, RECEIPT_AI_JSON_SCHEMA } from "../shared/receiptExtraction";
import { parseJsonObject } from "../shared/ai/minutesDraft";
import { redact, DEFAULT_LLM_REDACT } from "../shared/intake/privacy";
import { aiProviderErrorMessage } from "../shared/ai/providerErrors";
import type { JsonSchemaFormat } from "../shared/ai/openAiCompatible";

/**
 * Receipt capture work that leaves the database: making the email-in
 * address, reading OCR text from the workspace's Paperless (server mode),
 * and the optional AI reading. Browser-mode Paperless workspaces do the
 * Paperless part from staff browsers instead (src/features/financials/receipts).
 */

/** Make (or replace) the workspace's secret forwarding address. The old address stops working. */
export const makeEmailAddress = authorizedAction("receiptCaptureActions:makeEmailAddress", action)({
  args: { societyId: v.id("societies") },
  returns: v.object({ address: v.string() }),
  handler: async (ctx: ActionCtx, { societyId }: { societyId: Id<"societies"> }) => {
    const domain = inboundDomain(process.env);
    if (!domain || !emailInProviders(process.env).length) {
      throw new Error("Forwarding receipts by email isn't set up on this server. An operator sets RECEIPTS_INBOUND_DOMAIN and an inbound email provider first.");
    }
    const token = newInboundToken();
    const address = inboundAddress(token, domain);
    await ctx.runMutation(internal.receiptCapture._setEmailAddress, { societyId, tokenHash: await sha256Hex(token), address });
    return { address };
  },
});

/** Read a receipt's text from Paperless's OCR and prefill it (server-mode Paperless). */
export const readFromPaperless = authorizedAction("receiptCaptureActions:readFromPaperless", action)({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: receiptReadingValidator,
  handler: async (ctx: ActionCtx, args: { societyId: Id<"societies">; documentId: Id<"documents"> }) => {
    const target: { paperlessDocumentId: number } | null = await ctx.runQuery(internal.receiptCapture._authorizePaperlessRead, args);
    if (!target) throw new Error("This receipt isn't in the workspace's Paperless.");
    const access = await paperlessServerAccess(ctx, args.societyId);
    const document = await paperlessDocumentText(target.paperlessDocumentId, access);
    if (!document.content.trim()) throw new Error("Paperless hasn't read any text from this document yet. Try again once it has finished processing.");
    return ctx.runMutation(api.receiptCapture.recordReading, { ...args, source: "paperless", text: document.content, fileName: document.fileName });
  },
});

/** Add a Paperless document to the receipt inbox by its number, reading its OCR text (server-mode Paperless). */
export const addFromPaperless = authorizedAction("receiptCaptureActions:addFromPaperless", action)({
  args: { societyId: v.id("societies"), paperlessDocumentId: v.number() },
  returns: paperlessReceiptImportValidator,
  handler: async (ctx: ActionCtx, args: { societyId: Id<"societies">; paperlessDocumentId: number }) => {
    if (!Number.isSafeInteger(args.paperlessDocumentId) || args.paperlessDocumentId <= 0) throw new Error("Enter the Paperless document number.");
    await ctx.runQuery(internal.receiptCapture._authorizePaperlessImport, { societyId: args.societyId });
    const access = await paperlessServerAccess(ctx, args.societyId);
    const document = await paperlessDocumentText(args.paperlessDocumentId, access);
    return ctx.runMutation(internal.receiptCapture._addFromServerPaperless, {
      societyId: args.societyId,
      paperlessDocumentId: args.paperlessDocumentId,
      title: document.title,
      fileName: document.fileName,
      text: document.content,
      documentUrl: document.documentUrl.startsWith("demo://") ? undefined : document.documentUrl,
    });
  },
});

/**
 * Ask the workspace's AI provider to read the receipt's stored text. Only
 * when the workspace turned AI reading on; only text (card numbers, phone
 * numbers, emails and postal codes masked), never the file.
 */
export const readWithAi = authorizedAction("receiptCaptureActions:readWithAi", action)({
  args: { societyId: v.id("societies"), documentId: v.id("documents") },
  returns: receiptReadingValidator,
  handler: async (ctx: ActionCtx, args: { societyId: Id<"societies">; documentId: Id<"documents"> }) => {
    const input: { enabled: boolean; text: string | null } = await ctx.runQuery(internal.receiptCapture._aiReadingInput, args);
    if (!input.enabled) throw new Error("AI reading is off for this workspace. An admin can turn it on in the receipt inbox settings.");
    if (!input.text?.trim()) throw new Error("There's no text from this receipt to read yet. Photos need Paperless to read them first.");
    const endpoint = await resolveWorkspaceAiEndpoint(ctx, args.societyId);
    if (!endpoint) throw new Error("No AI provider is set up for this workspace.");
    const masked = redact(input.text, DEFAULT_LLM_REDACT).text;
    let reply: string;
    try {
      reply = await completeStructuredJson(endpoint, {
        messages: receiptAiMessages(masked),
        jsonSchema: RECEIPT_AI_JSON_SCHEMA as unknown as JsonSchemaFormat,
        maxTokens: 600,
        label: "receipt reading",
      });
    } catch (error) {
      throw new Error(`The AI provider couldn't read this receipt: ${aiProviderErrorMessage(error)}`);
    }
    const parsed = parseAiReceiptReply(parseJsonObject(reply));
    if (!Object.keys(parsed.fields).length) throw new Error("The AI provider didn't find any receipt details.");
    return ctx.runMutation(internal.receiptCapture._recordAiReading, { ...args, fields: parsed.fields, taxIncluded: parsed.taxIncluded, engine: endpointLabel(endpoint) });
  },
});
