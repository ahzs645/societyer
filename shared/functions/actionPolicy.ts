/** One application action policy shared by hosted and local entry points. */
import type { PortableQueryCtx } from "../portable/ctx";
import { requireAuthenticated } from "./access";
import { principalHasPermission, requirePermissionPortable, type Permission } from "./permissions";
import { FINANCE_ROLES } from "../financeRoles";
import { uploadPermission } from "./uploadPolicy";
import { isAllowedOption } from "../orgHubOptions";
import { assertWorkspaceCreator } from "./society";
import { TRANSCRIPT_READ_SCOPE } from "../minutesPrivacy";

const RESOURCE_GROUPS: Record<string, readonly string[]> = {
  society: ["society", "dashboard", "organizationDetails", "organizationHistory", "firm", "organizationSetup"],
  members: ["members", "memberHistory", "memberGovernance", "personHistory", "peopleDirectory", "roleHolderHistory", "registerHistory", "orgChartAssignments"],
  directors: ["directors"], employees: ["employees", "remuneration", "payrollSelfService", "payrollSelfServiceActions", "employeePayBanking"], committees: ["committees"],
  meetings: ["meetings", "meetingTemplates", "meetingMaterials", "agm", "calendarSync", "transcripts", "meetingSources", "meetingSourceSpeech", "meetingTranscription", "meetingRecordings", "meetingPersonalNotes"],
  minutes: ["minutes", "minuteBook", "minutesReview"], agendas: ["agendas"], motions: ["motions", "motionBacklog", "motionTemplates", "writtenResolutions", "memberProposals"],
  proxies: ["proxies"], conflicts: ["conflicts"], attestations: ["attestations", "pipaTraining"], auditors: ["auditors"], courtOrders: ["courtOrders"],
  filings: ["filings", "annualFilings", "filingExports", "filingBot"],
  deadlines: ["deadlines", "complianceObligations", "postIncorporation", "significantIndividualSteps", "annualCycle", "dashboardRemediation", "continuity"],
  commitments: ["commitments", "goals"],
  agreements: ["agreements"],
  financials: ["financials", "accounting", "financialReview", "treasury", "financialHub", "reconciliation", "transactionRules", "transactionLines", "financeTags", "payeeAliases", "payables", "invoices", "invoicePreferences", "billingDocuments", "commerceReports", "billingAutomation", "billingAutomationActions", "bills", "salesTax", "receipts", "expenseReports", "assets", "insurance", "inventoryHub", "fundingSources", "dividends", "yearEnd", "payroll", "corporateCards", "investments", "bankAccounts", "bankImports", "bankLines", "booksImport", "exchangeRates", "receiptInbox", "receiptCapture", "receiptCaptureActions", "spendBudgets", "fundAccounting", "costPlanning", "payrollCalculation", "payrollLeave", "payrollTd1", "payrollRules", "payrollRoeWorkflow", "payrollRemittance", "payStatements", "ledgerChanges", "yearEndClose", "onlinePayments", "paymentBatches", "recurringSchedules", "depreciation", "financeHome", "financeSnapshots", "storedReports", "cheques", "padAgreements", "remittanceAdvice"],
  elections: ["elections"], grants: ["grants", "grantSources"],
  documents: ["documents", "documentSources", "documentVersions", "documentComments", "files", "paperless", "library", "policies", "starterPolicyTemplates", "constating", "bylawAmendments", "bylawRules", "evidenceRegisters", "shareCertificates", "signatures", "entitySigners", "retention", "recordsLocation", "inspections", "legalOperations", "representationGaps", "procurementReview", "procurementStatus", "procurementAnalytics", "procurementTriage"],
  users: ["users", "invitations"], tasks: ["pathways", "tasks", "workflows", "workflowPackages", "workflowCatalog", "notifications", "notes", "aiChat", "aiChatActions", "aiAgents", "aiFilterActions"],
  exports: ["exports", "exportsActions"], audit: ["activity"], volunteers: ["volunteers"], communications: ["communications", "pendingEmails", "partyPortals", "publicPortal"],
  settings: ["apiPlatform", "aiSettings", "aiSettingsActions", "corporationSettings", "serviceProviders", "subscriptions", "programStatements", "secrets", "nameHistory", "recordLayouts", "objectMetadata", "customFields", "fieldMetadata", "views", "commandMenuItems", "importSessions", "intake", "intakeActions", "waveCache", "permissions", "transparency", "calendarFeed"],
};

