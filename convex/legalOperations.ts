import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import { v } from "convex/values";
import { votingPowerPortable } from "../shared/functions/votingPower";
import { upsertRightsClassPortable } from "../shared/functions/rightsClasses";
import {
  upsertRightsholdingTransferPortable,
  removeRightsholdingTransferPortable,
  removeRightsClassPortable,
} from "../shared/functions/rightsholdingTransfers";
import {
  listRoleHoldersPortable,
  upsertRoleHolderPortable,
  removeRoleHolderPortable,
  rightsLedgerPortable,
} from "../shared/functions/roleHolders";
import {
  upsertLegalTemplatePortable,
  removeLegalTemplatePortable,
  upsertLegalPrecedentPortable,
  removeLegalPrecedentPortable,
  upsertLegalPrecedentRunPortable,
  removeLegalPrecedentRunPortable,
  upsertGeneratedLegalDocumentPortable,
  removeGeneratedLegalDocumentPortable,
  upsertLegalSignerPortable,
  removeLegalSignerPortable,
  formationMaintenancePortable,
  upsertFormationRecordPortable,
  removeFormationRecordPortable,
  upsertNameSearchItemPortable,
  removeNameSearchItemPortable,
  upsertEntityAmendmentPortable,
  removeEntityAmendmentPortable,
  upsertAnnualMaintenanceRecordPortable,
  removeAnnualMaintenanceRecordPortable,
  upsertJurisdictionMetadataPortable,
  removeJurisdictionMetadataPortable,
  upsertSupportLogPortable,
  removeSupportLogPortable,
} from "../shared/functions/legalRecords";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import {
  templateEnginePortable,
  seedStarterPolicyTemplatesPortable,
  seedCorporationDocumentPacketsPortable,
  seedSocietyDocumentPacketsPortable,
  generatePacketForSocietyPortable,
  generateDocumentFromCatalogPortable,
  seedDocumentPacketsForEntityPortable,
  stageCorporationDocumentPacketPortable,
  stageShareIssuancePacketPortable,
  stageShareSplitPacketPortable,
  upsertTemplateDataFieldPortable,
  removeTemplateDataFieldPortable,
} from "../shared/functions/legalDocuments";
import { getOwned, principalUserId, requireSocietyMembership } from "../shared/functions/access";

export const listRoleHolders = authorizedQuery("legalOperations:listRoleHolders", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return listRoleHoldersPortable(portableCtx, args);
  },
});

export const upsertRoleHolder = authorizedMutation("legalOperations:upsertRoleHolder", mutation)({
  args: {
    id: v.optional(v.id("roleHolders")),
    societyId: v.id("societies"),
    roleType: v.string(),
    status: v.optional(v.string()),
    fullName: v.string(),
    firstName: v.optional(v.string()),
    middleName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    signerTag: v.optional(v.string()),
    membershipId: v.optional(v.string()),
    membershipClassName: v.optional(v.string()),
    membershipClassId: v.optional(v.id("rightsClasses")),
    officerTitle: v.optional(v.string()),
    officerDisplayTitle: v.optional(v.string()),
    directorTerm: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    referenceDate: v.optional(v.string()),
    street: v.optional(v.string()),
    unit: v.optional(v.string()),
    city: v.optional(v.string()),
    provinceState: v.optional(v.string()),
    postalCode: v.optional(v.string()),
    country: v.optional(v.string()),
    alternateStreet: v.optional(v.string()),
    alternateUnit: v.optional(v.string()),
    alternateCity: v.optional(v.string()),
    alternateProvinceState: v.optional(v.string()),
    alternatePostalCode: v.optional(v.string()),
    alternateCountry: v.optional(v.string()),
    serviceStreet: v.optional(v.string()),
    serviceUnit: v.optional(v.string()),
    serviceCity: v.optional(v.string()),
    serviceProvinceState: v.optional(v.string()),
    servicePostalCode: v.optional(v.string()),
    serviceCountry: v.optional(v.string()),
    ageOver18: v.optional(v.boolean()),
    dateOfBirth: v.optional(v.string()),
    occupation: v.optional(v.string()),
    citizenshipResidency: v.optional(v.string()),
    citizenshipCountries: v.optional(v.array(v.string())),
    taxResidenceCountries: v.optional(v.array(v.string())),
    nonNaturalPerson: v.optional(v.boolean()),
    nonNaturalPersonType: v.optional(v.string()),
    nonNaturalJurisdiction: v.optional(v.string()),
    natureOfControl: v.optional(v.string()),
    significanceReason: v.optional(v.string()),
    significanceBases: v.optional(v.array(v.string())),
    canadianStatus: v.optional(v.string()),
    taxResidentHomeJurisdiction: v.optional(v.string()),
    authorizedRepresentative: v.optional(v.boolean()),
    relatedRoleHolderId: v.optional(v.id("roleHolders")),
    relatedShareholderIds: v.optional(v.array(v.string())),
    controllingIndividualIds: v.optional(v.array(v.string())),
    extraProvincialRegistrationId: v.optional(v.id("organizationRegistrations")),
    directoryPersonId: v.optional(v.id("peopleDirectory")),
    gender: v.optional(v.string()),
    pronouns: v.optional(v.string()),
    actorUserId: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "roleHolders", args.id, args.societyId);
    if (args.membershipClassId) await getOwned(portableCtx, "rightsClasses", args.membershipClassId, args.societyId);
    if (args.relatedRoleHolderId) await getOwned(portableCtx, "roleHolders", args.relatedRoleHolderId, args.societyId);
    if (args.extraProvincialRegistrationId) await getOwned(portableCtx, "organizationRegistrations", args.extraProvincialRegistrationId, args.societyId);
    for (const documentId of args.sourceDocumentIds ?? []) await getOwned(portableCtx, "documents", documentId, args.societyId);
    const actorUserId = await principalUserId(portableCtx, args.societyId);
    return upsertRoleHolderPortable(portableCtx, { ...args, actorUserId });
  },
});

