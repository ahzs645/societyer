import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, HashRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { isLocalDataRuntime, isStaticDemoRuntime } from "./lib/staticRuntime";
import { getRuntimeMode, isLocalRuntimeMode } from "./lib/runtimeMode";
import { AuthProvider } from "./auth/AuthProvider";
import { AuthGate } from "./components/AuthGate";
const Layout = React.lazy(() => import("./components/Layout").then(m => ({ default: m.Layout })));
import { WebMcpTools } from "./features/webmcp/WebMcpTools";
import { ModuleGate } from "./components/ModuleGate";
import { AppBootScreen } from "./components/AppBootScreen";
import { EntityKindGate } from "./components/EntityKindGate";
import { RedirectKeepingQuery } from "./components/RedirectKeepingQuery";
import { TreasurerRedirect } from "./features/financials/boardReport/TreasurerRedirect";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ConfirmProvider, PromptProvider } from "./components/Modal";
import { ToastProvider } from "./components/Toast";
import { applyThemePreference, getStoredThemePreference } from "./lib/theme";
import { applyStoredHideAmounts } from "./lib/hideAmounts";
import { captureInstallPrompt, isStandalonePwa, registerServiceWorker } from "./lib/pwa";
import { installStaleBuildRecovery } from "./lib/staleBuild";
import { appRuntimeNeedsSetup, isBrowserLocalWorkspace } from "./lib/appRuntime";
import { useSocieties } from "./hooks/useSociety";
import { useLocalWorkspaceReady } from "./hooks/useLocalWorkspaceReady";

