import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { assertWorkspaceNativeUploads } from "./providers/env";
import { mutation, query } from "./lib/untypedServer";
import {
  listPortable,
  bundlePortable,
  getPortable,
  resolveScanPortable,
  receiptLinksPortable,
  eventsPortable,
  maintenancePortable,
  verificationRunsPortable,
  verificationItemsPortable,
  createPortable,
  updatePortable,
  addConsumableStockPortable,
  linkReceiptLinePortable,
  recordEventPortable,
  scheduleMaintenancePortable,
  completeMaintenancePortable,
  startVerificationRunPortable,
  verifyAssetPortable,
  completeVerificationRunPortable,
  disposePortable,
  removePortable,
} from "../shared/functions/assets";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { buildConvexCapabilities } from "./providers/capabilities";
import { requireCitableDocument } from "../shared/functions/documents";

const assetPatch = v.object({
  assetTag: v.optional(v.string()),
  preferredLabelType: v.optional(v.string()),
  name: v.optional(v.string()),
  category: v.optional(v.string()),
  serialNumber: v.optional(v.string()),
  supplier: v.optional(v.string()),
  purchaseDate: v.optional(v.string()),
  purchaseValueCents: v.optional(v.number()),
  quantityOnHand: v.optional(v.number()),
  quantityUnit: v.optional(v.string()),
  currency: v.optional(v.string()),
  fundingSource: v.optional(v.string()),
  grantId: v.optional(v.id("grants")),
  grantRestrictions: v.optional(v.string()),
  retentionUntil: v.optional(v.string()),
  disposalRules: v.optional(v.string()),
  location: v.optional(v.string()),
  condition: v.optional(v.string()),
  status: v.optional(v.string()),
  custodianType: v.optional(v.string()),
  custodianId: v.optional(v.string()),
  custodianName: v.optional(v.string()),
  responsiblePersonName: v.optional(v.string()),
  expectedReturnDate: v.optional(v.string()),
  insurancePolicyId: v.optional(v.id("insurancePolicies")),
  insuranceNotes: v.optional(v.string()),
  capitalized: v.optional(v.boolean()),
  depreciationMethod: v.optional(v.string()),
  usefulLifeMonths: v.optional(v.number()),
  bookValueCents: v.optional(v.number()),
  imageStorageId: v.optional(v.id("_storage")),
  imageUrl: v.optional(v.string()),
  clearImage: v.optional(v.boolean()),
  purchaseTransactionId: v.optional(v.id("financialTransactions")),
  clearPurchaseTransaction: v.optional(v.boolean()),
  receiptDocumentId: v.optional(v.id("documents")),
  clearReceiptDocument: v.optional(v.boolean()),
  sourceDocumentIds: v.optional(v.array(v.id("documents"))),
  resourceLinks: v.optional(v.array(v.object({ label: v.string(), url: v.string() }))),
  warrantyExpiresAt: v.optional(v.string()),
  nextMaintenanceDate: v.optional(v.string()),
  nextVerificationDate: v.optional(v.string()),
  disposedAt: v.optional(v.string()),
  disposalMethod: v.optional(v.string()),
  disposalReason: v.optional(v.string()),
  disposalValueCents: v.optional(v.number()),
  disposalApprovedMeetingId: v.optional(v.id("meetings")),
  disposalDocumentIds: v.optional(v.array(v.id("documents"))),
  // YCN CORP_ASSETS acquire/dispose detail.
  acquiredFrom: v.optional(v.string()),
  disposedTo: v.optional(v.string()),
  assetJurisdiction: v.optional(v.string()),
  acquisitionCurrency: v.optional(v.string()),
  dispositionCurrency: v.optional(v.string()),
  acquisitionComments: v.optional(v.string()),
  dispositionComments: v.optional(v.string()),
  notes: v.optional(v.string()),
});

const eventInput = v.object({
  eventType: v.string(),
  actorName: v.optional(v.string()),
  toCustodianType: v.optional(v.string()),
  toCustodianId: v.optional(v.string()),
  toCustodianName: v.optional(v.string()),
  responsiblePersonName: v.optional(v.string()),
  location: v.optional(v.string()),
  condition: v.optional(v.string()),
  observedQuantityBefore: v.optional(v.number()),
  quantityAdded: v.optional(v.number()),
  quantityAfter: v.optional(v.number()),
  expectedReturnDate: v.optional(v.string()),
  acceptanceSignature: v.optional(v.string()),
  documentIds: v.optional(v.array(v.id("documents"))),
  notes: v.optional(v.string()),
});

