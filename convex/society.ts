import { privacyAssessmentValidators } from "./lib/privacyValidators";
import { naicsSectorValidator } from "./lib/naics";
import { normalizeAddressText } from "../shared/structuredAddress";
import { readOnboardingAnswersJson, validateInitialOrganizationProfile } from "../shared/onboarding";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { entitySetupFields, validateEntitySetup, validateFormationEvidence, certificateAnniversaryDate, validateArticlesProvisions } from "../shared/entitySetup";
import { validateWorkspaceLegalIdentity, validateWorkspaceLegalIdentityUpdate } from "../shared/organizationDomain";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { integrationSettingsValidator } from "./lib/integrationSettings";
import { invoiceBrandValidator } from "./tables/invoices";
import { disabledModulesValidator } from "./lib/moduleSettings";
import { assertAllowedOption } from "./lib/orgHubOptions";
import { seedSociety } from "./seedRecordTableMetadata";
import { seedDocumentPacketsForEntityHelper } from "./legalOperations";
import {
  DEFAULT_HOME_JURISDICTION_CODE,
  workspaceOnboardingWorkflowConfig,
  buildWorkspaceOnboardingNodes,
  buildWorkspaceOnboardingTasks,
} from "../shared/jurisdictionWorkspace";
import {
  setLogoInvertInDarkModePortable,
  setWorkspaceBrandPortable,
  updateModulesPortable,
  cloneSocietyPortable,
  updateComplianceSettingsPortable,
  updateInventorySettingsPortable,
  updateNotificationSettingsPortable,
  updateIntegrationSettingsPortable,
  getPortable,
  listPortable,
  getByIdPortable,
  setLogoPortable,
  clearLogoPortable,
  setDarkLogoPortable,
  clearDarkLogoPortable,
  setLetterheadPortable,
  clearLetterheadPortable,
  seedNewSocietyOwnerPortable,
  assertWorkspaceCreator,
} from "../shared/functions/society";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { ensureNewWorkspaceStoragePolicy } from "../shared/workspaceStoragePolicy";
import { linkGoverningDocumentPortable } from "../shared/functions/governingDocuments";
import {
  recordPrivacyReviewPortable,
  setGoverningDocumentEvidencePortable,
  verifyGoverningDocumentCurrentPortable,
} from "../shared/functions/governingDocumentEvidence";
import { createWorkspacePortable } from "../shared/functions/societyCreate";
import { installInitialInvoiceTemplate } from "./lib/initialInvoiceTemplate";
import { buildConvexCapabilities } from "./providers/capabilities";
import { getOwned, requireAuthenticated, requireSocietyMembership } from "../shared/functions/access";
import { PORTABLE_ACCESS_ENFORCEMENT } from "../shared/portable/define";

export const get = authorizedQuery("society:get", query)({
  args: {},
  returns: v.any(),
  handler: async (ctx) => getPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), {}),
});

export const list = authorizedQuery("society:list", query)({
  args: {},
  returns: v.any(),
  handler: async (ctx) => listPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx))),
});

export const getById = authorizedQuery("society:getById", query)({
  args: { id: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => getByIdPortable(await toPortableQueryCtx(ctx, buildConvexCapabilities(ctx)), args),
});

const withStorageCaps = async (ctx) => await toPortableMutationCtx(ctx, buildConvexCapabilities(ctx));

export const setLogo = authorizedMutation("society:setLogo", mutation)({
  args: { societyId: v.id("societies"), storageId: v.id("_storage") },
  returns: v.id("societies"),
  handler: async (ctx, args) => setLogoPortable(await withStorageCaps(ctx), args),
});

export const clearLogo = authorizedMutation("society:clearLogo", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.id("societies"),
  handler: async (ctx, args) => clearLogoPortable(await withStorageCaps(ctx), args),
});

export const setDarkLogo = authorizedMutation("society:setDarkLogo", mutation)({
  args: { societyId: v.id("societies"), storageId: v.id("_storage") },
  returns: v.id("societies"),
  handler: async (ctx, args) => setDarkLogoPortable(await withStorageCaps(ctx), args),
});

