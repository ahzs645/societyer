/**
 * PORTABLE FUNCTIONS: receipt capture.
 *
 * Reading a receipt or bill (shared/receiptExtraction.ts) is recorded per
 * document in `receiptExtractions`: each source's reading is a layer and the
 * merged fields prefill the receipt inbox item (merchant, total, date,
 * currency) where the item is still empty or only has what its file name
 * said. A person confirms or corrects the reading, which outranks every
 * source. The inbox, the claim drawer and the bill upload read it back.
 *
 * Text arrives from the browser (a PDF's text layer, or Paperless OCR text in
 * a browser-mode workspace), from the server's Paperless call, or from a
 * forwarded email. The file itself is never sent anywhere by this module.
 *
 * Exported `...Internal` helpers have no membership check: they serve the
 * hosted email webhook and actions (convex/receiptCapture.ts), which check
 * the signature or the caller themselves, and are never registered as
 * portable functions.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { claimStorageId, getOwned, requireSocietyMembership } from "./access";
import { principalHasPermission, requirePermissionPortable } from "./permissions";
import { documentAccessPredicate, financeSourceGrantAllows } from "./documents";
import {
  fieldValues,
  fieldsBalance,
  fileNameFields,
  manualFields,
  mergeReceiptFields,
  prepareReceiptText,
  readReceiptText,
  cleanReceiptValues,
  TEXT_SOURCES,
  type ReceiptFields,
  type ReceiptSource,
  type ReceiptTextSource,
  type ReceiptValues,
} from "../receiptExtraction";
import { readBillDocument, type BillDocumentDetails } from "../billReading";
import { receiptThresholdCents } from "../transactionAttention";
import { suggestReceiptCategory, type ReceiptCategorySuggestion, type VendorHistoryRow } from "../receiptSuggestions";
import { parseReceiptFilename } from "../receiptMatching";
import { EMAIL_IN_LIMITS, normalizeAllowedSender, senderAllowed, withinRateLimit } from "../receiptEmailIn";
import type { TransactionRuleLike } from "../transactionRules";
import { addDaysToDateOnly, todayDateOnly } from "../dateOnly";
import { isDeletionPending } from "../workspaceDeletionLock";
import { paperlessDocumentDetailsUrl } from "../paperless/client";
import { isPaperlessConnectionActive, paperlessConnectionMode, PAPERLESS_NOT_CONNECTED_MESSAGE } from "../paperless/connection";
import { listConnectionPortable } from "./paperless";

type Layer = { source: string; fields: ReceiptFields; taxIncluded?: boolean; engine?: string; readAtISO: string };

type ExtractionRow = PortableDoc & {
  societyId: string;
  documentId: string;
  fields: ReceiptFields;
  layers: Layer[];
  taxIncluded: boolean;
  balanced: boolean;
  notes: string[];
  text?: string;
  textSource?: string;
  status: string;
  confirmedAtISO?: string;
  confirmedByName?: string;
  createdAtISO: string;
  updatedAtISO: string;
};

type SettingsRow = PortableDoc & {
  societyId: string;
  aiReadingEnabled: boolean;
  emailInEnabled: boolean;
  tokenHash?: string;
  inboundAddress?: string;
  allowedSenders: string[];
  addressCreatedAtISO?: string;
  updatedByName?: string;
  createdAtISO: string;
  updatedAtISO: string;
};

type MessageRow = PortableDoc & {
  societyId: string;
  provider: string;
  providerMessageId: string;
  fromAddress?: string;
  subject?: string;
  receivedAtISO: string;
  status: string;
  reason?: string;
  attachmentCount: number;
  acceptedCount: number;
  documentIds: string[];
  updatedAtISO: string;
};

type InboxRow = PortableDoc & {
  societyId: string;
  documentId: string;
  fileName: string;
  status: string;
  merchant?: string;
  amountCents?: number;
  date?: string;
  currency?: string;
};

const MAX_LAYERS = 8;
/** Longest text accepted from a caller before it is trimmed to what a receipt needs. */
const MAX_INPUT_TEXT = 200_000;

export type ReceiptReadingView = {
  documentId: string;
  fields: ReceiptFields;
  values: ReceiptValues;
  taxIncluded: boolean;
  balanced: boolean;
  notes: string[];
  sources: string[];
  status: string;
  hasText: boolean;
  confirmedAtISO?: string;
  confirmedByName?: string;
  suggestion: ReceiptCategorySuggestion | null;
  /** For a bill: due date, terms, GST/HST number, email and line items read from the kept text. */
  bill?: BillDocumentDetails;
};