const RESOURCES = Object.fromEntries(Object.entries(RESOURCE_GROUPS).flatMap(([resource, domains]) => domains.map((domain) => [domain, resource])));
// Built-in table names do not always equal their public function domain.
// These aliases are schema-owned, not supplied by a request or metadata row.
// Unknown/custom tables deliberately keep the settings catalog permission.
const METADATA_TABLE_DOMAINS: Readonly<Record<string, string>> = {
  roleHolders: "legalOperations", auditLogEntries: "activity",
  workflowRuns: "workflows", outboxMessages: "pendingEmails",
  notificationReceipts: "notifications",
  auditorAppointments: "auditors", pipaTrainings: "pipaTraining",
  directorAttestations: "attestations", customFieldDefinitions: "customFields",
  publications: "transparency", apiClients: "apiPlatform", apiTokens: "apiPlatform",
  secretVaultItems: "secrets", retentionRows: "retention",
  reconciliationTransactions: "reconciliation", counterpartyTransactions: "financialHub",
  accountTransactions: "financialHub", profileFacts: "organizationDetails",
  donationReceipts: "receipts", donationReceiptSequences: "receipts", organizationTaxRegistrations: "organizationDetails", minuteBookItems: "minuteBook",
  insurancePolicies: "insurance", volunteerApplications: "volunteers",
  volunteerScreenings: "volunteers", financialTransactions: "financialHub",
  communicationTemplates: "communications", communicationSegments: "communications",
  communicationCampaigns: "communications", communicationDeliveries: "communications",
  grantApplications: "grants", grantTransactions: "grants", grantReports: "grants",
  governanceExpectations: "continuity", continuityPeriodMarks: "continuity",
  assetMaintenance: "assets", assetEvents: "assets", assetVerificationItems: "assets",
  inventoryItems: "inventoryHub", inventoryBalances: "inventoryHub", stockMovements: "inventoryHub",
  inventoryLocations: "inventoryHub", inventoryLots: "inventoryHub", inventoryCounts: "inventoryHub",
  memberCommunicationPrefs: "communications", organizationHistoryMotions: "organizationHistory",
  waveCacheResources: "waveCache",
  payRuns: "payroll", payrollRemittances: "payroll", payrollSlips: "payroll", recordsOfEmployment: "payroll",
  cardStatements: "corporateCards", investmentHoldings: "investments",
  billVendors: "bills",
  costPlanningPeriods: "costPlanning", costPlanningItems: "costPlanning", staffCostPlans: "costPlanning",
  payrollEmployerProfiles: "payrollCalculation", payrollEmployeeProfiles: "payrollCalculation", payrollEarningCodes: "payrollCalculation",
  payrollWorkDays: "payrollCalculation", payrollOpeningBalances: "payrollCalculation", payrollCalculations: "payrollCalculation",
  payrollRecurringItems: "payrollCalculation",
  payrollTd1Declarations: "payrollTd1", payrollRuleEditions: "payrollRules", payrollRoeWorkflowCases: "payrollRoeWorkflow",
  payrollRemittancePlans: "payrollRemittance", payrollRemittanceSettlements: "payrollRemittance", payrollRemittanceReadiness: "payrollRemittance",
  payrollVacationPeriods: "payrollLeave", payrollVacationRequests: "payrollLeave",
  journalEntries: "accounting", financialAccounts: "accounting",
  ledgerChanges: "ledgerChanges", adjustingEntries: "yearEndClose", yearEndCloses: "yearEndClose",
  bankStatementImports: "bankImports", bankCsvMappings: "bankImports", booksImports: "booksImport",
};
const HANDLER_POLICIES = new Set([
  // Workspace membership plus per-record checks in the shared recovery handlers.
  "recycleBin:move", "recycleBin:preview", "recycleBin:list", "recycleBin:policy", "recycleBin:configure", "recycleBin:restore",
  "recycleBin:purge", "recycleBin:hold", "recycleBin:expireLocal",
  "offlineMeetings:applyCommand", "offlineMeetings:prepareFileUpload", "offlineMeetings:commitFile",
  "offlineMeetings:authorizedSnapshot", "offlineMeetings:syncIdentity", "offlineMeetings:downloads", "offlineMeetings:fileForDownload",
  "apiPlatform:createToken", "apiPlatform:verifyToken", "apiPlatform:resourceTenantStatus", "apiPlatform:listWebhookSubscriptionsForEvent", "apiPlatform:upsertWebhookSubscription", "apiPlatform:setWebhookSubscriptionStatus", "apiPlatform:createWebhookDelivery", "apiPlatform:updateWebhookDelivery", "apiPlatform:upsertIntegrationSyncState", "apiPlatform:bootstrapUserIdentity", "apiPlatform:migrateUserToClerk",
  "elections:castBallot", "elections:submitNomination",
  // Saves the signed-in person's own switches only; the handler checks membership and tasks:read.
  "notifications:setMyPref",
  // AI connector tokens (hosted only). Any active member mints and revokes their own tokens
  // within their role; the opt-in needs Owner or Admin. The handlers check all of it.
  // The approval inbox checks each draft's own tool permissions and workspace.
  "aiAgents:listToolDrafts", "aiAgents:approveToolDraft", "aiAgents:rejectToolDraft",
  "agentConnectors:overview", "agentConnectors:setEnabled", "agentConnectors:mintToken", "agentConnectors:revokeToken",
  // OAuth consent for AI connectors (hosted only): the handlers check the signed-in person's
  // membership, the workspace opt-in and that the chosen scopes are within their role.
  "mcpOAuth:consentDetails", "mcpOAuth:approve", "mcpOAuth:deny",
  "files:getUrl", "users:ensureCurrentMembership", "users:recordLogin", "users:get", "users:getByAuthSubject", "users:getByEmail",
  "invitations:accept", "invitations:getByToken", "invitations:pendingForAccount", "invitations:acceptForAccount", "invitations:resend", "permissions:myPermissions", "permissions:check", "permissions:listAll",
  "society:createWorkspace", "society:create", "society:list", "society:listMine", "society:current", "firm:list", "firm:organizations",
  "workspaceMfa:getPolicy", "workspaceMfa:setPolicy",
  // Shared workspaces: personal account linking. Handlers check the signed-in identity themselves
  // and never take a workspace id. Storage policy is a member read checked in the handler.
  "accountLinks:overview", "accountLinks:begin", "accountLinks:preview", "accountLinks:confirm", "accountLinks:cancel", "accountLinks:unlink",
  "workspaceStoragePolicies:forWorkspace",
  // Access requests: the requester's own identity, or Owner/Admin authority for decisions and settings.
  // availability reveals nothing unless the workspace has a verified domain and requests turned on.
  "accessRequests:availability", "accessRequests:submit", "accessRequests:withdraw", "accessRequests:mine",
  "accessRequests:listForWorkspace", "accessRequests:approve", "accessRequests:decline", "accessRequests:getSettings", "accessRequests:setSettings",
  "http:workspaceCreationAccess", "http:currentPrincipalMemberships", "http:me", "http:gatewayApiPrincipal", "http:gatewayWorkflowBinding", "http:gatewayGeneratedDocumentAccess",
]);
/**
 * Deleting a workspace (convex/workspaceDeletion.ts). The handlers require a
 * signed-in Owner in a live session and work while the workspace is locked for
 * deletion, which every other function refuses. `pending` answers [] to anyone
 * without a verified login.
 */
