import * as binFns from "./recycleBin";
import * as businessEvidenceFns from "./businessEvidence";
import * as journalNumberReportsFns from "./journalNumberReports";
import * as personHistoryFns from './personHistory';
const personMergeFns = lazyHandlers(() => import("./personMerge"), "personMerge");
const rosterPromotionFns = lazyHandlers(() => import("./rosterPromotion"), "rosterPromotion");
const financialReviewFns = lazyHandlers(() => import("./financialReview"), "financialReview");
const financeHomeFns = lazyHandlers(() => import("./financeHome"), "financeHome");
const chequesFns = lazyHandlers(() => import("./cheques"), "cheques");
const padAgreementsFns = lazyHandlers(() => import("./padAgreements"), "padAgreements");
const remittanceAdviceFns = lazyHandlers(() => import("./remittanceAdvice"), "remittanceAdvice");
const documentPickerFns = lazyHandlers(() => import("./documentPicker"), "documents");
import * as memberGovernanceFns from "./memberGovernance";
const minutesReviewFns = lazyHandlers(() => import("./minutesReview"), "minutesReview");
const societyCreateFns = lazyHandlers(() => import("./societyCreate"), "societyCreate");
/**
 * The set of functions ported to the portable `ctx.db` contract.
 *
 * This is the migration frontier: a function listed here runs as ONE handler on
 * hosted Convex (via convex/lib/portable.ts) and on the local runtimes (via the
 * PortableRuntime in src/lib/staticConvex.ts), instead of being hand-mirrored.
 * Add an entry as each handler is ported; delete its static-mirror case once the
 * conformance test is green.
 */

import { definePortableQuery, definePortableMutation, type PortableFunctionDef } from "../portable/define";
import { lazyHandlers } from "../portable/lazyHandlers";
import { votingPowerPortable } from "./votingPower";
import { upsertRightsClassPortable } from "./rightsClasses";
import {
  upsertRightsholdingTransferPortable,
  removeRightsholdingTransferPortable,
  removeRightsClassPortable,
} from "./rightsholdingTransfers";
import { membersList, memberGet, memberCreate, memberUpdate, memberRemove } from "./members";
import * as memberHistoryFns from "./memberHistory";
import * as directorsFns from "./directors";
import * as employeesFns from "./employees";
import * as notesFns from "./notes";
import * as auditorsFns from "./auditors";
import * as courtOrdersFns from "./courtOrders";
import * as conflictsFns from "./conflicts";
import * as goalsFns from "./goals";
import * as attestationsFns from "./attestations";
import * as proxiesFns from "./proxies";
import * as pipaTrainingFns from "./pipaTraining";
import * as complianceObligationsFns from "./complianceObligations";
import * as programStatementsFns from "./programStatements";
import * as committeesFns from "./committees";
const representationGapsFns = lazyHandlers(() => import("./representationGaps"), "representationGaps");
const continuityFns = lazyHandlers(() => import("./continuity"), "continuity");
const agreementsFns = lazyHandlers(() => import("./agreements"), "agreements");
import * as commitmentsFns from "./commitments";
import * as deadlinesFns from "./deadlines";
import * as nameHistoryFns from "./nameHistory";
import * as dividendsFns from "./dividends";
import * as receiptsFns from "./receipts";
import * as constatingFns from "./constating";
import * as corporationSettingsFns from "./corporationSettings";
const pathwayFns = lazyHandlers(() => import("./pathways"), "pathways");
const postIncorporationFns = lazyHandlers(() => import("./postIncorporation"), "postIncorporation");
const organizationSetupFns = lazyHandlers(() => import("./organizationSetup"), "organizationSetup");
import * as recordsLocationFns from "./recordsLocation";
import * as remunerationFns from "./remuneration";
import * as activityFns from "./activity";
import * as inspectionsFns from "./inspections";
import * as invitationsFns from "./invitations";
const significantIndividualStepsFns = lazyHandlers(() => import("./significantIndividualSteps"), "significantIndividualSteps");
import * as documentCommentsFns from "./documentComments";
import * as writtenResolutionsFns from "./writtenResolutions";
import * as retentionFns from "./retention";
import * as serviceProvidersFns from "./serviceProviders";
import * as tasksFns from "./tasks";
import * as taskAttachmentsFns from "./taskAttachments";
import * as listViewsFns from "./listViews";
import * as agmFns from "./agm";
import * as financialsFns from "./financials";
const firmFns = lazyHandlers(() => import("./firm"), "firm");
import * as orgChartAssignmentsFns from "./orgChartAssignments";
import * as shareCertificatesFns from "./shareCertificates";
import * as annualFilingsFns from "./annualFilings";
import * as peopleDirectoryFns from "./peopleDirectory";
const memberProposalsFns = lazyHandlers(() => import("./memberProposals"), "memberProposals");
import * as commandMenuItemsFns from "./commandMenuItems";
const expenseReportsFns = lazyHandlers(() => import("./expenseReports"), "expenseReports");
const reimbursementHistoryFns = lazyHandlers(() => import("./reimbursementHistory"), "expenseReports");
import * as clauseChecks from "./insuranceClauses";
import * as insuranceFns from "./insurance";
const libraryFns = lazyHandlers(() => import("./library"), "library");
import * as registerHistoryFns from "./registerHistory";
import * as publicPortalFns from "./publicPortal";
const filingExportsFns = lazyHandlers(() => import("./filingExports"), "filingExports");
import * as fieldMetadataFns from "./fieldMetadata";
const treasuryFns = lazyHandlers(() => import("./treasury"), "treasury");
import * as customFieldsFns from "./customFields";
import * as motionTemplatesFns from "./motionTemplates";
const reconciliationFns = lazyHandlers(() => import("./reconciliation"), "reconciliation");
const transactionRulesFns = lazyHandlers(() => import("./transactionRules"), "transactionRules");
const transactionJobsFns = lazyHandlers(() => import("./transactionJobs"), "transactionJobs");
const bankLinesFns = lazyHandlers(() => import("./bankLines"), "bankLines");
const transactionLinesFns = lazyHandlers(() => import("./transactionLines"), "transactionLines");
const salesTaxFns = lazyHandlers(() => import("./salesTax"), "salesTax");
const financeTagsFns = lazyHandlers(() => import("./financeTags"), "financeTags");
const billingAutomationFns = lazyHandlers(() => import("./billingAutomation"), "billingAutomation");
const commerceReportsFns = lazyHandlers(() => import("./commerceReports"), "commerceReports");
const invoicePreferencesFns = lazyHandlers(() => import("./invoicePreferences"), "invoicePreferences");
const billingDocumentsFns = lazyHandlers(() => import("./billingDocuments"), "billingDocuments");
const invoicesFns = lazyHandlers(() => import("./invoices"), "invoices");
const bankMatchingFns = lazyHandlers(() => import("./bankMatching"), "bankMatching");
const customerCreditsFns = lazyHandlers(() => import("./customerCredits"), "customerCredits");
const invoiceRemindersFns = lazyHandlers(() => import("./invoiceReminders"), "invoiceReminders");
const billsFns = lazyHandlers(() => import("./bills"), "bills");
const onlinePaymentsFns = lazyHandlers(() => import("./onlinePayments"), "onlinePayments");
const paymentBatchesFns = lazyHandlers(() => import("./paymentBatches"), "paymentBatches");
const recurringSchedulesFns = lazyHandlers(() => import("./recurringSchedules"), "recurringSchedules");
const depreciationFns = lazyHandlers(() => import("./depreciation"), "depreciation");
const businessRegistersFns = lazyHandlers(() => import("./businessRegisters"), "businessRegisters");
const bankAccountsFns = lazyHandlers(() => import("./bankAccounts"), "bankAccounts");
const bankImportsFns = lazyHandlers(() => import("./bankImports"), "bankImports");
const booksImportFns = lazyHandlers(() => import("./booksImport"), "booksImport");
const exchangeRatesFns = lazyHandlers(() => import("./exchangeRates"), "exchangeRates");
const receiptInboxFns = lazyHandlers(() => import("./receiptInbox"), "receiptInbox");
const financeSnapshotsFns = lazyHandlers(() => import("./financeSnapshots"), "financeSnapshots");
const ledgerRollupFns = lazyHandlers(() => import("./ledgerRollup"), "financeSnapshots");
const storedReportsFns = lazyHandlers(() => import("./storedReports"), "storedReports");
const receiptCaptureFns = lazyHandlers(() => import("./receiptCapture"), "receiptCapture");
const spendBudgetsFns = lazyHandlers(() => import("./spendBudgets"), "spendBudgets");
const fundAccountingFns = lazyHandlers(() => import("./fundAccounting"), "fundAccounting");
const costPlanningFns = lazyHandlers(() => import("./costPlanning"), "costPlanning");
const payrollCalculationFns = lazyHandlers(() => import("./payrollCalculation"), "payrollCalculation");
const payrollTd1Fns = lazyHandlers(() => import("./payrollTd1"), "payrollTd1");
const payrollRulesFns = lazyHandlers(() => import("./payrollRules"), "payrollRules");
const payrollRoeWorkflowFns = lazyHandlers(() => import("./payrollRoeWorkflow"), "payrollRoeWorkflow");
const payrollRemittanceFns = lazyHandlers(() => import("./payrollRemittance"), "payrollRemittance");
const payrollLeaveFns = lazyHandlers(() => import("./payrollLeave"), "payrollLeave");
const payStatementsFns = lazyHandlers(() => import("./payStatements"), "payStatements");
const payrollSelfServiceFns = lazyHandlers(() => import("./payrollSelfService"), "payrollSelfService");
const recordLinksFns = lazyHandlers(() => import("./recordLinks"), "recordLinks");
const payrollProviderDrawsFns = lazyHandlers(() => import("./payrollProviderDraws"), "payrollProviderDraws");
const payrollSignoffFns = lazyHandlers(() => import("./payrollSignoff"), "payrollSignoff");
const payrollLedgerPostingFns = lazyHandlers(() => import("./payrollLedgerPosting"), "payrollLedgerPosting");
const financialProviderRefreshFns = lazyHandlers(() => import("./financialProviderRefresh"), "financialProviderRefresh");
import * as signaturesFns from "./signatures";
import * as bylawRulesFns from "./bylawRules";
import * as policiesFns from "./policies";
import * as viewsFns from "./views";
const motionBacklogFns = lazyHandlers(() => import("./motionBacklog"), "motionBacklog");
const workflowPackagesFns = lazyHandlers(() => import("./workflowPackages"), "workflowPackages");
import * as yearEndFns from "./yearEnd";
const annualCycleFns = lazyHandlers(() => import("./annualCycle"), "annualCycle");
import * as objectMetadataFns from "./objectMetadata";
const bylawAmendmentsFns = lazyHandlers(() => import("./bylawAmendments"), "bylawAmendments");
import * as filingsFns from "./filings";
import * as organizationDetailsFns from "./organizationDetails";
import * as documentsFns from "./documents";
import * as documentSourcesFns from "./documentSources";
const documentCatalogFns = lazyHandlers(() => import("./documentCatalog"), "documentCatalog");
const organizationHistoryFns = lazyHandlers(() => import("./organizationHistory"), "organizationHistory");
import * as meetingsFns from "./meetings";
import * as meetingNotesFns from "./meetingNotes";
import * as meetingRecordingsFns from "./meetingRecordings";
import * as meetingPersonalNotesFns from "./meetingPersonalNotes";
import * as agendasFns from "./agendas";
import * as motionsFns from "./motions";
const evidenceRegistersFns = lazyHandlers(() => import("./evidenceRegisters"), "evidenceRegisters");
const minuteBookFns = lazyHandlers(() => import("./minuteBook"), "minuteBook");
import * as dashboardFns from "./dashboard";
const dashboardRemediationFns = lazyHandlers(() => import("./dashboardRemediation"), "dashboardRemediation");
import * as meetingTemplatesFns from "./meetingTemplates";
import * as pendingEmailsFns from "./pendingEmails";
const aiChatFns = lazyHandlers(() => import("./aiChat"), "aiChat");
import * as entitySignersFns from "./entitySigners";
import * as roleHolderHistoryFns from "./roleHolderHistory";
const accountingFns = lazyHandlers(() => import("./accounting"), "accounting");
const ledgerChangesFns = lazyHandlers(() => import("./ledgerChanges"), "ledgerChanges");
const yearEndCloseFns = lazyHandlers(() => import("./yearEndClose"), "yearEndClose");
const assetsFns = lazyHandlers(() => import("./assets"), "assets");
const electionsFns = lazyHandlers(() => import("./elections"), "elections");
const exportsFns = lazyHandlers(() => import("./exports"), "exports");
const exportConnectionsFns = lazyHandlers(() => import("./exportConnections"), "exportConnections");
const fundingSourcesFns = lazyHandlers(() => import("./fundingSources"), "fundingSources");
const grantSourcesFns = lazyHandlers(() => import("./grantSources"), "grantSources");
const grantsFns = lazyHandlers(() => import("./grants"), "grants");
const inventoryHubFns = lazyHandlers(() => import("./inventoryHub"), "inventoryHub");
import * as meetingMaterialsFns from "./meetingMaterials";
import * as minutesFns from "./minutes";
const minutesRepairFns = lazyHandlers(() => import("./minutesRepair"), "minutesRepair");
const minutesRepairImportedPortable = minutesRepairFns.repairImportedPortable;
import { listSummariesPortable as minutesListSummariesPortable } from "./minutesSummaries";
import { saveAttendanceGridPortable as minutesSaveAttendanceGridPortable, attendanceRecordsForMeetingPortable as meetingsAttendanceRecordsPortable } from "./minutesAttendance";
const meetingMergeFns = lazyHandlers(() => import("./meetingMerge"), "meetingMerge");
const meetingsMergePortable = meetingMergeFns.mergePortable;
const meetingsMergePreviewPortable = meetingMergeFns.mergePreviewPortable;
import * as notificationsFns from "./notifications";
import * as partyPortalsFns from "./partyPortals";
import * as societyFns from "./society";
import * as governingDocumentFns from "./governingDocuments";
import * as governingDocumentEvidenceFns from "./governingDocumentEvidence";
import * as subscriptionsFns from "./subscriptions";
import * as transparencyFns from "./transparency";
import * as usersFns from "./users";
import * as accessReviewFns from "./accessReview";
import * as volunteersFns from "./volunteers";

const aiAgentsFns = lazyHandlers(() => import("./aiAgents"), "aiAgents");
import * as aiSettingsFns from "./aiSettings";
const apiPlatformFns = lazyHandlers(() => import("./apiPlatform"), "apiPlatform");
const calendarSyncFns = lazyHandlers(() => import("./calendarSync"), "calendarSync");
import * as calendarFeedFns from "./calendarFeed";
const communicationsFns = lazyHandlers(() => import("./communications"), "communications");
import * as documentVersionsFns from "./documentVersions";
const financialHubFns = lazyHandlers(() => import("./financialHub"), "financialHub");
const payeeAliasesFns = lazyHandlers(() => import("./payeeAliases"), "payeeAliases");
const payablesFns = lazyHandlers(() => import("./payables"), "payables");
const importSessionsFns = lazyHandlers(() => import("./importSessions"), "importSessions");
const importReviewQueueFns = lazyHandlers(() => import("./importReviewQueue"), "importReviewQueue");
import * as membersFns from "./members";
const paperlessFns = lazyHandlers(() => import("./paperless"), "paperless");
import * as permissionsFns from "./permissions";
import * as recordLayoutsFns from "./recordLayouts";
import * as roleHoldersFns from "./roleHolders";
import * as secretsFns from "./secrets";
const transcriptsFns = lazyHandlers(() => import("./transcripts"), "transcripts");
const waveCacheFns = lazyHandlers(() => import("./waveCache"), "waveCache");
const workflowsFns = lazyHandlers(() => import("./workflows"), "workflows");

const filingBotFns = lazyHandlers(() => import("./filingBot"), "filingBot");
const legalRecordsFns = lazyHandlers(() => import("./legalRecords"), "legalRecords");

const legalDocumentsFns = lazyHandlers(() => import("./legalDocuments"), "legalDocuments");
const seedRecordTableMetadataFns = lazyHandlers(() => import("./seedRecordTableMetadata"), "seedRecordTableMetadata");

import * as filesFns from "./files";
const intakeFns = lazyHandlers(() => import("./intake"), "intake");
const intakeReviewFns = lazyHandlers(() => import("./intakeReview"), "intakeReview");
const intakeCompactionFns = lazyHandlers(() => import("./intakeCompaction"), "intakeCompaction");

const BILLING_COMMERCE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "invoices:returnToDraft", handler: invoicesFns.returnToDraftPortable }),
  definePortableQuery({ name: "invoices:previousDocument", handler: invoicesFns.previousDocumentPortable }),
  definePortableQuery({ name: "payrollTd1:workspace", handler: payrollTd1Fns.workspacePortable }),
  definePortableMutation({ name: "payrollTd1:applyReviewed", handler: payrollTd1Fns.applyReviewedPortable }),
  definePortableQuery({ name: "payrollRules:workspace", handler: payrollRulesFns.workspacePortable }),
  definePortableQuery({ name: "payrollRules:get", handler: payrollRulesFns.getPortable }),
  definePortableMutation({ name: "payrollRules:saveDraft", handler: payrollRulesFns.saveDraftPortable }),
  definePortableMutation({ name: "payrollRules:review", handler: payrollRulesFns.reviewPortable }),
  definePortableMutation({ name: "payrollRules:publish", handler: payrollRulesFns.publishPortable }),
  definePortableMutation({ name: "payrollRules:retire", handler: payrollRulesFns.retirePortable }),
  definePortableQuery({ name: "payrollRoeWorkflow:workspace", handler: payrollRoeWorkflowFns.workspacePortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:saveCase", handler: payrollRoeWorkflowFns.saveCasePortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:updateChecklist", handler: payrollRoeWorkflowFns.updateChecklistPortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:recordGenerated", handler: payrollRoeWorkflowFns.recordGeneratedPortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:recordSubmission", handler: payrollRoeWorkflowFns.recordSubmissionPortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:recordIssuance", handler: payrollRoeWorkflowFns.recordIssuancePortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:saveFollowUp", handler: payrollRoeWorkflowFns.saveFollowUpPortable }),
  definePortableMutation({ name: "payrollRoeWorkflow:closeCase", handler: payrollRoeWorkflowFns.closeCasePortable }),
  definePortableQuery({ name: "payrollRemittance:workspace", handler: payrollRemittanceFns.workspacePortable }),
  definePortableQuery({ name: "payrollRemittance:preview", handler: payrollRemittanceFns.previewPortable }),
  definePortableMutation({ name: "payrollRemittance:saveDraft", handler: payrollRemittanceFns.saveDraftPortable }),
  definePortableMutation({ name: "payrollRemittance:approve", handler: payrollRemittanceFns.approvePortable }),
  definePortableMutation({ name: "payrollRemittance:recordPreparedExport", handler: payrollRemittanceFns.recordPreparedExportPortable }),
  definePortableMutation({ name: "payrollRemittance:recordManualSubmission", handler: payrollRemittanceFns.recordManualSubmissionPortable }),
  definePortableMutation({ name: "payrollRemittance:reject", handler: payrollRemittanceFns.rejectPortable }),
  definePortableMutation({ name: "payrollRemittance:reconcilePayment", handler: payrollRemittanceFns.reconcilePaymentPortable }),
  definePortableMutation({ name: "payrollRemittance:saveReadiness", handler: payrollRemittanceFns.saveReadinessPortable }),
  definePortableMutation({ name: "payrollRemittance:confirmLegacyAccount", handler: payrollRemittanceFns.confirmLegacyAccountPortable }),
  definePortableQuery({ name: "payrollLeave:workspace", handler: payrollLeaveFns.workspacePortable }),
  definePortableMutation({ name: "payrollLeave:savePeriod", handler: payrollLeaveFns.savePeriodPortable }),
  definePortableMutation({ name: "payrollLeave:saveRequest", handler: payrollLeaveFns.saveRequestPortable }),
  definePortableMutation({ name: "payrollLeave:transitionRequest", handler: payrollLeaveFns.transitionRequestPortable }),
  definePortableQuery({ name: "payStatements:forPayRun", handler: payStatementsFns.forPayRunPortable }),
  definePortableQuery({ name: "payStatements:forEmployee", handler: payStatementsFns.forEmployeePortable }),
  definePortableQuery({ name: "payrollSelfService:employeeAccess", handler: payrollSelfServiceFns.employeeAccessPortable }),
  definePortableQuery({ name: "payrollSelfService:pendingRequests", handler: payrollSelfServiceFns.pendingRequestsPortable }),
  definePortableQuery({ name: "payrollSelfService:pendingRequestCount", handler: payrollSelfServiceFns.pendingRequestCountPortable }),
  definePortableMutation({ name: "payrollSelfService:invite", handler: payrollSelfServiceFns.invitePortable }),
  definePortableMutation({ name: "payrollSelfService:renewLink", handler: payrollSelfServiceFns.renewLinkPortable }),
  definePortableMutation({ name: "payrollSelfService:revokeLink", handler: payrollSelfServiceFns.revokeLinkPortable }),
  definePortableMutation({ name: "payrollSelfService:approveRequest", handler: payrollSelfServiceFns.approveRequestPortable }),
  definePortableMutation({ name: "payrollSelfService:declineRequest", handler: payrollSelfServiceFns.declineRequestPortable }),
  definePortableQuery({ name: "payrollSelfService:runStatements", handler: payrollSelfServiceFns.runStatementsPortable }),
  definePortableMutation({ name: "payrollSelfService:publishT4Copies", handler: payrollSelfServiceFns.publishT4CopiesPortable }),
  definePortableQuery({ name: "payrollSelfService:publishedT4Copies", handler: payrollSelfServiceFns.publishedT4CopiesPortable }),
  definePortableQuery({ name: "employeePay:page", access: { audience: "public" }, handler: payrollSelfServiceFns.pagePortable }),
  definePortableMutation({ name: "employeePay:verify", access: { audience: "public" }, handler: payrollSelfServiceFns.verifyPortable }),
  definePortableMutation({ name: "employeePay:endSession", access: { audience: "public" }, handler: payrollSelfServiceFns.endSessionPortable }),
  definePortableQuery({ name: "employeePay:olderStatements", access: { audience: "public" }, handler: payrollSelfServiceFns.olderStatementsPortable }),
  definePortableMutation({ name: "employeePay:openStatement", access: { audience: "public" }, handler: payrollSelfServiceFns.openStatementPortable }),
  definePortableMutation({ name: "employeePay:openT4", access: { audience: "public" }, handler: payrollSelfServiceFns.openT4Portable }),
  definePortableMutation({ name: "employeePay:submitTd1", access: { audience: "public" }, handler: payrollSelfServiceFns.submitTd1Portable }),
  definePortableMutation({ name: "employeePay:submitAddress", access: { audience: "public" }, handler: payrollSelfServiceFns.submitAddressPortable }),
  definePortableQuery({ name: "recordLinks:sourceRecords", handler: recordLinksFns.sourceRecordsPortable }),
  definePortableQuery({ name: "recordLinks:transactionLinks", handler: recordLinksFns.transactionLinksPortable }),
  definePortableQuery({ name: "recordLinks:documentLinks", handler: recordLinksFns.documentLinksPortable }),
  definePortableQuery({ name: "recordLinks:importedSources", handler: recordLinksFns.importedSourcesPortable }),
  definePortableQuery({ name: "recordLinks:importedLines", handler: recordLinksFns.importedLinesPortable }),
  definePortableMutation({ name: "bills:linkBankPayment", handler: billsFns.linkBankPaymentPortable }),
  definePortableMutation({ name: "financialHub:importBrowserWaveTransactions", handler: financialProviderRefreshFns.importBrowserWaveTransactionsPortable }),
  definePortableQuery({ name: "payrollCalculation:workspace", handler: payrollCalculationFns.workspacePortable }),
  definePortableQuery({ name: "payrollCalculation:preview", handler: payrollCalculationFns.previewPortable }),
  definePortableQuery({ name: "payrollCalculation:exportContext", handler: payrollCalculationFns.exportContextPortable }),
  definePortableQuery({ name: "payrollCalculation:home", handler: payrollCalculationFns.homePortable }),
  definePortableMutation({ name: "payrollCalculation:saveEmployerSettings", handler: payrollCalculationFns.saveEmployerSettingsPortable }),
  definePortableMutation({ name: "payrollCalculation:saveProfile", handler: payrollCalculationFns.saveProfilePortable }),
  definePortableMutation({ name: "payrollCalculation:saveEarningCode", handler: payrollCalculationFns.saveEarningCodePortable }),
  definePortableMutation({ name: "payrollCalculation:saveWorkDay", handler: payrollCalculationFns.saveWorkDayPortable }),
  definePortableMutation({ name: "payrollCalculation:saveTimesheet", handler: payrollCalculationFns.saveTimesheetPortable }),
  definePortableMutation({ name: "payrollCalculation:saveOpeningBalance", handler: payrollCalculationFns.saveOpeningBalancePortable }),
  definePortableMutation({ name: "payrollCalculation:saveDraft", handler: payrollCalculationFns.saveDraftPortable }),
  definePortableMutation({ name: "payrollCalculation:approve", handler: payrollCalculationFns.approvePortable }),
  definePortableMutation({ name: "payrollCalculation:finalize", handler: payrollCalculationFns.finalizePortable }),
  definePortableMutation({ name: "payrollCalculation:reverse", handler: payrollCalculationFns.reversePortable }),
  definePortableMutation({ name: "payrollCalculation:recordPayment", handler: payrollCalculationFns.recordPaymentPortable }),
  definePortableQuery({ name: "costPlanning:workspace", handler: costPlanningFns.workspacePortable }),
  definePortableQuery({ name: "costPlanning:sourcePage", handler: costPlanningFns.sourcePagePortable }),
  definePortableMutation({ name: "costPlanning:savePeriod", handler: costPlanningFns.savePeriodPortable }),
  definePortableMutation({ name: "costPlanning:saveCost", handler: costPlanningFns.saveCostPortable }),
  definePortableMutation({ name: "costPlanning:saveStaff", handler: costPlanningFns.saveStaffPortable }),
  definePortableMutation({ name: "costPlanning:setArchived", handler: costPlanningFns.setArchivedPortable }),
  definePortableMutation({ name: "costPlanning:importSource", handler: costPlanningFns.importSourcePortable }),
  // Durable billing delivery automation
  definePortableQuery({ name: "billingAutomation:sourcePage", handler: billingAutomationFns.sourcePagePortable }),
  definePortableQuery({ name: "billingAutomation:workspace", handler: billingAutomationFns.workspacePortable }),
  definePortableMutation({ name: "billingAutomation:saveSettings", handler: billingAutomationFns.saveSettingsPortable }),
  definePortableMutation({ name: "billingAutomation:saveSchedule", handler: billingAutomationFns.saveSchedulePortable }),
  definePortableMutation({ name: "billingAutomation:setScheduleActive", handler: billingAutomationFns.setScheduleActivePortable }),
  definePortableMutation({ name: "billingAutomation:prepareDue", handler: billingAutomationFns.prepareDuePortable }),
  definePortableMutation({ name: "billingAutomation:claimRun", handler: billingAutomationFns.claimRunPortable }),
  definePortableMutation({ name: "billingAutomation:retryRun", handler: billingAutomationFns.retryRunPortable }),
  definePortableQuery({ name: "billingAutomation:getRun", handler: billingAutomationFns.getRunPortable }),
  definePortableMutation({ name: "billingAutomation:deliverLocal", handler: billingAutomationFns.deliverLocalPortable }),
  // Commerce report composer and paginated sources
  definePortableQuery({ name: "commerceReports:sourcePage", handler: commerceReportsFns.sourcePagePortable }),
  definePortableQuery({ name: "commerceReports:listDefinitions", handler: commerceReportsFns.listDefinitionsPortable }),
  definePortableQuery({ name: "commerceReports:getDefinition", handler: commerceReportsFns.getDefinitionPortable }),
  definePortableMutation({ name: "commerceReports:saveDefinition", handler: commerceReportsFns.saveDefinitionPortable }),
  definePortableMutation({ name: "commerceReports:duplicateDefinition", handler: commerceReportsFns.duplicateDefinitionPortable }),
  definePortableMutation({ name: "commerceReports:archiveDefinition", handler: commerceReportsFns.archiveDefinitionPortable }),
  definePortableQuery({ name: "commerceReports:listPresets", handler: commerceReportsFns.listPresetsPortable }),
  definePortableMutation({ name: "commerceReports:savePreset", handler: commerceReportsFns.savePresetPortable }),
  definePortableMutation({ name: "commerceReports:removePreset", handler: commerceReportsFns.removePresetPortable }),
  // Billing preferences and customer documents
  definePortableQuery({ name: "invoicePreferences:workspace", handler: invoicePreferencesFns.workspacePortable }),
  definePortableQuery({ name: "invoicePreferences:collectionPage", handler: invoicePreferencesFns.collectionPagePortable }),
  definePortableMutation({ name: "invoicePreferences:saveProfile", handler: invoicePreferencesFns.saveProfilePortable }),
  definePortableMutation({ name: "invoicePreferences:savePriceList", handler: invoicePreferencesFns.savePriceListPortable }),
  definePortableMutation({ name: "invoicePreferences:assignCustomer", handler: invoicePreferencesFns.assignCustomerPortable }),
  definePortableMutation({ name: "invoicePreferences:saveView", handler: invoicePreferencesFns.saveViewPortable }),
  definePortableMutation({ name: "invoicePreferences:removeView", handler: invoicePreferencesFns.removeViewPortable }),
  definePortableQuery({ name: "billingDocuments:workspace", handler: billingDocumentsFns.workspacePortable }),
  definePortableMutation({ name: "billingDocuments:upsertQuote", handler: billingDocumentsFns.upsertQuotePortable }),
  definePortableMutation({ name: "billingDocuments:setQuoteStatus", handler: billingDocumentsFns.setQuoteStatusPortable }),
  definePortableMutation({ name: "billingDocuments:reviseQuote", handler: billingDocumentsFns.reviseQuotePortable }),
  definePortableMutation({ name: "billingDocuments:convertQuote", handler: billingDocumentsFns.convertQuotePortable }),
  definePortableQuery({ name: "billingDocuments:customerStatement", handler: billingDocumentsFns.customerStatementPortable }),
  definePortableMutation({ name: "billingDocuments:saveStatementSnapshot", handler: billingDocumentsFns.saveStatementSnapshotPortable }),
  definePortableQuery({ name: "billingDocuments:repairOperations", handler: billingDocumentsFns.repairOperationsPortable }),
  definePortableMutation({ name: "billingDocuments:saveRepairDispatch", handler: billingDocumentsFns.saveRepairDispatchPortable }),
  definePortableMutation({ name: "billingDocuments:requestRepairApproval", handler: billingDocumentsFns.requestRepairApprovalPortable }),
  definePortableMutation({ name: "billingDocuments:decideRepairApproval", handler: billingDocumentsFns.decideRepairApprovalPortable }),
  definePortableMutation({ name: "billingDocuments:startRepairTimer", handler: billingDocumentsFns.startRepairTimerPortable }),
  definePortableMutation({ name: "billingDocuments:stopRepairTimer", handler: billingDocumentsFns.stopRepairTimerPortable }),
  definePortableMutation({ name: "billingDocuments:syncRepairTimeCharges", handler: billingDocumentsFns.syncRepairTimeChargesPortable }),
  definePortableMutation({ name: "billingDocuments:saveRepairTime", handler: billingDocumentsFns.saveRepairTimePortable }),
  definePortableMutation({ name: "billingDocuments:removeRepairTime", handler: billingDocumentsFns.removeRepairTimePortable }),
  definePortableMutation({ name: "billingDocuments:setRepairStatus", handler: billingDocumentsFns.setRepairStatusGuardedPortable }),
  definePortableMutation({ name: "billingDocuments:invoiceRepair", handler: billingDocumentsFns.invoiceRepairGuardedPortable }),
];