function nowISO() {
  return new Date().toISOString();
}

async function actorName(ctx: PortableQueryCtx, societyId: string) {
  const user = await requireSocietyMembership(ctx, societyId);
  return String(user.displayName ?? user.name ?? "Workspace owner");
}

async function extractionFor(ctx: PortableQueryCtx, documentId: string): Promise<ExtractionRow | null> {
  const rows = await ctx.db.query<ExtractionRow>("receiptExtractions").withIndex("by_document", (q) => q.eq("documentId", documentId)).take(2);
  return rows[0] ?? null;
}

/** Receipt readings follow the underlying file's workspace and access rules. */
export async function requireReceiptDocument(ctx: PortableQueryCtx, societyId: string, documentId: string, ...access: string[]) {
  const document = await getOwned(ctx, "documents", documentId, societyId);
  const allows = await documentAccessPredicate(ctx, societyId);
  const levels = access.length ? access : ["view"];
  if (!["Receipt", "Bill"].includes(String(document.category))) throw new Error("Receipt or bill document not found.");
  if (levels.every((level) => allows(document, level))) return document;
  // Reading what a receipt or bill says is viewing it: a finance seat may, when a
  // finance record cites the document (functions/documents.ts). Changing a reading,
  // or downloading the file for one, still needs the library's own access.
  if (levels.every((level) => level === "view") && await financeSourceGrantAllows(ctx, document)) return document;
  throw new Error("Receipt or bill document not found.");
}

/* ------------------------------------------------------- suggestions */

export type SuggestionContext = { rules: TransactionRuleLike[]; history: VendorHistoryRow[] };

/** Transaction rules and a year and a half of categorised money-out lines, loaded once per request. */
export async function loadSuggestionContext(ctx: PortableQueryCtx, societyId: string): Promise<SuggestionContext> {
  const from = addDaysToDateOnly(todayDateOnly(), -550) ?? "0000-00-00";
  const [rules, transactions] = await Promise.all([
    ctx.db.query<PortableDoc & TransactionRuleLike>("transactionRules").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500),
    ctx.db.query<PortableDoc & VendorHistoryRow>("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", from)).order("desc").take(2000),
  ]);
  return {
    rules: rules.map((rule) => ({ ...rule, _id: String(rule._id) })),
    history: transactions
      .filter((row) => row.amountCents < 0 && (row.category || row.accountingAccountId))
      .map((row) => ({ counterparty: row.counterparty, description: row.description, category: row.category, accountingAccountId: row.accountingAccountId ? String(row.accountingAccountId) : undefined, amountCents: row.amountCents })),
  };
}

export function readingView(row: ExtractionRow, context: SuggestionContext | null): ReceiptReadingView {
  const values = fieldValues(row.fields);
  return {
    documentId: String(row.documentId),
    fields: row.fields,
    values,
    taxIncluded: row.taxIncluded,
    balanced: row.balanced,
    notes: row.notes,
    sources: row.layers.map((layer) => layer.source),
    status: row.status,
    hasText: Boolean(row.text),
    confirmedAtISO: row.confirmedAtISO,
    confirmedByName: row.confirmedByName,
    suggestion: context ? suggestReceiptCategory({ vendor: values.vendor, totalCents: values.totalCents }, context.rules, context.history) : null,
    ...(row.text ? { bill: readBillDocument(row.text, { subtotalCents: values.subtotalCents, totalCents: values.totalCents, hasTax: Boolean(values.gstCents || values.hstCents || values.pstCents) }) } : {}),
  };
}

/** Readings for several documents at once (the inbox list), keyed by document id. */
export async function readingsForDocuments(ctx: PortableQueryCtx, societyId: string, documentIds: readonly string[], context: SuggestionContext | null): Promise<Map<string, ReceiptReadingView>> {
  const out = new Map<string, ReceiptReadingView>();
  const rows = await Promise.all(documentIds.map((id) => extractionFor(ctx, id)));
  for (const row of rows) {
    if (row && String(row.societyId) === String(societyId)) out.set(String(row.documentId), readingView(row, context));
  }
  return out;
}

/* ------------------------------------------------------ write helpers */

/**
 * Adds (or replaces) one source's reading for a document and re-merges. Used
 * by the portable mutations below and by the email webhook and AI action.
 */