export const removeRoleHolder = authorizedMutation("legalOperations:removeRoleHolder", mutation)({
  args: { id: v.id("roleHolders"), actorUserId: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("roleHolders not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "roleHolders", args.id, candidate.societyId);
    const actorUserId = await principalUserId(portableCtx, candidate.societyId);
    return removeRoleHolderPortable(portableCtx, { ...args, actorUserId });
  },
});

export const rightsLedger = authorizedQuery("legalOperations:rightsLedger", query)({
  // `asOf` (YYYY-MM-DD) reconstructs the cap table at a past date: transfers are
  // truncated to that day and holdings re-derived from them, for a point-in-time
  // register. Omitted = live state from the stored holdings.
  args: { societyId: v.id("societies"), asOf: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return rightsLedgerPortable(portableCtx, args);
  },
});

/**
 * Voting-power roll-up: each shareholder's total votes (shares × the class's
 * votes-per-share), partitioned into voting / non-voting, plus the eligible
 * voting-signatory set (natural persons at the age of majority). Logic in the
 * tested shared/votingPower.ts.
 */
export const votingPower = authorizedQuery("legalOperations:votingPower", query)({
  // `asOf` (YYYY-MM-DD) computes the roll-up from the cap table as it stood on a
  // past date (holdings re-derived from transfers ≤ asOf). Omitted = live state.
  args: { societyId: v.id("societies"), asOf: v.optional(v.string()) },
  returns: v.any(),
  // Portable handler: the SAME function runs unchanged on the local (Dexie)
  // runtime. The marshalling that used to be hand-copied into the static mirror
  // now lives once in shared/functions/votingPower.ts.
  // See docs/portable-functions-architecture.md.
  handler: async (ctx, { societyId, asOf }) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, societyId);
    return votingPowerPortable(portableCtx, { societyId, asOf });
  },
});

export const upsertRightsClass = authorizedMutation("legalOperations:upsertRightsClass", mutation)({
  args: {
    id: v.optional(v.id("rightsClasses")),
    societyId: v.id("societies"),
    className: v.string(),
    classType: v.string(),
    status: v.optional(v.string()),
    idPrefix: v.optional(v.string()),
    highestAssignedNumber: v.optional(v.number()),
    votingRights: v.optional(v.string()),
    votesPerShare: v.optional(v.number()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    conditionsToHold: v.optional(v.string()),
    conditionsToTransfer: v.optional(v.string()),
    conditionsForRemoval: v.optional(v.string()),
    otherProvisions: v.optional(v.string()),
    // Structured summary of the articles; see shared/equityLedger.ts.
    parValueCents: v.optional(v.number()),
    maxAuthorized: v.optional(v.number()),
    dividendEntitlement: v.optional(v.union(v.literal("discretionary_by_class"), v.literal("fixed_rate"), v.literal("cumulative_fixed"), v.literal("participating"))),
    dividendRateBps: v.optional(v.number()),
    redemption: v.optional(v.object({
      byCompany: v.boolean(),
      byHolder: v.boolean(),
      priceCents: v.optional(v.number()),
      includesDeclaredUnpaid: v.optional(v.boolean()),
      minNoticeDays: v.optional(v.number()),
      nonProRataPermitted: v.optional(v.boolean()),
    })),
    liquidationRank: v.optional(v.number()),
    preEmptiveRights: v.optional(v.boolean()),
    articlesPart: v.optional(v.string()),
    singularDescription: v.optional(v.string()),
    pluralDescription: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  // Portable handler: the same insert/patch runs on the local runtime and the
  // convex-test oracle. See shared/functions/rightsClasses.ts.
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "rightsClasses", args.id, args.societyId);
    for (const documentId of args.sourceDocumentIds ?? []) await getOwned(portableCtx, "documents", documentId, args.societyId);
    return upsertRightsClassPortable(portableCtx, args);
  },
});