const PublicInvoicePayPage = React.lazy(() => import("./features/financials/automation/InvoicePayLink").then((m) => ({ default: m.PublicInvoicePayPage })));
const OnlinePaymentsPage = React.lazy(() => import("./features/financials/automation/OnlinePaymentsPage").then((m) => ({ default: m.OnlinePaymentsPage })));
const PaymentBatchesPage = React.lazy(() => import("./features/financials/automation/PaymentBatchesPage").then((m) => ({ default: m.PaymentBatchesPage })));
const ChequeRegisterPage = React.lazy(() => import("./features/financials/cheques/ChequeRegisterPage").then((m) => ({ default: m.ChequeRegisterPage })));
const PreauthorizedDebitsPage = React.lazy(() => import("./features/financials/preauthorizedDebits/PreauthorizedDebitsPage").then((m) => ({ default: m.PreauthorizedDebitsPage })));
const RecurringSchedulesPage = React.lazy(() => import("./features/financials/automation/RecurringSchedulesPage").then((m) => ({ default: m.RecurringSchedulesPage })));
const NotFoundPage = React.lazy(() => import("./pages/NotFound").then((m) => ({ default: m.NotFoundPage })));
const Dashboard = React.lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const DesktopSetupPage = React.lazy(() => import("./pages/DesktopSetup").then((m) => ({ default: m.DesktopSetupPage })));
const SocietyPage = React.lazy(() => import("./pages/Society").then((m) => ({ default: m.SocietyPage })));
const SocietyNewPage = React.lazy(() => import("./pages/Society").then((m) => ({ default: m.SocietyNewPage })));
const OrganizationDetailsPage = React.lazy(() => import("./pages/OrganizationDetails").then((m) => ({ default: m.OrganizationDetailsPage })));
const OrganizationHistoryPage = React.lazy(() => import("./pages/OrganizationHistory").then((m) => ({ default: m.OrganizationHistoryPage })));
const OrganizationHistoryBudgetPage = React.lazy(() => import("./pages/OrganizationHistory").then((m) => ({ default: m.OrganizationHistoryBudgetPage })));
const GovernanceRegistersPage = React.lazy(() => import("./pages/EvidenceRegisters").then((m) => ({ default: m.GovernanceRegistersPage })));
const MeetingEvidencePage = React.lazy(() => import("./pages/EvidenceRegisters").then((m) => ({ default: m.MeetingEvidencePage })));
const FinanceImportsPage = React.lazy(() => import("./pages/EvidenceRegisters").then((m) => ({ default: m.FinanceImportsPage })));
const RecordsArchivePage = React.lazy(() => import("./pages/EvidenceRegisters").then((m) => ({ default: m.RecordsArchivePage })));
const ImportSessionsPage = React.lazy(() => import("./pages/ImportSessions").then((m) => ({ default: m.ImportSessionsPage })));
const IntakeRunsPage = React.lazy(() => import("./pages/IntakeRuns").then((m) => ({ default: m.IntakeRunsPage })));
const IntakeReviewPage = React.lazy(() => import("./pages/IntakeReview").then((m) => ({ default: m.IntakeReviewPage })));
const MembersPage = React.lazy(() => import("./pages/Members").then((m) => ({ default: m.MembersPage })));
const MemberDetailPage = React.lazy(() => import("./pages/MemberDetail").then((m) => ({ default: m.MemberDetailPage })));
const DirectorsPage = React.lazy(() => import("./pages/Directors").then((m) => ({ default: m.DirectorsPage })));
const OrgChartPage = React.lazy(() => import("./pages/OrgChart").then((m) => ({ default: m.OrgChartPage })));
const OfflineMeetingPreparationPage = React.lazy(() => import("./pages/OfflineMeetingPreparation").then(m => ({ default: m.OfflineMeetingPreparationPage })));
const MeetingsPage = React.lazy(() => import("./pages/Meetings").then((m) => ({ default: m.MeetingsPage })));
const MeetingDetailPage = React.lazy(() => import("./pages/MeetingDetail").then((m) => ({ default: m.MeetingDetailPage })));
const MeetingMinutesPreviewPage = React.lazy(() => import("./features/meetings/pages/MeetingMinutesPreviewPage").then((m) => ({ default: m.MeetingMinutesPreviewPage })));
const MinutesPage = React.lazy(() => import("./pages/Minutes").then((m) => ({ default: m.MinutesPage })));
const FilingsPage = React.lazy(() => import("./pages/Filings").then((m) => ({ default: m.FilingsPage })));
const ResearchLibraryPage = React.lazy(() => import("./pages/ResearchLibrary").then((m) => ({ default: m.ResearchLibraryPage })));
const ComplianceObligationsPage = React.lazy(() => import("./pages/ComplianceObligations").then((m) => ({ default: m.ComplianceObligationsPage })));
const DeadlinesPage = React.lazy(() => import("./pages/Deadlines").then((m) => ({ default: m.DeadlinesPage })));
const AnnualCyclePage = React.lazy(() => import("./pages/AnnualCycle").then((m) => ({ default: m.AnnualCyclePage })));
const DocumentsPage = React.lazy(() => import("./pages/Documents").then((m) => ({ default: m.DocumentsPage })));
const DocumentWorkbenchPage = React.lazy(() => import("./pages/DocumentWorkbench").then((m) => ({ default: m.DocumentWorkbenchPage })));
const DocumentCatalogPage = React.lazy(() => import("./pages/DocumentCatalog").then((m) => ({ default: m.DocumentCatalogPage })));
const OrganizationSetupPage = React.lazy(() => import("./pages/OrganizationSetup").then((m) => ({ default: m.OrganizationSetupPage })));
const PostIncorporationChecklistPage = React.lazy(() => import("./pages/PostIncorporationChecklist").then((m) => ({ default: m.PostIncorporationChecklistPage })));
const LibraryPage = React.lazy(() => import("./pages/Library").then((m) => ({ default: m.LibraryPage })));
const MinuteBookPage = React.lazy(() => import("./pages/MinuteBook").then((m) => ({ default: m.MinuteBookPage })));
const ConflictsPage = React.lazy(() => import("./pages/Conflicts").then((m) => ({ default: m.ConflictsPage })));
const FinancialsPage = React.lazy(() => import("./pages/Financials").then((m) => ({ default: m.FinancialsPage })));
const AccountingWorkbenchPage = React.lazy(() => import("./features/financials/pages/AccountingWorkbenchPage").then((m) => ({ default: m.AccountingWorkbenchPage })));
const FinancialYearDetailPage = React.lazy(() => import("./features/financials/pages/FinancialYearDetailPage").then((m) => ({ default: m.FinancialYearDetailPage })));
const CommerceReportsPage = React.lazy(() => import("./features/financials/reports/CommerceReportsPage").then(m => ({ default: m.CommerceReportsPage })));
const CostPlanningPage = React.lazy(() => import("./pages/CostPlanning").then(m => ({ default: m.CostPlanningPage })));
const BooksReportsPage = React.lazy(() => import("./features/financials/pages/BooksReportsPage").then((m) => ({ default: m.BooksReportsPage })));
const JournalEntriesPage = React.lazy(() => import("./features/financials/pages/JournalEntriesPage").then((m) => ({ default: m.JournalEntriesPage })));
const ChartOfAccountsPage = React.lazy(() => import("./features/financials/pages/ChartOfAccountsPage").then((m) => ({ default: m.ChartOfAccountsPage })));
const SalesTaxPage = React.lazy(() => import("./features/financials/pages/SalesTaxPage").then((m) => ({ default: m.SalesTaxPage })));
const BooksSettingsPage = React.lazy(() => import("./features/financials/pages/BooksSettingsPage").then((m) => ({ default: m.BooksSettingsPage })));
const YearEndClosePage = React.lazy(() => import("./features/financials/pages/YearEndClosePage").then((m) => ({ default: m.YearEndClosePage })));
const ChangeLogPage = React.lazy(() => import("./features/financials/pages/ChangeLogPage").then((m) => ({ default: m.ChangeLogPage })));
const YearEndReportsPage = React.lazy(() => import("./features/financials/pages/YearEndReportsPage").then((m) => ({ default: m.YearEndReportsPage })));
const BudgetsPage = React.lazy(() => import("./features/financials/pages/BudgetsPage").then((m) => ({ default: m.BudgetsPage })));
const TransactionTagsPage = React.lazy(() => import("./features/financials/pages/TransactionTagsPage").then((m) => ({ default: m.TransactionTagsPage })));
const WaveAccountDetailPage = React.lazy(() => import("./features/financials/pages/WavePages").then((m) => ({ default: m.WaveAccountDetailPage })));
const WaveResourceDetailPage = React.lazy(() => import("./features/financials/pages/WavePages").then((m) => ({ default: m.WaveResourceDetailPage })));
const WaveResourceTablePage = React.lazy(() => import("./features/financials/pages/WavePages").then((m) => ({ default: m.WaveResourceTablePage })));
const PrivacyPage = React.lazy(() => import("./pages/Privacy").then((m) => ({ default: m.PrivacyPage })));
const PoliciesPage = React.lazy(() => import("./pages/Policies").then((m) => ({ default: m.PoliciesPage })));
const RecycleBinPage = React.lazy(() => import("./pages/RecycleBin"));
const SettingsPage = React.lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));
const ApiKeysPage = React.lazy(() => import("./pages/ApiKeysPage").then((m) => ({ default: m.ApiKeysPage })));
const WebhooksPage = React.lazy(() => import("./pages/Webhooks").then((m) => ({ default: m.WebhooksPage })));
const CalendarSyncPage = React.lazy(() => import("./pages/CalendarSync").then((m) => ({ default: m.CalendarSyncPage })));
const CommitteesPage = React.lazy(() => import("./pages/Committees").then((m) => ({ default: m.CommitteesPage })));
const CommitteeDetailPage = React.lazy(() => import("./pages/CommitteeDetail").then((m) => ({ default: m.CommitteeDetailPage })));
const GoalsPage = React.lazy(() => import("./pages/Goals").then((m) => ({ default: m.GoalsPage })));
const GoalDetailPage = React.lazy(() => import("./pages/GoalDetail").then((m) => ({ default: m.GoalDetailPage })));
const TasksPage = React.lazy(() => import("./pages/Tasks").then((m) => ({ default: m.TasksPage })));
const CommitmentsPage = React.lazy(() => import("./pages/Commitments").then((m) => ({ default: m.CommitmentsPage })));
const TimelinePage = React.lazy(() => import("./pages/Timeline").then((m) => ({ default: m.TimelinePage })));
const NotificationsPage = React.lazy(() => import("./pages/Notifications").then((m) => ({ default: m.NotificationsPage })));
const UsersPage = React.lazy(() => import("./pages/Users").then((m) => ({ default: m.UsersPage })));
const AuditLogPage = React.lazy(() => import("./pages/AuditLog").then((m) => ({ default: m.AuditLogPage })));
const ExportsPage = React.lazy(() => import("./pages/Exports").then((m) => ({ default: m.ExportsPage })));
const AgendaBuilderPage = React.lazy(() => import("./pages/AgendaBuilder").then((m) => ({ default: m.AgendaBuilderPage })));
const MeetingTemplatesPage = React.lazy(() => import("./pages/MeetingTemplates").then((m) => ({ default: m.MeetingTemplatesPage })));
const MeetingTemplateBuilderPage = React.lazy(() => import("./pages/MeetingTemplates").then((m) => ({ default: m.MeetingTemplateBuilderPage })));
const MotionsPage = React.lazy(() => import("./pages/Motions").then((m) => ({ default: m.MotionsPage })));
const ApprovalsPage = React.lazy(() => import("./pages/Approvals").then((m) => ({ default: m.ApprovalsPage })));
const TransactionRulesPage = React.lazy(() => import("./pages/TransactionRules").then((m) => ({ default: m.TransactionRulesPage })));
const InvoicesPage = React.lazy(() => import("./pages/Invoices").then((m) => ({ default: m.InvoicesPage })));
const BillsPage = React.lazy(() => import("./pages/Bills").then((m) => ({ default: m.BillsPage })));
const BillVendorsPage = React.lazy(() => import("./pages/BillVendors").then((m) => ({ default: m.BillVendorsPage })));
const PayoutsPage = React.lazy(() => import("./pages/Payouts").then((m) => ({ default: m.PayoutsPage })));
const PayrollPage = React.lazy(() => import("./pages/Payroll").then((m) => ({ default: m.PayrollPage })));
const PayrollCalculatorPage = React.lazy(() => import("./pages/PayrollCalculator").then((m) => ({ default: m.PayrollCalculatorPage })));
const CorporateCardsPage = React.lazy(() => import("./pages/CorporateCards").then((m) => ({ default: m.CorporateCardsPage })));
const InvestmentsPage = React.lazy(() => import("./pages/Investments").then((m) => ({ default: m.InvestmentsPage })));
const ProcurementReviewPage = React.lazy(() => import("./features/procurementReview/pages/ProcurementReviewPage").then((m) => ({ default: m.ProcurementReviewPage })));
const AssetsPage = React.lazy(() => import("./pages/Assets").then((m) => ({ default: m.AssetsPage })));
const InventoryPage = React.lazy(() => import("./pages/Inventory").then((m) => ({ default: m.InventoryPage })));
const AssetDetailPage = React.lazy(() => import("./pages/Assets").then((m) => ({ default: m.AssetDetailPage })));
const AssetVerificationPage = React.lazy(() => import("./pages/Assets").then((m) => ({ default: m.AssetVerificationPage })));
const MembershipPage = React.lazy(() => import("./pages/Membership").then((m) => ({ default: m.MembershipPage })));
const InspectionsPage = React.lazy(() => import("./pages/Inspections").then((m) => ({ default: m.InspectionsPage })));
const AttestationsPage = React.lazy(() => import("./pages/Attestations").then((m) => ({ default: m.AttestationsPage })));
const RetentionPage = React.lazy(() => import("./pages/Retention").then((m) => ({ default: m.RetentionPage })));
const AgreementsPage = React.lazy(() => import("./pages/Agreements").then((m) => ({ default: m.AgreementsPage })));
const AgreementDetailPage = React.lazy(() => import("./pages/AgreementDetail").then((m) => ({ default: m.AgreementDetailPage })));
const ContractReviewPage = React.lazy(() => import("./pages/ContractReview").then((m) => ({ default: m.ContractReviewPage })));
const MotionSiteEvidencePage = React.lazy(() => import("./pages/MotionSiteEvidence").then((m) => ({ default: m.MotionSiteEvidencePage })));
const InsurancePage = React.lazy(() => import("./pages/Insurance").then((m) => ({ default: m.InsurancePage })));
const InsurancePolicyDetailPage = React.lazy(() => import("./pages/Insurance").then((m) => ({ default: m.InsurancePolicyDetailPage })));
const SecretsPage = React.lazy(() => import("./pages/Secrets").then((m) => ({ default: m.SecretsPage })));
const PipaTrainingPage = React.lazy(() => import("./pages/PipaTraining").then((m) => ({ default: m.PipaTrainingPage })));
const ProxiesPage = React.lazy(() => import("./pages/Proxies").then((m) => ({ default: m.ProxiesPage })));
const AuditorsPage = React.lazy(() => import("./pages/Auditors").then((m) => ({ default: m.AuditorsPage })));
const MemberProposalsPage = React.lazy(() => import("./pages/MemberProposals").then((m) => ({ default: m.MemberProposalsPage })));
const ReceiptsPage = React.lazy(() => import("./pages/Receipts").then((m) => ({ default: m.ReceiptsPage })));
const EmployeesPage = React.lazy(() => import("./pages/Employees").then((m) => ({ default: m.EmployeesPage })));
const CourtOrdersPage = React.lazy(() => import("./pages/CourtOrders").then((m) => ({ default: m.CourtOrdersPage })));
const WrittenResolutionsPage = React.lazy(() => import("./pages/WrittenResolutions").then((m) => ({ default: m.WrittenResolutionsPage })));
const AgmWorkflowPage = React.lazy(() => import("./pages/AgmWorkflow").then((m) => ({ default: m.AgmWorkflowPage })));
const FilingPreFillPage = React.lazy(() => import("./pages/FilingPreFill").then((m) => ({ default: m.FilingPreFillPage })));
const BylawDiffPage = React.lazy(() => import("./pages/BylawDiff").then((m) => ({ default: m.BylawDiffPage })));
const BylawsHistoryPage = React.lazy(() => import("./pages/BylawsHistory").then((m) => ({ default: m.BylawsHistoryPage })));
const ReconciliationPage = React.lazy(() => import("./pages/Reconciliation").then((m) => ({ default: m.ReconciliationPage })));
const BankAccountsPage = React.lazy(() => import("./pages/BankAccounts").then((m) => ({ default: m.BankAccountsPage })));
const ReceiptInboxPage = React.lazy(() => import("./pages/ReceiptInbox").then((m) => ({ default: m.ReceiptInboxPage })));
const SpendBudgetsPage = React.lazy(() => import("./pages/SpendBudgets").then((m) => ({ default: m.SpendBudgetsPage })));
const LoginPage = React.lazy(() => import("./pages/Login").then((m) => ({ default: m.LoginPage })));
const AccountSecurityPage = React.lazy(() => import("./pages/AccountSecurity"));
const MyWorkspacesPage = React.lazy(() => import("./pages/account/MyWorkspaces"));
const SignInMethodsPage = React.lazy(() => import("./pages/account/SignInMethods"));
const LinkAccountPage = React.lazy(() => import("./pages/account/LinkAccount"));
const LinkAccountConfirmPage = React.lazy(() => import("./pages/account/LinkAccountConfirm"));
const HandoffPage = React.lazy(() => import("./pages/Handoff"));
const InvitationAcceptPage = React.lazy(() => import("./pages/InvitationAccept").then((m) => ({ default: m.InvitationAcceptPage })));
const OAuthConsentPage = React.lazy(() => import("./features/aiConnectors/OAuthConsentPage").then((m) => ({ default: m.OAuthConsentPage })));
const ResetPasswordPage = React.lazy(() => import("./pages/ResetPassword").then((m) => ({ default: m.ResetPasswordPage })));
const LandingPage = React.lazy(() => import("./pages/Landing").then((m) => ({ default: m.LandingPage })));
const AppSetupPage = React.lazy(() => import("./pages/AppSetup").then((m) => ({ default: m.AppSetupPage })));
const BylawRulesPage = React.lazy(() => import("./pages/BylawRules").then((m) => ({ default: m.BylawRulesPage })));
const ElectionsPage = React.lazy(() => import("./pages/Elections").then((m) => ({ default: m.ElectionsPage })));
const ElectionDetailPage = React.lazy(() => import("./pages/ElectionDetail").then((m) => ({ default: m.ElectionDetailPage })));
const PortalPage = React.lazy(() => import("./pages/Portal").then((m) => ({ default: m.PortalPage })));
const PartyPortalPage = React.lazy(() => import("./pages/PartyPortal").then((m) => ({ default: m.PartyPortalPage })));
const EmployeePayPage = React.lazy(() => import("./features/payrollSelfService/EmployeePayPage").then((m) => ({ default: m.EmployeePayPage })));
const CommunicationsPage = React.lazy(() => import("./pages/Communications").then((m) => ({ default: m.CommunicationsPage })));
const VolunteersPage = React.lazy(() => import("./pages/Volunteers").then((m) => ({ default: m.VolunteersPage })));
const GrantsPage = React.lazy(() => import("./pages/Grants").then((m) => ({ default: m.GrantsPage })));
const GrantSourcesPage = React.lazy(() => import("./pages/GrantSources").then((m) => ({ default: m.GrantSourcesPage })));
const GrantSourceDetailPage = React.lazy(() => import("./pages/GrantSourceDetail").then((m) => ({ default: m.GrantSourceDetailPage })));
const GrantDetailPage = React.lazy(() => import("./features/grants/pages/GrantWorkspacePage").then((m) => ({ default: m.GrantDetailPage })));
const GrantEditPage = React.lazy(() => import("./features/grants/pages/GrantWorkspacePage").then((m) => ({ default: m.GrantEditPage })));
const TransparencyPage = React.lazy(() => import("./pages/Transparency").then((m) => ({ default: m.TransparencyPage })));
const PaperlessPage = React.lazy(() => import("./pages/Paperless").then((m) => ({ default: m.PaperlessPage })));
const BrowserConnectorsPage = React.lazy(() => import("./pages/BrowserConnectors").then((m) => ({ default: m.BrowserConnectorsPage })));
const IntegrationMarketplacePage = React.lazy(() => import("./pages/IntegrationMarketplace").then((m) => ({ default: m.IntegrationMarketplacePage })));
const AgentToolsPage = React.lazy(() => import("./pages/AgentTools").then((m) => ({ default: m.AgentToolsPage })));
const AiAgentsPage = React.lazy(() => import("./pages/AiAgents").then((m) => ({ default: m.AiAgentsPage })));
const WorkflowsPage = React.lazy(() => import("./pages/Workflows").then((m) => ({ default: m.WorkflowsPage })));
const WorkflowDetailPage = React.lazy(() => import("./pages/WorkflowDetail").then((m) => ({ default: m.WorkflowDetailPage })));
const WorkflowRunsPage = React.lazy(() => import("./pages/WorkflowRuns").then((m) => ({ default: m.WorkflowRunsPage })));
const WorkflowPackagesPage = React.lazy(() => import("./pages/WorkflowPackages").then((m) => ({ default: m.WorkflowPackagesPage })));
const RoleHoldersPage = React.lazy(() => import("./pages/LegalOperations").then((m) => ({ default: m.RoleHoldersPage })));
const PointInTimeRegisterPage = React.lazy(() => import("./pages/PointInTimeRegister").then((m) => ({ default: m.PointInTimeRegisterPage })));
const SignificantIndividualsPage = React.lazy(() => import("./pages/SignificantIndividuals").then((m) => ({ default: m.SignificantIndividualsPage })));
const CoverageGapsPage = React.lazy(() => import("./pages/CoverageGaps").then((m) => ({ default: m.CoverageGapsPage })));
const PersonReviewPage = React.lazy(() => import("./pages/PersonHistory").then(m => ({default:m.PersonReviewPage})));
const PersonProfilePage = React.lazy(() => import("./pages/PersonHistory").then(m => ({default:m.PersonProfilePage})));
const PeopleDirectoryPage = React.lazy(() => import("./pages/PeopleDirectory").then((m) => ({ default: m.PeopleDirectoryPage })));
const DividendsPage = React.lazy(() => import("./pages/Dividends").then((m) => ({ default: m.DividendsPage })));
const BusinessEvidencePage = React.lazy(() => import("./pages/BusinessEvidence").then(m => ({ default: m.BusinessEvidencePage })));
const ServiceProvidersPage = React.lazy(() => import("./pages/ServiceProviders").then((m) => ({ default: m.ServiceProvidersPage })));
const ComplianceSettingsPage = React.lazy(() => import("./pages/ComplianceSettings").then((m) => ({ default: m.ComplianceSettingsPage })));
const CorporateHistoryPage = React.lazy(() => import("./pages/CorporateHistory").then((m) => ({ default: m.CorporateHistoryPage })));
const AnnualFilingsPage = React.lazy(() => import("./pages/AnnualFilings").then((m) => ({ default: m.AnnualFilingsPage })));
const CertificateRegisterPage = React.lazy(() => import("./pages/CertificateRegister").then((m) => ({ default: m.CertificateRegisterPage })));
const PortfolioPage = React.lazy(() => import("./pages/Portfolio").then((m) => ({ default: m.PortfolioPage })));
const RightsLedgerPage = React.lazy(() => import("./pages/LegalOperations").then((m) => ({ default: m.RightsLedgerPage })));
const TemplateEnginePage = React.lazy(() => import("./pages/LegalOperations").then((m) => ({ default: m.TemplateEnginePage })));
const FormationMaintenancePage = React.lazy(() => import("./pages/LegalOperations").then((m) => ({ default: m.FormationMaintenancePage })));
const OutboxPage = React.lazy(() => import("./pages/Outbox").then((m) => ({ default: m.OutboxPage })));
const CustomFieldsPage = React.lazy(() => import("./pages/CustomFields").then((m) => ({ default: m.CustomFieldsPage })));
const PublicTransparencyPage = React.lazy(() => import("./pages/PublicTransparency").then((m) => ({ default: m.PublicTransparencyPage })));
const VolunteerApplyPage = React.lazy(() => import("./pages/VolunteerApply").then((m) => ({ default: m.VolunteerApplyPage })));
const GrantApplyPage = React.lazy(() => import("./pages/GrantApply").then((m) => ({ default: m.GrantApplyPage })));
const RecordTableFieldLabPage = React.lazy(() => import("./pages/RecordTableFieldLab").then((m) => ({ default: m.RecordTableFieldLabPage })));
import { PaperlessPickerProvider } from "./features/paperless/PaperlessPickerProvider";
import "./i18n";
import "./theme/palette.css";
import "./theme/tokens.css";
import "./styles/index.scss";

