import { businessEvidenceTables } from "./tables/businessEvidence";
import { payrollRemittanceTables } from "./tables/payrollRemittance";
import { payrollRoeWorkflowTables } from "./tables/payrollRoeWorkflow";
import { payrollRuleTables } from "./tables/payrollRules";
import { payrollTd1Tables } from "./tables/payrollTd1";
import { meetingTranscriptionTables } from "./tables/meetingTranscription";
import { microsoftMeetingTables } from "./tables/microsoftMeetings";
import { privacyAssessmentValidators } from "./lib/privacyValidators";
import { naicsSectorValidator } from "./lib/naics";
import {personHistoryTables} from './tables/personHistory';
import { reviewEvidenceTables } from "./tables/reviewEvidence";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { integrationSettingsValidator } from "./lib/integrationSettings";
import { operativeArticlesValidator } from "./validators/operativeArticles";
import { registrationAttorneyStatusValidator, registrationPortalAccessValidator } from "./validators/organizationRegistration";
import { ycnRegisterTables } from "./tables/ycnRegisters";
import { legalDocsTables } from "./tables/legalDocs";
import { formationTables } from "./tables/formation";
import { platformTables } from "./tables/platform";
import { sharedWorkspaceTables } from "./tables/sharedWorkspaces";
import { accessRequestTables } from "./tables/accessRequests";
import { workspaceTransferTables } from "./tables/workspaceTransfer";
import { documentSyncTables } from "./tables/documentSync";
import { communicationsTables } from "./tables/communications";
import { waveCacheTables } from "./tables/waveCache";
import { transcriptTables } from "./tables/transcripts";
import { meetingSourceTables } from "./tables/meetingSources";
import { volunteerTables } from "./tables/volunteers";
import { filingTables } from "./tables/filings";
import { inventoryTables } from "./tables/inventory";
import { governanceTables } from "./tables/governance";
import { electionsMiscTables } from "./tables/electionsMisc";
import { organizationTaxRegistrationTables } from "./tables/organizationTaxRegistrations";
import { meetingWorkflowTables } from "./tables/meetingWorkflow";
import { recordTableTables } from "./tables/recordTable";
import { accountingTables } from "./tables/accounting";
import { aiTables } from "./tables/ai";
import { peopleTables } from "./tables/people";
import { grantTables } from "./tables/grants";
import { grantDiscoveryTables } from "./tables/grantDiscovery";
import { yearEndTables } from "./tables/yearEnd";
import { documentTables } from "./tables/documents";
import { documentSourceTables } from "./tables/documentSources";
import { assetTables } from "./tables/assets";
import { treasuryTables } from "./tables/treasury";
import { workflowTables } from "./tables/workflows";
import { subscriptionTables } from "./tables/subscriptions";
import { meetingTables } from "./tables/meetings";
import { annualDeadlineEvidenceValidators, complianceTables } from "./tables/compliance";
import { governingDocumentEvidenceValidators } from "./tables/governingDocumentEvidence";
import { policyTables } from "./tables/policies";
import { storageTables } from "./tables/storage";
import { workspaceDeletionTables } from "./tables/workspaceDeletion";
import { pathwayTables } from "./tables/pathways";

import { offlineMeetingTables } from "./tables/offlineMeetings";
import { gapTables } from "./tables/gaps";
import { intakeTables } from "./tables/intake";
import { agreementTables } from "./tables/agreements";
import { financeWorkflowTables } from "./tables/financeWorkflows";
import { financeTagTables } from "./tables/financeTags";
import { invoiceBrandValidator, invoiceTables } from "./tables/invoices";
import { commerceReportTables } from "./tables/commerceReports";
import { invoicePreferenceTables } from "./tables/invoicePreferences";
import { billingDocumentTables } from "./tables/billingDocuments";
import { billingAutomationTables } from "./tables/billingAutomation";
import { billTables } from "./tables/bills";
import { salesTaxTables } from "./tables/salesTax";
import { businessRegisterTables } from "./tables/businessRegisters";
import { expensePolicyTables } from "./tables/expensePolicies";
import { bankingTables } from "./tables/banking";
import { receiptCaptureTables } from "./tables/receiptCapture";
import { costPlanningTables } from "./tables/costPlanning";
import { payrollCalculationTables } from "./tables/payrollCalculation";
import { payrollLeaveTables } from "./tables/payrollLeave";
import { agentConnectorTables } from "./tables/agentConnectors";
import { mcpOAuthTables } from "./tables/mcpOAuth";