export const upsertRightsholdingTransfer = authorizedMutation("legalOperations:upsertRightsholdingTransfer", mutation)({
  args: {
    id: v.optional(v.id("rightsholdingTransfers")),
    societyId: v.id("societies"),
    transferType: v.string(),
    status: v.optional(v.string()),
    transferDate: v.optional(v.string()),
    eventId: v.optional(v.string()),
    precedentRunId: v.optional(v.id("legalPrecedentRuns")),
    rightsClassId: v.optional(v.id("rightsClasses")),
    sourceRoleHolderId: v.optional(v.id("roleHolders")),
    destinationRoleHolderId: v.optional(v.id("roleHolders")),
    sourceHolderName: v.optional(v.string()),
    destinationHolderName: v.optional(v.string()),
    quantity: v.optional(v.number()),
    considerationType: v.optional(v.string()),
    considerationDescription: v.optional(v.string()),
    priceToOrganizationCents: v.optional(v.number()),
    priceToOrganizationCurrency: v.optional(v.string()),
    priceToVendorCents: v.optional(v.number()),
    priceToVendorCurrency: v.optional(v.string()),
    sequence: v.optional(v.number()),
    fullyPaidConfirmedAt: v.optional(v.string()),
    directorConsentDocumentId: v.optional(v.id("documents")),
    directorConsentResolutionId: v.optional(v.id("writtenResolutions")),
    redemptionNoticeDate: v.optional(v.string()),
    redemptionNoticeWaivedOn: v.optional(v.string()),
    solvencyConfirmedAt: v.optional(v.string()),
    solvencyBasis: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  // Portable handler: validate-ledger + multi-row syncRightsHoldings runs on the
  // local runtime (inside one atomic transaction) and convex-test alike.
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "rightsholdingTransfers", args.id, args.societyId);
    if (args.precedentRunId) await getOwned(portableCtx, "legalPrecedentRuns", args.precedentRunId, args.societyId);
    if (args.rightsClassId) await getOwned(portableCtx, "rightsClasses", args.rightsClassId, args.societyId);
    if (args.sourceRoleHolderId) await getOwned(portableCtx, "roleHolders", args.sourceRoleHolderId, args.societyId);
    if (args.destinationRoleHolderId) await getOwned(portableCtx, "roleHolders", args.destinationRoleHolderId, args.societyId);
    for (const documentId of args.sourceDocumentIds ?? []) await getOwned(portableCtx, "documents", documentId, args.societyId);
    if (args.directorConsentDocumentId) await getOwned(portableCtx, "documents", args.directorConsentDocumentId, args.societyId);
    if (args.directorConsentResolutionId) await getOwned(portableCtx, "writtenResolutions", args.directorConsentResolutionId, args.societyId);
    return upsertRightsholdingTransferPortable(portableCtx, args);
  },
});

export const removeRightsClass = authorizedMutation("legalOperations:removeRightsClass", mutation)({
  args: { id: v.id("rightsClasses") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("rightsClasses not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "rightsClasses", args.id, candidate.societyId);
    return removeRightsClassPortable(portableCtx, args);
  },
});

export const removeRightsholdingTransfer = authorizedMutation("legalOperations:removeRightsholdingTransfer", mutation)({
  args: { id: v.id("rightsholdingTransfers") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("rightsholdingTransfers not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "rightsholdingTransfers", args.id, candidate.societyId);
    return removeRightsholdingTransferPortable(portableCtx, args);
  },
});

export const templateEngine = authorizedQuery("legalOperations:templateEngine", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return templateEnginePortable(portableCtx, args);
  },
});

export const seedStarterPolicyTemplates = authorizedMutation("legalOperations:seedStarterPolicyTemplates", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return seedStarterPolicyTemplatesPortable(portableCtx, args);
  },
});

export const seedCorporationDocumentPackets = authorizedMutation("legalOperations:seedCorporationDocumentPackets", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return seedCorporationDocumentPacketsPortable(portableCtx, args);
  },
});

export const seedSocietyDocumentPackets = authorizedMutation("legalOperations:seedSocietyDocumentPackets", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return seedSocietyDocumentPacketsPortable(portableCtx, args);
  },
});

/**
 * Generate a draft document from the catalog for ANY entity kind: resolves the
 * packet from the corporation OR society catalog by key, ensures it's seeded,
 * then produces the draft document + version + artifacts via the same
 * createPacketRunArtifacts path (which binds the grammar-aware render context).
 */
export const generateDocumentFromCatalog = authorizedMutation("legalOperations:generateDocumentFromCatalog", mutation)({
  args: {
    societyId: v.id("societies"),
    packetKey: v.string(),
    effectiveDate: v.optional(v.string()),
    // Optional register row ids of the transaction being approved; otherwise
    // the packet uses the rows effective on effectiveDate.
    transactionIds: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return generateDocumentFromCatalogPortable(portableCtx, args);
  },
});

/**
 * Core of catalog generation, callable directly (e.g. by the firm-wide batch
 * generator in convex/firm.ts) without going through the mutation wrapper. Thin
 * Convex adapter over the portable kernel so external callers pass a raw Convex
 * ctx.
 */
export async function generatePacketForSociety(
  ctx: any,
  args: { societyId: any; packetKey: string; effectiveDate?: string },
): Promise<any> {
  return generatePacketForSocietyPortable(await toPortableMutationCtx(ctx), args);
}

/**
 * Seed the right packet catalog for an entity by its kind: corporations get the
 * corporation packets, everything else (societies) gets the society packets.
 * Idempotent — safe to call on entity creation or on demand.
 */
export const seedDocumentPacketsForEntity = authorizedMutation("legalOperations:seedDocumentPacketsForEntity", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, { societyId }) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, societyId);
    return seedDocumentPacketsForEntityPortable(portableCtx, societyId);
  },
});