export async function saveLayerInternal(
  ctx: PortableMutationCtx,
  args: { societyId: string; documentId: string; layer: Layer; text?: string; textSource?: string; notes?: string[]; fileName?: string },
): Promise<ExtractionRow> {
  const existing = await extractionFor(ctx, args.documentId);
  const at = nowISO();
  const layers = [...(existing?.layers ?? []).filter((layer) => layer.source !== args.layer.source), args.layer];
  if (args.fileName && !layers.some((layer) => layer.source === "file-name")) {
    const fromName = fileNameFields(args.fileName);
    if (Object.keys(fromName).length) layers.push({ source: "file-name", fields: fromName, readAtISO: at });
  }
  const trimmed = layers.slice(-MAX_LAYERS);
  const manual = trimmed.find((layer) => layer.source === "manual");
  const fields = manual?.fields ?? mergeReceiptFields(...trimmed.map((layer) => layer.fields));
  const taxIncluded = manual ? Boolean(existing?.taxIncluded) : Boolean(args.layer.taxIncluded ?? existing?.taxIncluded);
  const balanced = fieldsBalance(fields, taxIncluded);
  const hasAnything = Object.keys(fields).length > 0;
  const keepText = args.text !== undefined ? args.text : existing?.text;
  const patch = {
    fields,
    layers: trimmed,
    taxIncluded,
    balanced,
    notes: manual ? [] : (args.notes ?? existing?.notes ?? []).slice(0, 6),
    ...(keepText ? { text: keepText, textSource: args.textSource ?? existing?.textSource } : {}),
    status: hasAnything ? "read" : "no_text",
    updatedAtISO: at,
  };
  if (existing) {
    await ctx.db.patch(existing._id, patch);
    return { ...existing, ...patch };
  }
  const row = { societyId: args.societyId, documentId: args.documentId, ...patch, createdAtISO: at };
  const id = await ctx.db.insert("receiptExtractions", row);
  return { _id: id, ...row } as ExtractionRow;
}

/**
 * Prefills the document's unmatched inbox items: an empty field, or one that
 * only holds what the file name said, takes the reading's value when it is at
 * least a reasonable guess. `overwrite` (a confirmed reading) replaces all.
 */
export async function applyReadingToInbox(ctx: PortableMutationCtx, societyId: string, documentId: string, fields: ReceiptFields, overwrite: boolean) {
  const items = await ctx.db.query<InboxRow>("receiptInboxItems").withIndex("by_document", (q) => q.eq("documentId", documentId)).take(10);
  for (const item of items) {
    if (String(item.societyId) !== String(societyId) || item.status !== "unmatched") continue;
    const fromName = parseReceiptFilename(item.fileName);
    const replaceable = <T>(current: T | undefined, nameValue: T | undefined) => overwrite || current === undefined || current === null || current === "" || current === nameValue;
    const patch: Record<string, unknown> = overwrite
      ? { merchant: undefined, amountCents: undefined, date: undefined, currency: undefined }
      : {};
    if (fields.vendor && fields.vendor.confidence >= 0.5 && replaceable(item.merchant, fromName.merchant)) patch.merchant = fields.vendor.value.slice(0, 200);
    if (fields.totalCents && fields.totalCents.value > 0 && fields.totalCents.confidence >= 0.5 && replaceable(item.amountCents, fromName.amountCents)) patch.amountCents = fields.totalCents.value;
    if (fields.date && fields.date.confidence >= 0.35 && replaceable(item.date, fromName.date)) patch.date = fields.date.value;
    if (fields.currency && fields.currency.confidence >= 0.7 && replaceable(item.currency, undefined)) patch.currency = fields.currency.value;
    const changed = Object.entries(patch).filter(([key, value]) => (item as Record<string, unknown>)[key] !== value);
    if (changed.length) await ctx.db.patch(item._id, { ...Object.fromEntries(changed), updatedAtISO: nowISO() });
  }
}

/* ------------------------------------------------- portable: reading */

