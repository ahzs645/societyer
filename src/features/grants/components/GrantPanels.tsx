import { Tabs } from "@/components/primitives";
import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, ListChecks, Plus, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { StructuredAddressFields } from "../../../components/StructuredAddressFields";
import { formatDate, money } from "../../../lib/format";
import {
  type GrantRequirement,
  type GrantRequirementStatus,
  type RequirementTemplateKey,
  GRANT_REQUIREMENT_TEMPLATES,
  REQUIREMENT_STATUSES,
  asAnswerLibrary,
  asComplianceFlags,
  asContacts,
  asNextSteps,
  asRequirements,
  asTimelineEvents,
  asUseOfFunds,
  cleanStringList,
  detectRequirementTemplateKey,
  mergeTemplateRequirements,
  optionalString,
  requirementStatusTone,
  requirementSummary,
  requirementTemplateCoverage,
} from "../lib/grantDrafts";
import {
  EMP5616_DETAIL_URL,
  EMP5616_FORM_URL,
  GCOS_EED_ADD_URL,
  GCOS_EED_MANAGE_URL,
  GrantEditWorkbench,
  emptySourceExternalIdRow,
  parseExternalIdRows,
  parseExternalIdInput,
  parseExternalIdRow,
  sourceOptionValue,
  idTypeOptionValue,
  serializeExternalIdRow,
  joinExternalIdRows,
  GrantDossierSummary,
  GrantFundedEmployeesPanel,
  GrantNextStepsPanel,
  GrantOperationalWorkflowsPanel,
  workflowActionsForStep,
  findRequirementById,
  defaultGrantEmployeeDraft,
  defaultSinVaultDraft,
  canCreateSinVaultRecord,
  grantFundedAssignment,
  grantFundedAssignmentKey,
  approvedJobTitle,
  grantHoursPerWeek,
  grantHourlyWageDollars,
  grantApprovedWeeks,
  calculatedGrantEndDate,
  canCreateGrantEmployee,
  dollarsToCents,
  draftAmountCents,
  patchFromEmployee,
  eedPrepReadiness,
  GrantRequiredFormsPanel,
  GrantFundingDeltaPanel,
  GrantEvidencePacketMap,
  GrantDeadlineTimeline,
  GrantProjectLifecyclePanel,
  GrantUseOfFundsPanel,
  GrantComplianceFlagsPanel,
  GrantContactsPanel,
  GrantAnswerLibraryPanel,
  GrantSourceNotesPanel,
  cleanSourceKeyFacts,
  DossierSection,
  DossierFact,
  grantStatusTone,
  complianceTone,
  timelineTone,
  nextStepTone,
  priorityTone,
  findKeyFactNumber,
  grantPacketKey,
  grantRelatedDocuments,
  EVIDENCE_GROUPS,
  groupEvidenceDocuments,
  evidenceDocumentText,
  cleanDocumentTitle,
  buildGrantTimeline,
  dossierSectionStyle,
  factBoxStyle,
  nextStepStyle,
  workflowActionBarStyle,
  employeeLinkStyle,
  detailPanelStyle,
  detailSummaryStyle,
  documentListStyle,
  documentListItemStyle,
  timelineItemStyle,
  fundLineStyle,
  flagChipStyle,
  contactRowStyle,
} from "./GrantPanels.internal";
import type {
  SourceExternalIdRow,
  GrantDossierTabId,
} from "./GrantPanels.internal";