export const clearDarkLogo = authorizedMutation("society:clearDarkLogo", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.id("societies"),
  handler: async (ctx, args) => clearDarkLogoPortable(await withStorageCaps(ctx), args),
});

export const setLetterhead = authorizedMutation("society:setLetterhead", mutation)({
  args: { societyId: v.id("societies"), storageId: v.id("_storage") },
  returns: v.id("societies"),
  handler: async (ctx, args) => setLetterheadPortable(await withStorageCaps(ctx), args),
});

export const clearLetterhead = authorizedMutation("society:clearLetterhead", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.id("societies"),
  handler: async (ctx, args) => clearLetterheadPortable(await withStorageCaps(ctx), args),
});

export const setLogoInvertInDarkMode = authorizedMutation("society:setLogoInvertInDarkMode", mutation)({
  args: {
    societyId: v.id("societies"),
    invert: v.boolean(),
  },
  returns: v.id("societies"),
  handler: async (ctx, args) => setLogoInvertInDarkModePortable(await toPortableMutationCtx(ctx), args),
});

export const setWorkspaceBrand = authorizedMutation("society:setWorkspaceBrand", mutation)({
  args: {
    societyId: v.id("societies"),
    brand: v.union(invoiceBrandValidator, v.null()),
    useAccent: v.boolean(),
  },
  returns: v.id("societies"),
  handler: async (ctx, args) => setWorkspaceBrandPortable(await toPortableMutationCtx(ctx), args),
});

/** Society fields `upsert` removes when sent as null. */
const CLEARABLE_SOCIETY_FIELDS = ["articlesMinDirectors", "articlesMaxDirectors", "articlesSourceDocumentId"] as const;

function withoutNulls<T extends Record<string, unknown>>(value: T): { [K in keyof T]: Exclude<T[K], null> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null)) as { [K in keyof T]: Exclude<T[K], null> };
}