/** A document's reading with a suggested category, or null if it hasn't been read. */
export async function forDocumentPortable(ctx: PortableQueryCtx, { societyId, documentId }: { societyId: string; documentId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  await requireReceiptDocument(ctx, societyId, documentId);
  const row = await extractionFor(ctx, documentId);
  if (!row || String(row.societyId) !== String(societyId)) return null;
  return readingView(row, await loadSuggestionContext(ctx, societyId));
}

/**
 * Read text that came from a receipt (a PDF's text layer, Paperless OCR, an
 * email body or pasted text) and prefill its inbox item. The server reads the
 * text itself; callers never send field values here.
 */
export async function recordReadingPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; documentId: string; source: string; text: string; fileName?: string },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  await requireReceiptDocument(ctx, args.societyId, args.documentId, "edit");
  if (!(TEXT_SOURCES as readonly string[]).includes(args.source)) throw new Error("Unknown receipt text source.");
  const source = args.source as ReceiptTextSource;
  const text = prepareReceiptText(String(args.text ?? "").slice(0, MAX_INPUT_TEXT));
  const reading = readReceiptText(text, { source });
  const row = await saveLayerInternal(ctx, {
    societyId: args.societyId,
    documentId: args.documentId,
    layer: { source, fields: reading.fields, taxIncluded: reading.taxIncluded, engine: "rules/1", readAtISO: nowISO() },
    text: text.trim() ? text : undefined,
    textSource: source,
    notes: reading.notes,
    fileName: args.fileName,
  });
  if (!row.confirmedAtISO) await applyReadingToInbox(ctx, args.societyId, args.documentId, row.fields, false);
  return readingView(row, await loadSuggestionContext(ctx, args.societyId));
}

/**
 * Confirm or correct the reading. The values become the "manual" layer, which
 * outranks every source, and replace the inbox item's merchant, total, date
 * and currency.
 */
export async function confirmPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; documentId: string; values: Partial<Record<string, unknown>> },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  await requireReceiptDocument(ctx, args.societyId, args.documentId, "edit");
  const values = cleanReceiptValues(args.values);
  const name = await actorName(ctx, args.societyId);
  const at = nowISO();
  const row = await saveLayerInternal(ctx, {
    societyId: args.societyId,
    documentId: args.documentId,
    layer: { source: "manual", fields: manualFields(values), readAtISO: at },
  });
  await ctx.db.patch(row._id, { confirmedAtISO: at, confirmedByName: name });
  await applyReadingToInbox(ctx, args.societyId, args.documentId, row.fields, true);
  return readingView({ ...row, confirmedAtISO: at, confirmedByName: name }, await loadSuggestionContext(ctx, args.societyId));
}

/* ------------------------------------------------ portable: Paperless */