/**
 * Seed the correct packet catalog for an entity by kind. Plain helper so other
 * mutations (e.g. society.createWorkspace) can auto-seed on entity creation
 * without going through the mutation boundary. Thin Convex adapter over the
 * portable kernel so external callers pass a raw Convex ctx.
 */
export async function seedDocumentPacketsForEntityHelper(ctx: any, societyId: any) {
  return seedDocumentPacketsForEntityPortable(await toPortableMutationCtx(ctx), societyId);
}

export const stageCorporationDocumentPacket = authorizedMutation("legalOperations:stageCorporationDocumentPacket", mutation)({
  args: {
    societyId: v.id("societies"),
    packetKey: v.optional(v.string()),
    obligationKey: v.optional(v.string()),
    obligationRuleId: v.optional(v.string()),
    obligationTitle: v.optional(v.string()),
    filingKind: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    filingId: v.optional(v.id("filings")),
    sourceRegistrationId: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.filingId) await getOwned(portableCtx, "filings", args.filingId, args.societyId);
    return stageCorporationDocumentPacketPortable(portableCtx, args);
  },
});

export const stageShareIssuancePacket = authorizedMutation("legalOperations:stageShareIssuancePacket", mutation)({
  args: {
    societyId: v.id("societies"),
    transferId: v.id("rightsholdingTransfers"),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    await getOwned(portableCtx, "rightsholdingTransfers", args.transferId, args.societyId);
    return stageShareIssuancePacketPortable(portableCtx, args);
  },
});

export const stageShareSplitPacket = authorizedMutation("legalOperations:stageShareSplitPacket", mutation)({
  args: {
    societyId: v.id("societies"),
    rightsClassId: v.id("rightsClasses"),
    numerator: v.number(),
    denominator: v.number(),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    await getOwned(portableCtx, "rightsClasses", args.rightsClassId, args.societyId);
    return stageShareSplitPacketPortable(portableCtx, args);
  },
});

export const upsertTemplateDataField = authorizedMutation("legalOperations:upsertTemplateDataField", mutation)({
  args: {
    id: v.optional(v.id("legalTemplateDataFields")),
    societyId: v.optional(v.id("societies")),
    name: v.string(),
    label: v.optional(v.string()),
    fieldType: v.optional(v.string()),
    number: v.optional(v.number()),
    dynamicIndicator: v.optional(v.string()),
    required: v.optional(v.boolean()),
    reviewRequired: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    sourceExternalIds: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    if (args.societyId) await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id && args.societyId) {
      await getOwned(portableCtx, "legalTemplateDataFields", args.id, args.societyId);
    } else if (args.id) {
      const candidate = await ctx.db.get(args.id);
      if (candidate && typeof candidate.societyId === "string") {
        await requireSocietyMembership(portableCtx, candidate.societyId);
        await getOwned(portableCtx, "legalTemplateDataFields", args.id, candidate.societyId);
      }
    }
    return upsertTemplateDataFieldPortable(portableCtx, args);
  },
});

export const upsertLegalTemplate = authorizedMutation("legalOperations:upsertLegalTemplate", mutation)({
  args: {
    id: v.optional(v.id("legalTemplates")),
    societyId: v.optional(v.id("societies")),
    templateType: v.string(),
    name: v.string(),
    status: v.optional(v.string()),
    templateDocumentId: v.optional(v.id("documents")),
    docxDocumentId: v.optional(v.id("documents")),
    pdfDocumentId: v.optional(v.id("documents")),
    html: v.optional(v.string()),
    notes: v.optional(v.string()),
    owner: v.optional(v.string()),
    ownerIsTobuso: v.optional(v.boolean()),
    signatureRequired: v.optional(v.boolean()),
    documentTag: v.optional(v.string()),
    entityTypes: v.optional(v.array(v.string())),
    jurisdictions: v.optional(v.array(v.string())),
    requiredSigners: v.optional(v.array(v.string())),
    requiredDataFieldIds: v.optional(v.array(v.id("legalTemplateDataFields"))),
    optionalDataFieldIds: v.optional(v.array(v.id("legalTemplateDataFields"))),
    reviewDataFieldIds: v.optional(v.array(v.id("legalTemplateDataFields"))),
    requiredDataFields: v.optional(v.array(v.string())),
    optionalDataFields: v.optional(v.array(v.string())),
    reviewDataFields: v.optional(v.array(v.string())),
    timeline: v.optional(v.string()),
    deliverable: v.optional(v.string()),
    terms: v.optional(v.string()),
    filingType: v.optional(v.string()),
    priceItems: v.optional(v.array(v.string())),
    sourceExternalIds: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    let societyId = args.societyId;
    if (!societyId && args.id) {
      const candidate = await ctx.db.get(args.id);
      if (typeof candidate?.societyId === "string") societyId = candidate.societyId;
    }
    if (societyId) {
      await requireSocietyMembership(portableCtx, societyId);
      if (args.id) await getOwned(portableCtx, "legalTemplates", args.id, societyId);
      for (const documentId of [args.templateDocumentId, args.docxDocumentId, args.pdfDocumentId]) {
        if (documentId) await getOwned(portableCtx, "documents", documentId, societyId);
      }
      for (const fieldId of [
        ...(args.requiredDataFieldIds ?? []),
        ...(args.optionalDataFieldIds ?? []),
        ...(args.reviewDataFieldIds ?? []),
      ]) {
        await getOwned(portableCtx, "legalTemplateDataFields", fieldId, societyId);
      }
    }
    return upsertLegalTemplatePortable(portableCtx, args);
  },
});