export const WORKSPACE_DELETION_FUNCTIONS: ReadonlySet<string> = new Set([
  "workspaceDeletion:request", "workspaceDeletion:restore", "workspaceDeletion:purgeNow", "workspaceDeletion:pending",
]);
// Public intake/token routes retain their existing narrow, handler-level policy.
/**
 * "Start from a backup" (convex/workspaceImport.ts). `start` uses the same creator
 * check as society:createWorkspace; every other call needs a signed-in person, and
 * its handler refuses any run that person didn't start.
 */
export const WORKSPACE_IMPORT_FUNCTIONS: ReadonlySet<string> = new Set([
  "workspaceImport:start", "workspaceImport:mine", "workspaceImport:status", "workspaceImport:idMapPage",
  "workspaceImport:insertBatch", "workspaceImport:generateUploadUrl", "workspaceImport:generateUploadUrls", "workspaceImport:recordFile", "workspaceImport:recordFiles", "workspaceImport:rewriteBatch",
  "workspaceImport:uploadChunkUrls", "workspaceImport:chunks", "workspaceImport:registerChunks", "workspaceImport:startJob",
  "workspaceImport:completeApply", "workspaceImport:verifyPage", "workspaceImport:finalize", "workspaceImport:abort", "workspaceImport:people",
  "workspaceImportActions:restoreSecrets",
]);
const PUBLIC_HANDLERS = new Set(["http:authCapabilities", "workspaceDomains:resolveOrigin", "http:deploymentCapabilities", "publicPortal:getSocietyBySlug", "publicPortal:volunteerIntakeContext", "publicPortal:grantIntakeContext", "transparency:publicCenter", "partyPortals:center", "volunteers:submitApplication","grants:submitApplication", "publicPortal:getByToken", "publicPortal:submit", "partyPortals:getByToken", "partyPortals:respond", "onlinePayments:publicPayPage", "onlinePayments:startCheckout",
  // The employee pay page: the personal link and a date-of-birth session are checked in each handler.
  "employeePay:page", "employeePay:verify", "employeePay:endSession", "employeePay:olderStatements", "employeePay:openStatement", "employeePay:openT4", "employeePay:submitTd1", "employeePay:submitAddress", "employeePayBanking:submit"]);