// The statement reconciliation tied to the books (one statement, moving a line, matching a book entry).
const RECONCILIATION_BOOKS_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "reconciliation:statement", handler: reconciliationFns.statementPortable }),
  definePortableMutation({ name: "reconciliation:moveTransaction", handler: reconciliationFns.moveTransactionPortable }),
  definePortableMutation({ name: "reconciliation:matchBookEntry", handler: reconciliationFns.matchBookEntryPortable }),
  definePortableMutation({ name: "reconciliation:unmatchBookEntry", handler: reconciliationFns.unmatchBookEntryPortable }),
  definePortableMutation({ name: "reconciliation:setBookLineCleared", handler: reconciliationFns.setBookLineClearedPortable }),
  definePortableQuery({ name: "reconciliation:closeReadiness", handler: reconciliationFns.closeReadinessPortable }),
  definePortableQuery({ name: "accounting:reconciliationRuns", handler: accountingFns.reconciliationRunsPortable }),
];

// Things attached to a task (kept apart: one more entry in the list below is past what the checker can type).
const TASK_ATTACHMENT_FUNCTIONS: PortableFunctionDef[] = [
  // taskAttachments
  definePortableQuery({ name: "taskAttachments:listForTask", handler: taskAttachmentsFns.listForTask }),
  definePortableQuery({ name: "taskAttachments:listByKind", handler: taskAttachmentsFns.listByKind }),
  definePortableMutation({ name: "taskAttachments:attach", handler: taskAttachmentsFns.attachToTask }),
  definePortableMutation({ name: "taskAttachments:detach", handler: taskAttachmentsFns.detachFromTask }),
  // listViews
  definePortableQuery({ name: "listViews:list", handler: listViewsFns.listPortable }),
  definePortableMutation({ name: "listViews:create", handler: listViewsFns.createPortable }),
  definePortableMutation({ name: "listViews:update", handler: listViewsFns.updatePortable }),
  definePortableMutation({ name: "listViews:remove", handler: listViewsFns.removePortable }),
  definePortableMutation({ name: "listViews:importInvoiceViews", handler: listViewsFns.importInvoiceViewsPortable }),
];

// Meeting notes: AI draft and action items (shared/functions/meetingNotes.ts),
// and recordings kept in workspace file storage (shared/functions/meetingRecordings.ts).
const MEETING_NOTES_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "meetingRecordings:settings", handler: meetingRecordingsFns.settingsPortable }),
  definePortableMutation({ name: "meetingRecordings:setPreference", handler: meetingRecordingsFns.setPreferencePortable }),
  definePortableQuery({ name: "meetingRecordings:list", handler: meetingRecordingsFns.listPortable }),
  definePortableMutation({ name: "meetingRecordings:generateUploadUrl", handler: meetingRecordingsFns.generateUploadUrlPortable }),
  definePortableMutation({ name: "meetingRecordings:attach", handler: meetingRecordingsFns.attachPortable }),
  definePortableMutation({ name: "meetingRecordings:remove", handler: meetingRecordingsFns.removePortable }),
  definePortableMutation({ name: "meetings:saveNotesDraft", handler: meetingNotesFns.saveNotesDraftPortable }),
  definePortableQuery({ name: "meetings:notesSkillContext", handler: meetingNotesFns.notesSkillContextPortable }),
  definePortableMutation({ name: "meetings:discardNotesDraft", handler: meetingNotesFns.discardNotesDraftPortable }),
  definePortableMutation({ name: "meetings:setNoteActionItems", handler: meetingNotesFns.setNoteActionItemsPortable }),
  definePortableMutation({ name: "meetings:createTaskFromNoteAction", handler: meetingNotesFns.createTaskFromNoteActionPortable }),
  definePortableQuery({ name: "meetingPersonalNotes:mine", handler: meetingPersonalNotesFns.minePortable }),
  definePortableQuery({ name: "meetingPersonalNotes:shared", handler: meetingPersonalNotesFns.sharedPortable }),
  definePortableMutation({ name: "meetingPersonalNotes:save", handler: meetingPersonalNotesFns.savePortable }),
  definePortableMutation({ name: "meetingPersonalNotes:setShared", handler: meetingPersonalNotesFns.setSharedPortable }),
  definePortableMutation({ name: "meetingPersonalNotes:remove", handler: meetingPersonalNotesFns.removePortable }),
];

const BUSINESS_EVIDENCE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "businessEvidence:list", handler: businessEvidenceFns.list }),
  definePortableQuery({ name: "businessEvidence:choices", handler: businessEvidenceFns.choices }),
  definePortableMutation({ name: "businessEvidence:save", handler: businessEvidenceFns.save }),
  definePortableMutation({ name: "businessEvidence:reviewDirectorConsent", handler: businessEvidenceFns.reviewDirectorConsent }),
  // Director consent evidence states, derived from the consent register.
  definePortableQuery({ name: "directors:consentStates", handler: directorsFns.directorConsentStates }),
];

// Recording an incorporation and applying a registry-document import (kept
// apart: one more entry in the list below is past what the checker can type).
const ORGANIZATION_REGISTRY_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "organizationDetails:recordIncorporation", handler: organizationDetailsFns.recordIncorporationPortable }),
  // Without the hosted vault writer, a corporation key is recorded as custody only (never stored in plain text).
  definePortableMutation({ name: "organizationDetails:applyRegistryImport", handler: organizationDetailsFns.applyRegistryImportPortable }),
];

// Dismissing dashboard recommendations and acknowledging requirements, on the
// dashboard and the obligations page (kept apart for the same reason).
const DASHBOARD_DISMISSAL_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "dashboardRemediation:dismissItem", handler: dashboardRemediationFns.dismissItemPortable }),
  definePortableMutation({ name: "dashboardRemediation:acknowledgeItem", handler: dashboardRemediationFns.acknowledgeItemPortable }),
  definePortableMutation({ name: "dashboardRemediation:restoreItem", handler: dashboardRemediationFns.restoreItemPortable }),
  definePortableMutation({ name: "dashboardRemediation:snoozeItem", handler: dashboardRemediationFns.snoozeItemPortable }),
  definePortableMutation({ name: "dashboardRemediation:cancelSnooze", handler: dashboardRemediationFns.cancelSnoozePortable }),
  definePortableMutation({ name: "complianceObligations:acknowledgeDecision", handler: complianceObligationsFns.acknowledgeDecisionPortable }),
];

// Governing-document and privacy-policy evidence (kept apart for the same reason).
const GOVERNING_EVIDENCE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "society:setGoverningDocumentEvidence", handler: governingDocumentEvidenceFns.setGoverningDocumentEvidencePortable }),
  definePortableMutation({ name: "society:verifyGoverningDocumentCurrent", handler: governingDocumentEvidenceFns.verifyGoverningDocumentCurrentPortable }),
  definePortableMutation({ name: "society:recordPrivacyReview", handler: governingDocumentEvidenceFns.recordPrivacyReviewPortable }),
];

// Its own list: one more entry in the main array makes the union too complex for tsc.
const PAYROLL_PROVIDER_DRAW_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "payroll:linkProviderDraws", handler: payrollProviderDrawsFns.linkProviderDrawsPortable }),
  // A bank line's grant entries (transaction panel).
  definePortableQuery({ name: "grants:linksForTransaction", handler: grantsFns.linksForTransactionPortable }),
];

// Payroll controls: ending employment, pay run sign-off and ledger posting.
const PAYROLL_CONTROL_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "employees:payrollHistory", handler: employeesFns.employeePayrollHistory }),
  definePortableMutation({ name: "employees:endEmployment", handler: employeesFns.employeeEndEmployment }),
  definePortableQuery({ name: "payrollCalculation:signoff", handler: payrollSignoffFns.signoffPortable }),
  definePortableMutation({ name: "payroll:saveSelfApproval", handler: payrollSignoffFns.saveSelfApprovalPortable }),
  definePortableMutation({ name: "payrollCalculation:postToLedger", handler: payrollCalculationFns.postToLedgerPortable }),
  definePortableQuery({ name: "payroll:ledgerStatus", handler: payrollLedgerPostingFns.ledgerStatusPortable }),
  definePortableQuery({ name: "payroll:ledgerAccounts", handler: payrollLedgerPostingFns.ledgerAccountsPortable }),
  definePortableMutation({ name: "payroll:saveLedgerAccounts", handler: payrollLedgerPostingFns.saveLedgerAccountsPortable }),
  definePortableQuery({ name: "payroll:registerRunPosting", handler: payrollLedgerPostingFns.registerRunPostingPortable }),
  definePortableMutation({ name: "payroll:postRegisterRun", handler: payrollLedgerPostingFns.postRegisterRunPortable }),
  definePortableMutation({ name: "payroll:saveEhtAccount", handler: payrollLedgerPostingFns.saveEhtAccountPortable }),
];

// Recurring earnings and deductions on an employee's payroll profile (shared/functions/payrollRecurring.ts).
const PAYROLL_RECURRING_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "payrollCalculation:recurringItems", handler: payrollCalculationFns.recurringItemsPortable }),
  definePortableMutation({ name: "payrollCalculation:saveRecurringItem", handler: payrollCalculationFns.saveRecurringItemPortable }),
  definePortableMutation({ name: "payrollCalculation:changeRecurringItem", handler: payrollCalculationFns.changeRecurringItemPortable }),
  definePortableMutation({ name: "payrollCalculation:removeRecurringItem", handler: payrollCalculationFns.removeRecurringItemPortable }),
];

const INSURANCE_CLAUSE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "insurance:clauseChecksFor", handler: clauseChecks.readChecks }),
  definePortableMutation({ name: "insurance:saveClause", handler: clauseChecks.saveCheck }),
  definePortableMutation({ name: "insurance:confirmClause", handler: clauseChecks.confirmCheck }),
];

const ORG_CHART_ASSIGNMENT_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "orgChartAssignments:list", handler: orgChartAssignmentsFns.listPortable }),
  definePortableQuery({ name: "orgChartAssignments:listAsOf", handler: orgChartAssignmentsFns.listAsOfPortable }),
  definePortableMutation({ name: "orgChartAssignments:upsert", handler: orgChartAssignmentsFns.upsertPortable }),
  definePortableMutation({ name: "orgChartAssignments:remove", handler: orgChartAssignmentsFns.removePortable }),
  definePortableMutation({ name: "orgChartAssignments:setInternalTitle", handler: orgChartAssignmentsFns.setInternalTitlePortable }),
];

// Chart-of-accounts upkeep and journal-entry attachments (their own list, for the same union-size reason).
const CHART_ACCOUNT_UPKEEP_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "accounting:setChartAccountArchived", handler: accountingFns.setChartAccountArchivedPortable }),
  definePortableMutation({ name: "accounting:deleteChartAccount", handler: accountingFns.deleteChartAccountPortable }),
  definePortableMutation({ name: "accounting:confirmAccountSubtypes", handler: accountingFns.confirmAccountSubtypesPortable }),
  definePortableMutation({ name: "accounting:setJournalEntryAttachments", handler: accountingFns.setJournalEntryAttachmentsPortable }),
];

// The Accounts page side panel, grouping and merging (its own list, for the same union-size reason).
const BANK_ACCOUNT_PANEL_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "bankAccounts:transactions", handler: bankAccountsFns.accountTransactionsPortable }),
  definePortableMutation({ name: "bankAccounts:setGroup", handler: bankAccountsFns.setGroupPortable }),
  definePortableMutation({ name: "bankAccounts:setParent", handler: bankAccountsFns.setParentPortable }),
  definePortableQuery({ name: "bankAccounts:mergePreview", handler: bankAccountsFns.mergePreviewPortable }),
  definePortableMutation({ name: "bankAccounts:mergeAccounts", handler: bankAccountsFns.mergeAccountsPortable }),
  definePortableMutation({ name: "bankAccounts:undoMerge", handler: bankAccountsFns.undoMergePortable }),
];

// Bounded reads behind the finance home screens: "Needs you", names, the account panel's history.
const FINANCE_HOME_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "financeHome:needsYou", handler: financeHomeFns.needsYouPortable }),
  definePortableQuery({ name: "financeHome:budgetYear", handler: financeHomeFns.budgetYearPortable }),
  definePortableQuery({ name: "financeHome:referenceNames", handler: financeHomeFns.referenceNamesPortable }),
  definePortableQuery({ name: "financeHome:transactionsByIds", handler: financeHomeFns.transactionsByIdsPortable }),
  definePortableQuery({ name: "financeHome:accountHistory", handler: financeHomeFns.accountHistoryPortable }),
  definePortableQuery({ name: "documents:pickerOptions", handler: documentPickerFns.pickerOptionsPortable }),
];

// Payment records: the cheque register, pre-authorized debit agreements and remittance advice (own list).
const PAYMENT_RECORD_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "cheques:register", handler: chequesFns.registerPortable }),
  definePortableQuery({ name: "cheques:nextNumber", handler: chequesFns.nextNumberPortable }),
  definePortableQuery({ name: "cheques:forTransaction", handler: chequesFns.forTransactionPortable }),
  definePortableQuery({ name: "cheques:outstandingForAccount", handler: chequesFns.outstandingForAccountPortable }),
  definePortableQuery({ name: "cheques:payOptions", handler: chequesFns.payOptionsPortable }),
  definePortableMutation({ name: "cheques:create", handler: chequesFns.createPortable }),
  definePortableMutation({ name: "cheques:update", handler: chequesFns.updatePortable }),
  definePortableMutation({ name: "cheques:voidCheque", handler: chequesFns.voidPortable }),
  definePortableMutation({ name: "cheques:stop", handler: chequesFns.stopPortable }),
  definePortableMutation({ name: "cheques:clear", handler: chequesFns.clearPortable }),
  definePortableMutation({ name: "cheques:clearMany", handler: chequesFns.clearManyPortable }),
  definePortableMutation({ name: "cheques:unclear", handler: chequesFns.unclearPortable }),
  definePortableMutation({ name: "cheques:backfill", handler: chequesFns.backfillPortable }),
  definePortableQuery({ name: "padAgreements:workspace", handler: padAgreementsFns.workspacePortable }),
  definePortableQuery({ name: "padAgreements:forVendor", handler: padAgreementsFns.forVendorPortable }),
  definePortableQuery({ name: "padAgreements:forTransaction", handler: padAgreementsFns.forTransactionPortable }),
  definePortableMutation({ name: "padAgreements:save", handler: padAgreementsFns.savePortable }),
  definePortableMutation({ name: "padAgreements:approve", handler: padAgreementsFns.approvePortable }),
  definePortableMutation({ name: "padAgreements:discardChange", handler: padAgreementsFns.discardChangePortable }),
  definePortableMutation({ name: "padAgreements:end", handler: padAgreementsFns.endPortable }),
  definePortableMutation({ name: "padAgreements:scan", handler: padAgreementsFns.scanPortable }),
  definePortableMutation({ name: "padAgreements:resolve", handler: padAgreementsFns.resolvePortable }),
  definePortableQuery({ name: "remittanceAdvice:forRecord", handler: remittanceAdviceFns.forRecordPortable }),
  definePortableQuery({ name: "remittanceAdvice:get", handler: remittanceAdviceFns.getPortable }),
  definePortableQuery({ name: "remittanceAdvice:settings", handler: remittanceAdviceFns.settingsPortable }),
  definePortableMutation({ name: "remittanceAdvice:send", handler: remittanceAdviceFns.sendPortable }),
  definePortableMutation({ name: "remittanceAdvice:skip", handler: remittanceAdviceFns.skipPortable }),
  definePortableMutation({ name: "remittanceAdvice:setDefault", handler: remittanceAdviceFns.setDefaultPortable }),
  definePortableMutation({ name: "remittanceAdvice:setVendorSetting", handler: remittanceAdviceFns.setVendorSettingPortable }),
];

// Grant budgets, deferred contributions and transfers between funds (own list for the union-size limit).
const FUND_ACCOUNTING_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "fundAccounting:grantOverview", handler: fundAccountingFns.grantOverviewPortable }),
  definePortableQuery({ name: "fundAccounting:grantCsjClaim", handler: fundAccountingFns.grantCsjClaimPortable }),
  definePortableMutation({ name: "fundAccounting:saveGrantBudgetLines", handler: fundAccountingFns.saveGrantBudgetLinesPortable }),
  definePortableMutation({ name: "fundAccounting:saveGrantDeferralSettings", handler: fundAccountingFns.saveGrantDeferralSettingsPortable }),
  definePortableMutation({ name: "fundAccounting:postGrantDeferral", handler: fundAccountingFns.postGrantDeferralPortable }),
  definePortableMutation({ name: "fundAccounting:undoGrantDeferral", handler: fundAccountingFns.undoGrantDeferralPortable }),
  definePortableQuery({ name: "fundAccounting:interfundTransfers", handler: fundAccountingFns.interfundTransfersPortable }),
  definePortableQuery({ name: "fundAccounting:interfundDefaults", handler: fundAccountingFns.interfundDefaultsPortable }),
  definePortableMutation({ name: "fundAccounting:saveInterfundTransfer", handler: fundAccountingFns.saveInterfundTransferPortable }),
  definePortableMutation({ name: "fundAccounting:approveInterfundTransfer", handler: fundAccountingFns.approveInterfundTransferPortable }),
  definePortableMutation({ name: "fundAccounting:postInterfundTransfer", handler: fundAccountingFns.postInterfundTransferPortable }),
  definePortableMutation({ name: "fundAccounting:voidInterfundTransfer", handler: fundAccountingFns.voidInterfundTransferPortable }),
];

// Receipt capture: reading receipts and email-in settings (its own list, for the same union-size reason).
const RECEIPT_CAPTURE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "receiptCapture:forDocument", handler: receiptCaptureFns.forDocumentPortable }),
  definePortableMutation({ name: "receiptCapture:recordReading", handler: receiptCaptureFns.recordReadingPortable }),
  definePortableMutation({ name: "receiptCapture:confirm", handler: receiptCaptureFns.confirmPortable }),
  definePortableQuery({ name: "receiptCapture:paperlessTarget", handler: receiptCaptureFns.paperlessTargetPortable }),
  definePortableMutation({ name: "receiptCapture:addFromPaperless", handler: receiptCaptureFns.addFromPaperlessPortable }),
  definePortableQuery({ name: "receiptCapture:settings", handler: receiptCaptureFns.settingsPortable }),
  definePortableQuery({ name: "receiptCapture:receiptRule", handler: receiptCaptureFns.receiptRulePortable }),
  definePortableMutation({ name: "receiptCapture:setAiReading", handler: receiptCaptureFns.setAiReadingPortable }),
  definePortableMutation({ name: "receiptCapture:setAllowedSenders", handler: receiptCaptureFns.setAllowedSendersPortable }),
  definePortableMutation({ name: "receiptCapture:turnOffEmailIn", handler: receiptCaptureFns.turnOffEmailInPortable }),
];