function paperlessIdFromContent(content: unknown, tags: unknown): number | null {
  let externalId = "";
  if (typeof content === "string" && content.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) externalId = String((parsed as Record<string, unknown>).externalId ?? "");
    } catch {
      externalId = "";
    }
  }
  if (!externalId && Array.isArray(tags)) externalId = String(tags.find((tag) => typeof tag === "string" && /^paperless:\d+$/i.test(tag)) ?? "");
  const id = Number(/^paperless:(\d+)$/i.exec(externalId)?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Where a document lives in the workspace's Paperless, if anywhere: a document
 * imported from Paperless, or one Societyer sent there and Paperless finished.
 */
export async function paperlessTargetPortable(ctx: PortableQueryCtx, { societyId, documentId }: { societyId: string; documentId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const document = await requireReceiptDocument(ctx, societyId, documentId);
  const society = await ctx.db.get(societyId, "societies");
  if (Array.isArray(society?.disabledModules) && society.disabledModules.includes("paperless")) return null;
  const connection = await listConnectionPortable(ctx, { societyId });
  if (!connection || !isPaperlessConnectionActive(connection)) return null;
  if (document.paperlessDocumentId) {
    if (!connection.baseUrl || document.url !== paperlessDocumentDetailsUrl(connection.baseUrl, document.paperlessDocumentId)) return null;
    return { paperlessDocumentId: document.paperlessDocumentId, mode: paperlessConnectionMode(connection), baseUrl: connection.baseUrl };
  }
  let paperlessDocumentId = paperlessIdFromContent(document.content, document.tags);
  if (!paperlessDocumentId) {
    const syncs = await ctx.db.query<PortableDoc & { status: string; paperlessDocumentId?: number; societyId: string }>("paperlessDocumentSyncs").withIndex("by_document", (q) => q.eq("documentId", documentId)).take(20);
    paperlessDocumentId = syncs.find((sync) => String(sync.societyId) === String(societyId) && sync.status === "complete" && sync.paperlessDocumentId)?.paperlessDocumentId ?? null;
  }
  if (!paperlessDocumentId) return null;
  return { paperlessDocumentId, mode: paperlessConnectionMode(connection), baseUrl: connection.baseUrl };
}

/**
 * Add a document that is in the workspace's Paperless to the receipt inbox
 * without copying the file: a Receipt document that points at Paperless, its
 * inbox item, and a reading of Paperless's OCR text. A Paperless document
 * already in the inbox is not added twice.
 */
export async function addFromPaperlessInternal(
  ctx: PortableMutationCtx,
  args: { societyId: string; paperlessDocumentId: number; title?: string; fileName?: string; text: string; documentUrl?: string },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  await requirePermissionPortable(ctx, args.societyId, "documents:write");
  if (!Number.isSafeInteger(args.paperlessDocumentId) || args.paperlessDocumentId <= 0) throw new Error("Enter the Paperless document number.");
  const externalId = `paperless:${args.paperlessDocumentId}`;
  const receipts = await ctx.db.query<PortableDoc & { content?: string; tags?: string[] }>("documents").withIndex("by_society_category", (q) => q.eq("societyId", args.societyId).eq("category", "Receipt")).take(5000);
  const existing = receipts.find((row) => paperlessIdFromContent(row.content, row.tags) === args.paperlessDocumentId);
  if (existing) {
    await requireReceiptDocument(ctx, args.societyId, existing._id, "edit");
    const items = await ctx.db.query<InboxRow>("receiptInboxItems").withIndex("by_document", (q) => q.eq("documentId", existing._id)).take(1);
    if (items.length) throw new Error("That Paperless document is already in the receipt inbox.");
  }
  const name = await actorName(ctx, args.societyId);
  const at = nowISO();
  const title = String(args.title ?? "").trim().slice(0, 200) || `Paperless document ${args.paperlessDocumentId}`;
  const fileName = String(args.fileName ?? "").split(/[\\/]/).pop()!.trim().slice(0, 240) || `paperless-${args.paperlessDocumentId}.pdf`;
  const documentUrl = args.documentUrl && /^https?:\/\//.test(args.documentUrl) ? args.documentUrl.slice(0, 500) : undefined;
  const documentId = existing
    ? String(existing._id)
    : await ctx.db.insert("documents", {
        societyId: args.societyId,
        title: `Receipt: ${title}`,
        category: "Receipt",
        fileName,
        ...(documentUrl ? { url: documentUrl } : {}),
        content: JSON.stringify({ externalSystem: "paperless", externalId, ...(documentUrl ? { paperlessDocumentUrl: documentUrl } : {}) }),
        retentionYears: 7,
        tags: ["receipt", "inbox", "paperless-import", externalId],
        createdAtISO: at,
        flaggedForDeletion: false,
      });
  const user = await requireSocietyMembership(ctx, args.societyId);
  const itemId = await ctx.db.insert("receiptInboxItems", {
    societyId: args.societyId,
    documentId,
    fileName,
    status: "unmatched",
    uploadedByUserId: String(user._id).startsWith("local-workspace-owner:") ? undefined : String(user._id),
    uploadedByName: `${name} (from Paperless)`,
    createdAtISO: at,
    updatedAtISO: at,
  });
  const reading = await recordReadingPortable(ctx, { societyId: args.societyId, documentId, source: "paperless", text: args.text, fileName });
  return { documentId, itemId, reading };
}

/** Browser-mode clients supply OCR text. Derive the link from the saved connection. */
export async function addFromPaperlessPortable(ctx: PortableMutationCtx, args: { societyId: string; paperlessDocumentId: number; title?: string; fileName?: string; text: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  const society = await ctx.db.get(args.societyId, "societies");
  const connection = await listConnectionPortable(ctx, args);
  if ((Array.isArray(society?.disabledModules) && society.disabledModules.includes("paperless")) || !isPaperlessConnectionActive(connection)) {
    throw new Error(PAPERLESS_NOT_CONNECTED_MESSAGE);
  }
  if (paperlessConnectionMode(connection) !== "browser" || !connection?.baseUrl) throw new Error("This workspace's Paperless is reached through the Societyer server.");
  return addFromPaperlessInternal(ctx, { ...args, documentUrl: paperlessDocumentDetailsUrl(connection.baseUrl, args.paperlessDocumentId) });
}

/* -------------------------------------------------- portable: settings */

async function settingsRow(ctx: PortableQueryCtx, societyId: string): Promise<SettingsRow | null> {
  const rows = await ctx.db.query<SettingsRow>("receiptCaptureSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(2);
  return rows[0] ?? null;
}

async function upsertSettings(ctx: PortableMutationCtx, societyId: string, patch: Partial<SettingsRow>, by: string) {
  const row = await settingsRow(ctx, societyId);
  const at = nowISO();
  if (row) {
    await ctx.db.patch(row._id, { ...patch, updatedByName: by, updatedAtISO: at });
    return String(row._id);
  }
  return ctx.db.insert("receiptCaptureSettings", {
    societyId,
    aiReadingEnabled: false,
    emailInEnabled: false,
    allowedSenders: [],
    ...patch,
    updatedByName: by,
    createdAtISO: at,
    updatedAtISO: at,
  });
}

/**
 * Receipt reading and email-in settings. The forwarding address is a secret:
 * only people who can edit finances see it. `deploymentEmailIn` is filled in
 * by the hosted wrapper (it depends on the deployment's settings).
 */
export async function settingsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const user = await requirePermissionPortable(ctx, societyId, "financials:read");
  const row = await settingsRow(ctx, societyId);
  const canSeeAddress = principalHasPermission(ctx, user, "financials:write");
  const messages = canSeeAddress
    ? await ctx.db.query<MessageRow>("receiptEmailMessages").withIndex("by_society_received", (q) => q.eq("societyId", societyId)).order("desc").take(10)
    : [];
  return {
    aiReadingEnabled: row?.aiReadingEnabled === true,
    emailInEnabled: row?.emailInEnabled === true,
    address: canSeeAddress && row?.emailInEnabled ? row.inboundAddress ?? null : null,
    allowedSenders: canSeeAddress ? row?.allowedSenders ?? [] : [],
    addressCreatedAtISO: row?.addressCreatedAtISO,
    canManage: principalHasPermission(ctx, user, "settings:write"),
    recentMessages: messages.map((message) => ({
      _id: String(message._id),
      fromAddress: message.fromAddress,
      subject: message.subject,
      receivedAtISO: message.receivedAtISO,
      status: message.status,
      reason: message.reason,
      acceptedCount: message.acceptedCount,
      attachmentCount: message.attachmentCount,
    })),
  };
}

/**
 * The organization's one receipt rule: bank and card lines need a receipt at
 * the expense-claim policy's receipt threshold, or $75 when the policy has
 * none (shared/transactionAttention.ts receiptThresholdCents).
 */
export async function receiptRulePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const policy = await ctx.db.query<PortableDoc & { receiptOverCents?: number }>("expenseClaimPolicy").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  return { thresholdCents: receiptThresholdCents(policy), fromClaimPolicy: typeof policy?.receiptOverCents === "number" };
}

/** Allow (or stop) sending receipt text to the workspace's AI provider. Files are never sent. */
export async function setAiReadingPortable(ctx: PortableMutationCtx, { societyId, enabled }: { societyId: string; enabled: boolean }) {
  await requirePermissionPortable(ctx, societyId, "settings:write");
  await upsertSettings(ctx, societyId, { aiReadingEnabled: enabled === true }, await actorName(ctx, societyId));
  return { aiReadingEnabled: enabled === true };
}

/** Only accept forwarded mail from these addresses or @domains (empty: anyone with the address). */
export async function setAllowedSendersPortable(ctx: PortableMutationCtx, { societyId, senders }: { societyId: string; senders: string[] }) {
  await requirePermissionPortable(ctx, societyId, "settings:write");
  if (senders.length > EMAIL_IN_LIMITS.allowedSenders) throw new Error(`List at most ${EMAIL_IN_LIMITS.allowedSenders} senders.`);
  const allowed = [...new Set(senders.map((sender) => sender.trim()).filter(Boolean).map(normalizeAllowedSender))];
  await upsertSettings(ctx, societyId, { allowedSenders: allowed }, await actorName(ctx, societyId));
  return { allowedSenders: allowed };
}

/** Stop the forwarding address; mail to it is then ignored. A new address can be made later. */
export async function turnOffEmailInPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "settings:write");
  await upsertSettings(ctx, societyId, { emailInEnabled: false, tokenHash: undefined, inboundAddress: undefined, addressCreatedAtISO: undefined }, await actorName(ctx, societyId));
  return { emailInEnabled: false };
}