// These identifiers are citation keys or provider identifiers, never local row
// references. Keep the exceptions endpoint-specific: targetId and other row
// references in the same request still require workspace ownership.
const OPAQUE_IDENTIFIERS: Record<string, readonly string[]> = {
  // A coverage line is embedded in its owned policy term. confirmClause verifies both together.
  "insurance:confirmClause": ["lineId"],
  "payrollRules:saveDraft": ["baseOfficialId"],
  "payables:createSource": ["adapterId"],
  // Provider run/worker identities are retained text, not local table IDs.
  "payroll:savePayRun": ["providerRunId", "correctionOfProviderRunId", "providerEmployeeId"],
  "employees:create": ["providerEmployeeId"],
  // Observation keys live within a minutes record; both minutes IDs remain owned references.
  "minutes:carryForwardAction": ["sourceEntryId"],
  // Task handlers validate known source-correlation keys or actual completion IDs.
  "tasks:create": ["eventId"],
  // Seat observation ids are keys inside organizationSeats.observations; the seat id stays an owned reference.
  "memberGovernance:recordRepresentative": ["endPreviousObservationId"],
  "memberGovernance:supersedeSeatObservation": ["observationId"],
  "directors:promoteRosterObservation": ["observationId"],
  "complianceObligations:markReviewed": ["ruleId"],
  "complianceObligations:dismissDecision": ["ruleId"],
  "complianceObligations:acknowledgeDecision": ["ruleId"],
  "complianceObligations:reopenDecision": ["ruleId"],
  "dashboardRemediation:createComplianceReviewTask": ["ruleId"],
  "dashboardRemediation:createPrivacyReviewTask": ["ruleId"],
  "dashboardRemediation:markPrivacyProgramReviewed": ["ruleId"],
  "dashboardRemediation:markMemberDataAccessReviewed": ["ruleId"],
  "dashboardRemediation:dismissItem": ["ruleId"],
  "dashboardRemediation:acknowledgeItem": ["ruleId"],
  "dashboardRemediation:restoreItem": ["ruleId"],
  "dashboardRemediation:snoozeItem": ["ruleId"],
  "dashboardRemediation:cancelSnooze": ["ruleId"],
  "legalOperations:stageCorporationDocumentPacket": ["obligationRuleId"],
  "paymentBatches:saveSettings": ["originatorId"],
  "waveCache:sync": ["businessId"],
  "waveCache:healthCheck": ["businessId"],
  "waveCache:invoicePaymentProbe": ["businessId"],
  // The provider adapter independently verifies the operator-bound Wave business.
  "financialHub:importBrowserWaveTransactions": ["businessId"],
  "aiSettings:upsert": ["modelId"],
  "aiChat:createThread": ["modelId"],
  "aiChat:appendDeviceMessage": ["modelId"],
  "aiChatActions:sendChatMessage": ["modelId"],
  "intakeActions:extractFile": ["modelId"],
  "intakeActions:extractRun": ["modelId"],
  "calendarSync:stageCalendarEvents": ["calendarId"],
  "calendarSync:upsertExternalCalendarEventMapping": ["calendarId"],
  "calendarSync:recordCalendarIncrementalCursor": ["calendarId"],
  "calendarSync:recordCalendarWebhook": ["channelId", "subscriptionId", "resourceId"],
  "workflowPackages:upsert": ["transactionId", "stripeCheckoutSessionId"],
  "workflowPackages:markFiled": ["transactionId"],
  "workflows:recordConnectorRun": ["connectorId", "actionId", "sessionId"],
  "agm:logNoticeDelivery": ["providerMessageId"],
  "subscriptions:upsertPlan": ["stripePriceId"],
  "paperless:recordSyncResult": ["paperlessTaskId"],
  // Browser mode: the task id is Paperless's own, read by a staff browser.
  "paperless:recordBrowserSyncResult": ["paperlessTaskId"],
  "legalOperations:upsertGeneratedLegalDocument": ["syngrafiiFileId", "syngrafiiDocumentId", "syngrafiiPackageId"],
  "legalOperations:upsertJurisdictionMetadata": ["nuansReservationReportTypeId", "sourceOptionId"],
  // A notes action item's id inside meetings.noteActionItems, not a row.
  "meetings:createTaskFromNoteAction": ["itemId"],
  // The registry's own request number for a name request, not a row.
  "legalOperations:upsertNameSearchItem": ["requestId"],
  // A list's id in code (RecordListTable `tableId`), not a row.
  "listViews:list": ["tableId"],
  "listViews:create": ["tableId"],
};

/**
 * Finance actions that need more than reading or editing the books
 * (shared/financeRoles.ts). Everything else in the financials group keeps
 * financials:read / financials:write by kind. Handlers check again, since
 * some (Books settings) need a different permission per field.
 */