export const upsert = authorizedMutation("society:upsert", mutation)({
  args: {
    id: v.optional(v.id("societies")),
    name: v.string(),
    incorporationNumber: v.optional(v.string()),
    incorporationDate: v.optional(v.string()),
    fiscalYearEnd: v.optional(v.string()),
    jurisdictionCode: v.optional(v.string()),
    homeJurisdictionCode: v.optional(v.string()),
    primaryRegistrationId: v.optional(v.id("organizationRegistrations")),
    anniversaryDate: v.optional(v.string()),
    corporationKeyVaultItemId: v.optional(v.id("secretVaultItems")),
    entityType: v.optional(v.string()),
    legalSubtype: v.optional(v.string()),
    formationStatus: v.optional(v.string()),
    certificateEvidenceDocumentId: v.optional(v.id("documents")),
    certificateReference: v.optional(v.string()),
    certificateDate: v.optional(v.string()),
    craBnStatus: v.optional(v.string()),
    craRcStatus: v.optional(v.string()),
    gstHstStatus: v.optional(v.string()),
    payrollStatus: v.optional(v.string()),
    charityStatus: v.optional(v.string()),
    taxStatusEvidence: v.optional(v.string()),
    annualReferenceDate: v.optional(v.string()),
    annualMeetingDate: v.optional(v.string()),
    agmExtensionDate: v.optional(v.string()),
    agmExtensionEvidence: v.optional(v.string()),
    iscAwarenessDate: v.optional(v.string()),
    iscRegisterEntryDate: v.optional(v.string()),
    transparencyAwarenessDate: v.optional(v.string()),
    transparencyEntryDate: v.optional(v.string()),
    transparencyCessationEntryDate: v.optional(v.string()),
    annualMeetingYear: v.optional(v.number()),
    actFormedUnder: v.optional(v.string()),
    officialEmail: v.optional(v.string()),
    numbered: v.optional(v.boolean()),
    distributing: v.optional(v.boolean()),
    solicitingPublicBenefit: v.optional(v.boolean()),
    organizationStatus: v.optional(v.string()),
    archivedAtISO: v.optional(v.string()),
    removedAtISO: v.optional(v.string()),
    continuanceDate: v.optional(v.string()),
    amalgamationDate: v.optional(v.string()),
    naicsCode: v.optional(v.string()),
    naicsSector: naicsSectorValidator,
    niceClassification: v.optional(v.string()),
    isCharity: v.boolean(),
    isMemberFunded: v.boolean(),
    registeredOfficeAddress: v.optional(v.string()),
    mailingAddress: v.optional(v.string()),
    purposes: v.optional(v.string()),
    privacyOfficerName: v.optional(v.string()),
    privacyOfficerEmail: v.optional(v.string()),
    privacyProgramStatus: v.optional(v.string()),
    privacyProgramReviewedAtISO: v.optional(v.string()),
    privacyProgramNotes: v.optional(v.string()),
    ...privacyAssessmentValidators,
    memberDataAccessStatus: v.optional(v.string()),
    memberDataGapDocumented: v.optional(v.boolean()),
    memberDataAccessReviewedAtISO: v.optional(v.string()),
    memberDataAccessNotes: v.optional(v.string()),
    boardCadence: v.optional(v.string()),
    boardCadenceDayOfWeek: v.optional(v.string()),
    boardCadenceTime: v.optional(v.string()),
    boardCadenceNotes: v.optional(v.string()),
    publicSlug: v.optional(v.string()),
    publicSummary: v.optional(v.string()),
    publicContactEmail: v.optional(v.string()),
    publicIntakePrivacyNotice: v.optional(v.string()),
    publicTransparencyEnabled: v.optional(v.boolean()),
    publicShowBoard: v.optional(v.boolean()),
    publicShowBylaws: v.optional(v.boolean()),
    publicShowFinancials: v.optional(v.boolean()),
    publicVolunteerIntakeEnabled: v.optional(v.boolean()),
    publicGrantIntakeEnabled: v.optional(v.boolean()),
    demoMode: v.optional(v.boolean()),
    // null clears a recorded limit or source document (an omitted field is unchanged).
    articlesMinDirectors: v.optional(v.union(v.number(), v.null())),
    articlesMaxDirectors: v.optional(v.union(v.number(), v.null())),
    articlesShareTransferRestrictions: v.optional(v.string()),
    articlesBusinessRestrictions: v.optional(v.string()),
    articlesOtherProvisions: v.optional(v.string()),
    articlesSourceDocumentId: v.optional(v.union(v.id("documents"), v.null())),
  },
  returns: v.any(),
  // Patch semantics: a field the caller leaves out keeps its stored value, so
  // pages that save a few fields (Privacy, Transparency, setup) never clear
  // the rest. Derived fields are written only when they have a value.
  handler: async (ctx, args) => {
    const { id, ...input } = args;
    // A field sent as null is removed; one left out keeps its stored value.
    const clearedFields = CLEARABLE_SOCIETY_FIELDS.filter((key) => input[key] === null);
    const rest = withoutNulls(input);
    const cleared = Object.fromEntries(clearedFields.map((key) => [key, undefined]));
    const portable = await toPortableMutationCtx(ctx);
    if (!id && PORTABLE_ACCESS_ENFORCEMENT) requireAuthenticated(portable);
    if (id) {
      await requireSocietyMembership(portable, id);
      if (rest.primaryRegistrationId) {
        await getOwned(
          portable,
          "organizationRegistrations",
          rest.primaryRegistrationId,
          id,
        );
      }
      if (rest.corporationKeyVaultItemId) {
        await getOwned(
          portable,
          "secretVaultItems",
          rest.corporationKeyVaultItemId,
          id,
        );
      }
    }
    const previous = id ? await ctx.db.get(id) : {};
    const formation = { ...previous, ...rest, ...cleared };
    validateEntitySetup(formation);
    validateArticlesProvisions(formation);
    if (rest.articlesSourceDocumentId) await getOwned(portable, "documents", rest.articlesSourceDocumentId, id ?? "");
    const certificate = formation.certificateEvidenceDocumentId ? await getOwned(portable, "documents", formation.certificateEvidenceDocumentId, id ?? "") : undefined;
    const certificateVersions = certificate ? await ctx.db.query("documentVersions").withIndex("by_document", (q) => q.eq("documentId", certificate._id)).collect() : [];
    validateFormationEvidence(formation, id, certificate, certificateVersions);
    validateWorkspaceLegalIdentityUpdate(id ? await ctx.db.get(id) : null, { ...rest, ...(rest.jurisdictionCode ? { homeJurisdictionCode: rest.homeJurisdictionCode ?? rest.jurisdictionCode } : {}) });
    assertAllowedOption("entityTypes", rest.entityType, "Entity type");
    assertAllowedOption("actsFormedUnder", rest.actFormedUnder, "Act formed under");
    assertAllowedOption("organizationStatuses", rest.organizationStatus, "Organization status");
    if (rest.publicSlug) {
      const existing = await ctx.db
        .query("societies")
        .withIndex("by_public_slug", (q) => q.eq("publicSlug", rest.publicSlug))
        .first();
      if (existing && (!id || String(existing._id) !== String(id))) {
        throw new Error("Public slug is already in use by another society.");
      }
    }
    // Convex's patch removes a field set to undefined, so a derived value is
    // only included when it exists.
    const derived = {
      incorporationDate: formation.formationStatus === "incorporated" ? formation.certificateDate : rest.incorporationDate,
      homeJurisdictionCode: rest.homeJurisdictionCode ?? rest.jurisdictionCode,
      anniversaryDate: certificateAnniversaryDate(previous ?? {}, formation),
    };
    const payload = {
      ...rest,
      ...cleared,
      ...Object.fromEntries(Object.entries(derived).filter(([, value]) => value !== undefined)),
      updatedAt: Date.now(),
    };
    if (id) {
      await ctx.db.patch(id, payload);
      return id;
    }
    const newId = await ctx.db.insert("societies", payload);
    await ensureNewWorkspaceStoragePolicy(portable.db, newId, process.env);
    if (rest.primaryRegistrationId) {
      await getOwned(
        portable,
        "organizationRegistrations",
        rest.primaryRegistrationId,
        newId,
      );
    }
    if (rest.corporationKeyVaultItemId) {
      await getOwned(
        portable,
        "secretVaultItems",
        rest.corporationKeyVaultItemId,
        newId,
      );
    }
    // Seed record-table object/field/view metadata for the new society so
    // pages that render record tables (Members, Directors, etc.) render
    // immediately instead of showing a "Metadata not seeded" empty state.
    await seedSociety(ctx, newId);
    // Seed an Owner user so the workspace has an admin actor from the start
    // (matches createWorkspace). Without this the Users page is stranded.
    const ownerEmail = rest.officialEmail || `owner@${rest.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.local`;
    await seedNewSocietyOwnerPortable(portable, {
      societyId: newId,
      placeholderEmail: ownerEmail,
      placeholderDisplayName: rest.privacyOfficerName || "Owner",
      createdAtISO: new Date().toISOString(),
    });
    await installInitialInvoiceTemplate(portable, newId);
    return newId;
  },
});