export const upsertLegalPrecedent = authorizedMutation("legalOperations:upsertLegalPrecedent", mutation)({
  args: {
    id: v.optional(v.id("legalPrecedents")),
    societyId: v.optional(v.id("societies")),
    packageName: v.string(),
    partType: v.optional(v.string()),
    status: v.optional(v.string()),
    description: v.optional(v.string()),
    shortDescription: v.optional(v.string()),
    timeline: v.optional(v.string()),
    deliverables: v.optional(v.string()),
    internalNotes: v.optional(v.string()),
    addOnTerms: v.optional(v.string()),
    templateIds: v.optional(v.array(v.id("legalTemplates"))),
    templateNames: v.optional(v.array(v.string())),
    templateFilingNames: v.optional(v.array(v.string())),
    templateSearchNames: v.optional(v.array(v.string())),
    templateRegistrationNames: v.optional(v.array(v.string())),
    requiresAmendmentRecord: v.optional(v.boolean()),
    requiresAnnualMaintenanceRecord: v.optional(v.boolean()),
    priceItems: v.optional(v.array(v.string())),
    entityTypes: v.optional(v.array(v.string())),
    jurisdictions: v.optional(v.array(v.string())),
    subloopPairs: v.optional(v.array(v.any())),
    sourceExternalIds: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    let societyId = args.societyId;
    if (!societyId && args.id) {
      const candidate = await ctx.db.get(args.id);
      if (typeof candidate?.societyId === "string") societyId = candidate.societyId;
    }
    if (societyId) {
      await requireSocietyMembership(portableCtx, societyId);
      if (args.id) await getOwned(portableCtx, "legalPrecedents", args.id, societyId);
      for (const templateId of args.templateIds ?? []) {
        await getOwned(portableCtx, "legalTemplates", templateId, societyId);
      }
    }
    return upsertLegalPrecedentPortable(portableCtx, args);
  },
});

export const upsertLegalPrecedentRun = authorizedMutation("legalOperations:upsertLegalPrecedentRun", mutation)({
  args: {
    id: v.optional(v.id("legalPrecedentRuns")),
    societyId: v.id("societies"),
    name: v.string(),
    status: v.optional(v.string()),
    precedentId: v.optional(v.id("legalPrecedents")),
    eventId: v.optional(v.string()),
    dateTime: v.optional(v.string()),
    dataJson: v.optional(v.string()),
    dataJsonList: v.optional(v.array(v.any())),
    dataReviewed: v.optional(v.boolean()),
    externalNotes: v.optional(v.string()),
    searchIds: v.optional(v.array(v.string())),
    registrationIds: v.optional(v.array(v.string())),
    filingIds: v.optional(v.array(v.id("filings"))),
    generatedDocumentIds: v.optional(v.array(v.id("generatedLegalDocuments"))),
    signerRoleHolderIds: v.optional(v.array(v.id("roleHolders"))),
    priceItems: v.optional(v.array(v.string())),
    abstainingDirectorIds: v.optional(v.array(v.string())),
    abstainingRightsholderIds: v.optional(v.array(v.string())),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "legalPrecedentRuns", args.id, args.societyId);
    if (args.precedentId) await getOwned(portableCtx, "legalPrecedents", args.precedentId, args.societyId);
    for (const filingId of args.filingIds ?? []) await getOwned(portableCtx, "filings", filingId, args.societyId);
    for (const documentId of args.generatedDocumentIds ?? []) await getOwned(portableCtx, "generatedLegalDocuments", documentId, args.societyId);
    for (const roleHolderId of args.signerRoleHolderIds ?? []) await getOwned(portableCtx, "roleHolders", roleHolderId, args.societyId);
    return upsertLegalPrecedentRunPortable(portableCtx, args);
  },
});