/* ----------------------------------------- hosted-only: email webhook */

/** The action calls this after checking the caller may manage settings; it never sees the token itself. */
export async function setEmailAddressInternal(ctx: PortableMutationCtx, args: { societyId: string; tokenHash: string; address: string }) {
  const actor = await requirePermissionPortable(ctx, args.societyId, "settings:write");
  const society = await ctx.db.get(args.societyId, "societies");
  if (society?.demoMode === true) throw new Error("Forwarding receipts needs a connected workspace.");
  const clash = await ctx.db.query<SettingsRow>("receiptCaptureSettings").withIndex("by_token_hash", (q) => q.eq("tokenHash", args.tokenHash)).take(1);
  if (clash.length && String(clash[0].societyId) !== String(args.societyId)) throw new Error("Try again: that address is taken.");
  await upsertSettings(ctx, args.societyId, { emailInEnabled: true, tokenHash: args.tokenHash, inboundAddress: args.address, addressCreatedAtISO: nowISO() }, String(actor.displayName ?? actor.name ?? "Workspace owner"));
  return { address: args.address };
}

export type BeginInboundResult =
  | { ok: true; societyId: string; messageId: string; senderListed: boolean }
  | { ok: false; reason: string; known: boolean };

/**
 * Checks one message against the address it was sent to: a live address,
 * not seen before (providers retry), the sender allowlist, the rate limit and
 * the workspace's storage policy. Records the message either way, except an
 * unknown address (nothing to record it against).
 */