// Books history, year-end close and the accountant hand-off (their own list, for the same union-size reason).
const BOOKS_CLOSE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "accounting:reverseJournalEntry", handler: accountingFns.reverseJournalEntryPortable }),
  // ledgerChanges
  definePortableQuery({ name: "ledgerChanges:forRecord", handler: ledgerChangesFns.forRecordPortable }),
  definePortableQuery({ name: "ledgerChanges:afterClose", handler: ledgerChangesFns.afterClosePortable }),
  definePortableQuery({ name: "ledgerChanges:recent", handler: ledgerChangesFns.recentPortable }),
  definePortableQuery({ name: "ledgerChanges:log", handler: ledgerChangesFns.logPortable }),
  definePortableQuery({ name: "ledgerChanges:exportPage", handler: ledgerChangesFns.exportPagePortable }),
  // yearEndClose
  definePortableQuery({ name: "yearEndClose:overview", handler: yearEndCloseFns.overviewPortable }),
  definePortableQuery({ name: "yearEndClose:adjustments", handler: yearEndCloseFns.adjustmentsPortable }),
  definePortableQuery({ name: "yearEndClose:worksheets", handler: yearEndCloseFns.worksheetsPortable }),
  definePortableQuery({ name: "yearEndClose:handoffPack", handler: yearEndCloseFns.handoffPackPortable }),
  definePortableMutation({ name: "yearEndClose:proposeAdjustment", handler: yearEndCloseFns.proposeAdjustmentPortable }),
  definePortableMutation({ name: "yearEndClose:withdrawAdjustment", handler: yearEndCloseFns.withdrawAdjustmentPortable }),
  definePortableMutation({ name: "yearEndClose:decideAdjustment", handler: yearEndCloseFns.decideAdjustmentPortable }),
  definePortableMutation({ name: "yearEndClose:postAdjustment", handler: yearEndCloseFns.postAdjustmentPortable }),
  definePortableMutation({ name: "yearEndClose:postClosingEntry", handler: yearEndCloseFns.postClosingEntryPortable }),
  definePortableMutation({ name: "yearEndClose:reverseClosingEntry", handler: yearEndCloseFns.reverseClosingEntryPortable }),
  definePortableMutation({ name: "yearEndClose:setCraCodes", handler: yearEndCloseFns.setCraCodesPortable }),
];

// GST/HST and PST returns and the rebate (its own list, for the same union-size reason).
const SALES_TAX_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "salesTax:overview", handler: salesTaxFns.overviewPortable }),
  definePortableQuery({ name: "salesTax:worksheet", handler: salesTaxFns.worksheetPortable }),
  definePortableMutation({ name: "salesTax:saveSettings", handler: salesTaxFns.saveSettingsPortable }),
  definePortableMutation({ name: "salesTax:markFiled", handler: salesTaxFns.markFiledPortable }),
  definePortableMutation({ name: "salesTax:reopen", handler: salesTaxFns.reopenPortable }),
  definePortableMutation({ name: "salesTax:recordPayment", handler: salesTaxFns.recordPaymentPortable }),
  definePortableMutation({ name: "salesTax:removePayment", handler: salesTaxFns.removePaymentPortable }),
];

// Getting bank data and old books in: statement files, saved CSV layouts, the
// QuickBooks / Xero / Wave books import and Bank of Canada rates (its own list,
// for the same union-size reason).
const FINANCE_IMPORT_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "bankImports:previewStatement", handler: bankImportsFns.previewStatementPortable }),
  definePortableMutation({ name: "bankImports:importStatement", handler: bankImportsFns.importStatementPortable }),
  definePortableQuery({ name: "bankImports:recentImports", handler: bankImportsFns.recentImportsPortable }),
  definePortableQuery({ name: "bankImports:csvMappings", handler: bankImportsFns.csvMappingsPortable }),
  definePortableMutation({ name: "bankImports:saveCsvMapping", handler: bankImportsFns.saveCsvMappingPortable }),
  definePortableMutation({ name: "bankImports:removeCsvMapping", handler: bankImportsFns.removeCsvMappingPortable }),
  definePortableMutation({ name: "bankImports:undoImport", handler: bankImportsFns.undoImportPortable }),
  definePortableQuery({ name: "bankLines:lineDeletion", handler: bankLinesFns.lineDeletionPortable }),
  definePortableMutation({ name: "bankLines:deleteLine", handler: bankLinesFns.deleteLinePortable }),
  definePortableMutation({ name: "bankLines:acceptSuggestions", handler: bankLinesFns.acceptSuggestionsPortable }),
  definePortableMutation({ name: "bankLines:dismissSuggestions", handler: bankLinesFns.dismissSuggestionsPortable }),
  // Batched bank-line jobs (rule runs, suggestions, undone imports): the local runtimes continue them from the screen.
  definePortableMutation({ name: "transactionRules:startSuggestions", handler: transactionJobsFns.startSuggestPortable }),
  definePortableMutation({ name: "transactionRules:continueJob", handler: transactionJobsFns.continueJobPortable }),
  definePortableMutation({ name: "transactionRules:startCitationBackfill", handler: transactionJobsFns.startCitationBackfillPortable }),
  definePortableQuery({ name: "transactionRules:job", handler: transactionJobsFns.jobPortable }),
  definePortableQuery({ name: "transactionRules:recentJobs", handler: transactionJobsFns.recentJobsPortable }),
  definePortableQuery({ name: "booksImport:context", handler: booksImportFns.contextPortable }),
  definePortableQuery({ name: "booksImport:existingKeys", handler: booksImportFns.existingKeysPortable }),
  definePortableMutation({ name: "booksImport:start", handler: booksImportFns.startPortable }),
  definePortableMutation({ name: "booksImport:postEntries", handler: booksImportFns.postEntriesPortable }),
  definePortableMutation({ name: "booksImport:finish", handler: booksImportFns.finishPortable }),
  definePortableMutation({ name: "booksImport:undo", handler: booksImportFns.undoPortable }),
  definePortableQuery({ name: "exchangeRates:rates", handler: exchangeRatesFns.ratesPortable }),
  definePortableQuery({ name: "exchangeRates:quote", handler: exchangeRatesFns.quotePortable }),
  definePortableMutation({ name: "exchangeRates:saveBankOfCanadaRates", handler: exchangeRatesFns.saveBankOfCanadaRatesPortable }),
];

// Backup ZIP reconnect manifest (its own list, for the same union-size reason).
const EXPORT_MANIFEST_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "exports:connectionsManifest", handler: exportConnectionsFns.connectionsManifestPortable }),
];

// Card payments, payment batches, recurring entries and depreciation (own list, for the same union-size reason).
const PAYMENTS_AND_SCHEDULES_FUNCTIONS: PortableFunctionDef[] = [
  // online card payments (connecting Stripe, checkout and webhooks are hosted only)
  definePortableQuery({ name: "onlinePayments:workspace", handler: onlinePaymentsFns.workspacePortable }),
  definePortableQuery({ name: "onlinePayments:forInvoice", handler: onlinePaymentsFns.forInvoicePortable }),
  definePortableQuery({ name: "onlinePayments:publicPayPage", handler: onlinePaymentsFns.publicPayPagePortable }),
  definePortableMutation({ name: "onlinePayments:createPayLink", handler: onlinePaymentsFns.createPayLinkPortable }),
  definePortableMutation({ name: "onlinePayments:revokePayLink", handler: onlinePaymentsFns.revokePayLinkPortable }),
  definePortableMutation({ name: "onlinePayments:saveAccounts", handler: onlinePaymentsFns.saveAccountsPortable }),
  definePortableMutation({ name: "onlinePayments:retryPayment", handler: onlinePaymentsFns.retryPaymentPortable }),
  definePortableMutation({ name: "onlinePayments:matchPayout", handler: onlinePaymentsFns.matchPayoutPortable }),
  definePortableMutation({ name: "onlinePayments:unmatchPayout", handler: onlinePaymentsFns.unmatchPayoutPortable }),
];

const PAYMENT_BATCH_FUNCTIONS: PortableFunctionDef[] = [
  // payment batches (bank details and bank files are hosted only)
  definePortableQuery({ name: "paymentBatches:workspace", handler: paymentBatchesFns.workspacePortable }),
  definePortableMutation({ name: "paymentBatches:savePayee", handler: paymentBatchesFns.savePayeePortable }),
  definePortableMutation({ name: "paymentBatches:setPayeeStatus", handler: paymentBatchesFns.setPayeeStatusPortable }),
  definePortableMutation({ name: "paymentBatches:saveSettings", handler: paymentBatchesFns.saveSettingsPortable }),
  definePortableMutation({ name: "paymentBatches:createBatch", handler: paymentBatchesFns.createBatchPortable }),
  definePortableMutation({ name: "paymentBatches:updateBatch", handler: paymentBatchesFns.updateBatchPortable }),
  definePortableMutation({ name: "paymentBatches:setItemMethod", handler: paymentBatchesFns.setItemMethodPortable }),
  definePortableMutation({ name: "paymentBatches:submit", handler: paymentBatchesFns.submitBatchPortable }),
  definePortableMutation({ name: "paymentBatches:approve", handler: paymentBatchesFns.approveBatchPortable }),
  definePortableMutation({ name: "paymentBatches:decline", handler: paymentBatchesFns.declineBatchPortable }),
  definePortableMutation({ name: "paymentBatches:cancel", handler: paymentBatchesFns.cancelBatchPortable }),
  definePortableMutation({ name: "paymentBatches:confirmSent", handler: paymentBatchesFns.confirmSentPortable }),
  definePortableMutation({ name: "paymentBatches:markItemReturned", handler: paymentBatchesFns.markItemReturnedPortable }),
  definePortableMutation({ name: "paymentBatches:matchBankDebit", handler: paymentBatchesFns.matchBankDebitPortable }),
  definePortableMutation({ name: "paymentBatches:unmatchBankDebit", handler: paymentBatchesFns.unmatchBankDebitPortable }),
];

const SCHEDULE_FUNCTIONS: PortableFunctionDef[] = [
  // recurring entries and depreciation (the daily run is hosted only)
  definePortableQuery({ name: "recurringSchedules:list", handler: recurringSchedulesFns.listPortable }),
  definePortableMutation({ name: "recurringSchedules:save", handler: recurringSchedulesFns.savePortable }),
  definePortableMutation({ name: "recurringSchedules:setStatus", handler: recurringSchedulesFns.setStatusPortable }),
  definePortableMutation({ name: "recurringSchedules:remove", handler: recurringSchedulesFns.removePortable }),
  definePortableMutation({ name: "recurringSchedules:skipNext", handler: recurringSchedulesFns.skipNextPortable }),
  definePortableMutation({ name: "recurringSchedules:runNow", handler: recurringSchedulesFns.runNowPortable }),
  definePortableQuery({ name: "depreciation:workspace", handler: depreciationFns.workspacePortable }),
  definePortableMutation({ name: "depreciation:saveSchedule", handler: depreciationFns.saveSchedulePortable }),
  definePortableMutation({ name: "depreciation:removeSchedule", handler: depreciationFns.removeSchedulePortable }),
  definePortableMutation({ name: "depreciation:postThrough", handler: depreciationFns.postThroughPortable }),
  definePortableMutation({ name: "depreciation:dispose", handler: depreciationFns.disposePortable }),
];

// Matching bank lines from the transaction panel, automatic invoice reminders and "Finalize and send".
const MONEY_IN_MATCHING_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "invoices:bankMatch", handler: bankMatchingFns.bankMatchPortable }),
  definePortableMutation({ name: "invoices:matchBankLine", handler: bankMatchingFns.matchBankLinePortable }),
  definePortableMutation({ name: "invoices:unmatchBankLine", handler: bankMatchingFns.unmatchBankLinePortable }),
  definePortableMutation({ name: "invoices:setAutoReminders", handler: invoiceRemindersFns.setAutoRemindersPortable }),
  definePortableQuery({ name: "invoices:reminderPlan", handler: invoiceRemindersFns.reminderPlanPortable }),
  definePortableQuery({ name: "invoices:sendDraft", handler: invoiceRemindersFns.sendDraftPortable }),
  definePortableMutation({ name: "invoices:send", handler: invoiceRemindersFns.sendInvoicePortable }),
  definePortableMutation({ name: "invoices:cancelScheduledSend", handler: invoiceRemindersFns.cancelScheduledSendPortable }),
  definePortableMutation({ name: "invoices:skipSeriesOccurrence", handler: invoicesFns.skipSeriesOccurrencePortable }),
];

// Customer credits: deposits kept as credit, credit applied to invoices and refunded (shared/functions/customerCredits.ts).
const CUSTOMER_CREDIT_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "invoices:customerCredits", handler: customerCreditsFns.customerCreditsPortable }),
  definePortableMutation({ name: "invoices:recordCustomerCredit", handler: customerCreditsFns.recordCustomerCreditPortable }),
  definePortableMutation({ name: "invoices:keepOverpaymentAsCredit", handler: customerCreditsFns.keepOverpaymentAsCreditPortable }),
  definePortableMutation({ name: "invoices:applyCustomerCredit", handler: customerCreditsFns.applyCustomerCreditPortable }),
  definePortableMutation({ name: "invoices:refundCustomerCredit", handler: customerCreditsFns.refundCustomerCreditPortable }),
  definePortableMutation({ name: "invoices:reverseCreditRefund", handler: customerCreditsFns.reverseCreditRefundPortable }),
  definePortableMutation({ name: "invoices:reverseCustomerCredit", handler: customerCreditsFns.reverseCustomerCreditPortable }),
];

// Approvals, access and the audit trail (kept in their own typed list so the registry's element union stays small).
const APPROVALS_ACCESS_AUDIT_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "activity:exportPage", handler: activityFns.exportPagePortable }),
  definePortableQuery({ name: "expenseReports:approvalRulePeople", handler: expenseReportsFns.approvalRulePeoplePortable }),
  definePortableQuery({ name: "expenseReports:waitingForMe", handler: expenseReportsFns.waitingForMePortable }),
  definePortableQuery({ name: "users:accessReview", handler: accessReviewFns.accessReviewPortable }),
];

// Bounded reads that replace whole-workspace ones (own list for the union-size limit).
const PERFORMANCE_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "bankAccounts:continueMerge", handler: bankAccountsFns.continueMergePortable }),
  definePortableQuery({ name: "financeSnapshots:revision", handler: financeSnapshotsFns.revisionPortable }),
  definePortableQuery({ name: "financeSnapshots:ledgerEntries", handler: financeSnapshotsFns.ledgerEntriesPortable }),
  definePortableQuery({ name: "financeSnapshots:dashboard", handler: financeSnapshotsFns.dashboardPortable }),
  definePortableQuery({ name: "financeSnapshots:rollupStatus", handler: ledgerRollupFns.statusPortable }),
  definePortableMutation({ name: "financeSnapshots:startRollupBuild", handler: ledgerRollupFns.startBuildPortable }),
  definePortableMutation({ name: "financeSnapshots:startRollupVerify", handler: ledgerRollupFns.startVerifyPortable }),
  definePortableMutation({ name: "financeSnapshots:continueRollupBuild", handler: ledgerRollupFns.continuePortable }),
  definePortableQuery({ name: "spendBudgets:list", handler: spendBudgetsFns.listPortable }),
  definePortableQuery({ name: "invoices:workspace", handler: invoicesFns.workspacePortable }),
  definePortableQuery({ name: "bills:workspace", handler: billsFns.workspacePortable }),
  definePortableQuery({ name: "accounting:boardAuditorPackage", handler: accountingFns.boardAuditorPackagePortable }),
  definePortableQuery({ name: "accounting:trialBalance", handler: accountingFns.trialBalancePortable }),
  definePortableQuery({ name: "accounting:generalLedger", handler: accountingFns.generalLedgerPortable }),
  definePortableQuery({ name: "payroll:workspace", handler: businessRegistersFns.payrollWorkspacePortable }),
  definePortableQuery({ name: "reconciliation:periods", handler: reconciliationFns.periodsPortable }),
  definePortableQuery({ name: "reconciliation:overview", handler: reconciliationFns.overviewPortable }),
  definePortableQuery({ name: "receiptInbox:list", handler: receiptInboxFns.listPortable }),
  definePortableQuery({ name: "receiptInbox:unmatchedCount", handler: receiptInboxFns.unmatchedCountPortable }),
];

// Finished reports from the stored totals, and their first build without being asked (own list).
const REPORT_TOTALS_FUNCTIONS: PortableFunctionDef[] = [
  definePortableMutation({ name: "financeSnapshots:ensureRollupBuilt", handler: ledgerRollupFns.ensureBuiltPortable }),
  definePortableQuery({ name: "storedReports:statement", handler: storedReportsFns.statementPortable }),
  definePortableQuery({ name: "storedReports:trialBalance", handler: storedReportsFns.trialBalanceReportPortable }),
  definePortableQuery({ name: "storedReports:budgetVsActual", handler: storedReportsFns.budgetVsActualPortable }),
  definePortableQuery({ name: "storedReports:fundStatement", handler: storedReportsFns.fundStatementPortable }),
  definePortableQuery({ name: "storedReports:drillLines", handler: storedReportsFns.drillLinesPortable }),
  definePortableQuery({ name: "storedReports:generalLedger", handler: storedReportsFns.generalLedgerPortable }),
];

// The board report's and overview's own figures from the stored totals (wave 4 wiring, own list).
const BOARD_FIGURES_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "storedReports:ledgerFigures", handler: storedReportsFns.ledgerFiguresPortable }),
];

// Journal entry numbers: status, gaps report, go-to by number, link labels and the backfill.
const JOURNAL_NUMBER_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "accounting:journalNumberStatus", handler: journalNumberReportsFns.statusPortable }),
  definePortableQuery({ name: "accounting:journalNumberGaps", handler: journalNumberReportsFns.gapsPortable }),
  definePortableQuery({ name: "accounting:findJournalEntryByNumber", handler: journalNumberReportsFns.findByNumberPortable }),
  definePortableQuery({ name: "accounting:journalEntryNumbers", handler: journalNumberReportsFns.numbersPortable }),
  definePortableMutation({ name: "transactionRules:startJournalNumberBackfill", handler: transactionJobsFns.startJournalNumberBackfillPortable }),
];

const REGISTER_FUNCTIONS: PortableFunctionDef[] = [
  // Members domain (CRUD).
  definePortableQuery({ name: "members:list", handler: membersList }),
  definePortableQuery({ name: "members:get", handler: memberGet }),
  definePortableMutation({ name: "members:create", handler: memberCreate }),
  definePortableMutation({ name: "members:importMember", handler: membersFns.memberImport }),
  definePortableMutation({ name: "members:update", handler: memberUpdate }),
  definePortableMutation({ name: "members:remove", handler: memberRemove }),

  // directors
  definePortableQuery({ name: "directors:list", handler: directorsFns.directorsList }),
  definePortableMutation({ name: "directors:create", handler: directorsFns.directorCreate }),
  definePortableMutation({ name: "directors:update", handler: directorsFns.directorUpdate }),
  definePortableMutation({ name: "directors:endTerms", handler: directorsFns.endTerms }),
  definePortableMutation({ name: "directors:remove", handler: directorsFns.directorRemove }),
  definePortableQuery({ name: "directors:rosterSuggestions", handler: rosterPromotionFns.rosterSuggestions }),
  definePortableMutation({ name: "directors:promoteRosterObservation", handler: rosterPromotionFns.promoteRosterObservation }),

];

const RECOVERY_FUNCTIONS: PortableFunctionDef[] = [
  definePortableQuery({ name: "recycleBin:list", handler: binFns.list }),
  definePortableQuery({ name: "recycleBin:policy", handler: binFns.policy }),
  definePortableMutation({ name: "recycleBin:configure", handler: binFns.configure }),
  definePortableQuery({ name: "recycleBin:preview", handler: binFns.preview }),
  definePortableMutation({ name: "recycleBin:move", handler: binFns.move }),
  definePortableMutation({ name: "recycleBin:restore", handler: binFns.restore }),
  definePortableMutation({ name: "recycleBin:purge", handler: binFns.purge }),
  definePortableMutation({ name: "recycleBin:hold", handler: binFns.hold }),
  definePortableMutation({ name: "recycleBin:expireLocal", handler: binFns.expireLocal }),
];