export const FINANCE_ACTION_PERMISSIONS: Readonly<Record<string, Permission>> = {
  "accounting:closeFiscalPeriod": "financials:close",
  "accounting:reopenFiscalPeriod": "financials:close",
  "accounting:ensureSocietyerConnection": "financials:manage",
  "accounting:seedSocietyChartOfAccounts": "financials:manage",
  "accounting:postOpeningBalances": "financials:manage",
  "accounting:backfillFinancialTransactionsToJournal": "financials:manage",
  "accounting:exportCsv": "financials:export",
  "accounting:boardAuditorPackage": "financials:export",
  "invoices:postExisting": "financials:manage",
  "fundingSources:importStudentLevy": "financials:manage",
  "expenseReports:saveApprovalRules": "financials:manage",
  "expenseReports:saveApproverAccess": "financials:manage",
  "expenseReports:saveClaimPolicy": "financials:manage",
  "remittanceAdvice:setDefault": "financials:manage",
  "expenseReports:setRulesChangeControl": "financials:manage",
  "expenseReports:setClaimSetupApprovals": "financials:manage",
  "salesTax:saveSettings": "financials:manage",
  "salesTax:markFiled": "financials:close",
  "salesTax:reopen": "financials:close",
  "salesTax:recordPayment": "financials:close",
  "salesTax:removePayment": "financials:close",
  // Year-end close and the accountant's adjusting entries (shared/functions/yearEndClose.ts).
  "yearEndClose:proposeAdjustment": "financials:adjust",
  "yearEndClose:withdrawAdjustment": "financials:adjust",
  "yearEndClose:decideAdjustment": "financials:approve",
  "yearEndClose:postAdjustment": "financials:approve",
  "yearEndClose:postClosingEntry": "financials:close",
  "yearEndClose:reverseClosingEntry": "financials:close",
  "yearEndClose:handoffPack": "financials:export",
  "yearEndClose:setCraCodes": "financials:manage",
};