export async function beginInboundInternal(
  ctx: PortableMutationCtx,
  args: { tokenHash: string; provider: string; providerMessageId: string; from: string | null; subject: string; attachmentCount: number; nativeUploadsAllowed: (societyId: string) => Promise<boolean> },
): Promise<BeginInboundResult> {
  const [settings] = await ctx.db.query<SettingsRow>("receiptCaptureSettings").withIndex("by_token_hash", (q) => q.eq("tokenHash", args.tokenHash)).take(1);
  if (!settings || !settings.emailInEnabled) return { ok: false, reason: "Unknown or turned-off address.", known: false };
  const societyId = String(settings.societyId);
  const society = await ctx.db.get(societyId, "societies");
  if (!society || society.demoMode === true || isDeletionPending(society) || society.transferQuarantinedAtISO) return { ok: false, reason: "Workspace unavailable.", known: false };
  const providerMessageId = args.providerMessageId.slice(0, 300);
  const duplicate = await ctx.db.query<MessageRow>("receiptEmailMessages").withIndex("by_society_provider_message", (q) => q.eq("societyId", societyId).eq("provider", args.provider).eq("providerMessageId", providerMessageId)).take(1);
  if (duplicate.length) return { ok: false, reason: "Already received.", known: true };
  const now = Date.now();
  const since = new Date(now - 86_400_000).toISOString();
  const recent = await ctx.db.query<MessageRow>("receiptEmailMessages").withIndex("by_society_received", (q) => q.eq("societyId", societyId).gte("receivedAtISO", since)).take(EMAIL_IN_LIMITS.perDay + 25);
  const at = new Date(now).toISOString();
  const record = async (status: string, reason?: string) =>
    String(await ctx.db.insert("receiptEmailMessages", {
      societyId,
      provider: args.provider,
      providerMessageId,
      ...(args.from ? { fromAddress: args.from.slice(0, 320) } : {}),
      subject: args.subject.slice(0, EMAIL_IN_LIMITS.subjectChars),
      receivedAtISO: at,
      status,
      ...(reason ? { reason } : {}),
      attachmentCount: Math.max(0, Math.min(1000, Math.floor(args.attachmentCount))),
      acceptedCount: 0,
      documentIds: [],
      updatedAtISO: at,
    }));
  const rate = withinRateLimit(recent.filter((row) => row.status !== "rejected" || row.reason !== "Rate limit").map((row) => Date.parse(row.receivedAtISO)), now);
  if (!rate.ok) {
    // Past the limit only the first refusal of the hour is logged, so a flood can't fill the table.
    const loggedRecently = recent.some((row) => row.reason === "Rate limit" && now - Date.parse(row.receivedAtISO) < 3_600_000);
    if (!loggedRecently) await record("rejected", "Rate limit");
    return { ok: false, reason: rate.reason, known: true };
  }
  if (!senderAllowed(args.from, settings.allowedSenders ?? [])) {
    await record("rejected", "Sender not on the allowed list");
    return { ok: false, reason: "Sender not allowed.", known: true };
  }
  if (!(await args.nativeUploadsAllowed(societyId))) {
    await record("rejected", "This workspace doesn't store uploaded files");
    return { ok: false, reason: "Workspace storage policy forbids stored files.", known: true };
  }
  return { ok: true, societyId, messageId: await record("receiving"), senderListed: (settings.allowedSenders ?? []).length > 0 };
}

/**
 * One accepted file from a message: a Receipt document holding the stored
 * file, its inbox item, and a reading of the email body (the forwarded
 * receipt often says the vendor, date and total) plus the file name.
 */