export const upsertGeneratedLegalDocument = authorizedMutation("legalOperations:upsertGeneratedLegalDocument", mutation)({
  args: {
    id: v.optional(v.id("generatedLegalDocuments")),
    societyId: v.id("societies"),
    title: v.string(),
    status: v.optional(v.string()),
    draftDocumentId: v.optional(v.id("documents")),
    signedDocumentId: v.optional(v.id("documents")),
    draftFileUrl: v.optional(v.string()),
    sourceTemplateId: v.optional(v.id("legalTemplates")),
    sourceTemplateName: v.optional(v.string()),
    precedentRunId: v.optional(v.id("legalPrecedentRuns")),
    eventId: v.optional(v.string()),
    effectiveDate: v.optional(v.string()),
    documentTag: v.optional(v.string()),
    dataJson: v.optional(v.string()),
    subloopJsonList: v.optional(v.array(v.any())),
    syngrafiiFileId: v.optional(v.string()),
    syngrafiiDocumentId: v.optional(v.string()),
    syngrafiiPackageId: v.optional(v.string()),
    signersRequiredRoleHolderIds: v.optional(v.array(v.id("roleHolders"))),
    signersWhoSignedIds: v.optional(v.array(v.id("legalSigners"))),
    signerTagsRequired: v.optional(v.array(v.string())),
    signerTagsSigned: v.optional(v.array(v.string())),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "generatedLegalDocuments", args.id, args.societyId);
    for (const documentId of [args.draftDocumentId, args.signedDocumentId, ...(args.sourceDocumentIds ?? [])]) {
      if (documentId) await getOwned(portableCtx, "documents", documentId, args.societyId);
    }
    if (args.sourceTemplateId) await getOwned(portableCtx, "legalTemplates", args.sourceTemplateId, args.societyId);
    if (args.precedentRunId) await getOwned(portableCtx, "legalPrecedentRuns", args.precedentRunId, args.societyId);
    for (const roleHolderId of args.signersRequiredRoleHolderIds ?? []) await getOwned(portableCtx, "roleHolders", roleHolderId, args.societyId);
    for (const signerId of args.signersWhoSignedIds ?? []) await getOwned(portableCtx, "legalSigners", signerId, args.societyId);
    return upsertGeneratedLegalDocumentPortable(portableCtx, args);
  },
});

export const upsertLegalSigner = authorizedMutation("legalOperations:upsertLegalSigner", mutation)({
  args: {
    id: v.optional(v.id("legalSigners")),
    societyId: v.id("societies"),
    status: v.optional(v.string()),
    fullName: v.string(),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    signerId: v.optional(v.string()),
    signerTag: v.optional(v.string()),
    eventId: v.optional(v.string()),
    generatedDocumentId: v.optional(v.id("generatedLegalDocuments")),
    roleHolderId: v.optional(v.id("roleHolders")),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "legalSigners", args.id, args.societyId);
    if (args.generatedDocumentId) await getOwned(portableCtx, "generatedLegalDocuments", args.generatedDocumentId, args.societyId);
    if (args.roleHolderId) await getOwned(portableCtx, "roleHolders", args.roleHolderId, args.societyId);
    return upsertLegalSignerPortable(portableCtx, args);
  },
});

export const removeTemplateDataField = authorizedMutation("legalOperations:removeTemplateDataField", mutation)({
  args: { id: v.id("legalTemplateDataFields") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (candidate && typeof candidate.societyId === "string") {
      await requireSocietyMembership(portableCtx, candidate.societyId);
      await getOwned(portableCtx, "legalTemplateDataFields", args.id, candidate.societyId);
    }
    return removeTemplateDataFieldPortable(portableCtx, args);
  },
});

export const removeLegalTemplate = authorizedMutation("legalOperations:removeLegalTemplate", mutation)({
  args: { id: v.id("legalTemplates") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (candidate && typeof candidate.societyId === "string") {
      await requireSocietyMembership(portableCtx, candidate.societyId);
      await getOwned(portableCtx, "legalTemplates", args.id, candidate.societyId);
    }
    return removeLegalTemplatePortable(portableCtx, args);
  },
});

export const removeLegalPrecedent = authorizedMutation("legalOperations:removeLegalPrecedent", mutation)({
  args: { id: v.id("legalPrecedents") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (candidate && typeof candidate.societyId === "string") {
      await requireSocietyMembership(portableCtx, candidate.societyId);
      await getOwned(portableCtx, "legalPrecedents", args.id, candidate.societyId);
    }
    return removeLegalPrecedentPortable(portableCtx, args);
  },
});

export const removeLegalPrecedentRun = authorizedMutation("legalOperations:removeLegalPrecedentRun", mutation)({
  args: { id: v.id("legalPrecedentRuns") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("legalPrecedentRuns not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "legalPrecedentRuns", args.id, candidate.societyId);
    return removeLegalPrecedentRunPortable(portableCtx, args);
  },
});

export const removeGeneratedLegalDocument = authorizedMutation("legalOperations:removeGeneratedLegalDocument", mutation)({
  args: { id: v.id("generatedLegalDocuments") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("generatedLegalDocuments not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "generatedLegalDocuments", args.id, candidate.societyId);
    return removeGeneratedLegalDocumentPortable(portableCtx, args);
  },
});

export const removeLegalSigner = authorizedMutation("legalOperations:removeLegalSigner", mutation)({
  args: { id: v.id("legalSigners") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("legalSigners not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "legalSigners", args.id, candidate.societyId);
    return removeLegalSignerPortable(portableCtx, args);
  },
});

export const formationMaintenance = authorizedQuery("legalOperations:formationMaintenance", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    return formationMaintenancePortable(portableCtx, args);
  },
});

export const upsertFormationRecord = authorizedMutation("legalOperations:upsertFormationRecord", mutation)({
  args: {
    id: v.optional(v.id("formationRecords")),
    societyId: v.id("societies"),
    status: v.optional(v.string()),
    statusNumber: v.optional(v.number()),
    logStartDate: v.optional(v.string()),
    nuansDate: v.optional(v.string()),
    nuansNumber: v.optional(v.string()),
    relatedUserId: v.optional(v.id("users")),
    addressRental: v.optional(v.boolean()),
    stepDataInput: v.optional(v.string()),
    assignedStaffIds: v.optional(v.array(v.string())),
    signingPackageIds: v.optional(v.array(v.string())),
    articlesRestrictionOnActivities: v.optional(v.string()),
    purposeStatement: v.optional(v.string()),
    additionalProvisions: v.optional(v.string()),
    classesOfMembership: v.optional(v.string()),
    distributionOfProperty: v.optional(v.string()),
    draftDocumentIds: v.optional(v.array(v.id("documents"))),
    supportingDocumentIds: v.optional(v.array(v.id("documents"))),
    relatedIncorporationEventId: v.optional(v.string()),
    relatedOrganizingEventId: v.optional(v.string()),
    priceItems: v.optional(v.array(v.string())),
    jurisdiction: v.optional(v.string()),
    extraProvincialRegistrationJurisdiction: v.optional(v.string()),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "formationRecords", args.id, args.societyId);
    if (args.relatedUserId) await getOwned(portableCtx, "users", args.relatedUserId, args.societyId);
    for (const documentId of [...(args.draftDocumentIds ?? []), ...(args.supportingDocumentIds ?? [])]) {
      await getOwned(portableCtx, "documents", documentId, args.societyId);
    }
    return upsertFormationRecordPortable(portableCtx, args);
  },
});