export const createWorkspace = authorizedMutation("society:createWorkspace", mutation)({
  args: {
    name: v.string(),
    onboardingAnswersJson: v.optional(v.string()),
    incorporationNumber: v.optional(v.string()),
    incorporationDate: v.optional(v.string()),
    fiscalYearEnd: v.optional(v.string()),
    jurisdictionCode: v.optional(v.string()),
    homeJurisdictionCode: v.optional(v.string()),
    anniversaryDate: v.optional(v.string()),
    corporationKeyVaultItemId: v.optional(v.id("secretVaultItems")),
    entityType: v.optional(v.string()),
    legalSubtype: v.optional(v.string()),
    formationStatus: v.optional(v.string()),
    certificateEvidenceDocumentId: v.optional(v.id("documents")),
    certificateReference: v.optional(v.string()),
    certificateDate: v.optional(v.string()),
    craBnStatus: v.optional(v.string()),
    craRcStatus: v.optional(v.string()),
    gstHstStatus: v.optional(v.string()),
    payrollStatus: v.optional(v.string()),
    charityStatus: v.optional(v.string()),
    taxStatusEvidence: v.optional(v.string()),
    annualReferenceDate: v.optional(v.string()),
    annualMeetingDate: v.optional(v.string()),
    agmExtensionDate: v.optional(v.string()),
    agmExtensionEvidence: v.optional(v.string()),
    iscAwarenessDate: v.optional(v.string()),
    iscRegisterEntryDate: v.optional(v.string()),
    transparencyAwarenessDate: v.optional(v.string()),
    transparencyEntryDate: v.optional(v.string()),
    transparencyCessationEntryDate: v.optional(v.string()),
    annualMeetingYear: v.optional(v.number()),
    actFormedUnder: v.optional(v.string()),
    officialEmail: v.optional(v.string()),
    numbered: v.optional(v.boolean()),
    distributing: v.optional(v.boolean()),
    solicitingPublicBenefit: v.optional(v.boolean()),
    organizationStatus: v.optional(v.string()),
    registeredOfficeAddress: v.optional(v.string()),
    mailingAddress: v.optional(v.string()),
    purposes: v.optional(v.string()),
    privacyOfficerName: v.optional(v.string()),
    privacyOfficerEmail: v.optional(v.string()),
    isCharity: v.optional(v.boolean()),
    isMemberFunded: v.optional(v.boolean()),
    actingUserId: v.optional(v.id("users")),
    continuanceDate: v.optional(v.string()),
    amalgamationDate: v.optional(v.string()),
    // Auto-seed the entity's document packet catalog on creation (default true).
    seedDocumentPackets: v.optional(v.boolean()),
  },
  returns: v.object({
    societyId: v.id("societies"),
    workflowId: v.id("workflows"),
    taskIds: v.array(v.id("tasks")),
  }),
  // One handler for hosted Convex and the local runtime (A4); record-table
  // metadata definitions live here, so the wrapper seeds them.
  handler: async (ctx, args) => {
    const portable = await toPortableMutationCtx(ctx);
    const workspace = await createWorkspacePortable(portable, args, {
      seedRecordTableMetadata: (societyId) => seedSociety(ctx, societyId),
    });
    await installInitialInvoiceTemplate(portable, workspace.societyId);
    return workspace;
  },
});