export function GrantReadPanel({
  grant,
  documents,
  reports,
  committee,
  owner,
  account,
  employees = [],
  employeeLinks = [],
  secretVaultItems = [],
  onLinkEmployee,
  onUnlinkEmployee,
  onCreateEmployee,
  onQueueEmployeeOrientationEmail,
  onCreateSinVaultRecord,
  editorPanel,
  editable = false,
  viewMode = "drawer",
}: {
  grant: any;
  documents: any[];
  reports: any[];
  committee?: any;
  owner?: any;
  account?: any;
  employees?: any[];
  employeeLinks?: any[];
  secretVaultItems?: any[];
  onLinkEmployee?: (employeeId: string, patch?: Record<string, unknown>) => void | Promise<void>;
  onUnlinkEmployee?: (linkId: string) => void | Promise<void>;
  onCreateEmployee?: (draft: Record<string, unknown>) => Promise<string | void>;
  onQueueEmployeeOrientationEmail?: (employee: any, grant: any) => void | Promise<void>;
  onCreateSinVaultRecord?: (draft: Record<string, unknown>) => Promise<string | void>;
  editorPanel?: ReactNode;
  editable?: boolean;
  viewMode?: "drawer" | "page";
}) {
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <GrantDossierStack
        grant={grant}
        documents={documents}
        reports={reports}
        committee={committee}
        owner={owner}
        account={account}
        employees={employees}
        employeeLinks={employeeLinks}
        secretVaultItems={secretVaultItems}
        onLinkEmployee={editable ? onLinkEmployee : undefined}
        onUnlinkEmployee={editable ? onUnlinkEmployee : undefined}
        onCreateEmployee={editable ? onCreateEmployee : undefined}
        onQueueEmployeeOrientationEmail={editable ? onQueueEmployeeOrientationEmail : undefined}
        onCreateSinVaultRecord={editable ? onCreateSinVaultRecord : undefined}
        editorPanel={editorPanel}
        layout="tabs"
      />
      {grant.restrictedPurpose && (
        <DossierSection title="Restricted Purpose">
          <div style={{ whiteSpace: "pre-wrap" }}>{grant.restrictedPurpose}</div>
        </DossierSection>
      )}
      {(grant.publicDescription || grant.applicationInstructions) && (
        <DossierSection title="Public Intake Copy">
          {grant.publicDescription && (
            <div style={{ marginBottom: grant.applicationInstructions ? 12 : 0 }}>
              <div className="stat__label">Public description</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{grant.publicDescription}</div>
            </div>
          )}
          {grant.applicationInstructions && (
            <div>
              <div className="stat__label">Application instructions</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{grant.applicationInstructions}</div>
            </div>
          )}
        </DossierSection>
      )}
    </div>
  );
}


// Creation and editing use the same fields, validation and section order.
export { GrantEditorPageLayout as GrantEditorForm } from "./GrantPanels.internal";