import { procurementTables } from "./tables/procurement";
import { procurementAnalyticsTables } from "./tables/procurementAnalytics";
import { taskAttachmentTables } from "./tables/taskAttachments";
import { listViewTables } from "./tables/listViews";
import { payStatementTables } from "./tables/payStatements";
import { payrollSelfServiceTables } from "./tables/payrollSelfService";
import { payableTables } from "./tables/payables";
import { paymentRecordTables } from "./tables/paymentRecords";
import { fundAccountingTables } from "./tables/fundAccounting";
import { ledgerChangeTables } from "./tables/ledgerChanges";
import { yearEndCloseTables } from "./tables/yearEndClose";
import { financeImportTables } from "./tables/financeImports";
import { onlinePaymentTables } from "./tables/onlinePayments";
import { paymentBatchTables } from "./tables/paymentBatches";
import { recurringScheduleTables } from "./tables/recurringSchedules";

export default defineSchema({
  workspaceMfaPolicies: defineTable({
    societyId: v.id("societies"),
    policy: v.union(v.literal("optional"), v.literal("owners-admins"), v.literal("everyone")),
  }).index("by_society", ["societyId"]),
  clerkMfaSessions: defineTable({
    issuer: v.string(),
    subject: v.string(),
    sessionId: v.string(),
    expiresAt: v.number(),
  }).index("by_issuer_subject_sessionId", ["issuer", "subject", "sessionId"])
    .index("by_expiresAt", ["expiresAt"]),
  authEmailOutbox: defineTable({
    to: v.string(), subject: v.string(), text: v.optional(v.string()), html: v.optional(v.string()), tag: v.string(),
    status: v.union(v.literal("queued"), v.literal("sending"), v.literal("accepted"), v.literal("failed")),
    attempts: v.number(), sendingAtMs: v.optional(v.number()), createdAtMs: v.number(), expiresAtMs: v.number(), error: v.optional(v.string()),
    provider: v.optional(v.string()), acceptedAtMs: v.optional(v.number()),
  }).index("by_recipient_createdAtMs", ["to", "createdAtMs"]),
  ...meetingTranscriptionTables,
  ...grantDiscoveryTables,
  ...microsoftMeetingTables,
  ...workspaceTransferTables,
  ...workspaceDeletionTables,
  ...procurementTables,
  ...procurementAnalyticsTables,
  ...taskAttachmentTables,
  ...listViewTables,
  ...payStatementTables,
  ...payrollSelfServiceTables,
  ...fundAccountingTables,
  ...payableTables,
  ...paymentRecordTables,
  ...ledgerChangeTables,
  ...yearEndCloseTables,
  ...financeImportTables,
  ...onlinePaymentTables,
  ...paymentBatchTables,
  ...recurringScheduleTables,
  developmentAuthEmails: defineTable({
    to: v.string(), subject: v.string(), text: v.string(),
    tag: v.union(v.literal("auth-verify-email"), v.literal("auth-reset-password")),
    createdAtMs: v.number(), expiresAtMs: v.number(),
  }).index("by_createdAtMs", ["createdAtMs"]),
  ...meetingSourceTables,
  ...reviewEvidenceTables,
  ...personHistoryTables,
  ...offlineMeetingTables,
  ...pathwayTables,
  ...intakeTables,
  ...financeWorkflowTables,
  ...financeTagTables,
  ...invoiceTables,
  ...invoicePreferenceTables,
  ...commerceReportTables,
  ...billingDocumentTables,
  ...billingAutomationTables,
  ...billTables,
  ...salesTaxTables,
  ...businessRegisterTables,
  ...expensePolicyTables,
  ...bankingTables,
  ...receiptCaptureTables,
  ...costPlanningTables,
  ...payrollCalculationTables,
  ...payrollLeaveTables,
  ...payrollRemittanceTables,
  ...payrollRoeWorkflowTables,
  ...payrollRuleTables,
  ...payrollTd1Tables,
  ...agentConnectorTables,
  ...mcpOAuthTables,
  ...businessEvidenceTables,
  societies: defineTable({
    accessRecoveryRequired: v.optional(v.boolean()),
    // shared/meetingRecordingStorage.ts: "keep" (absent) or "transcripts_only".
    meetingRecordingPreference: v.optional(v.union(v.literal("keep"), v.literal("transcripts_only"))),
    onboardingAnswersJson: v.optional(v.string()),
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
    postIncorporationEvidence: v.optional(v.array(v.object({
      stepKey: v.string(), stage: v.string(), documentId: v.optional(v.id("documents")),
      confirmationNumber: v.optional(v.string()), notes: v.optional(v.string()),
      recordedAtISO: v.string(), recordedByUserId: v.optional(v.id("users")),
    }))),
    // Organization setup: "Doesn't apply to us" / "Remind me later" per step,
    // and the filing recorded with "I've filed it".
    setupStepDecisions: v.optional(v.array(v.object({
      stepKey: v.string(), decision: v.string(), reason: v.optional(v.string()),
      decidedAtISO: v.string(), decidedByUserId: v.optional(v.id("users")),
    }))),
    filingSubmittedAtISO: v.optional(v.string()),
    filingReference: v.optional(v.string()),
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
    // Set while a workspace transfer is still copying this society in; nobody
    // can be bound to it and scheduled jobs skip it until finalize clears it.
    transferQuarantinedAtISO: v.optional(v.string()),
    // Set when an Owner asks to delete the workspace (convex/workspaceDeletion.ts):
    // from then on nobody can open it, and after purgeAfterISO everything it
    // holds is removed. Restoring clears all three.
    deletionRequestedAtISO: v.optional(v.string()),
    deletionRequestedByUserId: v.optional(v.id("users")),
    purgeAfterISO: v.optional(v.string()),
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
    bylawsDocId: v.optional(v.id("documents")),
    constitutionDocId: v.optional(v.id("documents")),
    privacyPolicyDocId: v.optional(v.id("documents")),
    privacyOfficerName: v.optional(v.string()),
    privacyOfficerEmail: v.optional(v.string()),
    privacyProgramStatus: v.optional(v.string()), // Unknown | Documented | Needs review | Not started
    privacyProgramReviewedAtISO: v.optional(v.string()),
    privacyProgramNotes: v.optional(v.string()),
    ...governingDocumentEvidenceValidators,
    ...privacyAssessmentValidators,
    memberDataAccessStatus: v.optional(v.string()), // Unknown | Society-controlled | Partially available | Institution-held | Not applicable
    memberDataGapDocumented: v.optional(v.boolean()),
    memberDataAccessReviewedAtISO: v.optional(v.string()),
    memberDataAccessNotes: v.optional(v.string()),
    boardCadence: v.optional(v.string()),
    boardCadenceDayOfWeek: v.optional(v.string()),
    boardCadenceTime: v.optional(v.string()),
    boardCadenceNotes: v.optional(v.string()),
    logoStorageId: v.optional(v.id("_storage")),
    logoDarkStorageId: v.optional(v.id("_storage")),
    logoInvertInDarkMode: v.optional(v.boolean()),
    workspaceBrand: v.optional(invoiceBrandValidator),
    workspaceBrandUseAccent: v.optional(v.boolean()),
    letterheadStorageId: v.optional(v.id("_storage")),
    publicSlug: v.optional(v.string()),
    // Opaque token for the read-only outbound iCalendar feed (export_ics).
    // Present once the user enables the subscribe URL; the token is the bearer.
    calendarFeedToken: v.optional(v.string()),
    publicSummary: v.optional(v.string()),
    publicContactEmail: v.optional(v.string()),
    // Shown on public volunteer / funding forms; falls back to the reviewed
    // default notice when unset.
    publicIntakePrivacyNotice: v.optional(v.string()),
    publicTransparencyEnabled: v.optional(v.boolean()),
    publicShowBoard: v.optional(v.boolean()),
    publicShowBylaws: v.optional(v.boolean()),
    publicShowFinancials: v.optional(v.boolean()),
    publicVolunteerIntakeEnabled: v.optional(v.boolean()),
    publicGrantIntakeEnabled: v.optional(v.boolean()),
    disabledModules: v.optional(v.array(v.string())),
    consumableIntakeCountPromptEnabled: v.optional(v.boolean()),
    // Days a dismissed notification is kept before the daily purge deletes it.
    // Undefined = use the default (30). 0 = keep forever (never auto-delete).
    notificationRetentionDays: v.optional(v.number()),
    integrationSettings: v.optional(integrationSettingsValidator),
    demoMode: v.optional(v.boolean()),
    // YCN-style compliance settings consumed by shared/corporationSettings.ts to
    // derive AGM / annual-report deadlines. Optional and additive.
    agmMonth: v.optional(v.number()),
    agmDay: v.optional(v.number()),
    waivePrepFinancials: v.optional(v.boolean()),
    // Reviewed annual-deadline evidence read by shared/annualGovernanceEvidence.ts.
    // Written through corporationSettings:* mutations; optional and additive.
    ...annualDeadlineEvidenceValidators,
    // Current short/defined-term name ("the Company"). Effective-dated history
    // lives in societyNameHistory; this is the current convenience value.
    shortName: v.optional(v.string()),
    // YCN Corporation_Settings — records-manager contacts + physical record
    // locations + document-prep preferences.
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
    // YCN FMT_Page_DOC_ID: stamp a deterministic document id atop generated docs.
    includeDocumentIdHeader: v.optional(v.boolean()),
    // YCN FMT_Para_Undersigned off-switch: omit the adoption clause above the signatures.
    omitAdoptionClause: v.optional(v.boolean()),
    // BC company only: which articles were adopted (Table 1 version or custom),
    // custom Parts and article overrides. See shared/operativeArticles.ts.
    operativeArticles: v.optional(operativeArticlesValidator),
    // Articles as filed with the registry (federal Form 1 or the BC
    // equivalent), read from the source document named below.
    articlesMinDirectors: v.optional(v.number()),
    articlesMaxDirectors: v.optional(v.number()),
    articlesShareTransferRestrictions: v.optional(v.string()),
    articlesBusinessRestrictions: v.optional(v.string()),
    articlesOtherProvisions: v.optional(v.string()),
    articlesSourceDocumentId: v.optional(v.id("documents")),
    updatedAt: v.number(),
  })
    .index("by_public_slug", ["publicSlug"])
    .index("by_calendar_feed_token", ["calendarFeedToken"]),

  organizationAddresses: defineTable({
    societyId: v.id("societies"),
    type: v.string(), // registered_office | records_office | head_office_mailing | head_office_delivery | mailing | physical | other
    status: v.string(), // current | past | proposed
    effectiveFrom: v.optional(v.string()),
    effectiveTo: v.optional(v.string()),
    street: v.string(),
    unit: v.optional(v.string()),
    city: v.string(),
    provinceState: v.optional(v.string()),
    postalCode: v.optional(v.string()),
    country: v.string(),
    // YCN BUS_ADDRESS: a business/operating address (type "business_address")
    // may carry named contacts (name + role) and free-form address lines.
    contacts: v.optional(v.array(v.object({ name: v.string(), role: v.optional(v.string()) }))),
    freeformLines: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_type", ["societyId", "type"])
    .index("by_society_status", ["societyId", "status"]),

  organizationRegistrations: defineTable({
    societyId: v.id("societies"),
    corporationClass: v.optional(v.string()),
    licenceEvidenceDocumentId: v.optional(v.id("documents")),
    registrationType: v.optional(v.string()), // home | extra_provincial | business_name | branch | licence | deregistered
    jurisdiction: v.string(),
    homeJurisdiction: v.optional(v.string()),
    assumedName: v.optional(v.string()),
    registrationNumber: v.optional(v.string()),
    registrationDate: v.optional(v.string()),
    activityCommencementDate: v.optional(v.string()),
    deRegistrationDate: v.optional(v.string()),
    nuansNumber: v.optional(v.string()),
    officialEmail: v.optional(v.string()),
    annualReturnDueDate: v.optional(v.string()),
    lastAnnualReturnFiledDate: v.optional(v.string()),
    registryProfileReportDate: v.optional(v.string()),
    registryPortalKey: v.optional(v.string()),
    profileReportDocumentId: v.optional(v.id("documents")),
    companyKeyVaultItemId: v.optional(v.id("secretVaultItems")),
    agentForServiceName: v.optional(v.string()),
    agentForServiceAddress: v.optional(v.string()),
    principalOfficeAddress: v.optional(v.string()),
    representativeIds: v.array(v.string()),
    status: v.string(), // active | inactive | pending | needs_review
    // Registry time of registration, in the registry's local time ("HH:mm")
    // and its IANA zone (e.g. "America/Vancouver").
    registrationTime: v.optional(v.string()),
    registrationTimeZone: v.optional(v.string()),
    // The entity's number and name in its home jurisdiction, as shown on an
    // extra-provincial registration.
    homeCorporationNumber: v.optional(v.string()),
    nameInHomeJurisdiction: v.optional(v.string()),
    attorneyStatus: v.optional(registrationAttorneyStatusValidator),
    attorneyNotRequiredReason: v.optional(v.string()),
    reminderEmailsSubscribed: v.optional(v.boolean()),
    publicRecordUrl: v.optional(v.string()),
    certificateDocumentId: v.optional(v.id("documents")),
    // Who holds registry portal access (Online Filing Centre, BC Registry).
    portalAccess: v.optional(v.array(registrationPortalAccessValidator)),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"]),

  organizationIdentifiers: defineTable({
    societyId: v.id("societies"),
    kind: v.string(), // charity_number | business_number | gst | payroll | registry_account | other
    number: v.string(),
    jurisdiction: v.optional(v.string()),
    foreignJurisdiction: v.optional(v.string()),
    registeredAt: v.optional(v.string()),
    status: v.string(), // active | inactive | needs_review
    accessLevel: v.string(), // internal | restricted
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_kind", ["societyId", "kind"])
    .index("by_society_status", ["societyId", "status"]),

  roleHolders: defineTable({
    societyId: v.id("societies"),
    roleType: v.string(), // director | officer | member | incorporator | attorney_for_service | authorized_representative | controller | other
    status: v.string(), // current | proposed | former | needs_review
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
    citizenshipCountries: v.array(v.string()),
    taxResidenceCountries: v.array(v.string()),
    nonNaturalPerson: v.optional(v.boolean()),
    nonNaturalPersonType: v.optional(v.string()),
    nonNaturalJurisdiction: v.optional(v.string()),
    natureOfControl: v.optional(v.string()),
    authorizedRepresentative: v.optional(v.boolean()),
    relatedRoleHolderId: v.optional(v.id("roleHolders")),
    relatedShareholderIds: v.array(v.string()),
    controllingIndividualIds: v.array(v.string()),
    extraProvincialRegistrationId: v.optional(v.id("organizationRegistrations")),
    sourceDocumentIds: v.array(v.id("documents")),
    sourceExternalIds: v.array(v.string()),
    notes: v.optional(v.string()),
    // Transparency-register fields for roleType 'controller' (significant
    // individuals), read by convex/registerHistory.ts significantIndividualsAsOf.
    significanceReason: v.optional(v.string()),
    taxResidentHomeJurisdiction: v.optional(v.string()), // yes | no | unknown
    // Structured transparency particulars (BCA s. 119.2 (2) (b), s. 119.11 categories).
    canadianStatus: v.optional(v.string()), // citizen | permanent_resident | neither | unknown
    significanceBases: v.optional(v.array(v.string())), // shared/significantIndividuals.ts SIGNIFICANCE_BASIS_OPTIONS
    // Link to the cross-tenant people directory (YCN ENT_PEOPLE.GLOB_ID) and
    // concurrent extra officer titles (YCN OFFICER PRES/SECR/OTHER).
    directoryPersonId: v.optional(v.id("peopleDirectory")),
    additionalOfficerTitles: v.optional(v.array(v.string())),
    // YCN ENT_PEOPLE.GENDER (M | F | X). Read by the NLG grammar engine
    // (shared/societyRenderContext.ts toActor) to pick pronouns in generated
    // documents; pronouns, when stated, override the gender-derived default.
    gender: v.optional(v.string()),
    pronouns: v.optional(v.string()), // e.g. "he/him", "she/her", "they/them", "xe/xir"
    // Bitemporal "current version began" stamps (shared/roleHolderHistory.ts).
    // The live row is always the open version; prior versions live in
    // roleHolderRevisions. enteredByUserId is client-asserted (no backend auth).
    enteredAtISO: v.optional(v.string()),
    enteredByUserId: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_role", ["societyId", "roleType"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_directory_person", ["directoryPersonId"]),

  // Append-only edit history for roleHolders: each row is a closed (superseded)
  // prior version. The live roleHolders row stays the current version, so reads
  // of the register are unchanged. Logic: shared/roleHolderHistory.ts.
  roleHolderRevisions: defineTable({
    societyId: v.id("societies"),
    roleHolderId: v.id("roleHolders"),
    dataJson: v.string(), // snapshot of the tracked fields at this version
    enteredAtISO: v.string(),
    enteredByUserId: v.optional(v.string()),
    supersededAtISO: v.string(),
    supersededByUserId: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_role_holder", ["roleHolderId"]),

  rightsClasses: defineTable({
    societyId: v.id("societies"),
    className: v.string(),
    classType: v.string(), // membership | voting | non_voting | unit | share | other
    status: v.string(), // active | proposed | inactive | needs_review
    // YCN SHR_SINGLE: hand-authored singular display form ("Common Share") for NLG.
    singularForm: v.optional(v.string()),
    idPrefix: v.optional(v.string()),
    highestAssignedNumber: v.optional(v.number()),
    votingRights: v.optional(v.string()),
    // YCN "Register - Shares" VOTING multiplier: numeric votes per share (e.g. 10
    // or 1). Drives the voting-power roll-up; falls back to inference from the
    // votingRights free text when unset.
    votesPerShare: v.optional(v.number()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    conditionsToHold: v.optional(v.string()),
    conditionsToTransfer: v.optional(v.string()),
    conditionsForRemoval: v.optional(v.string()),
    otherProvisions: v.optional(v.string()),
    // Structured summary of the articles' special rights and restrictions.
    // The free-text fields above stay authoritative. Logic: shared/equityLedger.ts.
    parValueCents: v.optional(v.number()), // absent = shares without par value
    maxAuthorized: v.optional(v.number()), // absent = no maximum
    dividendEntitlement: v.optional(v.string()), // discretionary_by_class | fixed_rate | cumulative_fixed | participating
    dividendRateBps: v.optional(v.number()),
    redemption: v.optional(v.object({
      byCompany: v.boolean(),
      byHolder: v.boolean(),
      priceCents: v.optional(v.number()),
      includesDeclaredUnpaid: v.optional(v.boolean()),
      minNoticeDays: v.optional(v.number()),
      nonProRataPermitted: v.optional(v.boolean()),
    })),
    liquidationRank: v.optional(v.number()), // 1 = paid first; equal numbers rank equally
    preEmptiveRights: v.optional(v.boolean()),
    articlesPart: v.optional(v.string()),
    singularDescription: v.optional(v.string()),
    pluralDescription: v.optional(v.string()),
    sourceDocumentIds: v.array(v.id("documents")),
    sourceExternalIds: v.array(v.string()),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"]),

  rightsholdingTransfers: defineTable({
    societyId: v.id("societies"),
    transferType: v.string(), // issuance | transfer | redemption | cancellation | adjustment | other
    status: v.string(), // draft | posted | void | needs_review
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
    sequence: v.optional(v.number()), // same-day order (lower first)
    fullyPaidConfirmedAt: v.optional(v.string()), // issuance: directors confirmed fully paid
    directorConsentDocumentId: v.optional(v.id("documents")), // transfer: directors' consent
    directorConsentResolutionId: v.optional(v.id("writtenResolutions")),
    redemptionNoticeDate: v.optional(v.string()),
    redemptionNoticeWaivedOn: v.optional(v.string()),
    solvencyConfirmedAt: v.optional(v.string()), // redemption: solvency confirmation date
    solvencyBasis: v.optional(v.string()),
    sourceDocumentIds: v.array(v.id("documents")),
    sourceExternalIds: v.array(v.string()),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "transferDate"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_society_class", ["societyId", "rightsClassId"])
    .index("by_class", ["rightsClassId"]),

  rightsHoldings: defineTable({
    societyId: v.id("societies"),
    rightsClassId: v.id("rightsClasses"),
    holderRoleHolderId: v.optional(v.id("roleHolders")),
    holderKey: v.string(),
    quantity: v.number(),
    status: v.string(), // current | zeroed | needs_review
    lastTransactionId: v.optional(v.id("rightsholdingTransfers")),
    sourceDocumentIds: v.array(v.id("documents")),
    sourceExternalIds: v.array(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_class", ["societyId", "rightsClassId"])
    .index("by_class", ["rightsClassId"])
    .index("by_society_holder", ["societyId", "holderKey"]),

  // legalDocs — extracted to convex/tables/legalDocs.ts
  ...legalDocsTables,

  // formation — extracted to convex/tables/formation.ts
  ...formationTables,

  // platform — extracted to convex/tables/platform.ts
  ...platformTables,
  ...sharedWorkspaceTables,
  ...accessRequestTables,

  // documentSync — extracted to convex/tables/documentSync.ts
  ...documentSyncTables,

  // communications — extracted to convex/tables/communications.ts
  ...communicationsTables,

  // waveCache — extracted to convex/tables/waveCache.ts
  ...waveCacheTables,

  // Accounting & budgeting — extracted to convex/tables/accounting.ts
  ...accountingTables,

  // treasury — extracted to convex/tables/treasury.ts
  ...treasuryTables,

  // AI agent / chat / provider tables (agent runs, audit events, skills, logic functions, chat threads, messages, tool drafts, provider settings, model cache), extracted from convex/schema — extracted to convex/tables/ai.ts
  ...aiTables,

  recordLayouts: defineTable({
    societyId: v.id("societies"),
    scopeKey: v.string(),
    layoutJson: v.string(),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_scope", ["societyId", "scopeKey"]),

  // workflows — extracted to convex/tables/workflows.ts
  ...workflowTables,

  // subscriptions / funding — extracted to convex/tables/subscriptions.ts
  ...subscriptionTables,

  // transcripts — extracted to convex/tables/transcripts.ts
  ...transcriptTables,

  ...peopleTables,

  // volunteers — extracted to convex/tables/volunteers.ts
  ...volunteerTables,

  ...meetingTables,

  // filings — extracted to convex/tables/filings.ts
  ...filingTables,

  ...grantTables,
  ...yearEndTables,

  // compliance — extracted to convex/tables/compliance.ts
  ...complianceTables,

  // Document tables (documents, meeting materials, document comments, publications), extracted from convex/schema — extracted to convex/tables/documents.ts
  ...documentTables,
  ...documentSourceTables,

  // policies / bylaws — extracted to convex/tables/policies.ts
  ...policyTables,

  // Asset tables (assets, asset events, maintenance, verification runs/items, receipt links), extracted from convex/schema — extracted to convex/tables/assets.ts
  ...assetTables,

  // inventory — extracted to convex/tables/inventory.ts
  ...inventoryTables,

  ...storageTables,

  // governance — extracted to convex/tables/governance.ts
  ...governanceTables,

  // electionsMisc — extracted to convex/tables/electionsMisc.ts
  ...electionsMiscTables,
  ...organizationTaxRegistrationTables,

  ...meetingWorkflowTables,

  // =========================================================================
  // Record Table metadata — Twenty-style architecture.
  //
  // These four tables power the generic RecordTable. An "Object" (members,
  // directors, filings, …) has "Fields", and a "View" defines how that object
  // is rendered (columns, sort, filters). Columns are ViewFields that
  // reference a FieldMetadata row — so every cell in every table knows its
  // field type at runtime and can be dispatched to the right renderer.
  // =========================================================================

  // Record Table metadata — extracted to convex/tables/recordTable.ts
  ...recordTableTables,

  // --- YCN-derived registers — extracted to convex/tables/ycnRegisters.ts ---
  // (shared registers + corporation-only registers, spread in below).
  ...ycnRegisterTables,

  // Gap identification (representation gaps, expectations, continuity marks).
  ...gapTables,

  // Agreements register (schema finding A5).
  ...agreementTables,
});