export const PORTABLE_FUNCTIONS: PortableFunctionDef[] = [
  ...RECOVERY_FUNCTIONS,
  ...PERFORMANCE_FUNCTIONS,
  ...REPORT_TOTALS_FUNCTIONS,
  ...BOARD_FIGURES_FUNCTIONS,
  ...JOURNAL_NUMBER_FUNCTIONS,
  ...MONEY_IN_MATCHING_FUNCTIONS,
  ...CUSTOMER_CREDIT_FUNCTIONS,
  ...APPROVALS_ACCESS_AUDIT_FUNCTIONS,
  ...PAYMENTS_AND_SCHEDULES_FUNCTIONS,
  ...RECONCILIATION_BOOKS_FUNCTIONS,
  ...PAYMENT_BATCH_FUNCTIONS,
  ...SCHEDULE_FUNCTIONS,
  definePortableQuery({ name: "personHistory:overview", handler: personHistoryFns.overview }),
  definePortableQuery({ name: "personHistory:profile", handler: personHistoryFns.profile }),
  definePortableQuery({ name: "personHistory:forRecord", handler: personHistoryFns.forRecord }),
  definePortableMutation({ name: "personHistory:createContact", handler: personHistoryFns.createContact }),
  definePortableMutation({ name: "personHistory:setAliases", handler: personHistoryFns.setAliases }),
  definePortableMutation({ name: "personHistory:observe", handler: personHistoryFns.observe }),
  definePortableMutation({ name: "personHistory:reviewMatch", handler: personHistoryFns.reviewMatch }),
  definePortableMutation({ name: "personHistory:applyTestAssumptions", handler: personHistoryFns.applyTestAssumptions }),
  definePortableMutation({ name: "personHistory:stageTestMentions", handler: personHistoryFns.stageTestMentions }),
  definePortableMutation({ name: "personHistory:addContactPoint", handler: personHistoryFns.addContactPoint }),
  definePortableMutation({ name: "personHistory:stageRecord", handler: personHistoryFns.stageRecord }),
  definePortableMutation({ name: "personHistory:reviewEvent", handler: personHistoryFns.reviewEvent }),
  definePortableMutation({ name: "personHistory:addEvent", handler: personHistoryFns.addEvent }),
  definePortableQuery({ name: "personHistory:duplicateSuggestions", handler: personMergeFns.duplicateSuggestions }),
  definePortableQuery({ name: "personHistory:mergeHistory", handler: personMergeFns.mergeHistory }),
  definePortableMutation({ name: "personHistory:dismissDuplicate", handler: personMergeFns.dismissDuplicate }),
  definePortableMutation({ name: "personHistory:mergePeople", handler: personMergeFns.mergePeople }),
  definePortableMutation({ name: "personHistory:unmergePeople", handler: personMergeFns.unmergePeople }),
  definePortableMutation({ name: "personHistory:repairOrphanedEvents", handler: personMergeFns.repairOrphanedEvents }),
  definePortableMutation({ name: "personHistory:splitOccurrence", handler: personMergeFns.splitOccurrence }),
  definePortableMutation({ name: "personHistory:createPersonFromOccurrence", handler: personMergeFns.createPersonFromOccurrence }),

  definePortableMutation({ name: "financialReview:reviewVersion", handler: financialReviewFns.reviewVersion }),
  definePortableMutation({ name: "financialReview:selectVersion", handler: financialReviewFns.selectVersion }),
  definePortableMutation({ name: "financialReview:mapCashAccount", handler: financialReviewFns.mapCashAccount }),
  definePortableQuery({ name: "financialReview:versions", handler: financialReviewFns.versions }),
  definePortableQuery({ name: "financialReview:cashMovements", handler: financialReviewFns.cashMovements }),
  definePortableMutation({ name: "memberGovernance:observeSeat", handler: memberGovernanceFns.observeSeat }),
  definePortableMutation({ name: "memberGovernance:authorizeSeatProxy", handler: memberGovernanceFns.authorizeSeatProxy }),
  definePortableMutation({ name: "memberGovernance:createRule", handler: memberGovernanceFns.createRule }),
  definePortableMutation({ name: "memberGovernance:assess", handler: memberGovernanceFns.assess }),
  definePortableMutation({ name: "memberGovernance:transition", handler: memberGovernanceFns.transition }),
  definePortableQuery({ name: "memberGovernance:list", handler: memberGovernanceFns.list }),
  definePortableQuery({ name: "memberGovernance:organizationMembers", handler: memberGovernanceFns.organizationMembers }),
  definePortableQuery({ name: "memberGovernance:seatDetail", handler: memberGovernanceFns.seatDetail }),
  definePortableMutation({ name: "memberGovernance:saveOrganizationMember", handler: memberGovernanceFns.saveOrganizationMember }),
  definePortableMutation({ name: "memberGovernance:updateSeat", handler: memberGovernanceFns.updateSeat }),
  definePortableMutation({ name: "memberGovernance:addSeat", handler: memberGovernanceFns.addSeat }),
  definePortableMutation({ name: "memberGovernance:recordRepresentative", handler: memberGovernanceFns.recordRepresentative }),
  definePortableMutation({ name: "memberGovernance:supersedeSeatObservation", handler: memberGovernanceFns.supersedeSeatObservation }),
  definePortableMutation({ name: "minutesReview:saveEvidence", handler: minutesReviewFns.saveEvidence }),
  definePortableMutation({ name: "minutesReview:scheduleSuggestions", handler: minutesReviewFns.scheduleSuggestions }),
  definePortableQuery({ name: "memberHistory:list", handler: memberHistoryFns.list }),
  definePortableMutation({ name: "memberHistory:add", handler: memberHistoryFns.add }),
  definePortableQuery({ name: "legalOperations:votingPower", handler: votingPowerPortable }),
  definePortableMutation({ name: "legalOperations:upsertRightsClass", handler: upsertRightsClassPortable }),
  // Cap-table transfer domain. Safe to run live: the demo seed has no rights-ledger
  // rows, so syncRightsHoldings has nothing to rewrite (see the live-runtime test).
  definePortableMutation({ name: "legalOperations:upsertRightsholdingTransfer", handler: upsertRightsholdingTransferPortable }),
  definePortableMutation({ name: "legalOperations:removeRightsholdingTransfer", handler: removeRightsholdingTransferPortable }),
  definePortableMutation({ name: "legalOperations:removeRightsClass", handler: removeRightsClassPortable }),
  ...REGISTER_FUNCTIONS,
  // employees
  definePortableQuery({ name: "employees:list", handler: employeesFns.employeesList }),
  definePortableMutation({ name: "employees:create", handler: employeesFns.employeeCreate }),
  definePortableMutation({ name: "employees:update", handler: employeesFns.employeeUpdate }),
  definePortableMutation({ name: "employees:remove", handler: employeesFns.employeeRemove }),

  // notes
  definePortableQuery({ name: "notes:listForRecord", handler: notesFns.notesListForRecordPortable }),
  definePortableMutation({ name: "notes:create", handler: notesFns.noteCreatePortable }),
  definePortableMutation({ name: "notes:update", handler: notesFns.noteUpdatePortable }),
  definePortableMutation({ name: "notes:remove", handler: notesFns.noteRemovePortable }),

  // auditors
  definePortableQuery({ name: "auditors:list", handler: auditorsFns.auditorsListPortable }),
  definePortableMutation({ name: "auditors:create", handler: auditorsFns.auditorCreatePortable }),
  definePortableMutation({ name: "auditors:update", handler: auditorsFns.auditorUpdatePortable }),
  definePortableMutation({ name: "auditors:remove", handler: auditorsFns.auditorRemovePortable }),

  // courtOrders
  definePortableQuery({ name: "courtOrders:list", handler: courtOrdersFns.listPortable }),
  definePortableMutation({ name: "courtOrders:create", handler: courtOrdersFns.createPortable }),
  definePortableMutation({ name: "courtOrders:update", handler: courtOrdersFns.updatePortable }),
  definePortableMutation({ name: "courtOrders:remove", handler: courtOrdersFns.removePortable }),

  // conflicts
  definePortableQuery({ name: "conflicts:list", handler: conflictsFns.conflictsListPortable }),
  definePortableQuery({ name: "conflicts:forMeeting", handler: conflictsFns.conflictsForMeetingPortable }),
  definePortableMutation({ name: "conflicts:create", handler: conflictsFns.conflictsCreatePortable }),
  definePortableMutation({ name: "conflicts:resolve", handler: conflictsFns.conflictsResolvePortable }),
  definePortableMutation({ name: "conflicts:remove", handler: conflictsFns.conflictsRemovePortable }),

  // goals
  definePortableQuery({ name: "goals:list", handler: goalsFns.listPortable }),
  definePortableQuery({ name: "goals:get", handler: goalsFns.getPortable }),
  definePortableQuery({ name: "goals:byCommittee", handler: goalsFns.byCommitteePortable }),
  definePortableMutation({ name: "goals:create", handler: goalsFns.createPortable }),
  definePortableMutation({ name: "goals:update", handler: goalsFns.updatePortable }),
  definePortableMutation({ name: "goals:toggleMilestone", handler: goalsFns.toggleMilestonePortable }),
  definePortableMutation({ name: "goals:remove", handler: goalsFns.removePortable }),

  // attestations
  definePortableQuery({ name: "attestations:list", handler: attestationsFns.attestationsListPortable }),
  definePortableQuery({ name: "attestations:forDirector", handler: attestationsFns.attestationsForDirectorPortable }),
  definePortableQuery({ name: "attestations:missingForYear", handler: attestationsFns.attestationsMissingForYearPortable }),
  definePortableMutation({ name: "attestations:sign", handler: attestationsFns.attestationSignPortable }),
  definePortableMutation({ name: "attestations:remove", handler: attestationsFns.attestationRemovePortable }),

  // proxies
  definePortableQuery({ name: "proxies:list", handler: proxiesFns.proxiesList }),
  definePortableQuery({ name: "proxies:forMeeting", handler: proxiesFns.proxiesForMeeting }),
  definePortableMutation({ name: "proxies:create", handler: proxiesFns.proxyCreate }),
  definePortableMutation({ name: "proxies:update", handler: proxiesFns.proxyUpdate }),
  definePortableMutation({ name: "proxies:revoke", handler: proxiesFns.proxyRevoke }),
  definePortableMutation({ name: "proxies:remove", handler: proxiesFns.proxyRemove }),

  // pipaTraining
  definePortableQuery({ name: "pipaTraining:list", handler: pipaTrainingFns.pipaTrainingList }),
  definePortableMutation({ name: "pipaTraining:create", handler: pipaTrainingFns.pipaTrainingCreate }),
  definePortableMutation({ name: "pipaTraining:update", handler: pipaTrainingFns.pipaTrainingUpdate }),
  definePortableMutation({ name: "pipaTraining:remove", handler: pipaTrainingFns.pipaTrainingRemove }),

  // complianceObligations
  definePortableQuery({ name: "complianceObligations:listDecisions", handler: complianceObligationsFns.listDecisionsPortable }),
  definePortableMutation({ name: "complianceObligations:markReviewed", handler: complianceObligationsFns.markReviewedPortable }),
  definePortableMutation({ name: "complianceObligations:dismissDecision", handler: complianceObligationsFns.dismissDecisionPortable }),
  definePortableMutation({ name: "complianceObligations:reopenDecision", handler: complianceObligationsFns.reopenDecisionPortable }),

  // programStatements
  definePortableQuery({ name: "programStatements:list", handler: programStatementsFns.programStatementsList }),
  definePortableQuery({ name: "programStatements:get", handler: programStatementsFns.programStatementGet }),
  definePortableMutation({ name: "programStatements:create", handler: programStatementsFns.programStatementCreate }),
  definePortableMutation({ name: "programStatements:update", handler: programStatementsFns.programStatementUpdate }),
  definePortableMutation({ name: "programStatements:remove", handler: programStatementsFns.programStatementRemove }),

  // committees
  definePortableQuery({ name: "committees:list", handler: committeesFns.committeesListPortable }),
  definePortableQuery({ name: "committees:get", handler: committeesFns.committeeGetPortable }),
  definePortableQuery({ name: "committees:detail", handler: committeesFns.committeeDetailPortable }),
  definePortableMutation({ name: "committees:create", handler: committeesFns.committeeCreatePortable }),
  definePortableMutation({ name: "committees:update", handler: committeesFns.committeeUpdatePortable }),
  definePortableMutation({ name: "committees:remove", handler: committeesFns.committeeRemovePortable }),
  definePortableMutation({ name: "committees:addMember", handler: committeesFns.committeeAddMemberPortable }),
  definePortableMutation({ name: "committees:removeMember", handler: committeesFns.committeeRemoveMemberPortable }),
  definePortableMutation({ name: "committees:updateStructure", handler: committeesFns.committeeUpdateStructurePortable }),
  definePortableMutation({ name: "committees:updateMember", handler: committeesFns.committeeUpdateMemberPortable }),
  definePortableMutation({ name: "committees:buildRostersFromSeats", handler: rosterPromotionFns.buildRostersFromSeats }),

  // commitments
  definePortableQuery({ name: "commitments:list", handler: commitmentsFns.listPortable }),
  definePortableQuery({ name: "commitments:get", handler: commitmentsFns.getPortable }),
  definePortableQuery({ name: "commitments:eventsForSociety", handler: commitmentsFns.eventsForSocietyPortable }),
  definePortableQuery({ name: "commitments:eventsForCommitment", handler: commitmentsFns.eventsForCommitmentPortable }),
  definePortableMutation({ name: "commitments:create", handler: commitmentsFns.createPortable }),
  definePortableMutation({ name: "commitments:update", handler: commitmentsFns.updatePortable }),
  definePortableMutation({ name: "commitments:recordEvent", handler: commitmentsFns.recordEventPortable }),
  definePortableMutation({ name: "commitments:removeEvent", handler: commitmentsFns.removeEventPortable }),
  definePortableMutation({ name: "commitments:remove", handler: commitmentsFns.removePortable }),

  // deadlines
  definePortableQuery({ name: "deadlines:list", handler: deadlinesFns.listPortable }),
  definePortableMutation({ name: "deadlines:create", handler: deadlinesFns.createPortable }),
  definePortableMutation({ name: "deadlines:setStatus", handler: deadlinesFns.setStatusPortable }),
  definePortableMutation({ name: "deadlines:toggleDone", handler: deadlinesFns.toggleDonePortable }),
  definePortableMutation({ name: "deadlines:update", handler: deadlinesFns.updatePortable }),
  definePortableMutation({ name: "deadlines:remove", handler: deadlinesFns.removePortable }),
  definePortableMutation({ name: "deadlines:backfillStatus", handler: deadlinesFns.backfillStatusPortable }),

  // nameHistory
  definePortableQuery({ name: "nameHistory:list", handler: nameHistoryFns.listPortable }),
  definePortableQuery({ name: "nameHistory:asOf", handler: nameHistoryFns.asOfPortable }),
  definePortableQuery({ name: "nameHistory:narrative", handler: nameHistoryFns.narrativePortable }),
  definePortableMutation({ name: "nameHistory:upsert", handler: nameHistoryFns.upsertPortable }),
  definePortableMutation({ name: "nameHistory:remove", handler: nameHistoryFns.removePortable }),

  // dividends
  definePortableQuery({ name: "dividends:list", handler: dividendsFns.listPortable }),
  definePortableQuery({ name: "dividends:summary", handler: dividendsFns.summaryPortable }),
  definePortableQuery({ name: "dividends:options", handler: dividendsFns.optionsPortable }),
  definePortableQuery({ name: "dividends:preview", handler: dividendsFns.previewPortable }),
  definePortableMutation({ name: "dividends:create", handler: dividendsFns.createPortable }),
  definePortableMutation({ name: "dividends:setStatus", handler: dividendsFns.setStatusPortable }),
  definePortableMutation({ name: "dividends:remove", handler: dividendsFns.removePortable }),

  // receipts
  definePortableQuery({ name: "receipts:list", handler: receiptsFns.receiptsListPortable }),
  definePortableQuery({ name: "receipts:registrationHistory", handler: receiptsFns.receiptRegistrationHistoryPortable }),
  definePortableQuery({ name: "receipts:evidenceForReview", handler: receiptsFns.receiptEvidenceForReviewPortable }),
  definePortableMutation({ name: "receipts:recordRegistration", handler: receiptsFns.receiptRecordRegistrationPortable }),
  definePortableMutation({ name: "receipts:issue", handler: receiptsFns.receiptIssuePortable }),
  definePortableMutation({ name: "receipts:finalizeOfficial", handler: receiptsFns.receiptFinalizeOfficialPortable }),
  definePortableMutation({ name: "receipts:voidReceipt", handler: receiptsFns.receiptVoidPortable }),
  definePortableMutation({ name: "receipts:remove", handler: receiptsFns.receiptRemovePortable }),

  // constating
  definePortableQuery({ name: "constating:list", handler: constatingFns.listPortable }),
  definePortableQuery({ name: "constating:currentRegime", handler: constatingFns.currentRegimePortable }),
  definePortableQuery({ name: "constating:narrative", handler: constatingFns.narrativePortable }),
  definePortableMutation({ name: "constating:create", handler: constatingFns.createPortable }),
  definePortableMutation({ name: "constating:remove", handler: constatingFns.removePortable }),
  definePortableMutation({ name: "constating:update", handler: constatingFns.updatePortable }),

  // corporationSettings
  definePortableQuery({ name: "corporationSettings:complianceDeadlines", handler: corporationSettingsFns.complianceDeadlinesPortable }),
  definePortableMutation({ name: "corporationSettings:recordAnnualDeadlineCalendarReview", handler: corporationSettingsFns.recordAnnualDeadlineCalendarReviewPortable }),
  definePortableMutation({ name: "corporationSettings:recordWrittenAnnualBusinessCompletion", handler: corporationSettingsFns.recordWrittenAnnualBusinessCompletionPortable }),
  definePortableMutation({ name: "corporationSettings:updateAnnualEvidenceSettings", handler: corporationSettingsFns.updateAnnualEvidenceSettingsPortable }),
  definePortableMutation({ name: "corporationSettings:updateOperativeArticles", handler: corporationSettingsFns.updateOperativeArticlesPortable }),

  // postIncorporation
  definePortableQuery({ name: "pathways:status", handler: pathwayFns.statusPortable }),
  definePortableMutation({ name: "pathways:start", handler: pathwayFns.startPortable }),
  definePortableMutation({ name: "pathways:saveInput", handler: pathwayFns.saveInputPortable }),
  definePortableMutation({ name: "pathways:completeStep", handler: pathwayFns.completeStepPortable }),
  definePortableMutation({ name: "pathways:approve", handler: pathwayFns.approvePortable }),
  definePortableMutation({ name: "pathways:reject", handler: pathwayFns.rejectPortable }),
  definePortableMutation({ name: "pathways:requestSubmission", handler: pathwayFns.requestSubmissionPortable }),
  definePortableMutation({ name: "pathways:recordManualReceipt", handler: pathwayFns.recordManualReceiptPortable }),
  definePortableQuery({ name: "postIncorporation:checklist", handler: postIncorporationFns.checklistPortable }),
  definePortableMutation({ name: "postIncorporation:recordEvidence", handler: postIncorporationFns.recordEvidencePortable }),
  // organizationSetup
  definePortableQuery({ name: "organizationSetup:progress", handler: organizationSetupFns.progressPortable }),
  definePortableMutation({ name: "organizationSetup:decideStep", handler: organizationSetupFns.decideStepPortable }),
  definePortableMutation({ name: "organizationSetup:markSubmitted", handler: organizationSetupFns.markSubmittedPortable }),
  definePortableMutation({ name: "organizationSetup:recordIncorporation", handler: organizationSetupFns.recordIncorporationPortable }),

  // recordsLocation
  definePortableQuery({ name: "recordsLocation:get", handler: recordsLocationFns.recordsLocationGet }),
  definePortableMutation({ name: "recordsLocation:upsert", handler: recordsLocationFns.recordsLocationUpsert }),

  // remuneration
  definePortableQuery({ name: "remuneration:disclosureForYear", handler: remunerationFns.disclosureForYearPortable }),
  definePortableMutation({ name: "remuneration:applyToFinancials", handler: remunerationFns.applyToFinancialsPortable }),

  // activity
  definePortableQuery({ name: "activity:list", handler: activityFns.listPortable }),
  definePortableQuery({ name: "activity:listForRecord", handler: activityFns.listForRecordPortable }),
  definePortableMutation({ name: "activity:log", handler: activityFns.logPortable }),

  // inspections
  definePortableQuery({ name: "inspections:list", handler: inspectionsFns.inspectionsList }),
  definePortableQuery({ name: "inspections:forDocument", handler: inspectionsFns.inspectionsForDocument }),
  definePortableMutation({ name: "inspections:create", handler: inspectionsFns.inspectionCreate }),
  definePortableMutation({ name: "inspections:remove", handler: inspectionsFns.inspectionRemove }),

  // invitations
  definePortableQuery({ name: "invitations:list", handler: invitationsFns.listPortable }),
  definePortableQuery({ name: "invitations:getByToken", handler: invitationsFns.getByTokenPortable }),
  definePortableMutation({ name: "invitations:create", handler: invitationsFns.createPortable }),
  definePortableMutation({ name: "invitations:revoke", handler: invitationsFns.revokePortable }),
  definePortableMutation({ name: "invitations:accept", handler: invitationsFns.acceptPortable }),
  definePortableQuery({ name: "invitations:pendingForAccount", handler: invitationsFns.pendingForAccountPortable }),
  definePortableMutation({ name: "invitations:acceptForAccount", handler: invitationsFns.acceptForAccountPortable }),
  definePortableMutation({ name: "invitations:resend", handler: invitationsFns.resendPortable }),

  // significantIndividualSteps
  definePortableQuery({ name: "significantIndividualSteps:list", handler: significantIndividualStepsFns.listPortable }),
  definePortableQuery({ name: "significantIndividualSteps:reviewsDue", handler: significantIndividualStepsFns.reviewsDuePortable }),
  definePortableMutation({ name: "significantIndividualSteps:create", handler: significantIndividualStepsFns.createPortable }),
  definePortableMutation({ name: "significantIndividualSteps:remove", handler: significantIndividualStepsFns.removePortable }),
  definePortableMutation({ name: "significantIndividualSteps:updateDates", handler: significantIndividualStepsFns.updateDatesPortable }),
  definePortableQuery({ name: "significantIndividualSteps:transparencyDeadlines", handler: significantIndividualStepsFns.transparencyDeadlinesPortable }),

  // documentComments
  definePortableQuery({ name: "documentComments:listForDocument", handler: documentCommentsFns.listForDocumentPortable }),
  definePortableMutation({ name: "documentComments:create", handler: documentCommentsFns.createPortable }),
  definePortableMutation({ name: "documentComments:setStatus", handler: documentCommentsFns.setStatusPortable }),
  definePortableMutation({ name: "documentComments:remove", handler: documentCommentsFns.removePortable }),

  // writtenResolutions
  definePortableQuery({ name: "writtenResolutions:preview", handler: writtenResolutionsFns.previewPortable }),
  definePortableMutation({ name: "writtenResolutions:recordNotice", handler: writtenResolutionsFns.recordNoticePortable }),
  definePortableQuery({ name: "writtenResolutions:list", handler: writtenResolutionsFns.listPortable }),
  definePortableMutation({ name: "writtenResolutions:create", handler: writtenResolutionsFns.createPortable }),
  definePortableMutation({ name: "writtenResolutions:sign", handler: writtenResolutionsFns.signPortable }),
  definePortableMutation({ name: "writtenResolutions:certifyVoteCount", handler: writtenResolutionsFns.certifyVoteCountPortable }),
  definePortableMutation({ name: "writtenResolutions:markFailed", handler: writtenResolutionsFns.markFailedPortable }),
  definePortableMutation({ name: "writtenResolutions:remove", handler: writtenResolutionsFns.removePortable }),

  // retention
  definePortableQuery({ name: "retention:expiredForSociety", handler: retentionFns.expiredForSocietyPortable }),

  ...BUSINESS_EVIDENCE_FUNCTIONS,
  // serviceProviders
  definePortableQuery({ name: "serviceProviders:list", handler: serviceProvidersFns.listPortable }),
  definePortableQuery({ name: "serviceProviders:functionsCatalog", handler: serviceProvidersFns.functionsCatalogPortable }),
  definePortableQuery({ name: "serviceProviders:activeAsOf", handler: serviceProvidersFns.activeAsOfPortable }),
  definePortableMutation({ name: "serviceProviders:upsert", handler: serviceProvidersFns.upsertPortable }),

  // tasks
  definePortableQuery({ name: "tasks:list", handler: tasksFns.tasksList }),
  definePortableQuery({ name: "tasks:byCommittee", handler: tasksFns.tasksByCommittee }),
  definePortableQuery({ name: "tasks:byGoal", handler: tasksFns.tasksByGoal }),
  definePortableQuery({ name: "tasks:byMeeting", handler: tasksFns.tasksByMeeting }),
  definePortableMutation({ name: "tasks:observeAction", handler: tasksFns.observeAction }),
  definePortableMutation({ name: "tasks:consolidateHistoricalActions", handler: tasksFns.consolidateHistoricalActions }),
  definePortableMutation({ name: "tasks:promoteHistoricalAction", handler: tasksFns.promoteHistoricalAction }),
  definePortableMutation({ name: "tasks:create", handler: tasksFns.taskCreate }),
  definePortableMutation({ name: "tasks:update", handler: tasksFns.taskUpdate }),
  definePortableMutation({ name: "tasks:remove", handler: tasksFns.taskRemove }),

  // agm
  definePortableQuery({ name: "agm:runForMeeting", handler: agmFns.runForMeeting }),
  definePortableQuery({ name: "agm:noticeDeliveries", handler: agmFns.noticeDeliveries }),
  definePortableQuery({ name: "agm:noticeCoverage", handler: agmFns.noticeCoverage }),
  definePortableMutation({ name: "agm:init", handler: agmFns.agmInit }),
  definePortableMutation({ name: "agm:markStep", handler: agmFns.agmMarkStep }),
  definePortableMutation({ name: "agm:logNoticeDelivery", handler: agmFns.logNoticeDelivery }),
  definePortableMutation({ name: "agm:queueNoticeToAllVotingMembers", handler: agmFns.queueNoticeToAllVotingMembers }),

  // financials
  definePortableQuery({ name: "financials:list", handler: financialsFns.financialsList }),
  definePortableQuery({ name: "financials:detailByFiscalYear", handler: financialsFns.detailByFiscalYearPortable }),
  definePortableMutation({ name: "financials:create", handler: financialsFns.financialCreate }),
  definePortableMutation({ name: "financials:update", handler: financialsFns.financialUpdate }),
  definePortableMutation({ name: "financials:remove", handler: financialsFns.financialRemove }),

  // firm
  definePortableQuery({ name: "firm:overview", handler: firmFns.overviewPortable }),

  ...ORG_CHART_ASSIGNMENT_FUNCTIONS,

  // shareCertificates
  definePortableQuery({ name: "shareCertificates:list", handler: shareCertificatesFns.listPortable }),
  definePortableQuery({ name: "shareCertificates:register", handler: shareCertificatesFns.registerPortable }),
  definePortableQuery({ name: "shareCertificates:chain", handler: shareCertificatesFns.chainPortable }),
  definePortableQuery({ name: "shareCertificates:reconcile", handler: shareCertificatesFns.reconcilePortable }),
  definePortableMutation({ name: "shareCertificates:create", handler: shareCertificatesFns.createPortable }),
  definePortableMutation({ name: "shareCertificates:update", handler: shareCertificatesFns.updatePortable }),
  definePortableMutation({ name: "shareCertificates:remove", handler: shareCertificatesFns.removePortable }),

  // annualFilings
  definePortableQuery({ name: "annualFilings:list", handler: annualFilingsFns.listPortable }),
  definePortableQuery({ name: "annualFilings:jurisdictions", handler: annualFilingsFns.jurisdictionsPortable }),
  definePortableQuery({ name: "annualFilings:history", handler: annualFilingsFns.historyPortable }),
  definePortableQuery({ name: "annualFilings:outstanding", handler: annualFilingsFns.outstandingPortable }),
  definePortableMutation({ name: "annualFilings:upsert", handler: annualFilingsFns.upsertPortable }),
  definePortableMutation({ name: "annualFilings:remove", handler: annualFilingsFns.removePortable }),

  // peopleDirectory
  definePortableQuery({ name: "peopleDirectory:list", handler: peopleDirectoryFns.listPortable }),
  definePortableQuery({ name: "peopleDirectory:searchByPrefix", handler: peopleDirectoryFns.searchByPrefixPortable }),
  definePortableQuery({ name: "peopleDirectory:duplicates", handler: peopleDirectoryFns.duplicatesPortable }),
  definePortableMutation({ name: "peopleDirectory:upsert", handler: peopleDirectoryFns.upsertPortable }),
  definePortableMutation({ name: "peopleDirectory:addToSociety", handler: peopleDirectoryFns.addToSocietyPortable }),

  // memberProposals
  definePortableQuery({ name: "memberProposals:list", handler: memberProposalsFns.memberProposalsList }),
  definePortableMutation({ name: "memberProposals:create", handler: memberProposalsFns.memberProposalCreate }),
  definePortableMutation({ name: "memberProposals:update", handler: memberProposalsFns.memberProposalUpdate }),
  definePortableMutation({ name: "memberProposals:remove", handler: memberProposalsFns.memberProposalRemove }),

  // commandMenuItems
  definePortableQuery({ name: "commandMenuItems:listForScope", handler: commandMenuItemsFns.commandMenuItemsListForScope }),
  definePortableMutation({ name: "commandMenuItems:upsert", handler: commandMenuItemsFns.commandMenuItemUpsert }),
  definePortableMutation({ name: "commandMenuItems:remove", handler: commandMenuItemsFns.commandMenuItemRemove }),

  // expenseReports
  definePortableQuery({ name: "expenseReports:list", handler: expenseReportsFns.listPortable }),
  definePortableQuery({ name: "expenseReports:history", handler: reimbursementHistoryFns.reimbursementHistoryPortable }),
  definePortableMutation({ name: "expenseReports:importHistory", handler: reimbursementHistoryFns.importReimbursementHistoryPortable }),
  definePortableMutation({ name: "expenseReports:dismissHistoryBefore", handler: reimbursementHistoryFns.dismissReimbursementHistoryBeforePortable }),
  definePortableMutation({ name: "expenseReports:updateHistory", handler: reimbursementHistoryFns.updateReimbursementHistoryPortable }),
  definePortableMutation({ name: "expenseReports:upsert", handler: expenseReportsFns.upsertPortable }),
  definePortableMutation({ name: "expenseReports:setStatus", handler: expenseReportsFns.setStatusPortable }),
  definePortableMutation({ name: "expenseReports:remove", handler: expenseReportsFns.removePortable }),
  definePortableQuery({ name: "expenseReports:approvalQueue", handler: expenseReportsFns.approvalQueuePortable }),
  definePortableMutation({ name: "expenseReports:decide", handler: expenseReportsFns.decidePortable }),
  definePortableMutation({ name: "expenseReports:bulkApprove", handler: expenseReportsFns.bulkApprovePortable }),
  definePortableMutation({ name: "expenseReports:saveApprovalRules", handler: expenseReportsFns.saveApprovalRulesPortable }),
  definePortableMutation({ name: "expenseReports:saveApproverAccess", handler: expenseReportsFns.saveApproverAccessPortable }),
  definePortableMutation({ name: "expenseReports:saveClaimPolicy", handler: expenseReportsFns.saveClaimPolicyPortable }),
  definePortableMutation({ name: "expenseReports:attachReceipt", handler: expenseReportsFns.attachReceiptPortable }),
  definePortableMutation({ name: "expenseReports:setSupportingDocument", handler: expenseReportsFns.setSupportingDocumentPortable }),
  definePortableMutation({ name: "expenseReports:remindApprovers", handler: expenseReportsFns.remindApproversPortable }),
  definePortableMutation({ name: "expenseReports:setRulesChangeControl", handler: expenseReportsFns.setRulesChangeControlPortable }),
  definePortableMutation({ name: "expenseReports:setClaimSetupApprovals", handler: expenseReportsFns.setClaimSetupApprovalsPortable }),
  definePortableMutation({ name: "expenseReports:decidePolicyChange", handler: expenseReportsFns.decidePolicyChangePortable }),

  // insurance
  ...INSURANCE_CLAUSE_FUNCTIONS,
  definePortableQuery({ name: "insurance:list", handler: insuranceFns.listPortable }),
  definePortableMutation({ name: "insurance:create", handler: insuranceFns.createPortable }),
  definePortableMutation({ name: "insurance:appendOperations", handler: insuranceFns.appendOperations }),
  definePortableMutation({ name: "insurance:ensureRenewalTasks", handler: insuranceFns.ensureRenewalTasks }),
  definePortableMutation({ name: "insurance:createRenewal", handler: insuranceFns.createRenewalPortable }),
  definePortableMutation({ name: "insurance:update", handler: insuranceFns.updatePortable }),
  definePortableMutation({ name: "insurance:remove", handler: insuranceFns.removePortable }),

  // library
  definePortableQuery({ name: "library:overview", handler: libraryFns.overviewPortable }),

  // registerHistory
  definePortableQuery({ name: "registerHistory:roleHoldersAsOfDate", handler: registerHistoryFns.roleHoldersAsOfDatePortable }),
  definePortableQuery({ name: "registerHistory:addressesAsOf", handler: registerHistoryFns.addressesAsOfPortable }),
  definePortableQuery({ name: "registerHistory:directorsAsOf", handler: registerHistoryFns.directorsAsOfPortable }),
  definePortableQuery({ name: "registerHistory:significantIndividualsAsOf", handler: registerHistoryFns.significantIndividualsAsOfPortable }),

  // publicPortal
  definePortableQuery({ name: "publicPortal:getSocietyBySlug", access: { audience: "public" }, handler: publicPortalFns.getSocietyBySlugPortable }),
  definePortableQuery({ name: "publicPortal:volunteerIntakeContext", access: { audience: "public" }, handler: publicPortalFns.volunteerIntakeContextPortable }),
  definePortableQuery({ name: "publicPortal:grantIntakeContext", access: { audience: "public" }, handler: publicPortalFns.grantIntakeContextPortable }),

  // filingExports
  definePortableQuery({ name: "filingExports:societiesOnlinePreFill", handler: filingExportsFns.societiesOnlinePreFillPortable }),
  definePortableQuery({ name: "filingExports:craPreFill", handler: filingExportsFns.craPreFillPortable }),

  // fieldMetadata
  definePortableQuery({ name: "fieldMetadata:listForObject", handler: fieldMetadataFns.listForObjectPortable }),
  definePortableQuery({ name: "fieldMetadata:listForSociety", handler: fieldMetadataFns.listForSocietyPortable }),
  definePortableQuery({ name: "fieldMetadata:get", handler: fieldMetadataFns.getPortable }),
  definePortableQuery({ name: "fieldMetadata:getByName", handler: fieldMetadataFns.getByNamePortable }),
  definePortableMutation({ name: "fieldMetadata:create", handler: fieldMetadataFns.createPortable }),
  definePortableMutation({ name: "fieldMetadata:update", handler: fieldMetadataFns.updatePortable }),
  definePortableMutation({ name: "fieldMetadata:remove", handler: fieldMetadataFns.removePortable }),

  // treasury
  definePortableQuery({ name: "treasury:profitAndLoss", handler: treasuryFns.profitAndLossPortable }),
  definePortableQuery({ name: "treasury:budgetVariance", handler: treasuryFns.budgetVariancePortable }),
  definePortableQuery({ name: "treasury:restrictedFunds", handler: treasuryFns.restrictedFundsPortable }),

  // customFields
  definePortableQuery({ name: "customFields:listDefinitions", handler: customFieldsFns.listDefinitionsPortable }),
  definePortableQuery({ name: "customFields:listValues", handler: customFieldsFns.listValuesPortable }),
  definePortableMutation({ name: "customFields:createDefinition", handler: customFieldsFns.createDefinitionPortable }),
  definePortableMutation({ name: "customFields:updateDefinition", handler: customFieldsFns.updateDefinitionPortable }),
  definePortableMutation({ name: "customFields:deleteDefinition", handler: customFieldsFns.deleteDefinitionPortable }),
  definePortableMutation({ name: "customFields:setValue", handler: customFieldsFns.setValuePortable }),
  definePortableMutation({ name: "customFields:clearValue", handler: customFieldsFns.clearValuePortable }),

  // motionTemplates
  definePortableQuery({ name: "motionTemplates:list", handler: motionTemplatesFns.listPortable }),
  definePortableMutation({ name: "motionTemplates:create", handler: motionTemplatesFns.createPortable }),
  definePortableMutation({ name: "motionTemplates:update", handler: motionTemplatesFns.updatePortable }),
  definePortableMutation({ name: "motionTemplates:remove", handler: motionTemplatesFns.removePortable }),

  // reconciliation
  definePortableMutation({ name: "reconciliation:match", handler: reconciliationFns.matchPortable }),
  definePortableMutation({ name: "reconciliation:markManual", handler: reconciliationFns.markManualPortable }),
  definePortableMutation({ name: "reconciliation:addManualTransaction", handler: reconciliationFns.addManualTransactionPortable }),
  definePortableMutation({ name: "reconciliation:unmatch", handler: reconciliationFns.unmatchPortable }),
  definePortableMutation({ name: "reconciliation:startPeriod", handler: reconciliationFns.startPeriodPortable }),
  definePortableMutation({ name: "reconciliation:updatePeriod", handler: reconciliationFns.updatePeriodPortable }),
  definePortableMutation({ name: "reconciliation:completePeriod", handler: reconciliationFns.completePeriodPortable }),
  definePortableMutation({ name: "reconciliation:reopenPeriod", handler: reconciliationFns.reopenPeriodPortable }),
  definePortableMutation({ name: "reconciliation:removePeriod", handler: reconciliationFns.removePeriodPortable }),
  definePortableQuery({ name: "reconciliation:accountMonths", handler: reconciliationFns.accountMonthsPortable }),
  definePortableMutation({ name: "reconciliation:autoReconcilePeriod", handler: reconciliationFns.autoReconcilePeriodPortable }),
  // transactionRules
  definePortableQuery({ name: "transactionRules:workspace", handler: transactionRulesFns.workspacePortable }),
  definePortableMutation({ name: "transactionRules:upsert", handler: transactionRulesFns.upsertPortable }),
  definePortableMutation({ name: "transactionRules:remove", handler: transactionRulesFns.removePortable }),
  definePortableMutation({ name: "transactionRules:reorder", handler: transactionRulesFns.reorderPortable }),
  definePortableMutation({ name: "transactionRules:setEnabled", handler: transactionRulesFns.setEnabledPortable }),
  definePortableMutation({ name: "transactionRules:applyToUncategorized", handler: transactionRulesFns.applyToUncategorizedPortable }),
  definePortableMutation({ name: "transactionRules:undoBatch", handler: transactionRulesFns.undoBatchPortable }),
  definePortableMutation({ name: "transactionRules:removeApplication", handler: transactionRulesFns.removeApplicationPortable }),
  // transactionLines
  definePortableMutation({ name: "transactionLines:save", handler: transactionLinesFns.savePortable }),
  definePortableQuery({ name: "transactionLines:journal", handler: transactionLinesFns.journalPortable }),
  definePortableMutation({ name: "transactionLines:assignTag", handler: transactionLinesFns.assignTagPortable }),
  // financeTags
  definePortableQuery({ name: "financeTags:workspace", handler: financeTagsFns.workspacePortable }),
  definePortableMutation({ name: "financeTags:upsertGroup", handler: financeTagsFns.upsertGroupPortable }),
  definePortableMutation({ name: "financeTags:upsertTag", handler: financeTagsFns.upsertTagPortable }),
  definePortableMutation({ name: "financeTags:setGroupArchived", handler: financeTagsFns.setGroupArchivedPortable }),
  definePortableMutation({ name: "financeTags:setTagArchived", handler: financeTagsFns.setTagArchivedPortable }),
  // bankAccounts (the Accounts page)
  definePortableQuery({ name: "bankAccounts:overview", handler: bankAccountsFns.overviewPortable }),
  definePortableMutation({ name: "bankAccounts:createManualAccount", handler: bankAccountsFns.createManualAccountPortable }),
  definePortableMutation({ name: "bankAccounts:updateAccount", handler: bankAccountsFns.updateAccountPortable }),
  definePortableMutation({ name: "bankAccounts:linkLedgerAccount", handler: bankAccountsFns.linkLedgerAccountPortable }),
  definePortableMutation({ name: "bankAccounts:setArchived", handler: bankAccountsFns.setArchivedPortable }),
  ...BANK_ACCOUNT_PANEL_FUNCTIONS,
  ...FINANCE_HOME_FUNCTIONS,
  ...PAYMENT_RECORD_FUNCTIONS,
  ...CHART_ACCOUNT_UPKEEP_FUNCTIONS,
  ...FINANCE_IMPORT_FUNCTIONS,
  // receiptInbox
  definePortableMutation({ name: "receiptInbox:add", handler: receiptInboxFns.addPortable }),
  definePortableMutation({ name: "receiptInbox:update", handler: receiptInboxFns.updatePortable }),
  definePortableMutation({ name: "receiptInbox:confirmMatch", handler: receiptInboxFns.confirmMatchPortable }),
  definePortableMutation({ name: "receiptInbox:unmatch", handler: receiptInboxFns.unmatchPortable }),
  definePortableMutation({ name: "receiptInbox:setDiscarded", handler: receiptInboxFns.setDiscardedPortable }),
  definePortableMutation({ name: "receiptInbox:matchAllHighConfidence", handler: receiptInboxFns.matchAllHighConfidencePortable }),
  ...RECEIPT_CAPTURE_FUNCTIONS,
  // spendBudgets
  definePortableQuery({ name: "spendBudgets:optionsForClaim", handler: spendBudgetsFns.optionsForClaimPortable }),
  definePortableMutation({ name: "spendBudgets:upsert", handler: spendBudgetsFns.upsertPortable }),
  definePortableMutation({ name: "spendBudgets:setArchived", handler: spendBudgetsFns.setArchivedPortable }),
  definePortableMutation({ name: "spendBudgets:remove", handler: spendBudgetsFns.removePortable }),
  ...FUND_ACCOUNTING_FUNCTIONS,
  ...BILLING_COMMERCE_FUNCTIONS,
  ...SALES_TAX_FUNCTIONS,
  ...TASK_ATTACHMENT_FUNCTIONS,
  ...MEETING_NOTES_FUNCTIONS,
  ...ORGANIZATION_REGISTRY_FUNCTIONS,
  ...DASHBOARD_DISMISSAL_FUNCTIONS,
  ...GOVERNING_EVIDENCE_FUNCTIONS,
  ...PAYROLL_PROVIDER_DRAW_FUNCTIONS,
  ...PAYROLL_CONTROL_FUNCTIONS,
  ...PAYROLL_RECURRING_FUNCTIONS,
  ...EXPORT_MANIFEST_FUNCTIONS,
  ...BOOKS_CLOSE_FUNCTIONS,
  // invoices
  definePortableMutation({ name: "invoices:upsertTemplate", handler: invoicesFns.upsertTemplatePortable }),
  definePortableMutation({ name: "invoices:upsertPriceList", handler: invoicesFns.upsertPriceListPortable }),
  definePortableMutation({ name: "invoices:upsertRepairJob", handler: invoicesFns.upsertRepairJobPortable }),
  definePortableMutation({ name: "invoices:setRepairStatus", handler: invoicesFns.setRepairStatusPortable }),
  definePortableMutation({ name: "invoices:invoiceRepairJob", handler: invoicesFns.invoiceRepairJobPortable }),
  definePortableQuery({ name: "invoices:documentTemplates", handler: invoicesFns.documentTemplatesPortable }),
  definePortableMutation({ name: "invoices:upsert", handler: invoicesFns.upsertPortable }),
  definePortableQuery({ name: "invoices:document", handler: invoicesFns.documentPortable }),
  definePortableMutation({ name: "invoices:issue", handler: invoicesFns.issuePortable }),
  definePortableMutation({ name: "invoices:markSent", handler: invoicesFns.markSentPortable }),
  definePortableMutation({ name: "invoices:recordClientResponse", handler: invoicesFns.recordClientResponsePortable }),
  definePortableMutation({ name: "invoices:voidInvoices", handler: invoicesFns.voidInvoicesPortable }),
  definePortableMutation({ name: "invoices:restoreVoided", handler: invoicesFns.restoreVoidedPortable }),
  definePortableMutation({ name: "invoices:duplicate", handler: invoicesFns.duplicatePortable }),
  definePortableMutation({ name: "invoices:remove", handler: invoicesFns.removePortable }),
  definePortableMutation({ name: "invoices:recordAdjustment", handler: invoicesFns.recordAdjustmentPortable }),
  definePortableMutation({ name: "invoices:reverseAdjustment", handler: invoicesFns.reverseAdjustmentPortable }),
  definePortableMutation({ name: "invoices:revalue", handler: invoicesFns.revaluePortable }),
  definePortableMutation({ name: "invoices:recordPayment", handler: invoicesFns.recordPaymentPortable }),
  definePortableMutation({ name: "invoices:removePayment", handler: invoicesFns.removePaymentPortable }),
  definePortableMutation({ name: "invoices:revertToUnpaid", handler: invoicesFns.revertToUnpaidPortable }),
  definePortableMutation({ name: "invoices:sendReminders", handler: invoicesFns.sendRemindersPortable }),
  definePortableMutation({ name: "invoices:billMemberDues", handler: invoicesFns.billMemberDuesPortable }),
  definePortableMutation({ name: "invoices:generateDuesInvoices", handler: invoicesFns.generateDuesInvoicesPortable }),
  definePortableMutation({ name: "invoices:undoDuesBatch", handler: invoicesFns.undoDuesBatchPortable }),
  definePortableMutation({ name: "invoices:upsertCatalogItem", handler: invoicesFns.upsertCatalogItemPortable }),
  definePortableMutation({ name: "invoices:upsertCustomer", handler: invoicesFns.upsertCustomerPortable }),
  definePortableMutation({ name: "invoices:setCatalogItemActive", handler: invoicesFns.setCatalogItemActivePortable }),
  definePortableMutation({ name: "invoices:removeCatalogItem", handler: invoicesFns.removeCatalogItemPortable }),
  definePortableMutation({ name: "invoices:upsertSeries", handler: invoicesFns.upsertSeriesPortable }),
  definePortableMutation({ name: "invoices:setSeriesStatus", handler: invoicesFns.setSeriesStatusPortable }),
  definePortableMutation({ name: "invoices:issueFromSeries", handler: invoicesFns.issueFromSeriesPortable }),
  definePortableMutation({ name: "invoices:saveSettings", handler: invoicesFns.saveSettingsPortable }),
  definePortableMutation({ name: "invoices:linkDeposit", handler: invoicesFns.linkDepositPortable }),
  definePortableMutation({ name: "invoices:saveAccountMapping", handler: invoicesFns.saveAccountMappingPortable }),
  definePortableQuery({ name: "invoices:postingPreview", handler: invoicesFns.postingPreviewPortable }),
  definePortableMutation({ name: "invoices:postExisting", handler: invoicesFns.postExistingPortable }),

  // bills
  definePortableMutation({ name: "bills:recordAdjustment", handler: billsFns.recordAdjustmentPortable }),
  definePortableMutation({ name: "bills:reverseAdjustment", handler: billsFns.reverseAdjustmentPortable }),
  definePortableMutation({ name: "bills:upsert", handler: billsFns.upsertPortable }),
  definePortableMutation({ name: "bills:submit", handler: billsFns.submitPortable }),
  definePortableMutation({ name: "bills:recall", handler: billsFns.recallPortable }),
  definePortableMutation({ name: "bills:decide", handler: billsFns.decidePortable }),
  definePortableMutation({ name: "bills:bulkApprove", handler: billsFns.bulkApprovePortable }),
  definePortableMutation({ name: "bills:setSchedule", handler: billsFns.setSchedulePortable }),
  definePortableMutation({ name: "bills:recordPayment", handler: billsFns.recordPaymentPortable }),
  definePortableMutation({ name: "bills:removePayment", handler: billsFns.removePaymentPortable }),
  definePortableMutation({ name: "bills:markPaid", handler: billsFns.markPaidPortable }),
  definePortableMutation({ name: "bills:cancel", handler: billsFns.cancelPortable }),
  definePortableMutation({ name: "bills:remove", handler: billsFns.removePortable }),
  definePortableMutation({ name: "bills:attachDocument", handler: billsFns.attachDocumentPortable }),
  definePortableMutation({ name: "bills:upsertVendor", handler: billsFns.upsertVendorPortable }),
  definePortableMutation({ name: "bills:saveVendorT4a", handler: billsFns.saveVendorT4aPortable }),
  definePortableQuery({ name: "bills:t4aYear", handler: billsFns.t4aYearPortable }),

  // business registers: payroll records, corporate cards, invested reserves
  definePortableMutation({ name: "payroll:saveSettings", handler: businessRegistersFns.payrollSaveSettingsPortable }),
  definePortableMutation({ name: "payroll:savePayRun", handler: businessRegistersFns.payrollSavePayRunPortable }),
  definePortableMutation({ name: "payroll:importPayRuns", handler: businessRegistersFns.payrollImportPayRunsPortable }),
  definePortableMutation({ name: "payroll:removePayRun", handler: businessRegistersFns.payrollRemovePayRunPortable }),
  definePortableMutation({ name: "payroll:recordRemittance", handler: businessRegistersFns.payrollRecordRemittancePortable }),
  definePortableMutation({ name: "payroll:saveSlip", handler: businessRegistersFns.payrollSaveSlipPortable }),
  definePortableMutation({ name: "payroll:generateSlips", handler: businessRegistersFns.payrollGenerateSlipsPortable }),
  definePortableMutation({ name: "payroll:removeSlip", handler: businessRegistersFns.payrollRemoveSlipPortable }),
  definePortableMutation({ name: "payroll:saveRoe", handler: businessRegistersFns.payrollSaveRoePortable }),
  definePortableMutation({ name: "payroll:removeRoe", handler: businessRegistersFns.payrollRemoveRoePortable }),
  definePortableMutation({ name: "payroll:syncDeadlines", handler: businessRegistersFns.payrollSyncDeadlinesPortable }),
  definePortableQuery({ name: "corporateCards:workspace", handler: businessRegistersFns.cardsWorkspacePortable }),
  definePortableMutation({ name: "corporateCards:upsertCard", handler: businessRegistersFns.cardsUpsertCardPortable }),
  definePortableMutation({ name: "corporateCards:removeCard", handler: businessRegistersFns.cardsRemoveCardPortable }),
  definePortableMutation({ name: "corporateCards:upsertStatement", handler: businessRegistersFns.cardsUpsertStatementPortable }),
  definePortableMutation({ name: "corporateCards:removeStatement", handler: businessRegistersFns.cardsRemoveStatementPortable }),
  definePortableMutation({ name: "corporateCards:setStatementReconciled", handler: businessRegistersFns.cardsSetStatementReconciledPortable }),
  definePortableQuery({ name: "investments:workspace", handler: businessRegistersFns.investmentsWorkspacePortable }),
  definePortableQuery({ name: "investments:reserves", handler: businessRegistersFns.investmentsReservesPortable }),
  definePortableMutation({ name: "investments:upsert", handler: businessRegistersFns.investmentsUpsertPortable }),
  definePortableMutation({ name: "investments:remove", handler: businessRegistersFns.investmentsRemovePortable }),

  // signatures
  definePortableQuery({ name: "signatures:listForEntity", handler: signaturesFns.listForEntityPortable }),
  definePortableQuery({ name: "signatures:listProfilesForSociety", handler: signaturesFns.listProfilesForSocietyPortable }),
  definePortableMutation({ name: "signatures:saveProfile", handler: signaturesFns.saveProfilePortable }),
  definePortableMutation({ name: "signatures:sign", handler: signaturesFns.signPortable }),
  definePortableMutation({ name: "signatures:revoke", handler: signaturesFns.revokePortable }),
  definePortableMutation({ name: "signatures:deleteProfile", handler: signaturesFns.deleteProfilePortable }),

  // bylawRules
  definePortableQuery({ name: "bylawRules:getActive", handler: bylawRulesFns.getActivePortable }),
  definePortableQuery({ name: "bylawRules:getForDate", handler: bylawRulesFns.getForDatePortable }),
  definePortableQuery({ name: "bylawRules:list", handler: bylawRulesFns.listPortable }),
  definePortableMutation({ name: "bylawRules:upsertActive", handler: bylawRulesFns.upsertActivePortable }),
  definePortableMutation({ name: "bylawRules:resetToDefault", handler: bylawRulesFns.resetToDefaultPortable }),

  // policies
  definePortableQuery({ name: "policies:list", handler: policiesFns.listPortable }),
  definePortableQuery({ name: "policies:adoptionOptions", handler: policiesFns.adoptionOptionsPortable }),
  definePortableMutation({ name: "policies:upsert", handler: policiesFns.upsertPortable }),
  definePortableMutation({ name: "policies:remove", handler: policiesFns.removePortable }),
  definePortableMutation({ name: "policies:createReviewTask", handler: policiesFns.createReviewTaskPortable }),
  definePortableMutation({ name: "policies:createRequiredSignerTask", handler: policiesFns.createRequiredSignerTaskPortable }),
  definePortableMutation({ name: "policies:createTransparencyDraft", handler: policiesFns.createTransparencyDraftPortable }),

  // views
  definePortableQuery({ name: "views:listForObject", handler: viewsFns.listForObjectPortable }),
  definePortableQuery({ name: "views:get", handler: viewsFns.getPortable }),
  definePortableQuery({ name: "views:getHydrated", handler: viewsFns.getHydratedPortable }),
  definePortableQuery({ name: "views:listFieldsForView", handler: viewsFns.listFieldsForViewPortable }),
  definePortableMutation({ name: "views:create", handler: viewsFns.createPortable }),
  definePortableMutation({ name: "views:update", handler: viewsFns.updatePortable }),
  definePortableMutation({ name: "views:seedGovernanceDataTableViews", handler: viewsFns.seedGovernanceDataTableViewsPortable }),
  definePortableMutation({ name: "views:remove", handler: viewsFns.removePortable }),
  definePortableMutation({ name: "views:addField", handler: viewsFns.addFieldPortable }),
  definePortableMutation({ name: "views:updateField", handler: viewsFns.updateFieldPortable }),
  definePortableMutation({ name: "views:removeField", handler: viewsFns.removeFieldPortable }),
  definePortableMutation({ name: "views:reorderFields", handler: viewsFns.reorderFieldsPortable }),

  // motionBacklog
  definePortableQuery({ name: "motionBacklog:list", handler: motionBacklogFns.listPortable }),
  definePortableQuery({ name: "motionBacklog:suggestForMeeting", handler: motionBacklogFns.suggestForMeetingPortable }),
  definePortableMutation({ name: "motionBacklog:create", handler: motionBacklogFns.createPortable }),
  definePortableMutation({ name: "motionBacklog:update", handler: motionBacklogFns.updatePortable }),
  definePortableMutation({ name: "motionBacklog:remove", handler: motionBacklogFns.removePortable }),
  definePortableMutation({ name: "motionBacklog:createFromMinutesMotion", handler: motionBacklogFns.createFromMinutesMotionPortable }),
  definePortableMutation({ name: "motionBacklog:createFromMinutesSection", handler: motionBacklogFns.createFromMinutesSectionPortable }),
  definePortableMutation({ name: "motionBacklog:seedPipaSetup", handler: motionBacklogFns.seedPipaSetupPortable }),
  definePortableMutation({ name: "motionBacklog:addToAgenda", handler: motionBacklogFns.addToAgendaPortable }),
  definePortableMutation({ name: "motionBacklog:carryForwardToMeeting", handler: motionBacklogFns.carryForwardToMeetingPortable }),
  definePortableMutation({ name: "motionBacklog:seedToMinutes", handler: motionBacklogFns.seedToMinutesPortable }),

  // workflowPackages
  definePortableQuery({ name: "workflowPackages:list", handler: workflowPackagesFns.listPortable }),
  definePortableMutation({ name: "workflowPackages:upsert", handler: workflowPackagesFns.upsertPortable }),
  definePortableMutation({ name: "workflowPackages:remove", handler: workflowPackagesFns.removePortable }),
  definePortableMutation({ name: "workflowPackages:createFollowUpTask", handler: workflowPackagesFns.createFollowUpTaskPortable }),
  definePortableMutation({ name: "workflowPackages:markFiled", handler: workflowPackagesFns.markFiledPortable }),
  definePortableMutation({ name: "workflowPackages:createBoardPack", handler: workflowPackagesFns.createBoardPackPortable }),

  // yearEnd
  definePortableQuery({ name: "yearEnd:annualStatement", handler: yearEndFns.annualStatementPortable }),
  definePortableQuery({ name: "yearEnd:orgRevenueExpense", handler: yearEndFns.orgRevenueExpensePortable }),
  definePortableQuery({ name: "yearEnd:restrictedFundStatement", handler: yearEndFns.restrictedFundStatementPortable }),
  definePortableQuery({ name: "yearEnd:readiness", handler: yearEndFns.readinessPortable }),

  // annualCycle
  definePortableQuery({ name: "annualCycle:summary", handler: annualCycleFns.summaryPortable }),

  // objectMetadata
  definePortableQuery({ name: "objectMetadata:list", handler: objectMetadataFns.listPortable }),
  definePortableQuery({ name: "objectMetadata:get", handler: objectMetadataFns.getPortable }),
  definePortableQuery({ name: "objectMetadata:getByNameSingular", handler: objectMetadataFns.getByNameSingularPortable }),
  definePortableQuery({ name: "objectMetadata:getByNamePlural", handler: objectMetadataFns.getByNamePluralPortable }),
  definePortableQuery({ name: "objectMetadata:getWithFields", handler: objectMetadataFns.getWithFieldsPortable }),
  definePortableQuery({ name: "objectMetadata:getFullTableSetup", handler: objectMetadataFns.getFullTableSetupPortable }),
  definePortableMutation({ name: "objectMetadata:create", handler: objectMetadataFns.createPortable }),
  definePortableMutation({ name: "objectMetadata:update", handler: objectMetadataFns.updatePortable }),
  definePortableMutation({ name: "objectMetadata:remove", handler: objectMetadataFns.removePortable }),

  // bylawAmendments
  definePortableQuery({ name: "bylawAmendments:list", handler: bylawAmendmentsFns.listPortable }),
  definePortableQuery({ name: "bylawAmendments:get", handler: bylawAmendmentsFns.getPortable }),
  definePortableQuery({ name: "bylawAmendments:sectionsForAmendment", handler: bylawAmendmentsFns.sectionsForAmendmentPortable }),
  definePortableMutation({ name: "bylawAmendments:createDraft", handler: bylawAmendmentsFns.createDraftPortable }),
  definePortableMutation({ name: "bylawAmendments:updateDraft", handler: bylawAmendmentsFns.updateDraftPortable }),
  definePortableMutation({ name: "bylawAmendments:remove", handler: bylawAmendmentsFns.removePortable }),

  // filings
  definePortableQuery({ name: "filings:get", handler: filingsFns.getPortable }),
  definePortableQuery({ name: "filings:list", handler: filingsFns.listPortable }),
  definePortableQuery({ name: "filings:guidance", handler: filingsFns.guidancePortable }),
  definePortableMutation({ name: "filings:create", handler: filingsFns.createPortable }),
  definePortableMutation({ name: "filings:markFiled", handler: filingsFns.markFiledPortable }),
  definePortableMutation({ name: "filings:update", handler: filingsFns.updatePortable }),
  definePortableMutation({ name: "filings:importBcRegistryHistory", handler: filingsFns.importBcRegistryHistoryPortable }),
  definePortableMutation({ name: "filings:remove", handler: filingsFns.removePortable }),

  // organizationDetails
  definePortableQuery({ name: "organizationDetails:overview", handler: organizationDetailsFns.overviewPortable }),
  definePortableMutation({ name: "organizationDetails:upsertAddress", handler: organizationDetailsFns.upsertAddressPortable }),
  definePortableMutation({ name: "organizationDetails:removeAddress", handler: organizationDetailsFns.removeAddressPortable }),
  definePortableMutation({ name: "organizationDetails:upsertRegistration", handler: organizationDetailsFns.upsertRegistrationPortable }),
  definePortableMutation({ name: "organizationDetails:removeRegistration", handler: organizationDetailsFns.removeRegistrationPortable }),
  definePortableMutation({ name: "organizationDetails:upsertIdentifier", handler: organizationDetailsFns.upsertIdentifierPortable }),
  definePortableMutation({ name: "organizationDetails:removeIdentifier", handler: organizationDetailsFns.removeIdentifierPortable }),

  // documents
  definePortableQuery({ name: "documentSources:list", handler: documentSourcesFns.listPortable }),
  definePortableMutation({ name: "documentSources:save", handler: documentSourcesFns.savePortable }),
  definePortableMutation({ name: "documentSources:setEnabled", handler: documentSourcesFns.setEnabledPortable }),
  definePortableMutation({ name: "documentSources:unlink", handler: documentSourcesFns.unlinkPortable }),
  definePortableQuery({ name: "documents:list", handler: documentsFns.listPortable }),
  definePortableQuery({ name: "documents:listSummaries", handler: documentsFns.listSummariesPortable }),
  definePortableQuery({ name: "documents:get", handler: documentsFns.getPortable }),
  definePortableQuery({ name: "documents:getMany", handler: documentsFns.getManyPortable }),
  definePortableQuery({ name: "documents:reviewQueues", handler: documentsFns.reviewQueuesPortable }),
  definePortableMutation({ name: "documents:create", handler: documentsFns.createPortable }),
  definePortableMutation({ name: "documents:markOpened", handler: documentsFns.markOpenedPortable }),
  definePortableMutation({ name: "documents:updateReviewStatus", handler: documentsFns.updateReviewStatusPortable }),
  definePortableMutation({ name: "documents:updateCategory", handler: documentsFns.updateCategoryPortable }),
  definePortableMutation({ name: "documents:createPipaPolicyDraft", handler: documentsFns.createPipaPolicyDraftPortable }),
  definePortableMutation({ name: "documents:rebuildPipaPolicyDraftFromSociety", handler: documentsFns.rebuildPipaPolicyDraftFromSocietyPortable }),
  definePortableMutation({ name: "documents:createMemberDataGapMemoDraft", handler: documentsFns.createMemberDataGapMemoDraftPortable }),
  definePortableMutation({ name: "documents:updateDraftContent", handler: documentsFns.updateDraftContentPortable }),
  definePortableMutation({ name: "documents:linkPrivacyPolicyEvidence", handler: documentsFns.linkPrivacyPolicyEvidencePortable }),
  definePortableMutation({ name: "documents:createGovernanceDocumentFromLocalFile", handler: documentsFns.createGovernanceDocumentFromLocalFilePortable }),
  definePortableMutation({ name: "documents:createLocalDocumentFromConnector", handler: documentsFns.createLocalDocumentFromConnectorPortable }),
  definePortableMutation({ name: "documents:mergeConnectorDocumentMetadata", handler: documentsFns.mergeConnectorDocumentMetadataPortable }),
  definePortableMutation({ name: "documents:flagForDeletion", handler: documentsFns.flagForDeletionPortable }),
  definePortableMutation({ name: "documents:archive", handler: documentsFns.archivePortable }),
  definePortableMutation({ name: "documents:remove", handler: documentsFns.removePortable }),
  definePortableQuery({ name: "documents:browse", handler: documentCatalogFns.browsePortable }),
  definePortableQuery({ name: "documents:versionsFor", handler: documentCatalogFns.versionsForPortable }),
  definePortableQuery({ name: "documents:evidenceFor", handler: documentCatalogFns.evidenceForPortable }),
  definePortableQuery({ name: "documents:categoryCounts", handler: documentCatalogFns.categoryCountsPortable }),
  definePortableMutation({ name: "documents:markDuplicate", handler: documentCatalogFns.markDuplicatePortable }),
  definePortableMutation({ name: "documents:clearDuplicate", handler: documentCatalogFns.clearDuplicatePortable }),
  definePortableMutation({ name: "documents:setVersionInfo", handler: documentCatalogFns.setVersionInfoPortable }),
  definePortableMutation({ name: "documents:mergeDuplicates", handler: documentCatalogFns.mergeDuplicatesPortable }),

  // organizationHistory
  definePortableQuery({ name: "organizationHistory:list", handler: organizationHistoryFns.listPortable }),
  definePortableMutation({ name: "organizationHistory:removeSource", handler: organizationHistoryFns.removeSourcePortable }),
  definePortableMutation({ name: "organizationHistory:bulkSetItemReviewStatus", handler: organizationHistoryFns.bulkSetItemReviewStatusPortable }),
  definePortableMutation({ name: "organizationHistory:removeItem", handler: organizationHistoryFns.removeItemPortable }),
  definePortableMutation({ name: "organizationHistory:saveSource", handler: organizationHistoryFns.saveSourcePortable }),
  definePortableMutation({ name: "organizationHistory:saveItem", handler: organizationHistoryFns.saveItemPortable }),
  definePortableMutation({ name: "organizationHistory:extractBudgetSourceDetails", handler: organizationHistoryFns.extractBudgetSourceDetailsPortable }),
  definePortableMutation({ name: "organizationHistory:bulkImport", handler: organizationHistoryFns.bulkImportPortable }),

  // meetings
  definePortableQuery({ name: "meetings:list", handler: meetingsFns.listPortable }),
  definePortableQuery({ name: "meetings:get", handler: meetingsFns.getPortable }),
  definePortableMutation({ name: "meetings:create", handler: meetingsFns.createPortable }),
  definePortableMutation({ name: "meetings:applyTemplate", handler: meetingsFns.applyTemplatePortable }),
  definePortableMutation({ name: "meetings:update", handler: meetingsFns.updatePortable }),
  definePortableMutation({ name: "meetings:markSourceReview", handler: meetingsFns.markSourceReviewPortable }),
  definePortableMutation({ name: "meetings:setPackageReviewStatus", handler: meetingsFns.setPackageReviewStatusPortable }),
  definePortableMutation({ name: "meetings:startMinutesFromNotes", handler: meetingsFns.startMinutesFromNotesPortable }),
  definePortableMutation({ name: "meetings:remove", handler: meetingsFns.removePortable }),
  definePortableQuery({ name: "meetings:mergePreview", handler: meetingsMergePreviewPortable }),
  definePortableMutation({ name: "meetings:merge", handler: meetingsMergePortable }),
  definePortableQuery({ name: "meetings:attendanceRecords", handler: meetingsAttendanceRecordsPortable }),

  // agendas
  definePortableQuery({ name: "agendas:listForMeeting", handler: agendasFns.listForMeetingPortable }),
  definePortableQuery({ name: "agendas:getForMeeting", handler: agendasFns.getForMeetingPortable }),
  definePortableQuery({ name: "agendas:get", handler: agendasFns.getPortable }),
  definePortableQuery({ name: "agendas:listForSociety", handler: agendasFns.listForSocietyPortable }),
  definePortableMutation({ name: "agendas:create", handler: agendasFns.createPortable }),
  definePortableMutation({ name: "agendas:updateAgenda", handler: agendasFns.updateAgendaPortable }),
  definePortableMutation({ name: "agendas:remove", handler: agendasFns.removePortable }),
  definePortableMutation({ name: "agendas:addItem", handler: agendasFns.addItemPortable }),
  definePortableMutation({ name: "agendas:updateItem", handler: agendasFns.updateItemPortable }),
  definePortableMutation({ name: "agendas:syncForMeeting", handler: agendasFns.syncForMeetingPortable }),
  definePortableMutation({ name: "agendas:startMinutesFromAgenda", handler: agendasFns.startMinutesFromAgendaPortable }),
  definePortableMutation({ name: "agendas:removeItem", handler: agendasFns.removeItemPortable }),
  definePortableMutation({ name: "agendas:reorderItems", handler: agendasFns.reorderItemsPortable }),

  // motions
  definePortableQuery({ name: "motions:list", handler: motionsFns.listPortable }),
  definePortableQuery({ name: "motions:listForMinutes", handler: motionsFns.listForMinutesPortable }),
  definePortableQuery({ name: "motions:listForMeeting", handler: motionsFns.listForMeetingPortable }),
  definePortableQuery({ name: "motions:backlog", handler: motionsFns.backlogPortable }),
  definePortableMutation({ name: "motions:create", handler: motionsFns.createPortable }),
  definePortableMutation({ name: "motions:update", handler: motionsFns.updatePortable }),
  definePortableMutation({ name: "motions:setStatus", handler: motionsFns.setStatusPortable }),
  definePortableMutation({ name: "motions:setTags", handler: motionsFns.setTagsPortable }),
  definePortableMutation({ name: "motions:recordVote", handler: motionsFns.recordVotePortable }),
  definePortableMutation({ name: "motions:remove", handler: motionsFns.removePortable }),

  // evidenceRegisters
  definePortableQuery({ name: "evidenceRegisters:overview", handler: evidenceRegistersFns.overviewPortable }),
  definePortableMutation({ name: "evidenceRegisters:updateReview", handler: evidenceRegistersFns.updateReviewPortable }),
  definePortableMutation({ name: "evidenceRegisters:promoteBoardRoleToDirector", handler: evidenceRegistersFns.promoteBoardRoleToDirectorPortable }),
  definePortableMutation({ name: "evidenceRegisters:finishFinancePaperlessReview", handler: evidenceRegistersFns.finishFinancePaperlessReviewPortable }),
  definePortableMutation({ name: "evidenceRegisters:finishSafePaperlessReview", handler: evidenceRegistersFns.finishSafePaperlessReviewPortable }),
  definePortableMutation({ name: "evidenceRegisters:createManual", handler: evidenceRegistersFns.createManualPortable }),

  // minuteBook
  definePortableQuery({ name: "minuteBook:overview", handler: minuteBookFns.overviewPortable }),
  definePortableMutation({ name: "minuteBook:upsert", handler: minuteBookFns.upsertPortable }),
  definePortableMutation({ name: "minuteBook:remove", handler: minuteBookFns.removePortable }),

  // dashboard
  definePortableQuery({ name: "dashboard:navCounts", handler: dashboardFns.navCountsPortable }),
  definePortableQuery({ name: "dashboard:summary", handler: dashboardFns.summaryPortable }),

  // dashboardRemediation
  definePortableMutation({ name: "dashboardRemediation:createComplianceReviewTask", handler: dashboardRemediationFns.createComplianceReviewTaskPortable }),
  definePortableMutation({ name: "dashboardRemediation:createPrivacyReviewTask", handler: dashboardRemediationFns.createPrivacyReviewTaskPortable }),
  definePortableMutation({ name: "dashboardRemediation:markPrivacyProgramReviewed", handler: dashboardRemediationFns.markPrivacyProgramReviewedPortable }),
  definePortableMutation({ name: "dashboardRemediation:markMemberDataAccessReviewed", handler: dashboardRemediationFns.markMemberDataAccessReviewedPortable }),

  // meetingTemplates
  definePortableQuery({ name: "meetingTemplates:list", handler: meetingTemplatesFns.listPortable }),
  definePortableMutation({ name: "meetingTemplates:create", handler: meetingTemplatesFns.createPortable }),
  definePortableMutation({ name: "meetingTemplates:update", handler: meetingTemplatesFns.updatePortable }),
  definePortableMutation({ name: "meetingTemplates:remove", handler: meetingTemplatesFns.removePortable }),
  definePortableMutation({ name: "meetingTemplates:duplicate", handler: meetingTemplatesFns.duplicatePortable }),
  definePortableMutation({ name: "meetingTemplates:createFromMeeting", handler: meetingTemplatesFns.createFromMeetingPortable }),

  // pendingEmails
  definePortableQuery({ name: "pendingEmails:list", handler: pendingEmailsFns.listPortable }),
  definePortableQuery({ name: "pendingEmails:get", handler: pendingEmailsFns.getPortable }),
  definePortableMutation({ name: "pendingEmails:create", handler: pendingEmailsFns.createPortable }),
  definePortableMutation({ name: "pendingEmails:update", handler: pendingEmailsFns.updatePortable }),
  definePortableMutation({ name: "pendingEmails:markSent", handler: pendingEmailsFns.markSentPortable }),
  definePortableMutation({ name: "pendingEmails:cancel", handler: pendingEmailsFns.cancelPortable }),
  definePortableMutation({ name: "pendingEmails:remove", handler: pendingEmailsFns.removePortable }),

  // aiChat
  definePortableQuery({ name: "aiChat:listThreads", handler: aiChatFns.listThreadsPortable }),
  definePortableQuery({ name: "aiChat:messagesForThread", handler: aiChatFns.messagesForThreadPortable }),
  definePortableQuery({ name: "aiChat:getThread", handler: aiChatFns.getThreadPortable }),
  definePortableMutation({ name: "aiChat:createThread", handler: aiChatFns.createThreadPortable }),
  definePortableMutation({ name: "aiChat:archiveThread", handler: aiChatFns.archiveThreadPortable }),
  definePortableMutation({ name: "aiChat:renameThread", handler: aiChatFns.renameThreadPortable }),
  definePortableMutation({ name: "aiChat:deleteThread", handler: aiChatFns.deleteThreadPortable }),
  definePortableMutation({ name: "aiChat:appendDeviceMessage", handler: aiChatFns.appendDeviceMessagePortable }),

  // entitySigners
  definePortableQuery({ name: "entitySigners:list", handler: entitySignersFns.listPortable }),
  definePortableQuery({ name: "entitySigners:activeAsOfQuery", handler: entitySignersFns.activeAsOfQueryPortable }),
  definePortableMutation({ name: "entitySigners:upsert", handler: entitySignersFns.upsertPortable }),
  definePortableMutation({ name: "entitySigners:remove", handler: entitySignersFns.removePortable }),

  // roleHolderHistory
  definePortableQuery({ name: "roleHolderHistory:revisionHistory", handler: roleHolderHistoryFns.revisionHistoryPortable }),
  definePortableQuery({ name: "roleHolderHistory:registerAsOf", handler: roleHolderHistoryFns.registerAsOfPortable }),
  definePortableQuery({ name: "roleHolderHistory:changesBetween", handler: roleHolderHistoryFns.changesBetweenPortable }),

  // accounting
  definePortableQuery({ name: "accounting:chartAccounts", handler: accountingFns.chartAccountsPortable }),
  definePortableQuery({ name: "accounting:fiscalPeriods", handler: accountingFns.fiscalPeriodsPortable }),
  definePortableQuery({ name: "accounting:counterparties", handler: accountingFns.counterpartiesPortable }),
  definePortableQuery({ name: "accounting:fundRestrictions", handler: accountingFns.fundRestrictionsPortable }),
  definePortableQuery({ name: "accounting:restrictedFundBalances", handler: accountingFns.restrictedFundBalancesPortable }),
  definePortableQuery({ name: "accounting:accountMappings", handler: accountingFns.accountMappingsPortable }),
  definePortableQuery({ name: "accounting:journalEntries", handler: accountingFns.journalEntriesPortable }),
  definePortableQuery({ name: "accounting:journalEntry", handler: accountingFns.journalEntryPortable }),
  definePortableQuery({ name: "accounting:backfillPreview", handler: accountingFns.backfillPreviewPortable }),
  definePortableQuery({ name: "accounting:exportCsv", handler: accountingFns.exportCsvPortable }),
  definePortableMutation({ name: "accounting:ensureSocietyerConnection", handler: accountingFns.ensureSocietyerConnectionPortable }),
  definePortableMutation({ name: "accounting:seedSocietyChartOfAccounts", handler: accountingFns.seedSocietyChartOfAccountsPortable }),
  definePortableMutation({ name: "accounting:upsertFiscalPeriod", handler: accountingFns.upsertFiscalPeriodPortable }),
  definePortableMutation({ name: "accounting:closeFiscalPeriod", handler: accountingFns.closeFiscalPeriodPortable }),
  definePortableMutation({ name: "accounting:reopenFiscalPeriod", handler: accountingFns.reopenFiscalPeriodPortable }),
  definePortableMutation({ name: "accounting:upsertCounterparty", handler: accountingFns.upsertCounterpartyPortable }),
  definePortableMutation({ name: "accounting:setAccountParent", handler: accountingFns.setAccountParentPortable }),
  definePortableMutation({ name: "accounting:upsertFundRestriction", handler: accountingFns.upsertFundRestrictionPortable }),
  definePortableMutation({ name: "accounting:upsertAccountMapping", handler: accountingFns.upsertAccountMappingPortable }),
  definePortableMutation({ name: "accounting:upsertJournalEntry", handler: accountingFns.upsertJournalEntryPortable }),
  definePortableMutation({ name: "accounting:postTransactionCandidate", handler: accountingFns.postTransactionCandidatePortable }),
  definePortableMutation({ name: "accounting:postTransactionCandidateAllocation", handler: accountingFns.postTransactionCandidateAllocationPortable }),
  definePortableMutation({ name: "accounting:backfillFinancialTransactionsToJournal", handler: accountingFns.backfillFinancialTransactionsToJournalPortable }),
  definePortableMutation({ name: "accounting:postOpeningBalances", handler: accountingFns.postOpeningBalancesPortable }),
  definePortableMutation({ name: "accounting:createReconciliationRun", handler: accountingFns.createReconciliationRunPortable }),
  definePortableMutation({ name: "accounting:setReconciliationRunStatus", handler: accountingFns.setReconciliationRunStatusPortable }),
  definePortableQuery({ name: "accounting:booksSettings", handler: accountingFns.booksSettingsPortable }),
  definePortableMutation({ name: "accounting:updateBooksSettings", handler: accountingFns.updateBooksSettingsPortable }),
  definePortableQuery({ name: "accounting:booksReport", handler: accountingFns.booksReportPortable }),
  definePortableQuery({ name: "accounting:booksReportLines", handler: accountingFns.booksReportLinesPortable }),
  definePortableQuery({ name: "accounting:generalLedgerReport", handler: accountingFns.generalLedgerReportPortable }),
  definePortableQuery({ name: "accounting:journalEntryRegister", handler: accountingFns.journalEntryRegisterPortable }),
  definePortableQuery({ name: "accounting:chartOfAccountsRegister", handler: accountingFns.chartOfAccountsRegisterPortable }),
  definePortableMutation({ name: "accounting:upsertChartAccount", handler: accountingFns.upsertChartAccountPortable }),
  definePortableMutation({ name: "accounting:voidJournalEntry", handler: accountingFns.voidJournalEntryPortable }),

  // assets
  definePortableQuery({ name: "assets:get", handler: assetsFns.getPortable }),
  definePortableQuery({ name: "assets:resolveScan", handler: assetsFns.resolveScanPortable }),
  definePortableQuery({ name: "assets:receiptLinks", handler: assetsFns.receiptLinksPortable }),
  definePortableQuery({ name: "assets:events", handler: assetsFns.eventsPortable }),
  definePortableQuery({ name: "assets:maintenance", handler: assetsFns.maintenancePortable }),
  definePortableQuery({ name: "assets:verificationRuns", handler: assetsFns.verificationRunsPortable }),
  definePortableQuery({ name: "assets:verificationItems", handler: assetsFns.verificationItemsPortable }),
  definePortableMutation({ name: "assets:create", handler: assetsFns.createPortable }),
  definePortableMutation({ name: "assets:update", handler: assetsFns.updatePortable }),
  definePortableMutation({ name: "assets:addConsumableStock", handler: assetsFns.addConsumableStockPortable }),
  definePortableMutation({ name: "assets:linkReceiptLine", handler: assetsFns.linkReceiptLinePortable }),
  definePortableMutation({ name: "assets:recordEvent", handler: assetsFns.recordEventPortable }),
  definePortableMutation({ name: "assets:scheduleMaintenance", handler: assetsFns.scheduleMaintenancePortable }),
  definePortableMutation({ name: "assets:completeMaintenance", handler: assetsFns.completeMaintenancePortable }),
  definePortableMutation({ name: "assets:startVerificationRun", handler: assetsFns.startVerificationRunPortable }),
  definePortableMutation({ name: "assets:verifyAsset", handler: assetsFns.verifyAssetPortable }),
  definePortableMutation({ name: "assets:completeVerificationRun", handler: assetsFns.completeVerificationRunPortable }),
  definePortableMutation({ name: "assets:dispose", handler: assetsFns.disposePortable }),
  definePortableMutation({ name: "assets:remove", handler: assetsFns.removePortable }),

  // inventoryHub
  definePortableQuery({ name: "inventoryHub:connections", handler: inventoryHubFns.connectionsPortable }),
  definePortableQuery({ name: "inventoryHub:locations", handler: inventoryHubFns.locationsPortable }),
  definePortableQuery({ name: "inventoryHub:balances", handler: inventoryHubFns.balancesPortable }),
  definePortableQuery({ name: "inventoryHub:lots", handler: inventoryHubFns.lotsPortable }),
  definePortableQuery({ name: "inventoryHub:stockMovements", handler: inventoryHubFns.stockMovementsPortable }),
  definePortableQuery({ name: "inventoryHub:receiptLinks", handler: inventoryHubFns.receiptLinksPortable }),
  definePortableQuery({ name: "inventoryHub:counts", handler: inventoryHubFns.countsPortable }),
  definePortableMutation({ name: "inventoryHub:upsertConnection", handler: inventoryHubFns.upsertConnectionPortable }),
  definePortableMutation({ name: "inventoryHub:deleteConnection", handler: inventoryHubFns.deleteConnectionPortable }),
  definePortableMutation({ name: "inventoryHub:upsertItem", handler: inventoryHubFns.upsertItemPortable }),
  definePortableMutation({ name: "inventoryHub:upsertLocation", handler: inventoryHubFns.upsertLocationPortable }),
  definePortableMutation({ name: "inventoryHub:deleteLocation", handler: inventoryHubFns.deleteLocationPortable }),
  definePortableMutation({ name: "inventoryHub:deleteItem", handler: inventoryHubFns.deleteItemPortable }),
  definePortableMutation({ name: "inventoryHub:upsertLot", handler: inventoryHubFns.upsertLotPortable }),
  definePortableMutation({ name: "inventoryHub:deleteLot", handler: inventoryHubFns.deleteLotPortable }),
  definePortableMutation({ name: "inventoryHub:createCount", handler: inventoryHubFns.createCountPortable }),
  definePortableMutation({ name: "inventoryHub:addCountLine", handler: inventoryHubFns.addCountLinePortable }),
  definePortableMutation({ name: "inventoryHub:setCountLine", handler: inventoryHubFns.setCountLinePortable }),
  definePortableMutation({ name: "inventoryHub:voidCount", handler: inventoryHubFns.voidCountPortable }),
  definePortableMutation({ name: "inventoryHub:upsertCandidate", handler: inventoryHubFns.upsertCandidatePortable }),
  definePortableQuery({ name: "inventoryHub:candidates", handler: inventoryHubFns.candidatesPortable }),
  definePortableMutation({ name: "inventoryHub:setCandidateStatus", handler: inventoryHubFns.setCandidateStatusPortable }),
  definePortableMutation({ name: "inventoryHub:promoteCandidateToMovement", handler: inventoryHubFns.promoteCandidateToMovementPortable }),
  definePortableMutation({ name: "inventoryHub:linkReceipt", handler: inventoryHubFns.linkReceiptPortable }),
  definePortableMutation({ name: "inventoryHub:unlinkReceipt", handler: inventoryHubFns.unlinkReceiptPortable }),
  definePortableMutation({ name: "inventoryHub:postStockMovement", handler: inventoryHubFns.postStockMovementPortable }),
  definePortableMutation({ name: "inventoryHub:postCountVarianceAdjustments", handler: inventoryHubFns.postCountVarianceAdjustmentsPortable }),
  definePortableMutation({ name: "inventoryHub:importOpenBoxesSnapshot", handler: inventoryHubFns.importOpenBoxesSnapshotPortable }),
  definePortableMutation({ name: "inventoryHub:createItemFromAsset", handler: inventoryHubFns.createItemFromAssetPortable }),
  definePortableMutation({ name: "inventoryHub:recordAssetStockIntake", handler: inventoryHubFns.recordAssetStockIntakePortable }),
  definePortableMutation({ name: "inventoryHub:backfillAssets", handler: inventoryHubFns.backfillAssetsPortable }),

  // grants
  definePortableQuery({ name: "grants:list", handler: grantsFns.listPortable }),
  definePortableQuery({ name: "grants:get", handler: grantsFns.getPortable }),
  definePortableQuery({ name: "grants:publicOpenings", handler: grantsFns.publicOpeningsPortable }),
  definePortableQuery({ name: "grants:applications", handler: grantsFns.applicationsPortable }),
  definePortableQuery({ name: "grants:transactions", handler: grantsFns.transactionsPortable }),
  definePortableQuery({ name: "grants:reports", handler: grantsFns.reportsPortable }),
  definePortableQuery({ name: "grants:employeeLinks", handler: grantsFns.employeeLinksPortable }),
  definePortableQuery({ name: "grants:summary", handler: grantsFns.summaryPortable }),
  definePortableQuery({ name: "grants:deletionImpact", handler: grantsFns.deletionImpactPortable }),

  // grantSources
  definePortableQuery({ name: "grantSources:library", handler: grantSourcesFns.libraryPortable }),
  definePortableQuery({ name: "grantSources:list", handler: grantSourcesFns.listPortable }),
  definePortableQuery({ name: "grantSources:listWithLibrary", handler: grantSourcesFns.listWithLibraryPortable }),
  definePortableQuery({ name: "grantSources:getSource", handler: grantSourcesFns.getSourcePortable }),
  definePortableQuery({ name: "grantSources:candidates", handler: grantSourcesFns.candidatesPortable }),
  definePortableMutation({ name: "grantSources:createCandidate", handler: grantSourcesFns.createCandidatePortable }),
  definePortableMutation({ name: "grantSources:setCandidateStatus", handler: grantSourcesFns.setCandidateStatusPortable }),

  // society
  definePortableQuery({ name: "society:get", handler: societyFns.getPortable }),
  definePortableQuery({ name: "society:list", handler: societyFns.listPortable }),
  definePortableQuery({ name: "society:getById", handler: societyFns.getByIdPortable }),
  definePortableMutation({ name: "society:setLogo", handler: societyFns.setLogoPortable }),
  definePortableMutation({ name: "society:clearLogo", handler: societyFns.clearLogoPortable }),
  definePortableMutation({ name: "society:setDarkLogo", handler: societyFns.setDarkLogoPortable }),
  definePortableMutation({ name: "society:clearDarkLogo", handler: societyFns.clearDarkLogoPortable }),
  definePortableMutation({ name: "society:setLetterhead", handler: societyFns.setLetterheadPortable }),
  definePortableMutation({ name: "society:clearLetterhead", handler: societyFns.clearLetterheadPortable }),
  definePortableMutation({ name: "society:setLogoInvertInDarkMode", handler: societyFns.setLogoInvertInDarkModePortable }),
  definePortableMutation({ name: "society:setWorkspaceBrand", handler: societyFns.setWorkspaceBrandPortable }),
  definePortableMutation({ name: "society:updateModules", handler: societyFns.updateModulesPortable }),
  definePortableMutation({ name: "society:cloneSociety", handler: societyFns.cloneSocietyPortable }),
  definePortableMutation({ name: "society:createWorkspace", handler: (ctx, args: any) => societyCreateFns.createWorkspacePortable(ctx, args) }),
  definePortableMutation({ name: "society:updateComplianceSettings", handler: societyFns.updateComplianceSettingsPortable }),
  definePortableMutation({ name: "society:updateInventorySettings", handler: societyFns.updateInventorySettingsPortable }),
  definePortableMutation({ name: "society:updateNotificationSettings", handler: societyFns.updateNotificationSettingsPortable }),
  definePortableMutation({ name: "society:updateIntegrationSettings", handler: societyFns.updateIntegrationSettingsPortable }),
  definePortableMutation({ name: "society:linkGoverningDocument", handler: governingDocumentFns.linkGoverningDocumentPortable }),

  // subscriptions
  definePortableQuery({ name: "subscriptions:plans", handler: subscriptionsFns.plansPortable }),
  definePortableQuery({ name: "subscriptions:mySubscriptions", handler: subscriptionsFns.mySubscriptionsPortable }),
  definePortableQuery({ name: "subscriptions:allSubscriptions", handler: subscriptionsFns.allSubscriptionsPortable }),
  definePortableQuery({ name: "subscriptions:feeTimeline", handler: subscriptionsFns.feeTimelinePortable }),
  definePortableMutation({ name: "subscriptions:cancelSubscription", handler: subscriptionsFns.cancelSubscriptionPortable }),
  definePortableQuery({ name: "subscriptions:getPlan", handler: subscriptionsFns.getPlanPortable }),

  // elections
  definePortableQuery({ name: "elections:list", handler: electionsFns.listPortable }),
  definePortableQuery({ name: "elections:get", handler: electionsFns.getPortable }),
  definePortableQuery({ name: "elections:listNominations", handler: electionsFns.listNominationsPortable }),
  definePortableQuery({ name: "elections:listMine", handler: electionsFns.listMinePortable }),
  definePortableMutation({ name: "elections:submitNomination", handler: electionsFns.submitNominationPortable }),
  definePortableMutation({ name: "elections:castBallot", handler: electionsFns.castBallotPortable }),
  definePortableQuery({ name: "elections:tally", handler: electionsFns.tallyPortable }),

  // volunteers
  definePortableQuery({ name: "volunteers:list", handler: volunteersFns.listPortable }),
  definePortableQuery({ name: "volunteers:applications", handler: volunteersFns.applicationsPortable }),
  definePortableQuery({ name: "volunteers:screenings", handler: volunteersFns.screeningsPortable }),
  definePortableQuery({ name: "volunteers:summary", handler: volunteersFns.summaryPortable }),
  definePortableQuery({ name: "volunteers:buildCrrpDraft", handler: volunteersFns.buildCrrpDraftPortable }),

  // users
  definePortableQuery({ name: "users:list", handler: usersFns.usersList }),
  definePortableQuery({ name: "users:get", handler: usersFns.userGet }),
  definePortableQuery({ name: "users:getByEmail", handler: usersFns.userGetByEmail }),
  definePortableQuery({ name: "users:getByAuthSubject", handler: usersFns.userGetByAuthSubject }),
  definePortableMutation({ name: "users:ensureCurrentMembership", handler: usersFns.ensureCurrentMembershipPortable }),
  definePortableMutation({ name: "users:recordLogin", handler: usersFns.recordLoginPortable }),
  definePortableMutation({ name: "users:upsert", handler: usersFns.upsertUserPortable }),
  definePortableMutation({ name: "users:remove", handler: usersFns.removeUserPortable }),
  definePortableMutation({ name: "users:securityDisable", handler: usersFns.securityDisableUserPortable }),
  definePortableMutation({ name: "users:setRole", handler: usersFns.setRolePortable }),

  // notifications
  definePortableQuery({ name: "notifications:list", handler: notificationsFns.notificationsList }),
  definePortableQuery({ name: "notifications:unreadCount", handler: notificationsFns.notificationsUnreadCount }),
  definePortableMutation({ name: "notifications:create", handler: notificationsFns.notificationCreate }),
  definePortableMutation({ name: "notifications:remove", handler: notificationsFns.notificationRemove }),
  definePortableMutation({ name: "notifications:removeAllDismissed", handler: notificationsFns.notificationRemoveAllDismissed }),
  definePortableQuery({ name: "notifications:listPrefs", handler: notificationsFns.notificationsListPrefs }),
  definePortableMutation({ name: "notifications:upsertPref", handler: notificationsFns.notificationUpsertPref }),
  definePortableQuery({ name: "notifications:settings", handler: notificationsFns.notificationSettings }),
  definePortableMutation({ name: "notifications:setMyPref", handler: notificationsFns.notificationSetMyPref }),
  definePortableMutation({ name: "notifications:setRule", handler: notificationsFns.notificationSetRule }),
  definePortableMutation({ name: "notifications:evaluateAlerts", handler: notificationsFns.notificationEvaluateAlerts }),

  // fundingSources
  definePortableQuery({ name: "fundingSources:list", handler: fundingSourcesFns.fundingSourcesList }),
  definePortableQuery({ name: "fundingSources:rollup", handler: fundingSourcesFns.fundingSourcesRollup }),
  definePortableMutation({ name: "fundingSources:applyOtenFeeStructure", handler: fundingSourcesFns.applyOtenFeeStructurePortable }),

  // exports
  definePortableQuery({ name: "exports:listExportableTables", handler: exportsFns.listExportableTablesPortable }),
  definePortableQuery({ name: "exports:exportTable", handler: exportsFns.exportTablePortable }),
  definePortableQuery({ name: "exports:exportTablePage", handler: exportsFns.exportTablePagePortable }),
  definePortableQuery({ name: "exports:countTablePage", handler: exportsFns.countTablePagePortable }),
  definePortableQuery({ name: "exports:exportWorkspace", handler: exportsFns.exportWorkspacePortable }),
  definePortableQuery({ name: "exports:validateCurrentDatabase", handler: exportsFns.validateCurrentDatabasePortable }),

  // partyPortals
  definePortableQuery({ name: "partyPortals:list", handler: partyPortalsFns.listPortable }),
  definePortableMutation({ name: "partyPortals:create", handler: partyPortalsFns.createPortable }),
  definePortableMutation({ name: "partyPortals:revoke", handler: partyPortalsFns.revokePortable }),

  // minutes
  definePortableQuery({ name: "minutes:list", handler: minutesFns.listPortable }),
  definePortableQuery({ name: "minutes:listLight", handler: minutesFns.listLightPortable }),
  definePortableQuery({ name: "minutes:getByMeeting", handler: minutesFns.getByMeetingPortable }),
  definePortableMutation({ name: "minutes:create", handler: minutesFns.createPortable }),
  definePortableMutation({ name: "minutes:update", handler: minutesFns.updatePortable }),
  definePortableMutation({ name: "minutes:transposeSource", handler: minutesFns.transposeSourcePortable }),
  definePortableMutation({ name: "minutes:transposeSources", handler: minutesFns.transposeSourcesPortable }),
  definePortableMutation({ name: "minutes:completeSourceRecords", handler: minutesFns.completeSourceRecordsPortable }),
  definePortableMutation({ name: "minutes:carryForwardAction", handler: minutesFns.carryForwardActionPortable }),
  definePortableMutation({ name: "minutes:upsertFromDraft", handler: minutesFns.upsertFromDraftPortable }),
  definePortableMutation({ name: "minutes:backfillMotionPersonLinks", handler: minutesFns.backfillMotionPersonLinksPortable }),
  definePortableMutation({ name: "minutes:repairImported", handler: minutesRepairImportedPortable }),
  definePortableQuery({ name: "minutes:listSummaries", handler: minutesListSummariesPortable }),
  definePortableMutation({ name: "minutes:saveAttendanceGrid", handler: minutesSaveAttendanceGridPortable }),

  // meetingMaterials
  definePortableQuery({ name: "meetingMaterials:listForMeeting", handler: meetingMaterialsFns.listForMeetingPortable }),
  definePortableQuery({ name: "meetingMaterials:listForSociety", handler: meetingMaterialsFns.listForSocietyPortable }),
  definePortableMutation({ name: "meetingMaterials:attach", handler: meetingMaterialsFns.attachPortable }),
  definePortableMutation({ name: "meetingMaterials:setAvailability", handler: meetingMaterialsFns.setAvailabilityPortable }),
  definePortableMutation({ name: "meetingMaterials:remove", handler: meetingMaterialsFns.removePortable }),

  // transparency
  definePortableQuery({ name: "transparency:listPublications", handler: transparencyFns.listPublicationsPortable }),

  // financialHub
  definePortableQuery({ name: "financialHub:connections", handler: financialHubFns.connectionsPortable }),
  definePortableMutation({ name: "financialHub:disconnect", handler: financialHubFns.disconnectPortable }),
  definePortableMutation({ name: "financialHub:markConnectionConnected", handler: financialHubFns.markDemoConnectionConnectedPortable }),
  definePortableQuery({ name: "financialHub:accounts", handler: financialHubFns.accountsPortable }),
  definePortableQuery({ name: "financialHub:transactions", handler: financialHubFns.transactionsPortable }),
  definePortableQuery({ name: "financialHub:transactionsForAccountExternalId", handler: financialHubFns.transactionsForAccountExternalIdPortable }),
  definePortableQuery({ name: "financialHub:transactionsForCounterpartyExternalId", handler: financialHubFns.transactionsForCounterpartyExternalIdPortable }),
  definePortableQuery({ name: "financialHub:transactionsForCategoryAccountExternalId", handler: financialHubFns.transactionsForCategoryAccountExternalIdPortable }),
  definePortableQuery({ name: "financialHub:budgets", handler: financialHubFns.budgetsPortable }),
  definePortableQuery({ name: "financialHub:operatingSubscriptions", handler: financialHubFns.operatingSubscriptionsPortable }),
  definePortableMutation({ name: "financialHub:upsertBudget", handler: financialHubFns.upsertBudgetPortable }),
  definePortableMutation({ name: "financialHub:upsertOperatingSubscription", handler: financialHubFns.upsertOperatingSubscriptionPortable }),
  definePortableMutation({ name: "financialHub:removeOperatingSubscription", handler: financialHubFns.removeOperatingSubscriptionPortable }),
  definePortableMutation({ name: "financialHub:removeBudget", handler: financialHubFns.removeBudgetPortable }),
  definePortableMutation({ name: "financialHub:saveBudgetLines", handler: financialHubFns.saveBudgetLinesPortable }),

  // communications
  definePortableQuery({ name: "communications:listTemplates", handler: communicationsFns.listTemplatesPortable }),
  definePortableQuery({ name: "communications:getTemplate", handler: communicationsFns.getTemplatePortable }),
  definePortableQuery({ name: "communications:listCampaigns", handler: communicationsFns.listCampaignsPortable }),
  definePortableQuery({ name: "communications:listDeliveries", handler: communicationsFns.listDeliveriesPortable }),
  definePortableQuery({ name: "communications:listMemberPrefs", handler: communicationsFns.listMemberPrefsPortable }),
  definePortableQuery({ name: "communications:listSegments", handler: communicationsFns.listSegmentsPortable }),
  definePortableMutation({ name: "communications:upsertTemplate", handler: communicationsFns.upsertTemplatePortable }),
  definePortableMutation({ name: "communications:upsertSegment", handler: communicationsFns.upsertSegmentPortable }),
  definePortableMutation({ name: "communications:removeSegment", handler: communicationsFns.removeSegmentPortable }),
  definePortableMutation({ name: "communications:upsertMemberPref", handler: communicationsFns.upsertMemberPrefPortable }),
  definePortableMutation({ name: "communications:markDeliveryOpened", handler: communicationsFns.markDeliveryOpenedPortable }),

  // workflows
  definePortableQuery({ name: "workflows:list", handler: workflowsFns.listPortable }),
  definePortableQuery({ name: "workflows:listRuns", handler: workflowsFns.listRunsPortable }),
  definePortableQuery({ name: "workflows:runsForWorkflow", handler: workflowsFns.runsForWorkflowPortable }),
  definePortableQuery({ name: "workflows:getRun", handler: workflowsFns.getRunPortable }),
  definePortableQuery({ name: "workflows:listNodeTypes", handler: workflowsFns.listNodeTypesPortable }),
  definePortableMutation({ name: "workflows:setStatus", handler: workflowsFns.setStatusPortable }),
  definePortableMutation({ name: "workflows:update", handler: workflowsFns.updatePortable }),
  definePortableMutation({ name: "workflows:addNode", handler: workflowsFns.addNodePortable }),

  // waveCache
  definePortableQuery({ name: "waveCache:summary", handler: waveCacheFns.summaryPortable }),
  definePortableQuery({ name: "waveCache:resources", handler: waveCacheFns.resourcesPortable }),
  definePortableQuery({ name: "waveCache:resource", handler: waveCacheFns.resourcePortable }),
  definePortableQuery({ name: "waveCache:resourceByExternalId", handler: waveCacheFns.resourceByExternalIdPortable }),
  definePortableQuery({ name: "waveCache:structures", handler: waveCacheFns.structuresPortable }),

  // calendarSync
  definePortableMutation({ name: "calendarSync:stageCalendarEvents", handler: calendarSyncFns.stageCalendarEventsPortable }),
  definePortableMutation({ name: "calendarSync:upsertExternalCalendarEventMapping", handler: calendarSyncFns.upsertExternalCalendarEventMappingPortable }),
  definePortableMutation({ name: "calendarSync:recordCalendarWebhook", handler: calendarSyncFns.recordCalendarWebhookPortable }),
  definePortableMutation({ name: "calendarSync:recordCalendarIncrementalCursor", handler: calendarSyncFns.recordCalendarIncrementalCursorPortable }),

  // calendarFeed
  definePortableQuery({ name: "calendarFeed:getFeedToken", handler: calendarFeedFns.getFeedTokenPortable }),
  definePortableMutation({ name: "calendarFeed:setFeedToken", handler: calendarFeedFns.setFeedTokenPortable }),

  // secrets
  definePortableQuery({ name: "secrets:list", handler: secretsFns.listPortable }),
  definePortableMutation({ name: "secrets:remove", handler: secretsFns.removePortable }),

  // aiAgents
  definePortableQuery({ name: "aiAgents:listRuns", handler: aiAgentsFns.listRunsPortable }),
  definePortableQuery({ name: "aiAgents:auditForRun", handler: aiAgentsFns.auditForRunPortable }),
  definePortableQuery({ name: "aiAgents:listDefinitions", handler: aiAgentsFns.listDefinitionsPortable }),
  definePortableQuery({ name: "aiAgents:listSkills", handler: aiAgentsFns.listSkillsPortable }),
  definePortableQuery({ name: "aiAgents:listAllSkills", handler: aiAgentsFns.listAllSkillsPortable }),
  definePortableQuery({ name: "aiAgents:loadSkills", handler: aiAgentsFns.loadSkillsPortable }),
  definePortableMutation({ name: "aiAgents:upsertSkill", handler: aiAgentsFns.upsertSkillPortable }),
  definePortableMutation({ name: "aiAgents:setSkillActive", handler: aiAgentsFns.setSkillActivePortable }),
  definePortableMutation({ name: "aiAgents:removeSkill", handler: aiAgentsFns.removeSkillPortable }),
  definePortableQuery({ name: "aiAgents:listLogicFunctions", handler: aiAgentsFns.listLogicFunctionsPortable }),
  definePortableQuery({ name: "aiAgents:listToolDrafts", handler: aiAgentsFns.listToolDraftsPortable }),
  definePortableMutation({ name: "aiAgents:approveToolDraft", handler: aiAgentsFns.approveToolDraftPortable }),
  definePortableMutation({ name: "aiAgents:rejectToolDraft", handler: aiAgentsFns.rejectToolDraftPortable }),
  definePortableMutation({ name: "aiAgents:upsertLogicFunction", handler: aiAgentsFns.upsertLogicFunctionPortable }),

  // aiSettings
  definePortableQuery({ name: "aiSettings:getEffective", handler: aiSettingsFns.getEffectivePortable }),
  definePortableMutation({ name: "aiSettings:upsert", handler: aiSettingsFns.upsertPortable }),
  definePortableMutation({ name: "aiSettings:setStatus", handler: aiSettingsFns.setStatusPortable }),

  // apiPlatform
  definePortableQuery({ name: "apiPlatform:listClients", handler: apiPlatformFns.listClientsPortable }),
  definePortableMutation({ name: "apiPlatform:createClient", handler: apiPlatformFns.createClientPortable }),
  definePortableMutation({ name: "apiPlatform:updateClient", handler: apiPlatformFns.updateClientPortable }),
  definePortableQuery({ name: "apiPlatform:listTokens", handler: apiPlatformFns.listTokensPortable }),
  definePortableQuery({ name: "apiPlatform:listPluginInstallations", handler: apiPlatformFns.listPluginInstallationsPortable }),
  definePortableQuery({ name: "apiPlatform:listIntegrationCatalog", handler: apiPlatformFns.listIntegrationCatalogPortable }),
  definePortableMutation({ name: "apiPlatform:installIntegration", handler: apiPlatformFns.installIntegrationPortable }),
  definePortableMutation({ name: "apiPlatform:updateIntegrationHealth", handler: apiPlatformFns.updateIntegrationHealthPortable }),
  definePortableMutation({ name: "apiPlatform:upsertPluginInstallation", handler: apiPlatformFns.upsertPluginInstallationPortable }),
  definePortableQuery({ name: "apiPlatform:listIntegrationSyncStates", handler: apiPlatformFns.listIntegrationSyncStatesPortable }),

  // paperless
  definePortableQuery({ name: "paperless:tagProfiles", handler: paperlessFns.tagProfilesPortable }),
  definePortableQuery({ name: "paperless:listConnection", handler: paperlessFns.listConnectionPortable }),
  definePortableQuery({ name: "paperless:recentSyncs", handler: paperlessFns.recentSyncsPortable }),
  definePortableQuery({ name: "paperless:syncForDocument", handler: paperlessFns.syncForDocumentPortable }),
  definePortableQuery({ name: "paperless:sourcePullContext", handler: paperlessFns.sourcePullContextPortable }),
  definePortableQuery({ name: "paperless:authorizeMeetingImport", handler: paperlessFns.authorizeMeetingImportPortable }),
  definePortableQuery({ name: "paperless:getSync", handler: paperlessFns.getSyncPortable }),
  definePortableMutation({ name: "paperless:recordConnectionTest", handler: paperlessFns.recordConnectionTestPortable }),

  // permissions
  definePortableQuery({ name: "permissions:myPermissions", handler: permissionsFns.myPermissionsPortable }),
  definePortableQuery({ name: "permissions:check", handler: permissionsFns.checkPermissionPortable }),
  definePortableQuery({ name: "http:workspaceCreationAccess", handler: societyFns.workspaceCreationAccessPortable }),

  // documentVersions
  definePortableQuery({ name: "documentVersions:listForDocument", handler: documentVersionsFns.listForDocumentPortable }),
  definePortableQuery({ name: "documentVersions:latest", handler: documentVersionsFns.latestPortable }),
  definePortableQuery({ name: "documentVersions:get", handler: documentVersionsFns.getPortable }),
  definePortableMutation({ name: "documentVersions:rollback", handler: documentVersionsFns.rollbackPortable }),

  // importSessions
  definePortableQuery({ name: "importSessions:list", handler: importSessionsFns.listPortable }),
  definePortableQuery({ name: "importSessions:get", handler: importSessionsFns.getPortable }),
  definePortableQuery({ name: "importSessions:reviewQueue", handler: importReviewQueueFns.reviewQueuePortable }),
  definePortableQuery({ name: "importSessions:getRecord", handler: importReviewQueueFns.getRecordPortable }),
  definePortableQuery({ name: "importSessions:removalImpact", handler: importReviewQueueFns.removalImpactPortable }),
  definePortableQuery({ name: "importSessions:pendingByTarget", handler: importReviewQueueFns.pendingByTargetPortable }),
  definePortableMutation({ name: "importSessions:createFromBundle", handler: importSessionsFns.createFromBundlePortable }),
  definePortableMutation({ name: "importSessions:updateRecord", handler: importSessionsFns.updateRecordPortable }),
  definePortableMutation({ name: "importSessions:bulkSetStatus", handler: importSessionsFns.bulkSetStatusPortable }),
  definePortableMutation({ name: "importSessions:bulkSetStatusByKind", handler: importSessionsFns.bulkSetStatusByKindPortable }),
  definePortableMutation({ name: "importSessions:bulkSetStatusByFilter", handler: importSessionsFns.bulkSetStatusByFilterPortable }),
  definePortableMutation({ name: "importSessions:refreshSessionSummaries", handler: importSessionsFns.refreshSessionSummariesPortable }),
  definePortableMutation({ name: "importSessions:removeSession", handler: importSessionsFns.removeSessionPortable }),
  definePortableMutation({ name: "importSessions:applyApprovedToOrgHistory", handler: importSessionsFns.applyApprovedToOrgHistoryPortable }),
  definePortableMutation({ name: "importSessions:applyApprovedMeetings", handler: importSessionsFns.applyApprovedMeetingsPortable }),
  definePortableMutation({ name: "importSessions:backfillApprovedMeetingReferences", handler: importSessionsFns.backfillApprovedMeetingReferencesPortable }),

  // transcripts
  definePortableQuery({ name: "transcripts:getByMeeting", handler: transcriptsFns.getByMeetingPortable }),
  definePortableQuery({ name: "transcripts:jobForMeeting", handler: transcriptsFns.jobForMeetingPortable }),
  definePortableMutation({ name: "transcripts:createJob", handler: transcriptsFns.createJobPortable }),
  definePortableMutation({ name: "transcripts:updateJob", handler: transcriptsFns.updateJobPortable }),
  definePortableMutation({ name: "transcripts:saveTranscript", handler: transcriptsFns.saveTranscriptPortable }),
  definePortableMutation({ name: "transcripts:saveText", handler: transcriptsFns.saveTextPortable }),
  definePortableMutation({ name: "transcripts:importVtt", handler: transcriptsFns.importVttPortable }),
  definePortableMutation({ name: "transcripts:assignSpeaker", handler: transcriptsFns.assignSpeakerPortable }),
  definePortableMutation({ name: "transcripts:updateSegment", handler: transcriptsFns.updateSegmentPortable }),
  definePortableMutation({ name: "transcripts:mergeSpeakers", handler: transcriptsFns.mergeSpeakersPortable }),
  definePortableMutation({ name: "transcripts:unmergeSpeaker", handler: transcriptsFns.unmergeSpeakerPortable }),
  definePortableMutation({ name: "transcripts:markInCameraRange", handler: transcriptsFns.markInCameraRangePortable }),
  definePortableMutation({ name: "transcripts:importTimed", handler: transcriptsFns.importTimedPortable }),
  definePortableMutation({ name: "transcripts:linkMinutesItem", handler: transcriptsFns.linkMinutesItemPortable }),

  // grants
  definePortableMutation({ name: "grants:upsertEmployeeLink", handler: grantsFns.upsertEmployeeLinkPortable }),
  definePortableMutation({ name: "grants:removeEmployeeLink", handler: grantsFns.removeEmployeeLinkPortable }),
  definePortableMutation({ name: "grants:submitApplication", access: { audience: "public" }, handler: grantsFns.submitApplicationPortable }),
  definePortableMutation({ name: "grants:reviewApplication", handler: grantsFns.reviewApplicationPortable }),
  definePortableMutation({ name: "grants:convertApplication", handler: grantsFns.convertApplicationPortable }),
  definePortableMutation({ name: "grants:upsertGrant", handler: grantsFns.upsertGrantPortable }),
  definePortableMutation({ name: "grants:importGcosProjectSnapshot", handler: grantsFns.importGcosProjectSnapshotPortable }),
  definePortableMutation({ name: "grants:removeGrant", handler: grantsFns.removeGrantPortable }),
  definePortableMutation({ name: "grants:setArchived", handler: grantsFns.setArchivedPortable }),
  definePortableMutation({ name: "grants:upsertReport", handler: grantsFns.upsertReportPortable }),
  definePortableMutation({ name: "grants:removeReport", handler: grantsFns.removeReportPortable }),
  definePortableMutation({ name: "grants:upsertTransaction", handler: grantsFns.upsertTransactionPortable }),
  definePortableMutation({ name: "grants:removeTransaction", handler: grantsFns.removeTransactionPortable }),

  // fundingSources
  definePortableMutation({ name: "fundingSources:upsertSource", handler: fundingSourcesFns.upsertSourcePortable }),
  definePortableMutation({ name: "fundingSources:removeSource", handler: fundingSourcesFns.removeSourcePortable }),
  definePortableMutation({ name: "fundingSources:upsertEvent", handler: fundingSourcesFns.upsertEventPortable }),
  definePortableMutation({ name: "fundingSources:removeEvent", handler: fundingSourcesFns.removeEventPortable }),
  definePortableMutation({ name: "fundingSources:importStudentLevy", handler: fundingSourcesFns.importStudentLevyPortable }),

  // subscriptions
  definePortableMutation({ name: "subscriptions:upsertPlan", handler: subscriptionsFns.upsertPlanPortable }),
  definePortableMutation({ name: "subscriptions:upsertFeePeriod", handler: subscriptionsFns.upsertFeePeriodPortable }),
  definePortableMutation({ name: "subscriptions:removeFeePeriod", handler: subscriptionsFns.removeFeePeriodPortable }),
  definePortableMutation({ name: "subscriptions:removePlan", handler: subscriptionsFns.removePlanPortable }),

  // elections
  definePortableMutation({ name: "elections:create", handler: electionsFns.createPortable }),
  definePortableMutation({ name: "elections:updateSettings", handler: electionsFns.updateSettingsPortable }),
  definePortableMutation({ name: "elections:addQuestion", handler: electionsFns.addQuestionPortable }),
  definePortableMutation({ name: "elections:removeQuestion", handler: electionsFns.removeQuestionPortable }),
  definePortableMutation({ name: "elections:reviewNomination", handler: electionsFns.reviewNominationPortable }),
  definePortableMutation({ name: "elections:publishNominationToBallot", handler: electionsFns.publishNominationToBallotPortable }),
  definePortableMutation({ name: "elections:snapshotEligibleVoters", handler: electionsFns.snapshotEligibleVotersPortable }),
  definePortableMutation({ name: "elections:close", handler: electionsFns.closePortable }),
  definePortableMutation({ name: "elections:tallyElection", handler: electionsFns.tallyElectionPortable }),

  // volunteers
  definePortableMutation({ name: "volunteers:submitApplication", access: { audience: "public" }, handler: volunteersFns.submitApplicationPortable }),
  definePortableMutation({ name: "volunteers:reviewApplication", handler: volunteersFns.reviewApplicationPortable }),
  definePortableMutation({ name: "volunteers:convertApplication", handler: volunteersFns.convertApplicationPortable }),
  definePortableMutation({ name: "volunteers:upsertVolunteer", handler: volunteersFns.upsertVolunteerPortable }),
  definePortableMutation({ name: "volunteers:removeVolunteer", handler: volunteersFns.removeVolunteerPortable }),
  definePortableMutation({ name: "volunteers:upsertScreening", handler: volunteersFns.upsertScreeningPortable }),
  definePortableMutation({ name: "volunteers:removeScreening", handler: volunteersFns.removeScreeningPortable }),

  // notifications
  definePortableMutation({ name: "notifications:markRead", handler: notificationsFns.notificationMarkRead }),
  definePortableMutation({ name: "notifications:markAllRead", handler: notificationsFns.notificationMarkAllRead }),
  definePortableMutation({ name: "notifications:dismiss", handler: notificationsFns.notificationDismiss }),
  definePortableMutation({ name: "notifications:snooze", handler: notificationsFns.notificationSnooze }),
  definePortableMutation({ name: "notifications:dismissAll", handler: notificationsFns.notificationDismissAll }),

  // transparency
  definePortableMutation({ name: "transparency:upsertPublication", handler: transparencyFns.upsertPublicationPortable }),
  definePortableMutation({ name: "transparency:removePublication", handler: transparencyFns.removePublicationPortable }),

  // members
  definePortableMutation({ name: "members:merge", handler: membersFns.memberMerge }),

  // recordLayouts
  definePortableQuery({ name: "recordLayouts:get", handler: recordLayoutsFns.recordLayoutGet }),
  definePortableMutation({ name: "recordLayouts:upsert", handler: recordLayoutsFns.recordLayoutUpsert }),
  definePortableMutation({ name: "recordLayouts:remove", handler: recordLayoutsFns.recordLayoutRemove }),

  // legalOperations
  definePortableQuery({ name: "legalOperations:listRoleHolders", handler: roleHoldersFns.listRoleHoldersPortable }),
  definePortableMutation({ name: "legalOperations:upsertRoleHolder", handler: roleHoldersFns.upsertRoleHolderPortable }),
  definePortableMutation({ name: "legalOperations:removeRoleHolder", handler: roleHoldersFns.removeRoleHolderPortable }),
  definePortableQuery({ name: "legalOperations:rightsLedger", handler: roleHoldersFns.rightsLedgerPortable }),

  // bylawAmendments
  definePortableMutation({ name: "bylawAmendments:startConsultation", handler: bylawAmendmentsFns.startConsultationPortable }),
  definePortableMutation({ name: "bylawAmendments:markResolutionPassed", handler: bylawAmendmentsFns.markResolutionPassedPortable }),
  definePortableMutation({ name: "bylawAmendments:markFiled", handler: bylawAmendmentsFns.markFiledPortable }),
  definePortableMutation({ name: "bylawAmendments:withdraw", handler: bylawAmendmentsFns.withdrawPortable }),
  definePortableMutation({ name: "bylawAmendments:supersede", handler: bylawAmendmentsFns.supersedePortable }),
  definePortableMutation({ name: "bylawAmendments:materializeSections", handler: bylawAmendmentsFns.materializeSectionsPortable }),


  // legalOperations
  definePortableMutation({ name: "legalOperations:upsertLegalTemplate", handler: legalRecordsFns.upsertLegalTemplatePortable }),
  definePortableMutation({ name: "legalOperations:upsertLegalPrecedent", handler: legalRecordsFns.upsertLegalPrecedentPortable }),
  definePortableMutation({ name: "legalOperations:upsertLegalPrecedentRun", handler: legalRecordsFns.upsertLegalPrecedentRunPortable }),
  definePortableMutation({ name: "legalOperations:upsertGeneratedLegalDocument", handler: legalRecordsFns.upsertGeneratedLegalDocumentPortable }),
  definePortableMutation({ name: "legalOperations:upsertLegalSigner", handler: legalRecordsFns.upsertLegalSignerPortable }),
  definePortableMutation({ name: "legalOperations:removeLegalTemplate", handler: legalRecordsFns.removeLegalTemplatePortable }),
  definePortableMutation({ name: "legalOperations:removeLegalPrecedent", handler: legalRecordsFns.removeLegalPrecedentPortable }),
  definePortableMutation({ name: "legalOperations:removeLegalPrecedentRun", handler: legalRecordsFns.removeLegalPrecedentRunPortable }),
  definePortableMutation({ name: "legalOperations:removeGeneratedLegalDocument", handler: legalRecordsFns.removeGeneratedLegalDocumentPortable }),
  definePortableMutation({ name: "legalOperations:removeLegalSigner", handler: legalRecordsFns.removeLegalSignerPortable }),
  definePortableQuery({ name: "legalOperations:formationMaintenance", handler: legalRecordsFns.formationMaintenancePortable }),
  definePortableMutation({ name: "legalOperations:upsertFormationRecord", handler: legalRecordsFns.upsertFormationRecordPortable }),
  definePortableMutation({ name: "legalOperations:upsertNameSearchItem", handler: legalRecordsFns.upsertNameSearchItemPortable }),
  definePortableMutation({ name: "legalOperations:upsertEntityAmendment", handler: legalRecordsFns.upsertEntityAmendmentPortable }),
  definePortableMutation({ name: "legalOperations:upsertAnnualMaintenanceRecord", handler: legalRecordsFns.upsertAnnualMaintenanceRecordPortable }),
  definePortableMutation({ name: "legalOperations:upsertJurisdictionMetadata", handler: legalRecordsFns.upsertJurisdictionMetadataPortable }),
  definePortableMutation({ name: "legalOperations:upsertSupportLog", handler: legalRecordsFns.upsertSupportLogPortable }),
  definePortableMutation({ name: "legalOperations:removeFormationRecord", handler: legalRecordsFns.removeFormationRecordPortable }),
  definePortableMutation({ name: "legalOperations:removeNameSearchItem", handler: legalRecordsFns.removeNameSearchItemPortable }),
  definePortableMutation({ name: "legalOperations:removeEntityAmendment", handler: legalRecordsFns.removeEntityAmendmentPortable }),
  definePortableMutation({ name: "legalOperations:removeAnnualMaintenanceRecord", handler: legalRecordsFns.removeAnnualMaintenanceRecordPortable }),
  definePortableMutation({ name: "legalOperations:removeJurisdictionMetadata", handler: legalRecordsFns.removeJurisdictionMetadataPortable }),
  definePortableMutation({ name: "legalOperations:removeSupportLog", handler: legalRecordsFns.removeSupportLogPortable }),

  // filingBot
  definePortableQuery({ name: "filingBot:buildFilingPacket", handler: filingBotFns.buildFilingPacketPortable }),
  definePortableQuery({ name: "filingBot:listRuns", handler: filingBotFns.listRunsPortable }),
  definePortableQuery({ name: "filingBot:runsForFiling", handler: filingBotFns.runsForFilingPortable }),
  definePortableQuery({ name: "filingBot:getRun", handler: filingBotFns.getRunPortable }),

  // financialHub
  definePortableMutation({ name: "financialHub:updateTransaction", handler: financialHubFns.updateTransactionPortable }),
  definePortableMutation({ name: "financialHub:bulkUpdateTransactions", handler: financialHubFns.bulkUpdateTransactionsPortable }),
  definePortableMutation({ name: "financialHub:restoreTransactions", handler: financialHubFns.restoreTransactionsPortable }),
  // payeeAliases
  definePortableQuery({ name: "payeeAliases:list", handler: payeeAliasesFns.listPortable }),
  definePortableMutation({ name: "payeeAliases:upsert", handler: payeeAliasesFns.upsertPortable }),
  definePortableMutation({ name: "payeeAliases:remove", handler: payeeAliasesFns.removePortable }),
  // payables (connectors for amounts owed in other apps)
  definePortableQuery({ name: "payables:workspace", handler: payablesFns.workspacePortable }),
  definePortableMutation({ name: "payables:createSource", handler: payablesFns.createSourcePortable }),
  definePortableMutation({ name: "payables:importItems", handler: payablesFns.importItemsPortable }),
  definePortableMutation({ name: "payables:decideMatch", handler: payablesFns.decideMatchPortable }),
  definePortableMutation({ name: "payables:removeMatch", handler: payablesFns.removeMatchPortable }),
  definePortableMutation({ name: "payables:removeSource", handler: payablesFns.removeSourcePortable }),
  definePortableQuery({ name: "financialHub:getConnection", handler: financialHubFns.getConnectionPortable }),
  definePortableQuery({ name: "financialHub:summary", handler: financialHubFns.summaryPortable }),

  // communications
  definePortableMutation({ name: "communications:markDeliveryBounced", handler: communicationsFns.markDeliveryBouncedPortable }),

  // workflows
  definePortableMutation({ name: "workflows:remove", handler: workflowsFns.removePortable }),
  definePortableMutation({ name: "workflows:updateNodeConfig", handler: workflowsFns.updateNodeConfigPortable }),
  definePortableMutation({ name: "workflows:removeNode", handler: workflowsFns.removeNodePortable }),

  // grantSources
  definePortableMutation({ name: "grantSources:addFromLibrary", handler: grantSourcesFns.addFromLibraryPortable }),

  // importSessions
  definePortableMutation({ name: "importSessions:applyApprovedDocuments", handler: importSessionsFns.applyApprovedDocumentsPortable }),
  definePortableMutation({ name: "importSessions:applyApprovedSectionRecords", handler: importSessionsFns.applyApprovedSectionRecordsPortable }),
  definePortableMutation({ name: "importSessions:compactAppliedRecords", handler: importSessionsFns.compactAppliedRecordsPortable }),
  definePortableMutation({ name: "importSessions:resolveBlockedRecords", handler: importSessionsFns.resolveBlockedRecordsPortable }),


  // firm
  definePortableQuery({ name: "firm:search", handler: firmFns.searchPortable }),

  // meetingTemplates
  definePortableMutation({ name: "meetingTemplates:seedDefaults", handler: meetingTemplatesFns.seedDefaultsPortable }),

  // motionTemplates
  definePortableMutation({ name: "motionTemplates:seedDefaults", handler: motionTemplatesFns.seedDefaultsPortable }),

  // meetings
  definePortableMutation({ name: "meetings:backfillQuorumSnapshot", handler: meetingsFns.backfillQuorumSnapshotPortable }),

  // minutes
  definePortableMutation({ name: "minutes:backfillQuorumSnapshot", handler: minutesFns.backfillQuorumSnapshotPortable }),

  // organizationDetails
  definePortableMutation({ name: "organizationDetails:seedFromSocietyAddresses", handler: organizationDetailsFns.seedFromSocietyAddressesPortable }),
  definePortableMutation({ name: "organizationDetails:backfillFromExistingRecords", handler: organizationDetailsFns.backfillFromExistingRecordsPortable }),

  // seedRecordTableMetadata
  definePortableMutation({ name: "seedRecordTableMetadata:ensureForSociety", handler: seedRecordTableMetadataFns.ensureForSocietyPortable }),

  // legalOperations
  definePortableQuery({ name: "legalOperations:templateEngine", handler: legalDocumentsFns.templateEnginePortable }),
  definePortableMutation({ name: "legalOperations:seedStarterPolicyTemplates", handler: legalDocumentsFns.seedStarterPolicyTemplatesPortable }),
  definePortableMutation({ name: "legalOperations:seedCorporationDocumentPackets", handler: legalDocumentsFns.seedCorporationDocumentPacketsPortable }),
  definePortableMutation({ name: "legalOperations:seedSocietyDocumentPackets", handler: legalDocumentsFns.seedSocietyDocumentPacketsPortable }),
  definePortableMutation({ name: "legalOperations:generateDocumentFromCatalog", handler: legalDocumentsFns.generateDocumentFromCatalogPortable }),
  definePortableMutation({ name: "legalOperations:seedDocumentPacketsForEntity", handler: legalDocumentsFns.seedDocumentPacketsForEntityRegisteredPortable }),
  definePortableMutation({ name: "legalOperations:stageCorporationDocumentPacket", handler: legalDocumentsFns.stageCorporationDocumentPacketPortable }),
  definePortableMutation({ name: "legalOperations:stageShareIssuancePacket", handler: legalDocumentsFns.stageShareIssuancePacketPortable }),
  definePortableMutation({ name: "legalOperations:stageShareSplitPacket", handler: legalDocumentsFns.stageShareSplitPacketPortable }),
  definePortableMutation({ name: "legalOperations:upsertTemplateDataField", handler: legalDocumentsFns.upsertTemplateDataFieldPortable }),
  definePortableMutation({ name: "legalOperations:removeTemplateDataField", handler: legalDocumentsFns.removeTemplateDataFieldPortable }),


  // files
  definePortableQuery({ name: "files:getUrl", handler: filesFns.getUrlPortable }),
  definePortableMutation({ name: "files:generateUploadUrl", handler: filesFns.generateUploadUrlPortable }),
  definePortableMutation({ name: "files:generateLogoUploadUrl", handler: filesFns.generateLogoUploadUrlPortable }),

  // assets
  definePortableQuery({ name: "assets:list", handler: assetsFns.listPortable }),
  definePortableQuery({ name: "assets:bundle", handler: assetsFns.bundlePortable }),

  // inventoryHub
  definePortableQuery({ name: "inventoryHub:items", handler: inventoryHubFns.itemsPortable }),

  // transparency
  definePortableQuery({ name: "transparency:publicCenter", access: { audience: "public" }, handler: transparencyFns.publicCenterPortable }),

  // partyPortals
  definePortableQuery({ name: "partyPortals:center", access: { audience: "public" }, handler: partyPortalsFns.centerPortable }),

  // meetingMaterials
  definePortableQuery({ name: "meetingMaterials:packageForMeeting", handler: meetingMaterialsFns.packageForMeetingPortable }),

  // exports
  definePortableQuery({ name: "exports:exportAttachmentPage", handler: exportsFns.exportAttachmentPagePortable }),

  // representationGaps (system gaps, finding A14)
  definePortableQuery({ name: "representationGaps:list", handler: representationGapsFns.listPortable }),
  definePortableQuery({ name: "representationGaps:get", handler: representationGapsFns.getPortable }),
  definePortableQuery({ name: "representationGaps:summary", handler: representationGapsFns.summaryPortable }),
  definePortableQuery({ name: "representationGaps:forRecord", handler: representationGapsFns.forRecordPortable }),
  definePortableQuery({ name: "representationGaps:countForRecord", handler: representationGapsFns.countForRecordPortable }),
  definePortableQuery({ name: "representationGaps:coverage", handler: representationGapsFns.coveragePortable }),
  definePortableMutation({ name: "representationGaps:create", handler: representationGapsFns.createPortable }),
  definePortableMutation({ name: "representationGaps:setStatus", handler: representationGapsFns.setStatusPortable }),
  definePortableMutation({ name: "representationGaps:bulkSetStatus", handler: representationGapsFns.bulkSetStatusPortable }),
  definePortableMutation({ name: "representationGaps:linkAffected", handler: representationGapsFns.linkAffectedPortable }),
  definePortableMutation({ name: "representationGaps:remove", handler: representationGapsFns.removePortable }),
  definePortableMutation({ name: "representationGaps:recordPreflight", handler: representationGapsFns.recordPreflightPortable }),
  definePortableMutation({ name: "representationGaps:backfillFromSourceEvidence", handler: representationGapsFns.backfillFromSourceEvidencePortable }),

  // continuity (record gaps, finding A15)
  definePortableQuery({ name: "continuity:gaps", handler: continuityFns.gapsPortable }),
  definePortableQuery({ name: "continuity:dashboardChecks", handler: continuityFns.dashboardChecksPortable }),
  definePortableQuery({ name: "continuity:listExpectations", handler: continuityFns.listExpectationsPortable }),
  definePortableQuery({ name: "continuity:evidenceDocuments", handler: continuityFns.evidenceDocumentsPortable }),
  definePortableMutation({ name: "continuity:createExpectation", handler: continuityFns.createExpectationPortable }),
  definePortableMutation({ name: "continuity:updateExpectation", handler: continuityFns.updateExpectationPortable }),
  definePortableMutation({ name: "continuity:removeExpectation", handler: continuityFns.removeExpectationPortable }),
  definePortableMutation({ name: "continuity:seedRulePack", handler: continuityFns.seedRulePackPortable }),
  definePortableMutation({ name: "continuity:deriveFromBylawRules", handler: continuityFns.deriveFromBylawRulesPortable }),
  definePortableMutation({ name: "continuity:markPeriod", handler: continuityFns.markPeriodPortable }),
  definePortableMutation({ name: "continuity:clearPeriodMark", handler: continuityFns.clearPeriodMarkPortable }),
  // agreements register (schema finding A5)
  definePortableQuery({ name: "agreements:list", handler: agreementsFns.listPortable }),
  definePortableQuery({ name: "agreements:get", handler: agreementsFns.getPortable }),
  definePortableQuery({ name: "agreements:forRecord", handler: agreementsFns.forRecordPortable }),
  definePortableQuery({ name: "agreements:summary", handler: agreementsFns.summaryPortable }),
  definePortableQuery({ name: "agreements:conversionPreview", handler: agreementsFns.conversionPreviewPortable }),
  definePortableMutation({ name: "agreements:create", handler: agreementsFns.createPortable }),
  definePortableMutation({ name: "agreements:update", handler: agreementsFns.updatePortable }),
  definePortableMutation({ name: "agreements:terminate", handler: agreementsFns.terminatePortable }),
  definePortableMutation({ name: "agreements:renew", handler: agreementsFns.renewPortable }),
  definePortableMutation({ name: "agreements:setRenewalDecision", handler: agreementsFns.setRenewalDecisionPortable }),
  definePortableMutation({ name: "agreements:setObligationStatus", handler: agreementsFns.setObligationStatusPortable }),
  definePortableMutation({ name: "agreements:remove", handler: agreementsFns.removePortable }),
  definePortableMutation({ name: "agreements:syncObligations", handler: agreementsFns.syncObligationsPortable }),
  definePortableMutation({ name: "agreements:convertGaps", handler: agreementsFns.convertGapsPortable }),
  // intake
  definePortableQuery({ name: "intake:listRuns", handler: intakeFns.listRuns }),
  definePortableQuery({ name: "intake:getRun", handler: intakeFns.getRun }),
  definePortableQuery({ name: "intake:listFiles", handler: intakeFns.listFiles }),
  definePortableQuery({ name: "intake:listClusters", handler: intakeFns.listClusters }),
  definePortableQuery({ name: "intake:listExtractions", handler: intakeFns.listExtractions }),
  definePortableQuery({ name: "intake:getExtraction", handler: intakeFns.getExtraction }),
  definePortableQuery({ name: "intake:getExtractionInput", handler: intakeFns.getExtractionInput }),
  definePortableQuery({ name: "intake:processingLog", handler: intakeFns.processingLog }),
  definePortableQuery({ name: "intake:provenanceForRecord", handler: intakeFns.provenanceForRecord }),
  definePortableMutation({ name: "intake:createRun", handler: intakeFns.createRun }),
  definePortableMutation({ name: "intake:updateRun", handler: intakeFns.updateRun }),
  definePortableMutation({ name: "intake:recordFiles", handler: intakeFns.recordFiles }),
  definePortableMutation({ name: "intake:saveExtract", handler: intakeFns.saveExtract }),
  definePortableMutation({ name: "intake:saveClusters", handler: intakeFns.saveClusters }),
  definePortableMutation({ name: "intake:saveExtraction", handler: intakeFns.saveExtraction }),
  definePortableMutation({ name: "intake:setExtractionStatus", handler: intakeFns.setExtractionStatus }),
  definePortableMutation({ name: "intake:appendProcessingLog", handler: intakeFns.appendProcessingLog }),
  definePortableMutation({ name: "intake:reviewField", handler: intakeFns.reviewField }),
  definePortableMutation({ name: "intake:recordProvenance", handler: intakeFns.recordProvenance }),
  definePortableQuery({ name: "intake:mergeCandidates", handler: intakeReviewFns.mergeCandidates }),
  definePortableQuery({ name: "intake:provenanceForExtraction", handler: intakeReviewFns.provenanceForExtraction }),
  definePortableQuery({ name: "intake:runSummaries", handler: intakeReviewFns.runSummaries }),
  definePortableQuery({ name: "intake:entityCandidates", handler: intakeReviewFns.entityCandidates }),
  definePortableQuery({ name: "intake:getFileExtract", handler: intakeReviewFns.getFileExtract }),
  definePortableQuery({ name: "intake:provenanceForRecords", handler: intakeReviewFns.provenanceForRecords }),
  definePortableQuery({ name: "intake:bulkAcceptPreview", handler: intakeReviewFns.bulkAcceptPreview }),
  definePortableMutation({ name: "intake:bulkAccept", handler: intakeReviewFns.bulkAccept }),
  definePortableMutation({ name: "intake:linkNameAcrossRun", handler: intakeReviewFns.linkNameAcrossRun }),
  definePortableMutation({ name: "intake:reviewFields", handler: intakeReviewFns.reviewFields }),
  definePortableMutation({ name: "intake:undoReviews", handler: intakeReviewFns.undoReviews }),
  definePortableMutation({ name: "intake:promoteExtraction", handler: intakeReviewFns.promoteExtraction }),
  definePortableMutation({ name: "intake:reconcileRun", handler: intakeReviewFns.reconcileRun }),
  definePortableQuery({ name: "intake:compactionPlan", handler: intakeCompactionFns.compactionPlan }),
  definePortableMutation({ name: "intake:compactRun", handler: intakeCompactionFns.compactRun }),

].map((definition) => ({ ...definition, applicationPolicy: true }));

/** Names of every ported function, for diagnostics / the conformance harness. */
export const PORTABLE_FUNCTION_NAMES: string[] = PORTABLE_FUNCTIONS.map((def) => def.name);