export const updateModules = authorizedMutation("society:updateModules", mutation)({
  args: {
    societyId: v.id("societies"),
    disabledModules: disabledModulesValidator,
  },
  returns: v.any(),
  handler: async (ctx, args) => updateModulesPortable(await toPortableMutationCtx(ctx), args),
});

export const cloneSociety = authorizedMutation("society:cloneSociety", mutation)({
  args: {
    sourceSocietyId: v.id("societies"), newName: v.string(), nowISO: v.string(),
    // Template-clone options (YCN Date_Over_Ride / Multiple_Copy).
    resetEffectiveDatesTo: v.optional(v.string()),
    excludeHoldings: v.optional(v.boolean()),
    excludeSignificantIndividuals: v.optional(v.boolean()),
    excludePeople: v.optional(v.boolean()),
    copies: v.optional(v.number()),
    incorporationNumber: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => cloneSocietyPortable(await toPortableMutationCtx(ctx), args),
});

// YCN-style compliance settings (AGM date + financials-prep waiver). Consumed by
// shared/corporationSettings.ts to derive AGM / annual-report deadlines.
export const updateComplianceSettings = authorizedMutation("society:updateComplianceSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    agmMonth: v.optional(v.number()),
    agmDay: v.optional(v.number()),
    fiscalYearEnd: v.optional(v.string()),
    waivePrepFinancials: v.optional(v.boolean()),
    shortName: v.optional(v.string()),
    primaryContactName: v.optional(v.string()),
    primaryContactPhone: v.optional(v.string()),
    primaryContactEmail: v.optional(v.string()),
    altContactName: v.optional(v.string()),
    altContactPhone: v.optional(v.string()),
    altContactEmail: v.optional(v.string()),
    minuteBookLocation: v.optional(v.string()),
    sealLocation: v.optional(v.string()),
    docPrepLanguage: v.optional(v.string()),
    responsibleLawyer: v.optional(v.string()),
    restrictPeoplePicker: v.optional(v.boolean()),
    includeDocumentIdHeader: v.optional(v.boolean()),
    omitAdoptionClause: v.optional(v.boolean()),
  },
  returns: v.id("societies"),
  handler: async (ctx, args) => updateComplianceSettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const updateInventorySettings = authorizedMutation("society:updateInventorySettings", mutation)({
  args: {
    societyId: v.id("societies"),
    consumableIntakeCountPromptEnabled: v.boolean(),
  },
  returns: v.id("societies"),
  handler: async (ctx, args) => updateInventorySettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const updateNotificationSettings = authorizedMutation("society:updateNotificationSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    // Days dismissed notifications are retained before purge. 0 = keep forever.
    notificationRetentionDays: v.number(),
  },
  returns: v.id("societies"),
  handler: async (ctx, args) => updateNotificationSettingsPortable(await toPortableMutationCtx(ctx), args),
});

function blankToUndefined(value?: string) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

// buildWorkspaceOnboardingNodes now lives in shared/jurisdictionWorkspace so the
// local runtimes create the same workflow shape. Re-exported for existing callers.
export { buildWorkspaceOnboardingNodes };

export { buildWorkspaceOnboardingTasks };
export const updateIntegrationSettings = authorizedMutation("society:updateIntegrationSettings", mutation)({
  args: { societyId: v.id("societies"), integrationSettings: integrationSettingsValidator },
  returns: v.id("societies"),
  handler: async (ctx, args) => updateIntegrationSettingsPortable(await toPortableMutationCtx(ctx), args),
});

/** Link (or unlink, with `documentId: null`) a governing document on the profile. */
export const linkGoverningDocument = authorizedMutation("society:linkGoverningDocument", mutation)({
  args: {
    societyId: v.id("societies"),
    field: v.union(v.literal("constitutionDocId"), v.literal("bylawsDocId")),
    documentId: v.union(v.id("documents"), v.null()),
    updateCategory: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => linkGoverningDocumentPortable(await toPortableMutationCtx(ctx), args),
});

const evidenceField = v.union(v.literal("constitutionDocId"), v.literal("bylawsDocId"), v.literal("privacyPolicyDocId"));

// Where the authoritative copy is held when it isn't uploaded; null clears it.
export const setGoverningDocumentEvidence = authorizedMutation("society:setGoverningDocumentEvidence", mutation)({
  args: {
    societyId: v.id("societies"),
    field: evidenceField,
    evidence: v.union(v.null(), v.object({
      kind: v.union(v.literal("external"), v.literal("physical")),
      reference: v.string(),
      custodian: v.optional(v.string()),
      version: v.optional(v.string()),
      effectiveDate: v.optional(v.string()),
    })),
  },
  returns: v.any(),
  handler: async (ctx, args) => setGoverningDocumentEvidencePortable(await toPortableMutationCtx(ctx), args),
});

// "Verified current as of <date> by <name>", separate from linking the document.
export const verifyGoverningDocumentCurrent = authorizedMutation("society:verifyGoverningDocumentCurrent", mutation)({
  args: {
    societyId: v.id("societies"),
    field: evidenceField,
    verifiedAsOf: v.string(),
    versionReference: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => verifyGoverningDocumentCurrentPortable(await toPortableMutationCtx(ctx), args),
});

// The accountable privacy review attestation (replaces the one-click "Mark reviewed").
export const recordPrivacyReview = authorizedMutation("society:recordPrivacyReview", mutation)({
  args: {
    societyId: v.id("societies"),
    policiesReviewed: v.string(),
    versionOrEffectiveDate: v.optional(v.string()),
    maintainedAt: v.optional(v.string()),
    reviewedOn: v.string(),
    unresolvedFindings: v.optional(v.string()),
    findingsBlocking: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => recordPrivacyReviewPortable(await toPortableMutationCtx(ctx), args),
});