export const upsertNameSearchItem = authorizedMutation("legalOperations:upsertNameSearchItem", mutation)({
  args: {
    id: v.optional(v.id("nameSearchItems")),
    societyId: v.id("societies"),
    formationRecordId: v.optional(v.id("formationRecords")),
    name: v.string(),
    success: v.optional(v.boolean()),
    errors: v.optional(v.array(v.string())),
    reportUrl: v.optional(v.string()),
    reportDocumentId: v.optional(v.id("documents")),
    rank: v.optional(v.number()),
    expressService: v.optional(v.boolean()),
    descriptiveElement: v.optional(v.string()),
    distinctiveElement: v.optional(v.string()),
    nuansReportNumber: v.optional(v.string()),
    suffix: v.optional(v.string()),
    status: v.optional(v.string()),
    registry: v.optional(v.string()),
    requestId: v.optional(v.string()),
    submittedOn: v.optional(v.string()),
    decisionExpectedAtISO: v.optional(v.string()),
    decidedOn: v.optional(v.string()),
    expiresOn: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    receiptOrderNumber: v.optional(v.string()),
    amountPaidCents: v.optional(v.number()),
    distinctiveRationale: v.optional(v.string()),
    similarNamesReviewed: v.optional(v.number()),
    exactMatchesFound: v.optional(v.number()),
    similarNamesNotes: v.optional(v.string()),
    supportingDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "nameSearchItems", args.id, args.societyId);
    if (args.formationRecordId) await getOwned(portableCtx, "formationRecords", args.formationRecordId, args.societyId);
    if (args.reportDocumentId) await getOwned(portableCtx, "documents", args.reportDocumentId, args.societyId);
    for (const documentId of args.supportingDocumentIds ?? []) await getOwned(portableCtx, "documents", documentId, args.societyId);
    return upsertNameSearchItemPortable(portableCtx, args);
  },
});

export const upsertEntityAmendment = authorizedMutation("legalOperations:upsertEntityAmendment", mutation)({
  args: {
    id: v.optional(v.id("entityAmendments")),
    societyId: v.id("societies"),
    status: v.optional(v.string()),
    effectiveDate: v.optional(v.string()),
    entityNameNew: v.optional(v.string()),
    directorsMinimum: v.optional(v.number()),
    directorsMaximum: v.optional(v.number()),
    relatedPrecedentRunId: v.optional(v.id("legalPrecedentRuns")),
    shareClassAmendmentText: v.optional(v.string()),
    jurisdictionNew: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "entityAmendments", args.id, args.societyId);
    if (args.relatedPrecedentRunId) await getOwned(portableCtx, "legalPrecedentRuns", args.relatedPrecedentRunId, args.societyId);
    for (const documentId of args.sourceDocumentIds ?? []) await getOwned(portableCtx, "documents", documentId, args.societyId);
    return upsertEntityAmendmentPortable(portableCtx, args);
  },
});