const E2ERouterBridge = import.meta.env.VITE_E2E_TEST_HARNESS === "1"
  ? React.lazy(() => import("./lib/e2eHarness").then((module) => ({ default: module.E2ERouterBridge })))
  : null;

applyThemePreference(getStoredThemePreference());
applyStoredHideAmounts();
installStaleBuildRecovery();
registerServiceWorker();
captureInstallPrompt();

function withModule(moduleKey: React.ComponentProps<typeof ModuleGate>["moduleKey"], element: React.ReactNode) {
  return <ModuleGate moduleKey={moduleKey}>{element}</ModuleGate>;
}

/** Society-only (or corporation-only) pages show a "not used" state by direct URL. */
function withEntityKind(routeKey: string, element: React.ReactNode) {
  return <EntityKindGate routeKey={routeKey}>{element}</EntityKindGate>;
}

function AiAgentsRoute() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (params.has("draft")) return <Navigate to={`/app/agent-tools?draft=${encodeURIComponent(params.get("draft") ?? "")}`} replace />;
  if (params.get("section") === "connectors") return <Navigate to="/app/agent-tools?section=connectors" replace />;
  return withModule("aiAgents", <AiAgentsPage />);
}

function AppWorkspaceLayout() {
  return (
    <>
      <WebMcpTools />
      <PaperlessPickerProvider><Layout /></PaperlessPickerProvider>
    </>
  );
}