export function actionPermission(name: string, kind: "query" | "mutation" | "action"): Permission | null {
  if (HANDLER_POLICIES.has(name) || PUBLIC_HANDLERS.has(name) || WORKSPACE_IMPORT_FUNCTIONS.has(name) || WORKSPACE_DELETION_FUNCTIONS.has(name)) return null;
  if (name === "receipts:registrationHistory") return "society:read";
  if (name === "receipts:evidenceForReview") return "society:read";
  // Each register enforces its own domain permission inside the portable handler.
  if (name.startsWith("businessEvidence:")) return null;
  if (name === "receipts:recordRegistration") return "society:write";
  if (name === "seedRecordTableMetadata:ensureForSociety") return "settings:write";
  const [domain, action] = name.split(":");
  if (domain === "seed" || domain.endsWith("Backfill") || domain === "seedRecordTableMetadata") return null;
  if (domain === "microsoftMeetings" || domain === "microsoftMeetingsActions") return "settings:write";
  if (domain === "procurementFeeds") return kind === "query" ? "settings:read" : "settings:write";
  if (name === "procurementCatalog:setSource") return "settings:write";
  if (domain === "procurementCatalog" || domain === "procurementCatalogActions") return "documents:read";
  // The server-side publisher key is workspace configuration; its handlers also require a signed-in person.
  if (domain === "procurementPublisher") return kind === "query" ? "settings:read" : "settings:write";
  // Source records and links between records: the handlers apply each target's own read rule.
  if (name === "recordLinks:transactionLinks") return "financials:read";
  if (name === "recordLinks:documentLinks") return "documents:read";
  if (domain === "recordLinks") return "society:read";
  // Things attached to a task read and change with the task.
  if (domain === "taskAttachments") return kind === "query" ? "tasks:read" : "tasks:write";
  // Named list views are shared with the workspace: every member may choose one;
  // saving, renaming and deleting them is a settings change, as for object views.
  if (domain === "listViews") return kind === "query" ? "society:read" : "settings:write";
  // A count for "needs you" cards: the handler answers 0 to anyone without payroll access.
  if (name === "payrollSelfService:pendingRequestCount") return "society:read";
  const resource = RESOURCES[domain];
  if (!resource) throw new Error(`Unclassified application action: ${name}.`);
  if (Object.prototype.hasOwnProperty.call(FINANCE_ACTION_PERMISSIONS, name)) return FINANCE_ACTION_PERMISSIONS[name];
  // Raw meeting sources are working material for meeting editors, including reads.
  if (name === "meetingTranscription:configure") return "settings:write";
  // Keeping recordings at all is a workspace setting; reading it is for members.
  if (name === "meetingRecordings:setPreference") return "settings:write";
  if (name === "meetingRecordings:settings") return "society:read";
  // A person's own notes: anyone who can read the meeting keeps them. The
  // handlers act only on the caller's own row.
  if (domain === "meetingPersonalNotes") return "meetings:read";
  if (domain === "meetingTranscription" && kind === "query") return TRANSCRIPT_READ_SCOPE;
  if (domain === "meetingSources" || domain === "meetingSourceSpeech") return "meetings:write";
  if (["society:updateModules", "society:updateComplianceSettings", "society:updateInventorySettings", "society:updateNotificationSettings"].includes(name)) return "settings:write";
  if (name === "society:updateIntegrationSettings" || name === "society:reset") return "settings:manage";
  // The published-snapshot folder is module configuration, which Admin or Owner may change.
  if (name === "procurementReview:setFolder") return "settings:write";
  if (name === "documentSources:save" || name === "documentSources:setEnabled") return "settings:write";
  // Connecting a workspace's own Paperless or Wave stores its API token in the access
  // vault. Same permission as the existing connection settings (paperless:upsertConnection,
  // financialHub:markConnectionConnected); the handlers also require Admin.
  if (["receiptCapture:setAiReading", "receiptCapture:setAllowedSenders", "receiptCapture:turnOffEmailIn", "receiptCaptureActions:makeEmailAddress"].includes(name)) return "settings:write";
  if (name === "paperless:connect") return "documents:write";
  if (name === "financialHub:saveWaveCredential") return "financials:write";
  // Browser mode: a staff browser records what it did at Paperless. Document rules apply in the handlers.
  if (["paperless:recordBrowserConnectionTest", "paperless:recordBrowserSyncResult", "paperless:recordBrowserSyncRefresh"].includes(name)) return "documents:write";
  if (name === "documentSources:browse" || name === "documentSources:resolve") return "documents:read";
  if (name === "procurementAnalytics:request") return "documents:read";
  if (resource === "audit") return kind === "query" ? "audit:read" : "settings:write";
  if (domain === "orgChartAssignments") return kind === "query" ? "settings:read" : "settings:write";
  if (name === "registerHistory:directorsAsOf") return "directors:read";
  if (name === "registerHistory:significantIndividualsAsOf") return "settings:read";
  if (["pathways:approve", "pathways:reject"].includes(name)) return "documents:write";
  if (["pathways:requestSubmission", "pathways:recordManualReceipt"].includes(name)) return "filings:submit";
  if (name === "postIncorporation:recordEvidence") return "documents:write";
  if (name === "files:generateLogoUploadUrl") return "society:write";
  if (name === "calendarFeed:getFeedToken") return "settings:write";
  if (name === "documents:recordOpen") return "documents:read";
  // Inbox state belongs to the signed-in recipient, including for read-only
  // workspace members. The handlers enforce the recipient on every operation.
  if (["notifications:markRead", "notifications:markAllRead", "notifications:dismiss", "notifications:dismissAll", "notifications:snooze", "notifications:remove", "notifications:removeAllDismissed"].includes(name)) return "tasks:read";
  // Readers may save their own presentation preferences. Handlers enforce user ownership.
  if (["invoicePreferences:saveView", "invoicePreferences:removeView"].includes(name)) return "financials:read";
  if (name === "workflows:generatedDocumentPreflight") return "tasks:write";
  if (["documentVersions:getDownloadTarget", "documentVersions:getDownloadUrl", "workflows:inspectPdfTemplate"].includes(name)) return "documents:read";
  if (name === "minutes:approve") return "minutes:approve";
  // Approval votes need finance read here; the handler then applies the
  // workspace's approver-access setting (by default finance edit access, i.e.
  // financials:write, is required) and the expense approval rules. Viewers
  // never approve. setStatus keeps financials:write; saveApproverAccess
  // falls through to financials:write below.
  if (name === "expenseReports:decide" || name === "expenseReports:bulkApprove") return "financials:read";
  // Bills follow the same approval rules and approver-access setting.
  if (name === "bills:decide" || name === "bills:bulkApprove") return "financials:read";
  // Payment batches use the approval policy to decide who may approve.
  if (name === "paymentBatches:approve") return "financials:read";
  // Pre-authorized debit agreements are approved under the same rules; the handler decides who may.
  if (name === "padAgreements:approve") return "financials:read";
  // A second owner/admin/director decides approval-rule changes (the handler
  // checks the role and that it isn't the proposer); requesters may remind
  // approvers about their own claims (the handler allows the requester or a
  // finance writer).
  if (name === "expenseReports:decidePolicyChange" || name === "expenseReports:remindApprovers") return "financials:read";
  // Sealing every stored vault value into a backup reveals them all at once: the
  // Owner-only permission (an Owner may reveal any vault value, including owner_only ones).
  if (name === "exportsActions:sealSecrets") return "settings:manage";
  if (resource === "exports") return kind === "query" && action === "list" ? "exports:read" : "exports:download";
  // A working transcript is for the people who keep the minutes (decision A1).
  // This gate is the scope a service principal needs (minutes:read); the
  // handler (requireTranscriptReaderPortable) also requires meetings:read and a
  // role holding minutes:write. Edits keep meetings:write below.
  if (domain === "transcripts" && kind === "query") return TRANSCRIPT_READ_SCOPE;
  return `${resource}:${kind === "query" ? "read" : "write"}` as Permission;
}