export const upsertAnnualMaintenanceRecord = authorizedMutation("legalOperations:upsertAnnualMaintenanceRecord", mutation)({
  args: {
    id: v.optional(v.id("annualMaintenanceRecords")),
    societyId: v.id("societies"),
    status: v.optional(v.string()),
    yearFilingFor: v.optional(v.string()),
    lastAgmDate: v.optional(v.string()),
    filingDate: v.optional(v.string()),
    draftFilingDocumentId: v.optional(v.id("documents")),
    signedFilingDocumentId: v.optional(v.id("documents")),
    processedFilingDocumentId: v.optional(v.id("documents")),
    relatedPrecedentRunId: v.optional(v.id("legalPrecedentRuns")),
    filingId: v.optional(v.id("filings")),
    keyVaultItemId: v.optional(v.id("secretVaultItems")),
    templateFilingId: v.optional(v.id("legalTemplates")),
    authorizingPhone: v.optional(v.string()),
    authorizingRoleHolderId: v.optional(v.id("roleHolders")),
    financialStatementsDocumentId: v.optional(v.id("documents")),
    fiscalYearEndDate: v.optional(v.string()),
    incomeTaxReturnDate: v.optional(v.string()),
    annualFinancialStatementType: v.optional(v.string()),
    financialStatementReportDate: v.optional(v.string()),
    financialStatementReportType: v.optional(v.string()),
    auditedFinancialStatements: v.optional(v.boolean()),
    auditedFinancialStatementsNextYear: v.optional(v.boolean()),
    annualFinancialsEngagementLevel: v.optional(v.string()),
    annualFinancialStatementOption: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.id) await getOwned(portableCtx, "annualMaintenanceRecords", args.id, args.societyId);
    for (const documentId of [
      args.draftFilingDocumentId,
      args.signedFilingDocumentId,
      args.processedFilingDocumentId,
      args.financialStatementsDocumentId,
      ...(args.sourceDocumentIds ?? []),
    ]) {
      if (documentId) await getOwned(portableCtx, "documents", documentId, args.societyId);
    }
    if (args.relatedPrecedentRunId) await getOwned(portableCtx, "legalPrecedentRuns", args.relatedPrecedentRunId, args.societyId);
    if (args.filingId) await getOwned(portableCtx, "filings", args.filingId, args.societyId);
    if (args.keyVaultItemId) await getOwned(portableCtx, "secretVaultItems", args.keyVaultItemId, args.societyId);
    if (args.templateFilingId) await getOwned(portableCtx, "legalTemplates", args.templateFilingId, args.societyId);
    if (args.authorizingRoleHolderId) await getOwned(portableCtx, "roleHolders", args.authorizingRoleHolderId, args.societyId);
    return upsertAnnualMaintenanceRecordPortable(portableCtx, args);
  },
});

export const upsertJurisdictionMetadata = authorizedMutation("legalOperations:upsertJurisdictionMetadata", mutation)({
  args: {
    id: v.optional(v.id("jurisdictionMetadata")),
    jurisdiction: v.string(),
    label: v.string(),
    actFormedUnder: v.optional(v.string()),
    nuansJurisdictionNumber: v.optional(v.string()),
    nuansReservationReportTypeId: v.optional(v.string()),
    incorporationServiceEligible: v.optional(v.boolean()),
    sourceOptionId: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertJurisdictionMetadataPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertSupportLog = authorizedMutation("legalOperations:upsertSupportLog", mutation)({
  args: {
    id: v.optional(v.id("supportLogs")),
    societyId: v.optional(v.id("societies")),
    logType: v.string(),
    severity: v.optional(v.string()),
    page: v.optional(v.string()),
    pageLocationUrl: v.optional(v.string()),
    userId: v.optional(v.id("users")),
    relatedUserId: v.optional(v.id("users")),
    relatedEventId: v.optional(v.string()),
    relatedEntityId: v.optional(v.id("societies")),
    relatedSubscriptionId: v.optional(v.string()),
    relatedIncorporationId: v.optional(v.string()),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    detailsHeading: v.optional(v.string()),
    detailsBody: v.optional(v.string()),
    sourceExternalIds: v.optional(v.array(v.string())),
    createdAtISO: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertSupportLogPortable(await toPortableMutationCtx(ctx), args),
});

export const removeFormationRecord = authorizedMutation("legalOperations:removeFormationRecord", mutation)({
  args: { id: v.id("formationRecords") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("formationRecords not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "formationRecords", args.id, candidate.societyId);
    return removeFormationRecordPortable(portableCtx, args);
  },
});

export const removeNameSearchItem = authorizedMutation("legalOperations:removeNameSearchItem", mutation)({
  args: { id: v.id("nameSearchItems") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("nameSearchItems not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "nameSearchItems", args.id, candidate.societyId);
    return removeNameSearchItemPortable(portableCtx, args);
  },
});

export const removeEntityAmendment = authorizedMutation("legalOperations:removeEntityAmendment", mutation)({
  args: { id: v.id("entityAmendments") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("entityAmendments not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "entityAmendments", args.id, candidate.societyId);
    return removeEntityAmendmentPortable(portableCtx, args);
  },
});

export const removeAnnualMaintenanceRecord = authorizedMutation("legalOperations:removeAnnualMaintenanceRecord", mutation)({
  args: { id: v.id("annualMaintenanceRecords") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.id);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("annualMaintenanceRecords not found.");
    await requireSocietyMembership(portableCtx, candidate.societyId);
    await getOwned(portableCtx, "annualMaintenanceRecords", args.id, candidate.societyId);
    return removeAnnualMaintenanceRecordPortable(portableCtx, args);
  },
});

export const removeJurisdictionMetadata = authorizedMutation("legalOperations:removeJurisdictionMetadata", mutation)({
  args: { id: v.id("jurisdictionMetadata") },
  returns: v.any(),
  handler: async (ctx, args) => removeJurisdictionMetadataPortable(await toPortableMutationCtx(ctx), args),
});

export const removeSupportLog = authorizedMutation("legalOperations:removeSupportLog", mutation)({
  args: { id: v.id("supportLogs") },
  returns: v.any(),
  handler: async (ctx, args) => removeSupportLogPortable(await toPortableMutationCtx(ctx), args),
});