function AppProviders({ client }: { client: ConvexReactClient }) {
  return (
    <ConvexProvider client={client}>
      <AuthProvider>
        <ToastProvider>
          <ConfirmProvider>
            <PromptProvider>
              <Outlet />
            </PromptProvider>
          </ConfirmProvider>
        </ToastProvider>
      </AuthProvider>
    </ConvexProvider>
  );
}

const staticDemoRuntime = isStaticDemoRuntime();
/** Which data client to build — includes a browser-local workspace chosen at setup. */
const localDataRuntime = isLocalDataRuntime();
/**
 * Whether this *build* is an app-only shell (Electron, the IndexedDB harness,
 * or `/demo`) and can therefore claim `/` for the dashboard. A browser-local
 * workspace on the public site must not: `/` there is still the public landing
 * page, which the same origin serves to everyone else.
 */
const appShellOwnsRoot = staticDemoRuntime || isLocalRuntimeMode();
const electronLocalRuntime = getRuntimeMode() === "electron-local";
const Router = electronLocalRuntime ? HashRouter : BrowserRouter;
const routerBasename = electronLocalRuntime ? undefined : staticDemoRuntime ? "/demo" : import.meta.env.BASE_URL;

/** Before the shell exists: the same boot screen index.html paints first. */
function PageLoader() {
  return <AppBootScreen />;
}