async function societyForArgs(ctx: PortableQueryCtx, name: string, args: Record<string, any>): Promise<string | undefined> {
  let expectedSocietyId = typeof args.societyId === "string" ? args.societyId : undefined;
  if (typeof args.patch?.societyId === "string") throw new Error("Workspace reassignment is not permitted.");
  // Resolve every referenced row recursively, including child rows whose
  // workspace is stored only on a parent. A missing record never falls back
  // to another workspace's authority.
  // Native blob IDs are system references, not portable rows. Attachment
  // handlers enforce their workspace claim after this workspace permission gate.
  const referenceFields = Object.keys(args).filter((field) => (field === "id" || field.endsWith("Id")) && !field.endsWith("ExternalId") && !field.startsWith("external") && !OPAQUE_IDENTIFIERS[name]?.includes(field) && !["actingUserId", "actorUserId", "createdByUserId", "invitedByUserId", "storageId", "imageStorageId"].includes(field));
  const seen = new Set<string>();
  async function resolve(id: string, depth = 0): Promise<string | undefined> {
    if (seen.has(id) || depth > 5) return undefined;
    seen.add(id);
    const row = await ctx.db.get(id);
    if (!row) {
      if (name === "roleHolderHistory:revisionHistory" && id === args.roleHolderId) {
        // Deleted register entries retain an independently owned audit trail.
        const revisions = await ctx.db.query("roleHolderRevisions").withIndex("by_role_holder", q => q.eq("roleHolderId", id)).collect();
        const owners = new Set(revisions.map(revision => revision.societyId).filter(value => typeof value === "string"));
        if (owners.size === 1 && revisions.every(revision => revision.societyId === [...owners][0])) return [...owners][0];
      }
      throw new Error("Record not found.");
    }
    if (typeof row.societyId === "string") return row.societyId;
    const society = await ctx.db.get(id, "societies");
    if (society) return society._id;
    for (const parent of ["meetingId", "documentId", "agendaId", "workflowId", "electionId", "sessionId", "runId", "grantId", "rightsClassId", "roleHolderId", "accountId"]) {
      if (typeof row[parent] === "string") {
        const result = await resolve(row[parent], depth + 1);
        if (result) return result;
      }
    }
    return undefined;
  }
  for (const field of referenceFields) {
    if (field === "societyId" || typeof args[field] !== "string") continue;
    const societyId = await resolve(args[field]);
    if (!societyId) continue;
    if (expectedSocietyId && expectedSocietyId !== societyId) throw new Error("Record not found.");
    expectedSocietyId = societyId;
  }
  return expectedSocietyId ?? (ctx.principal.kind !== "anonymous" ? ctx.principal.societyId : undefined);
}

export async function requireFunctionAction(ctx: PortableQueryCtx, name: string, kind: "query" | "mutation" | "action", args: Record<string, any>) {
  if (["society:createWorkspace", "society:create"].includes(name)) {
    await assertWorkspaceCreator(ctx, args.actingUserId); return;
  }
  if (WORKSPACE_IMPORT_FUNCTIONS.has(name)) {
    if (name === "workspaceImport:start") await assertWorkspaceCreator(ctx);
    // The list answers [] to anyone without a verified login, so the page never breaks.
    else if (name !== "workspaceImport:mine") requireAuthenticated(ctx);
    return;
  }
  if (WORKSPACE_DELETION_FUNCTIONS.has(name)) {
    if (name !== "workspaceDeletion:pending") requireAuthenticated(ctx);
    return;
  }
  if (["files:generateUploadUrl", "files:generateLogoUploadUrl"].includes(name) && typeof args.societyId !== "string") throw new Error("An authorized workspace is required.");
  let permission = actionPermission(name, kind);
  if (name === "files:generateUploadUrl") permission = uploadPermission(args.purpose);
  if (!permission) return; // Explicit handlers perform their specialized policy.
  requireAuthenticated(ctx);
  if (name === "firm:batchGeneratePacket") {
    if (!Array.isArray(args.societyIds) || !args.societyIds.length) throw new Error("Select at least one authorized workspace.");
    // This operation intentionally spans workspaces. Authorize the complete
    // selection before the handler can inspect or generate any packet.
    for (const id of new Set(args.societyIds)) {
      if (typeof id !== "string") throw new Error("Invalid workspace selection.");
      await requirePermissionPortable(ctx, id, "society:write");
      await requirePermissionPortable(ctx, id, "documents:write");
    }
    return;
  }
  if (kind === "query" && name === "registerHistory:roleHoldersAsOfDate") {
    // This query can select registers with different read authority. Controller
    // rows must not bypass the significant-individual endpoint's privacy gate.
    if (["director", "officer"].includes(args.roleType)) permission = "directors:read";
    else if (args.roleType === "controller") permission = "settings:read";
    else if (args.roleType !== "other" && !isAllowedOption("representativeTypes", args.roleType)) throw new Error("Unsupported historical role type.");
  }
  const societyId = await societyForArgs(ctx, name, args);
  if (societyId) {
    if (kind === "query") permission = await scopedMetadataPermission(ctx, name, args, societyId) ?? permission;
    const actor = FINANCE_SOURCE_DOCUMENT_READS.has(name)
      ? await requireDocumentReadOrFinanceSeat(ctx, societyId)
      : await requirePermissionPortable(ctx, societyId, permission);
    if (args.actingUserId && args.actingUserId !== actor._id) throw new Error("Authenticated actor does not match the current principal.");
    return;
  }
  // Unscoped catalog operations still require a current membership. Scoped
  // references are resolved above and never authorize against another society.
  const [domain] = name.split(":");
  if (kind !== "query" && !["commandMenuItems", "fieldMetadata", "objectMetadata", "starterPolicyTemplates", "workflowCatalog"].includes(domain)) throw new Error("An authorized workspace or record is required.");
  const societies = await ctx.db.query("societies").collect();
  for (const society of societies) {
    try { await requirePermissionPortable(ctx, society._id, permission); return; } catch { /* Try another membership. */ }
  }
  throw new Error(`Permission ${permission} required in an active workspace.`);
}