export async function recordInboundFileInternal(
  ctx: PortableMutationCtx,
  args: { messageId: string; tokenHash: string; storageId: string; fileName: string; mimeType: string; sizeBytes: number; bodyText: string; subject: string; senderVerified?: boolean },
) {
  const message = await ctx.db.get<MessageRow>(args.messageId, "receiptEmailMessages");
  if (!message || message.status !== "receiving") throw new Error("This message is no longer being received.");
  const societyId = String(message.societyId);
  const [society, settings] = await Promise.all([ctx.db.get(societyId, "societies"), settingsRow(ctx, societyId)]);
  if (!society || isDeletionPending(society) || society.transferQuarantinedAtISO || !settings?.emailInEnabled || settings.tokenHash !== args.tokenHash) {
    throw new Error("The forwarding address is no longer active.");
  }
  if (message.acceptedCount >= EMAIL_IN_LIMITS.attachmentsPerEmail) throw new Error("This message has too many receipt files.");
  await claimStorageId(ctx, args.storageId, societyId);
  const at = nowISO();
  const subject = args.subject.trim();
  const documentId = await ctx.db.insert("documents", {
    societyId,
    title: `Receipt: ${subject || args.fileName}`.slice(0, 200),
    category: "Receipt",
    fileName: args.fileName,
    mimeType: args.mimeType,
    storageId: args.storageId,
    fileSizeBytes: args.sizeBytes,
    retentionYears: 7,
    tags: ["receipt", "inbox", "email"],
    createdAtISO: at,
    flaggedForDeletion: false,
  });
  await ctx.db.insert("receiptInboxItems", {
    societyId,
    documentId,
    fileName: args.fileName,
    status: "unmatched",
    uploadedByName: message.fromAddress ? `Email from ${message.fromAddress}` : "Email",
    ...(message.fromAddress ? { senderEmail: message.fromAddress.toLowerCase().slice(0, 320), senderVerified: args.senderVerified === true } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
  const body = prepareReceiptText(args.bodyText);
  const reading = readReceiptText(body, { source: "email" });
  const row = await saveLayerInternal(ctx, {
    societyId,
    documentId,
    layer: { source: "email", fields: reading.fields, taxIncluded: reading.taxIncluded, engine: "rules/1", readAtISO: at },
    text: body.trim() ? body : undefined,
    textSource: "email",
    notes: reading.notes,
    fileName: args.fileName,
  });
  await applyReadingToInbox(ctx, societyId, documentId, row.fields, false);
  await ctx.db.patch(args.messageId, { documentIds: [...message.documentIds, documentId], acceptedCount: message.acceptedCount + 1, updatedAtISO: at });
  return { documentId };
}

export async function finishInboundInternal(ctx: PortableMutationCtx, args: { messageId: string; reason?: string }) {
  const message = await ctx.db.get<MessageRow>(args.messageId, "receiptEmailMessages");
  if (!message || message.status !== "receiving") return null;
  await ctx.db.patch(args.messageId, {
    status: message.acceptedCount > 0 ? "accepted" : "rejected",
    ...(args.reason ? { reason: args.reason.slice(0, 200) } : message.acceptedCount > 0 ? {} : { reason: "No receipt files or text" }),
    updatedAtISO: nowISO(),
  });
  return null;
}

/* ----------------------------------------------- hosted-only: AI reading */

/** The stored text the AI reading would send, if the workspace allows it. */
export async function aiReadingInputInternal(ctx: PortableQueryCtx, args: { societyId: string; documentId: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  await requireReceiptDocument(ctx, args.societyId, args.documentId, "edit", "download");
  const [settings, society] = await Promise.all([settingsRow(ctx, args.societyId), ctx.db.get(args.societyId, "societies")]);
  if (!settings?.aiReadingEnabled || society?.demoMode === true) return { enabled: false, text: null };
  const row = await extractionFor(ctx, args.documentId);
  return { enabled: true, text: row && String(row.societyId) === String(args.societyId) ? row.text ?? null : null };
}

export async function recordAiReadingInternal(ctx: PortableMutationCtx, args: { societyId: string; documentId: string; fields: ReceiptFields; taxIncluded: boolean; engine: string }) {
  const input = await aiReadingInputInternal(ctx, args);
  if (!input.enabled) throw new Error("AI reading is off for this workspace.");
  const sourceFields = Object.fromEntries(Object.entries(args.fields).map(([key, field]) => [key, { ...field, source: "ai" as ReceiptSource }])) as ReceiptFields;
  const row = await saveLayerInternal(ctx, {
    societyId: args.societyId,
    documentId: args.documentId,
    layer: { source: "ai", fields: sourceFields, taxIncluded: args.taxIncluded, engine: args.engine.slice(0, 120), readAtISO: nowISO() },
  });
  if (!row.confirmedAtISO) await applyReadingToInbox(ctx, args.societyId, args.documentId, row.fields, false);
  return readingView(row, await loadSuggestionContext(ctx, args.societyId));
}