export const list = authorizedQuery("assets:list", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => listPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const get = authorizedQuery("assets:get", query)({
  args: { id: v.id("assets") },
  returns: v.any(),
  handler: async (ctx, args) => getPortable(await toPortableQueryCtx(ctx), args),
});

// Resolve a scanned code to an asset. QR/2D labels encode the asset page URL
// (which contains the asset _id); 1D barcodes encode the plain asset tag. The
// caller extracts the candidate token and we match by id first, then by tag.
export const resolveScan = authorizedQuery("assets:resolveScan", query)({
  args: { societyId: v.id("societies"), code: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => resolveScanPortable(await toPortableQueryCtx(ctx), args),
});

export const bundle = authorizedQuery("assets:bundle", query)({
  args: { id: v.id("assets") },
  returns: v.any(),
  handler: async (ctx, args) => bundlePortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

export const receiptLinks = authorizedQuery("assets:receiptLinks", query)({
  args: { societyId: v.id("societies"), receiptDocumentId: v.optional(v.id("documents")) },
  returns: v.any(),
  handler: async (ctx, args) => receiptLinksPortable(await toPortableQueryCtx(ctx), args),
});

export const events = authorizedQuery("assets:events", query)({
  args: { assetId: v.id("assets") },
  returns: v.any(),
  handler: async (ctx, args) => eventsPortable(await toPortableQueryCtx(ctx), args),
});

export const maintenance = authorizedQuery("assets:maintenance", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => maintenancePortable(await toPortableQueryCtx(ctx), args),
});

export const verificationRuns = authorizedQuery("assets:verificationRuns", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => verificationRunsPortable(await toPortableQueryCtx(ctx), args),
});

export const verificationItems = authorizedQuery("assets:verificationItems", query)({
  args: { runId: v.id("assetVerificationRuns") },
  returns: v.any(),
  handler: async (ctx, args) => verificationItemsPortable(await toPortableQueryCtx(ctx), args),
});

export const create = authorizedMutation("assets:create", mutation)({
  args: {
    societyId: v.id("societies"),
    assetTag: v.string(),
    preferredLabelType: v.optional(v.string()),
    name: v.string(),
    category: v.string(),
    serialNumber: v.optional(v.string()),
    supplier: v.optional(v.string()),
    purchaseDate: v.optional(v.string()),
    purchaseValueCents: v.optional(v.number()),
    quantityOnHand: v.optional(v.number()),
    quantityUnit: v.optional(v.string()),
    currency: v.optional(v.string()),
    fundingSource: v.optional(v.string()),
    grantId: v.optional(v.id("grants")),
    grantRestrictions: v.optional(v.string()),
    retentionUntil: v.optional(v.string()),
    disposalRules: v.optional(v.string()),
    location: v.optional(v.string()),
    condition: v.string(),
    status: v.string(),
    custodianType: v.optional(v.string()),
    custodianId: v.optional(v.string()),
    custodianName: v.optional(v.string()),
    responsiblePersonName: v.optional(v.string()),
    expectedReturnDate: v.optional(v.string()),
    insurancePolicyId: v.optional(v.id("insurancePolicies")),
    insuranceNotes: v.optional(v.string()),
    capitalized: v.boolean(),
    depreciationMethod: v.optional(v.string()),
    usefulLifeMonths: v.optional(v.number()),
    bookValueCents: v.optional(v.number()),
    imageStorageId: v.optional(v.id("_storage")),
    imageUrl: v.optional(v.string()),
    clearImage: v.optional(v.boolean()),
    purchaseTransactionId: v.optional(v.id("financialTransactions")),
    clearPurchaseTransaction: v.optional(v.boolean()),
    receiptDocumentId: v.optional(v.id("documents")),
    clearReceiptDocument: v.optional(v.boolean()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    resourceLinks: v.optional(v.array(v.object({ label: v.string(), url: v.string() }))),
    warrantyExpiresAt: v.optional(v.string()),
    nextMaintenanceDate: v.optional(v.string()),
    nextVerificationDate: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (args.imageStorageId) await assertWorkspaceNativeUploads(ctx.db, args.societyId);
    return createPortable(await toPortableMutationCtx(ctx), args);
  },
});

export const update = authorizedMutation("assets:update", mutation)({
  args: { id: v.id("assets"), patch: assetPatch },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (args.patch.imageStorageId) {
      const current = await ctx.db.get(args.id);
      if (current?.imageStorageId !== args.patch.imageStorageId) await assertWorkspaceNativeUploads(ctx.db, current?.societyId);
    }
    return updatePortable(await toPortableMutationCtx(ctx), args);
  },
});

const workbookSourceKey = (digest: string, row: string) => {
  if (!/^[a-f0-9]{64}$/.test(digest) || !row.trim() || row.length > 160) throw new Error("Invalid workbook row reference.");
  return `${digest}/${row}`;
};

export const workbookProgress = authorizedQuery("assets:workbookProgress", query)({
  args: { societyId: v.id("societies"), digest: v.string() },
  returns: v.array(v.object({ row: v.string(), assetId: v.id("assets") })),
  handler: async (ctx, { societyId, digest }) => {
    workbookSourceKey(digest, "check");
    const events = await ctx.db.query("assetEvents").withIndex("by_society_workbook_source_key", (q) =>
      q.eq("societyId", societyId).gte("workbookSourceKey", `${digest}/`).lt("workbookSourceKey", `${digest}0`)).take(500);
    return events.map((event) => ({ row: event.workbookSourceKey!.slice(digest.length + 1), assetId: event.assetId }));
  },
});

export const workbookEvidence = authorizedQuery("assets:workbookEvidence", query)({
  args: { societyId: v.id("societies"), title: v.string(), digest: v.string() },
  returns: v.union(v.id("documents"), v.null()),
  handler: async (ctx, { societyId, title, digest }) => {
    workbookSourceKey(digest, "check");
    const documents = await ctx.db.query("documents").withSearchIndex("search_title", (q) =>
      q.search("title", title).eq("societyId", societyId)).take(24);
    const document = documents.find((doc) =>
      doc.title === title && !doc.archivedAtISO && !doc.flaggedForDeletion && doc.tags.includes(`inventory-sha256:${digest}`));
    if (!document) return null;
    await requireCitableDocument(await toPortableQueryCtx(ctx), document._id, societyId);
    if (!document.storageId && !document.paperlessDocumentId && !document.externalReference &&
      !await ctx.db.query("documentVersions").withIndex("by_document", (q) => q.eq("documentId", document._id)).first()) return null;
    return document._id;
  },
});

export const applyWorkbookRow = authorizedMutation("assets:applyWorkbookRow", mutation)({
  args: {
    societyId: v.id("societies"),
    digest: v.string(),
    row: v.string(),
    name: v.string(),
    tag: v.string(),
    serial: v.string(),
    category: v.string(),
    location: v.string(),
    condition: v.string(),
    quantity: v.number(),
    notes: v.string(),
    evidence: v.array(v.id("documents")),
    existingAssetId: v.optional(v.id("assets")),
  },
  returns: v.id("assets"),
  handler: async (ctx, args) => {
    const sourceKey = workbookSourceKey(args.digest, args.row);
    const previous = await ctx.db.query("assetEvents").withIndex("by_society_workbook_source_key", (q) =>
      q.eq("societyId", args.societyId).eq("workbookSourceKey", sourceKey)).first();
    if (previous) {
      if (args.existingAssetId && args.existingAssetId !== previous.assetId) throw new Error("This workbook row is already linked to another asset.");
      return previous.assetId;
    }
    if (!args.name.trim() || args.name.length > 250 || args.notes.length > 6000 || !Number.isFinite(args.quantity) || args.quantity < 0 ||
      !args.evidence.length || args.evidence.length > 14) throw new Error("Check the item name, observed quantity, and evidence for this row.");
    const portable = await toPortableMutationCtx(ctx);
    for (const id of new Set<Id<"documents">>(args.evidence)) await requireCitableDocument(portable, id, args.societyId);
    if (!args.existingAssetId) {
      const id = await createPortable(portable, {
        societyId: args.societyId,
        assetTag: args.tag,
        serialNumber: args.serial.trim() || undefined,
        name: args.name.trim(),
        category: args.category,
        location: args.location || undefined,
        condition: args.condition,
        status: "Needs review",
        quantityOnHand: args.quantity,
        quantityUnit: "each",
        capitalized: false,
        notes: args.notes,
        sourceDocumentIds: args.evidence,
      }) as Id<"assets">;
      const intake = await ctx.db.query("assetEvents").withIndex("by_asset", (q) => q.eq("assetId", id)).first();
      if (!intake) throw new Error("Could not save the asset intake event.");
      await ctx.db.patch(intake._id, { workbookSourceKey: sourceKey });
      return id;
    }
    const existing = await ctx.db.get(args.existingAssetId);
    if (!existing || existing.societyId !== args.societyId || existing.status === "Disposed") {
      throw new Error("Choose an existing asset in this workspace.");
    }
    const now = new Date().toISOString();
    await ctx.db.patch(existing._id, {
      sourceDocumentIds: [...new Set([...existing.sourceDocumentIds, ...args.evidence])],
      updatedAtISO: now,
    });
    await ctx.db.insert("assetEvents", {
      societyId: args.societyId,
      assetId: existing._id,
      eventType: "note",
      happenedAtISO: now,
      createdAtISO: now,
      documentIds: args.evidence,
      notes: args.notes,
      workbookSourceKey: sourceKey,
    });
    return existing._id;
  },
});

export const addConsumableStock = authorizedMutation("assets:addConsumableStock", mutation)({
  args: {
    assetId: v.id("assets"),
    observedQuantityBefore: v.number(),
    quantityAdded: v.number(),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => addConsumableStockPortable(await toPortableMutationCtx(ctx), args),
});

export const linkReceiptLine = authorizedMutation("assets:linkReceiptLine", mutation)({
  args: {
    societyId: v.id("societies"),
    assetId: v.id("assets"),
    receiptDocumentId: v.id("documents"),
    financialTransactionId: v.optional(v.id("financialTransactions")),
    receiptLineLabel: v.optional(v.string()),
    receiptLineIndex: v.optional(v.number()),
    quantity: v.optional(v.number()),
    unitOfMeasure: v.optional(v.string()),
    unitCostCents: v.optional(v.number()),
    totalCostCents: v.optional(v.number()),
    sourceText: v.optional(v.string()),
    notes: v.optional(v.string()),
    createInventoryItem: v.optional(v.boolean()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => linkReceiptLinePortable(await toPortableMutationCtx(ctx), args),
});

export const recordEvent = authorizedMutation("assets:recordEvent", mutation)({
  args: { assetId: v.id("assets"), event: eventInput },
  returns: v.any(),
  handler: async (ctx, args) => recordEventPortable(await toPortableMutationCtx(ctx), args),
});

export const scheduleMaintenance = authorizedMutation("assets:scheduleMaintenance", mutation)({
  args: {
    assetId: v.id("assets"),
    title: v.string(),
    kind: v.string(),
    dueDate: v.string(),
    notes: v.optional(v.string()),
    createTask: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => scheduleMaintenancePortable(await toPortableMutationCtx(ctx), args),
});

export const completeMaintenance = authorizedMutation("assets:completeMaintenance", mutation)({
  args: {
    id: v.id("assetMaintenance"),
    completedAtISO: v.optional(v.string()),
    condition: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => completeMaintenancePortable(await toPortableMutationCtx(ctx), args),
});

export const startVerificationRun = authorizedMutation("assets:startVerificationRun", mutation)({
  args: {
    societyId: v.id("societies"),
    title: v.string(),
    reviewerName: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => startVerificationRunPortable(await toPortableMutationCtx(ctx), args),
});

export const verifyAsset = authorizedMutation("assets:verifyAsset", mutation)({
  args: {
    itemId: v.id("assetVerificationItems"),
    status: v.string(),
    verifiedByName: v.optional(v.string()),
    observedLocation: v.optional(v.string()),
    observedCondition: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => verifyAssetPortable(await toPortableMutationCtx(ctx), args),
});

export const completeVerificationRun = authorizedMutation("assets:completeVerificationRun", mutation)({
  args: { id: v.id("assetVerificationRuns") },
  returns: v.any(),
  handler: async (ctx, args) => completeVerificationRunPortable(await toPortableMutationCtx(ctx), args),
});

export const dispose = authorizedMutation("assets:dispose", mutation)({
  args: {
    assetId: v.id("assets"),
    disposedAt: v.string(),
    disposalMethod: v.string(),
    disposalReason: v.string(),
    disposalValueCents: v.optional(v.number()),
    disposalApprovedMeetingId: v.optional(v.id("meetings")),
    disposalDocumentIds: v.optional(v.array(v.id("documents"))),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => disposePortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("assets:remove", mutation)({
  args: { id: v.id("assets") },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});