function AsyncAppProviders() {
  const [convexClient, setConvexClient] = React.useState<ConvexReactClient | null>(null);
  const [clientLoadFailed, setClientLoadFailed] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const clientPromise = localDataRuntime
      ? import("./lib/localDataClient").then(({ localDataClient }) => localDataClient)
      : import("./lib/convex").then(({ convex }) => convex);
    clientPromise
      .then((client) => {
        if (active) setConvexClient(client as unknown as ConvexReactClient);
      })
      .catch((error) => {
        console.error("[societyer] Failed to load the data client.", error);
        if (active) setClientLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (clientLoadFailed) return <RootErrorFallback />;
  if (!convexClient) return <PageLoader />;

  return <AppProviders client={convexClient} />;
}

function RootErrorFallback() {
  return (
    <div
      style={{
        minHeight: "100vh",
        padding: 24,
        fontFamily: "system-ui, sans-serif",
        background: "var(--bg-app, #f8fafc)",
        color: "var(--text-primary, #111827)",
      }}
    >
      <h1 style={{ fontSize: 20, marginBottom: 8 }}>Something went wrong.</h1>
      <p style={{ color: "var(--text-secondary, #4b5563)", marginBottom: 16 }}>
        The page hit an unrecoverable error. Try reloading. If it keeps happening, contact your administrator.
      </p>
      <button
        onClick={() => window.location.reload()}
        style={{
          padding: "8px 14px",
          border: "1px solid var(--border-strong, #d1d5db)",
          borderRadius: 6,
          background: "var(--bg-panel, #ffffff)",
          color: "var(--text-primary, #111827)",
          cursor: "pointer",
        }}
      >
        Reload
      </button>
    </div>
  );
}

function LandingEntry() {
  // Dedicated organization instances enter the authenticated app at the root.
  // AuthGate sends signed-out visitors to login and keeps returning sessions.
  if (import.meta.env.VITE_APP_ONLY === "1") {
    return <Navigate to="/app" replace />;
  }
  // An installed app should open the workspace, not the marketing page. Where
  // it lands depends on whether this device has been set up yet.
  if (isStandalonePwa()) {
    return <Navigate to={appRuntimeNeedsSetup() ? "/setup?pwa=1" : "/app?pwa=1"} replace />;
  }
  return <LandingPage />;
}

/**
 * A brand-new local workspace has nothing to show on a dashboard, so send the
 * operator straight into creating (or restoring) their organization instead of
 * an empty shell with a prompt buried in it.
 */
function DashboardEntry() {
  const societies = useSocieties();
  // Only branch on emptiness once IndexedDB has been read back — before that a
  // returning user's workspace looks empty and they'd be bounced into "create
  // your organization" on every launch.
  const localWorkspaceReady = useLocalWorkspaceReady();
  if (
    isBrowserLocalWorkspace() &&
    localWorkspaceReady &&
    societies !== undefined &&
    societies.length === 0
  ) {
    return <Navigate to="/app/society/new" replace />;
  }
  return <Dashboard />;
}

/**
 * Keeps the app shell out of reach until the device knows where its data
 * lives. Without a resolved runtime the app would build a Convex client
 * pointed at a backend that does not exist and hang on a blank shell.
 */
function SetupGate({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  if (!appRuntimeNeedsSetup()) return <>{children}</>;
  const target = `/setup${location.search}`;
  return <Navigate to={target} replace />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary label="root" fallback={<RootErrorFallback />}>
      <Router
        basename={routerBasename}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        {E2ERouterBridge && <Suspense fallback={null}><E2ERouterBridge /></Suspense>}
        <Suspense fallback={<PageLoader />}>
        <Routes>
          {!appShellOwnsRoot && <Route path="/" element={<LandingEntry />} />}
          {/* Deliberately outside the data providers: setup is what decides
              which data client the next load builds. */}
          <Route path="/setup" element={<AppSetupPage />} />
          <Route element={<AsyncAppProviders />}>
            {appShellOwnsRoot && (
              <Route
                path="/"
                element={
                  <AuthGate>
                    <AppWorkspaceLayout />
                  </AuthGate>
                }
              >
                <Route index element={electronLocalRuntime ? <DesktopSetupPage /> : <Dashboard />} />
              </Route>
            )}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/account/security" element={<AccountSecurityPage />} />
            {/* Personal account pages (convex mode); outside AuthGate so a
                locked or workspace-less login can still reach them. */}
            <Route path="/account/workspaces" element={<MyWorkspacesPage />} />
            <Route path="/account/sign-in-methods" element={<SignInMethodsPage />} />
            <Route path="/account/link" element={<LinkAccountPage />} />
            <Route path="/account/link/confirm" element={<LinkAccountConfirmPage />} />
            {/* Cross-domain session handoff landing; redeemed before session guards. */}
            <Route path="/handoff" element={<HandoffPage />} />
            <Route path="/invite/:token" element={<InvitationAcceptPage />} />
            {/* AI connector OAuth consent; signs in first, then picks a workspace. */}
            <Route path="/oauth/consent" element={<OAuthConsentPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/public" element={<PublicTransparencyPage />} />
            <Route path="/public/:slug" element={<PublicTransparencyPage />} />
            {/* External stakeholder portal — token-gated, no app account. */}
            <Route path="/pay/:token" element={<PublicInvoicePayPage />} />
            <Route path="/portal/:token" element={<PartyPortalPage />} />
            {/* An employee's own pay page: personal link plus date of birth, no account. */}
            <Route path="/my-pay/:token" element={<EmployeePayPage />} />
            <Route
              path="/public/:slug/volunteer-apply"
              element={<VolunteerApplyPage />}
            />
            <Route
              path="/public/:slug/grant-apply"
              element={<GrantApplyPage />}
            />
            <Route
              path="/portal"
              element={
                <AuthGate>
                  <PortalPage />
                </AuthGate>
              }
            />
            <Route
              path="/app/society/new"
              element={
                <SetupGate>
                  <AuthGate allowWorkspaceCreation>
                    <SocietyNewPage />
                  </AuthGate>
                </SetupGate>
              }
            />
            <Route
              path="/app"
              element={
                <SetupGate>
                  <AuthGate>
                    <AppWorkspaceLayout />
                  </AuthGate>
                </SetupGate>
              }
            >
            <Route index element={<DashboardEntry />} />
            <Route path="setup" element={<DesktopSetupPage />} />
            <Route path="society" element={<SocietyPage />} />
            <Route path="organization-details" element={<OrganizationDetailsPage />} />
            <Route path="role-holders" element={<RoleHoldersPage />} />
            <Route path="point-in-time-register" element={<PointInTimeRegisterPage />} />
            <Route path="significant-individuals" element={withEntityKind("/app/significant-individuals", <SignificantIndividualsPage />)} />
            <Route path="people-directory" element={<PeopleDirectoryPage />} />
            <Route path="people-history" element={<PersonReviewPage />} />
            <Route path="source-model-coverage" element={<Navigate to="/app/coverage?tab=system" replace />} />
            <Route path="coverage" element={<CoverageGapsPage />} />
            <Route path="people-directory/:id" element={<PersonProfilePage />} />
            <Route path="dividends" element={withEntityKind("/app/dividends", <DividendsPage />)} />
            <Route path="business-records" element={<BusinessEvidencePage />} />
            <Route path="service-providers" element={<ServiceProvidersPage />} />
            <Route path="compliance-settings" element={<ComplianceSettingsPage />} />
            <Route path="corporate-history" element={<CorporateHistoryPage />} />
            <Route path="annual-filings" element={<AnnualFilingsPage />} />
            <Route path="certificate-register" element={withEntityKind("/app/certificate-register", <CertificateRegisterPage />)} />
            <Route path="portfolio" element={<PortfolioPage />} />
            <Route path="rights-ledger" element={<RightsLedgerPage />} />
            <Route path="template-engine" element={<TemplateEnginePage />} />
            <Route path="formation-maintenance" element={<FormationMaintenancePage />} />
            <Route path="org-history" element={<OrganizationHistoryPage />} />
            <Route path="org-history/budgets/:budgetId" element={<OrganizationHistoryBudgetPage />} />
            <Route path="governance-registers" element={<GovernanceRegistersPage />} />
            <Route path="meeting-evidence" element={<MeetingEvidencePage />} />
            <Route path="finance-imports" element={<FinanceImportsPage />} />
            <Route path="records-archive" element={<RecordsArchivePage />} />
            <Route path="imports" element={<ImportSessionsPage />} />
            <Route path="intake" element={<IntakeRunsPage />} />
            <Route path="intake/:runId/review" element={<IntakeReviewPage />} />
            <Route path="members" element={withEntityKind("/app/members", <MembersPage />)} />
            <Route path="members/:id" element={withEntityKind("/app/members", <MemberDetailPage />)} />
            <Route path="directors" element={<DirectorsPage />} />
            <Route path="org-chart" element={<OrgChartPage />} />
            <Route path="meetings" element={<MeetingsPage />} />
            <Route path="meetings/offline" element={<OfflineMeetingPreparationPage />} />
            <Route path="meeting-templates" element={<MeetingTemplatesPage />} />
            <Route path="meeting-templates/new" element={<MeetingTemplateBuilderPage />} />
            <Route path="meeting-templates/:templateId" element={<MeetingTemplateBuilderPage />} />
            <Route path="meetings/:id" element={<MeetingDetailPage />} />
            <Route path="meetings/:id/preview" element={<MeetingMinutesPreviewPage />} />
            <Route path="minutes" element={<MinutesPage />} />
            <Route path="filings" element={<FilingsPage />} />
            <Route path="compliance-obligations" element={<ComplianceObligationsPage />} />
            <Route path="research-library" element={<ResearchLibraryPage />} />
            <Route path="deadlines" element={<DeadlinesPage />} />
            <Route path="annual-cycle" element={<AnnualCyclePage />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="documents/:id" element={<DocumentWorkbenchPage />} />
            <Route path="document-catalog" element={<DocumentCatalogPage />} />
            <Route path="organization-setup" element={<OrganizationSetupPage />} />
            <Route path="post-incorporation" element={withEntityKind("/app/post-incorporation", <PostIncorporationChecklistPage />)} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="minute-book" element={<MinuteBookPage />} />
            <Route path="conflicts" element={<ConflictsPage />} />
            <Route path="financials" element={<FinancialsPage />} />
            {/* Financials' views at their own addresses (older ?tab= links move here). */}
            <Route path="financials/board-report" element={<FinancialsPage />} />
            <Route path="financials/transactions" element={<FinancialsPage />} />
            <Route path="financials/subscriptions" element={<FinancialsPage />} />
            <Route path="financials/imported" element={<FinancialsPage />} />
            <Route path="financials/accounting" element={<AccountingWorkbenchPage />} />
            <Route path="financials/planning" element={<CostPlanningPage />} />
            <Route path="financials/reports" element={<Navigate to="/app/financials/reports/balance-sheet" replace />} />
            <Route path="financials/reports/catalog" element={<CommerceReportsPage />} />
            <Route path="financials/reports/:report" element={<BooksReportsPage />} />
            <Route path="financials/online-payments" element={<OnlinePaymentsPage />} />
            <Route path="financials/payment-batches" element={withModule("bills", <PaymentBatchesPage />)} />
            <Route path="financials/cheques" element={withModule("bills", <ChequeRegisterPage />)} />
            <Route path="financials/pre-authorized-debits" element={withModule("bills", <PreauthorizedDebitsPage />)} />
            <Route path="financials/recurring-schedules" element={<RecurringSchedulesPage />} />
            <Route path="financials/journal-entries" element={<JournalEntriesPage />} />
            <Route path="financials/chart-of-accounts" element={<ChartOfAccountsPage />} />
            <Route path="financials/sales-tax" element={<SalesTaxPage />} />
            <Route path="financials/books-settings" element={<BooksSettingsPage />} />
            <Route path="financials/year-end-close" element={<YearEndClosePage />} />
            <Route path="financials/change-log" element={<ChangeLogPage />} />
            <Route path="financials/accounts" element={<BankAccountsPage />} />
            <Route path="financials/receipt-inbox" element={<ReceiptInboxPage />} />
            <Route path="financials/receipts" element={<RedirectKeepingQuery to="/app/financials/receipt-inbox" />} />
            <Route path="financials/year-end" element={<YearEndReportsPage />} />
            <Route path="financials/budgets" element={<BudgetsPage />} />
            <Route path="financials/tags" element={<TransactionTagsPage />} />
            <Route path="financials/fy/:fiscalYear" element={<FinancialYearDetailPage />} />
            <Route path="financials/wave/account/:resourceId" element={<WaveAccountDetailPage />} />
            <Route path="financials/wave/:resourceType/:resourceId" element={<WaveResourceDetailPage />} />
            <Route path="financials/wave/:resourceType" element={<WaveResourceTablePage />} />
            <Route
              path="grants"
              element={withModule("grants", <GrantsPage />)}
            />
            <Route
              path="grants/sources"
              element={withModule("grants", <GrantSourcesPage />)}
            />
            <Route
              path="grants/sources/:libraryKey"
              element={withModule("grants", <GrantSourceDetailPage />)}
            />
            <Route
              path="grants/:id"
              element={withModule("grants", <GrantDetailPage />)}
            />
            <Route
              path="grants/:id/edit"
              element={withModule("grants", <GrantEditPage />)}
            />
            <Route path="privacy" element={<PrivacyPage />} />
            <Route path="policies" element={<PoliciesPage />} />
            <Route
              path="communications"
              element={withModule("communications", <CommunicationsPage />)}
            />
            <Route path="committees" element={<CommitteesPage />} />
            <Route path="committees/:id" element={<CommitteeDetailPage />} />
            <Route
              path="volunteers"
              element={withModule("volunteers", <VolunteersPage />)}
            />
            <Route path="goals" element={<GoalsPage />} />
            <Route path="goals/:id" element={<GoalDetailPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="commitments" element={<CommitmentsPage />} />
            <Route path="timeline" element={<TimelinePage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="audit" element={<AuditLogPage />} />
            <Route path="exports" element={<ExportsPage />} />
            <Route path="agendas" element={<AgendaBuilderPage />} />
            <Route path="motions" element={<MotionsPage />} />
            <Route path="motions/site-evidence" element={<MotionSiteEvidencePage />} />
            <Route path="motion-backlog" element={<Navigate to="/app/motions?tab=tabled" replace />} />
            <Route path="motion-library" element={<Navigate to="/app/motions?tab=templates" replace />} />
            {/* The Treasurer's report was folded into Financials: its report is the Board report, its claims are on Claims and approvals. */}
            <Route path="treasurer" element={<TreasurerRedirect />} />
            <Route path="approvals" element={<ApprovalsPage />} />
            <Route path="spend-budgets" element={<SpendBudgetsPage />} />
            <Route path="transaction-rules" element={<TransactionRulesPage />} />
            <Route path="invoices" element={<InvoicesPage />} />
            <Route path="invoices/customers" element={<InvoicesPage />} />
            <Route path="bills" element={withModule("bills", <BillsPage />)} />
            <Route path="bills/vendors" element={withModule("bills", <BillVendorsPage />)} />
            <Route path="payouts" element={withModule("bills", <PayoutsPage />)} />
            <Route path="payroll" element={withModule("payroll", <PayrollPage />)} />
            <Route path="payroll/calculator" element={withModule("payroll", <PayrollCalculatorPage />)} />
            <Route path="corporate-cards" element={withModule("cards", <CorporateCardsPage />)} />
            <Route path="investments" element={withModule("investments", <InvestmentsPage />)} />
            <Route
              path="assets"
              element={withModule("assets", <AssetsPage />)}
            />
            <Route
              path="inventory"
              element={withModule("assets", <InventoryPage />)}
            />
            <Route
              path="assets/verification/:runId"
              element={withModule("assets", <AssetVerificationPage />)}
            />
            <Route
              path="assets/:id"
              element={withModule("assets", <AssetDetailPage />)}
            />
            <Route
              path="membership"
              element={withModule("membershipBilling", withEntityKind("/app/membership", <MembershipPage />))}
            />
            <Route
              path="inspections"
              element={withModule("recordsInspection", <InspectionsPage />)}
            />
            <Route
              path="attestations"
              element={withModule("attestations", <AttestationsPage />)}
            />
            <Route
              path="retention"
              element={withModule("recordsInspection", <RetentionPage />)}
            />
            <Route
              path="insurance"
              element={withModule("insurance", <InsurancePage />)}
            />
            <Route
              path="insurance/:id"
              element={withModule("insurance", <InsurancePolicyDetailPage />)}
            />
            <Route
              path="agreements"
              element={withModule("agreements", <AgreementsPage />)}
            />
            <Route
              path="agreements/review"
              element={withModule("agreements", <ContractReviewPage />)}
            />
            <Route
              path="agreements/:id"
              element={withModule("agreements", <AgreementDetailPage />)}
            />
            {/* The embedded review plugin owns every sub-path below its page. */}
            <Route
              path="procurement-review/*"
              element={withModule("procurementReview", <ProcurementReviewPage />)}
            />
            <Route
              path="access-custody"
              element={withModule("secrets", <SecretsPage />)}
            />
            <Route path="secrets" element={<Navigate to="/app/access-custody" replace />} />
            <Route
              path="pipa-training"
              element={withModule("pipaTraining", <PipaTrainingPage />)}
            />
            <Route
              path="proxies"
              element={withModule("voting", <ProxiesPage />)}
            />
            <Route
              path="auditors"
              element={withModule("auditors", <AuditorsPage />)}
            />
            <Route
              path="proposals"
              element={withModule("voting", withEntityKind("/app/proposals", <MemberProposalsPage />))}
            />
            <Route
              path="receipts"
              element={withModule("donationReceipts", withEntityKind("/app/receipts", <ReceiptsPage />))}
            />
            <Route
              path="employees"
              element={withModule("employees", <EmployeesPage />)}
            />
            <Route
              path="court-orders"
              element={withModule("courtOrders", <CourtOrdersPage />)}
            />
            <Route
              path="written-resolutions"
              element={withModule("voting", <WrittenResolutionsPage />)}
            />
            <Route path="meetings/:id/agm" element={<AgmWorkflowPage />} />
            <Route
              path="filings/prefill"
              element={withModule("filingPrefill", <FilingPreFillPage />)}
            />
            <Route path="bylaw-diff" element={<BylawDiffPage />} />
            <Route path="bylaw-rules" element={<BylawRulesPage />} />
            <Route path="bylaws-history" element={<BylawsHistoryPage />} />
            <Route
              path="elections"
              element={withModule("voting", <ElectionsPage />)}
            />
            <Route
              path="elections/:id"
              element={withModule("voting", <ElectionDetailPage />)}
            />
            <Route
              path="reconciliation"
              element={withModule("reconciliation", <ReconciliationPage />)}
            />
            <Route
              path="transparency"
              element={withModule("transparency", <TransparencyPage />)}
            />
            <Route
              path="paperless"
              element={withModule("paperless", <PaperlessPage />)}
            />
            <Route
              path="browser-connectors"
              element={withModule("browserConnectors", <BrowserConnectorsPage />)}
            />
            <Route
              path="integrations"
              element={withModule("workflows", <IntegrationMarketplacePage />)}
            />
            <Route path="agent-tools" element={<AgentToolsPage />} />
            <Route path="ai-agents" element={<AiAgentsRoute />} />
            <Route
              path="workflows"
              element={withModule("workflows", <WorkflowsPage />)}
            />
            <Route
              path="workflows/:id"
              element={withModule("workflows", <WorkflowDetailPage />)}
            />
            <Route
              path="workflow-runs"
              element={withModule("workflows", <WorkflowRunsPage />)}
            />
            <Route
              path="workflow-packages"
              element={withModule("workflows", <WorkflowPackagesPage />)}
            />
            <Route
              path="calendar-sync"
              element={withModule("workflows", <CalendarSyncPage />)}
            />
            <Route path="outbox" element={<OutboxPage />} />
            <Route path="custom-fields" element={<CustomFieldsPage />} />
            {staticDemoRuntime && <Route path="table-field-lab" element={<RecordTableFieldLabPage />} />}
            <Route path="recycle-bin" element={<RecycleBinPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="settings/api-keys" element={<ApiKeysPage />} />
            <Route path="webhooks" element={<WebhooksPage />} />
            <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
          <Route path="*" element={<NotFoundPage standalone />} />
        </Routes>
        </Suspense>
      </Router>
    </ErrorBoundary>
  </React.StrictMode>,
);