export function GrantDossierStack({
  grant,
  documents,
  reports,
  committee,
  owner,
  account,
  employees = [],
  employeeLinks = [],
  secretVaultItems = [],
  onLinkEmployee,
  onUnlinkEmployee,
  onCreateEmployee,
  onQueueEmployeeOrientationEmail,
  onCreateSinVaultRecord,
  editorPanel,
  layout = "stack",
}: {
  grant: any;
  documents: any[];
  reports: any[];
  committee?: any;
  owner?: any;
  account?: any;
  employees?: any[];
  employeeLinks?: any[];
  secretVaultItems?: any[];
  onLinkEmployee?: (employeeId: string, patch?: Record<string, unknown>) => void | Promise<void>;
  onUnlinkEmployee?: (linkId: string) => void | Promise<void>;
  onCreateEmployee?: (draft: Record<string, unknown>) => Promise<string | void>;
  onQueueEmployeeOrientationEmail?: (employee: any, grant: any) => void | Promise<void>;
  onCreateSinVaultRecord?: (draft: Record<string, unknown>) => Promise<string | void>;
  editorPanel?: ReactNode;
  layout?: "stack" | "tabs" | "compact";
}) {
  // While editing, the editor takes the Overview tab's place rather than
  // adding a separate "Edit" tab at the far end of the row.
  const [activeTab, setActiveTab] = useState<GrantDossierTabId>("overview");
  useEffect(() => {
    const syncHashToTab = () => {
      if (window.location.hash === "#funded-employees") setActiveTab("people");
      if (editorPanel && window.location.hash.startsWith("#grant-edit-")) setActiveTab("overview");
    };
    syncHashToTab();
    window.addEventListener("hashchange", syncHashToTab);
    return () => window.removeEventListener("hashchange", syncHashToTab);
  }, [editorPanel]);
  const hasDossierData =
    !!(grant.id ?? grant._id) ||
    !!grant.confirmationCode ||
    asUseOfFunds(grant.useOfFunds).length > 0 ||
    asTimelineEvents(grant.timelineEvents).length > 0 ||
    asComplianceFlags(grant.complianceFlags).length > 0 ||
    asNextSteps(grant.nextSteps).length > 0 ||
    employeeLinks.some((link) => String(link.grantId) === String(grant._id ?? grant.id)) ||
    asContacts(grant.contacts).length > 0 ||
    asAnswerLibrary(grant.answerLibrary).length > 0 ||
    cleanStringList(grant.keyFacts).length > 0 ||
    cleanStringList(grant.sourceExternalIds).length > 0;

  if (!hasDossierData) return null;

  const fundedEmployeesPanel = (
    <GrantFundedEmployeesPanel
      grant={grant}
      employees={employees}
      employeeLinks={employeeLinks}
      secretVaultItems={secretVaultItems}
      onLinkEmployee={onLinkEmployee}
      onUnlinkEmployee={onUnlinkEmployee}
      onCreateEmployee={onCreateEmployee}
      onQueueEmployeeOrientationEmail={onQueueEmployeeOrientationEmail}
      onCreateSinVaultRecord={onCreateSinVaultRecord}
    />
  );
  const overviewPanels = (
    <>
      <GrantDossierSummary grant={grant} committee={committee} owner={owner} account={account} />
      <GrantNextStepsPanel grant={grant} />
      <GrantRequiredFormsPanel grant={grant} />
      <GrantOperationalWorkflowsPanel grant={grant} />
    </>
  );
  const timelinePanels = (
    <>
      <GrantProjectLifecyclePanel grant={grant} reports={reports} />
      <GrantDeadlineTimeline grant={grant} reports={reports} />
    </>
  );
  const financialPanels = (
    <>
      <GrantFundingDeltaPanel grant={grant} />
      <GrantUseOfFundsPanel grant={grant} />
    </>
  );
  const evidencePanels = (
    <>
      <GrantEvidencePacketMap grant={grant} documents={documents} />
      <GrantComplianceFlagsPanel grant={grant} />
      <GrantContactsPanel grant={grant} />
      <GrantAnswerLibraryPanel grant={grant} />
    </>
  );
  const sourcePanels = <GrantSourceNotesPanel grant={grant} />;

  if (layout === "compact") {
    return (
      <div className="grant-dossier-stack grant-dossier-stack--compact">
        <GrantDossierSummary grant={grant} committee={committee} owner={owner} account={account} />
        <GrantNextStepsPanel grant={grant} />
        <GrantProjectLifecyclePanel grant={grant} reports={reports} compact />
        <GrantFundingDeltaPanel grant={grant} />
        <GrantOperationalWorkflowsPanel grant={grant} />
        <GrantSourceNotesPanel grant={grant} />
      </div>
    );
  }

  if (layout === "tabs") {
    const tabs: Array<{ id: GrantDossierTabId; label: string; count?: number }> = [
      { id: "overview", label: "Overview", count: asNextSteps(grant.nextSteps).length },
      { id: "timeline", label: "Timeline", count: buildGrantTimeline(grant, reports).length },
      { id: "people", label: "People", count: employeeLinks.filter((link) => String(link.grantId) === String(grant._id ?? grant.id)).length },
      { id: "evidence", label: "Evidence", count: grantRelatedDocuments(grant, documents).length },
      { id: "financials", label: "Financials", count: asUseOfFunds(grant.useOfFunds).length },
      { id: "source", label: "Source", count: cleanSourceKeyFacts(grant.keyFacts).length },
    ];
    const renderTab = () => {
      if (activeTab === "timeline") return timelinePanels;
      if (activeTab === "people") return fundedEmployeesPanel;
      if (activeTab === "evidence") return evidencePanels;
      if (activeTab === "financials") return financialPanels;
      if (activeTab === "source") return sourcePanels;
      if (editorPanel) return editorPanel;
      return overviewPanels;
    };

    return (
      <div className="grant-dossier-tabs">
        <Tabs<GrantDossierTabId>
          tabRoles
          ariaLabel="Grant sections"
          value={activeTab}
          onChange={setActiveTab}
          items={tabs.map(tab => ({ ...tab, count: tab.count || undefined }))}
        />
        <div className="grant-dossier-stack">{renderTab()}</div>
      </div>
    );
  }

  return (
    <div className="grant-dossier-stack">
      {overviewPanels}
      {fundedEmployeesPanel}
      {financialPanels}
      {evidencePanels}
      {timelinePanels}
      {sourcePanels}
    </div>
  );
}