/**
 * Single-document reads a finance seat may reach without `documents:read`:
 * the handler then opens only a document a finance record cites
 * (`financeSourceGrantAllows` in functions/documents.ts). Lists of the
 * library are not here and keep `documents:read`.
 */
const FINANCE_SOURCE_DOCUMENT_READS = new Set([
  "documents:get", "documentVersions:get", "documentVersions:latest", "documentVersions:listForDocument",
  "documentVersions:getDownloadTarget", "documentVersions:getDownloadUrl",
]);

async function requireDocumentReadOrFinanceSeat(ctx: PortableQueryCtx, societyId: string) {
  try {
    return await requirePermissionPortable(ctx, societyId, "documents:read");
  } catch (error) {
    const actor = await requirePermissionPortable(ctx, societyId, "financials:read");
    if ((FINANCE_ROLES as readonly string[]).includes(String(actor.role)) && principalHasPermission(ctx, actor, "financials:read")) return actor;
    throw error;
  }
}

/** Reading a table's layout requires that table's read permission. Catalog
 * discovery and every metadata write retain the settings policy. Resolve the
 * persisted object, never a client-supplied resource or route label. */
async function scopedMetadataPermission(ctx: PortableQueryCtx, name: string, args: Record<string, any>, societyId: string): Promise<Permission | null> {
  let object: any;
  if (["objectMetadata:getByNameSingular", "objectMetadata:getFullTableSetup"].includes(name)) {
    const rows = await ctx.db.query("objectMetadata").withIndex("by_society_name", q => q.eq("societyId", societyId).eq("nameSingular", args.nameSingular)).collect();
    object = rows.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0];
  } else if (name === "objectMetadata:getByNamePlural") {
    const rows = await ctx.db.query("objectMetadata").withIndex("by_society_name_plural", q => q.eq("societyId", societyId).eq("namePlural", args.namePlural)).collect();
    object = rows.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0];
  } else if (name === "objectMetadata:get") {
    object = await ctx.db.get(args.id, "objectMetadata");
  } else if (["objectMetadata:getWithFields", "fieldMetadata:listForObject", "fieldMetadata:getByName", "views:listForObject"].includes(name)) {
    object = await ctx.db.get(args.objectMetadataId, "objectMetadata");
  } else if (name === "fieldMetadata:get") {
    const field = await ctx.db.get(args.id, "fieldMetadata");
    if (field?.societyId !== societyId) throw new Error("Record not found.");
    object = await ctx.db.get(field.objectMetadataId, "objectMetadata");
  } else if (["views:get", "views:getHydrated", "views:listFieldsForView"].includes(name)) {
    const view = await ctx.db.get(args.id ?? args.viewId, "views");
    if (view?.societyId !== societyId) throw new Error("Record not found.");
    object = await ctx.db.get(view.objectMetadataId, "objectMetadata");
  } else return null;
  if (!object) return null;
  if (object.societyId !== societyId) throw new Error("Record not found.");
  const domain = Object.prototype.hasOwnProperty.call(METADATA_TABLE_DOMAINS, object.namePlural)
    ? METADATA_TABLE_DOMAINS[object.namePlural] : object.namePlural;
  const resource = Object.prototype.hasOwnProperty.call(RESOURCES, domain) ? RESOURCES[domain] : undefined;
  return resource ? `${resource}:read` as Permission : null;
}
