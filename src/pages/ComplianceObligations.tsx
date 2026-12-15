import { calendarDateKey } from "../lib/calendarDates";
import { useMemo } from "react";
import { encodeFindingsReport, FINDINGS_REPORT_FORMAT } from "@ahzs645/legalkit/rules";
import { AlarmClock, BookTemplate, CheckCheck, CheckCircle2, ClipboardList, Download, ExternalLink, Plus, RotateCcw, X } from "lucide-react";
import type { MenuItem } from "../components/Menu";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useOrganizationWorkspace } from "../hooks/useOrganizationWorkspace";
import { Badge } from "../components/ui";
import { CitationBadge } from "../components/CitationTooltip";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { ExpandableText } from "../components/ExpandableText";
import { complianceMissingFacts } from "../features/compliance/ComplianceRulePacks";
import { complianceFactsForOrganization, computeComplianceObligations, filterApplicableCompliancePacks } from "../lib/compliance";
import type { ComplianceObligationStatus } from "../lib/compliance";
import { obligationRuleFinding } from "../lib/compliance/legalkitFinding";
import { formatDate, relative } from "../lib/format";
import { jurisdictionDisplayCopy } from "../../shared/jurisdictionWorkspace";
import { corporationPacketForComplianceObligation } from "../../shared/corporationDocumentPackets";
import { isCorporation } from "../../shared/organizationDomain";
import { annualReportForAgm, dateOnly, deriveAgmFacts, noAgmAnnualReportForYear } from "../../shared/agmEvidence";
import { useToast } from "../components/Toast";
import { usePrompt } from "../components/Modal";
import { activeAcknowledgement, activeSnooze, snoozedLast, type DashboardItemSnooze, type DismissalRecord } from "../../shared/dashboardDismissals";
import { decisionWaivesFinding, findingPolicy, REQUIREMENT_BASIS_LABEL, type RequirementBasis } from "../../shared/dashboardFindingPolicy";
import { acknowledgementText, snoozeText, useFindingSnooze } from "../features/dashboard/DashboardDismissals";
import { useUndoableAction } from "../hooks/useUndoableAction";
import { usePermissions } from "../hooks/usePermissions";
import { StatTile } from "../components/StatTile";
import {
  FIELD_TYPES,
  RecordListTable,
  RecordTableEmpty,
  RecordTablePhoneCard,
  staticRecordTable,
} from "@/platform/record-engine";

type Obligation = ReturnType<typeof computeComplianceObligations>[number];

/** What the obligation's Status badge says: the filing or review outcome, else its calculated-date state. */
type ObligationDisplayStatus = ComplianceObligationStatus | "filed" | "filed_timing" | "dismissed" | "reviewed";

const OBLIGATION_STATUS_LABEL: Record<ObligationDisplayStatus, string> = {
  filed: "Filed",
  filed_timing: "Filed — timing review",
  dismissed: "Dismissed",
  reviewed: "Workflow reviewed",
  due_today: statusLabel("due_today"),
  overdue: statusLabel("overdue"),
  upcoming: statusLabel("upcoming"),
};
const OBLIGATION_STATUS_TONE: Record<ObligationDisplayStatus, "success" | "warn" | "info" | "neutral"> = {
  filed: "success",
  filed_timing: "warn",
  dismissed: "neutral",
  reviewed: "success",
  due_today: statusTone("due_today"),
  overdue: statusTone("overdue"),
  upcoming: statusTone("upcoming"),
};
const TONE_COLOR = { success: "green", warn: "amber", info: "blue", neutral: "gray" } as const;

type ObligationDecision = DismissalRecord & { status?: string; targetTable?: string; updatedAtISO?: string };
type ObligationFilingMatch = { filing: { _id?: string; status?: string } | null; nominalDaysPastDue: number; timingReviewRequired: boolean };

/** An obligation as the table reads it: its facts as columns, the computed obligation and its filing/decision for cells and actions. */
type ObligationRecord = {
  _id: string;
  title: string;
  dueDate: string;
  status: ObligationDisplayStatus;
  source: string;
  jurisdictionCode: string;
  contextKind: NonNullable<Obligation["contextKind"]>;
  ruleStatus: Obligation["ruleStatus"];
  filingKind: string | null;
  contextSummary: string | null;
  details: string;
  filingMatch: ObligationFilingMatch | null;
  decision: ObligationDecision | undefined;
  /** What the obligation rests on (shared/dashboardFindingPolicy.ts): only a recommendation can be dismissed. */
  basis: RequirementBasis;
  /** Set while a requirement's reminders are snoozed; it stays in the counts. */
  snooze: DashboardItemSnooze | undefined;
  obligation: Obligation;
  ruleFinding?: ReturnType<typeof obligationRuleFinding>;
};

const OBLIGATIONS = staticRecordTable({
  id: "compliance-obligations",
  nameSingular: "complianceObligation",
  namePlural: "complianceObligations",
  labelSingular: "Obligation",
  labelPlural: "Obligations",
  labelIdentifierFieldName: "title",
  density: "comfortable",
  fields: [
    { name: "title", label: "Obligation", fieldType: FIELD_TYPES.TEXT, size: 300, config: { groupable: false } },
    { name: "dueDate", label: "Calculated date", fieldType: FIELD_TYPES.DATE, size: 170 },
    {
      name: "status",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 220,
      config: {
        options: (Object.keys(OBLIGATION_STATUS_LABEL) as ObligationDisplayStatus[]).map((value) => ({
          value,
          label: OBLIGATION_STATUS_LABEL[value],
          color: TONE_COLOR[OBLIGATION_STATUS_TONE[value]],
        })),
      },
    },
    { name: "source", label: "Source", fieldType: FIELD_TYPES.TEXT, size: 300 },
    { name: "jurisdictionCode", label: "Jurisdiction", fieldType: FIELD_TYPES.TEXT, size: 140, isVisible: false },
    {
      name: "contextKind",
      label: "Context",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      isVisible: false,
      config: {
        options: (["home", "extra_provincial", "branch", "business_name"] as const).map((value) => ({
          value,
          label: contextKindLabel(value),
          color: value === "home" ? "gray" : "purple",
        })),
      },
    },
    {
      name: "ruleStatus",
      label: "Rule status",
      fieldType: FIELD_TYPES.SELECT,
      size: 140,
      isVisible: false,
      config: {
        options: (["draft", "reviewed", "accepted", "deprecated"] as const).map((value) => ({
          value,
          label: ruleStatusLabel(value),
          color: TONE_COLOR[ruleStatusTone(value)],
        })),
      },
    },
    { name: "filingKind", label: "Filing kind", fieldType: FIELD_TYPES.TEXT, size: 180, isVisible: false },
  ],
});

export function ComplianceObligationsPage() {
  const { organization, society, isLoading, missingWorkspace } = useOrganizationWorkspace();
  const filings = useQuery(api.filings.list, society ? { societyId: society._id } : "skip") as any[] | undefined;
  const meetings = useQuery(api.meetings.list, society ? { societyId: society._id } : "skip") as any[] | undefined;
  const detail = useQuery(api.organizationDetails.overview, society ? { societyId: society._id } : "skip") as any | undefined;
  const decisions = useQuery(
    api.complianceObligations.listDecisions,
    society ? { societyId: society._id } : "skip",
  ) as any[] | undefined;
  const createFiling = useMutation(api.filings.create);
  const stagePacket = useMutation(api.legalOperations.stageCorporationDocumentPacket);
  const markReviewed = useMutation(api.complianceObligations.markReviewed);
  const dismissDecision = useMutation(api.complianceObligations.dismissDecision);
  const reopenDecision = useMutation(api.complianceObligations.reopenDecision);
  const acknowledgeDecision = useMutation(api.complianceObligations.acknowledgeDecision);
  const toast = useToast();
  const prompt = usePrompt();
  const navigate = useNavigate();
  const undoable = useUndoableAction();
  const permissions = usePermissions();
  const canReview = permissions.loaded && permissions.can("deadlines:write");
  const snoozing = useFindingSnooze(society?._id, canReview);
  const canTrack = canReview && permissions.can("filings:write");
  const canStage = canReview && permissions.can("documents:write");

  const factsList = useMemo(
    () => (organization ? complianceFactsForOrganization(organization, { registrations: detail?.registrations ?? [], meetings: meetings ?? [] }) : []),
    [detail?.registrations, meetings, organization],
  );
  const facts = factsList[0] ?? null;
  const obligations = useMemo(() => factsList.flatMap((item) => computeComplianceObligations(item)), [factsList]);
  const packs = useMemo(() => factsList.flatMap((item) => filterApplicableCompliancePacks(item)), [factsList]);

  if (isLoading) return <PageLoading />;
  if (missingWorkspace || !organization || !society) return <SeedPrompt />;

  const today = facts?.asOfDate ?? calendarDateKey(new Date());
  const agmFacts = deriveAgmFacts(organization, meetings ?? [], today);
  const corporate = isCorporation(organization);
  const jurisdictionCopy = jurisdictionDisplayCopy(organization);
  const missingFacts = complianceMissingFacts(organization, factsList);
  const filingMatches = new Map(
    (filings ?? []).map((filing) => [filingMatchKey(filing.kind, filing.dueDate, filing.sourceRegistrationId), filing]),
  );
  // Filing completion is factual. This compatibility schedule does not decide
  // statutory timeliness from an unreviewed calendar-date comparison.
  const filingForObligation = (obligation: (typeof obligations)[number]): { filing: any; late?: boolean; nominalDaysPastDue: number; timingReviewRequired: boolean } | null => {
    const filingKind = obligation.creates?.filingKind;
    if (!filingKind) return null;
    const exact = filingMatches.get(filingMatchKey(filingKind, obligation.dueDate, obligation.sourceRegistrationId));
    if (exact) {
      const filedAt = dateOnly(exact.filedAt);
      const nominalDaysPastDue = exact.status === "Filed" && filedAt
        ? Math.max(0, Math.round((Date.parse(`${filedAt}T00:00:00Z`) - Date.parse(`${obligation.dueDate}T00:00:00Z`)) / 86_400_000)) : 0;
      return { filing: exact, late: filedAt && nominalDaysPastDue === 0 ? false : undefined, nominalDaysPastDue,
        timingReviewRequired: exact.status === "Filed" && (!filedAt || nominalDaysPastDue > 0) };
    }
    if (obligation.ruleId === "compliance-ca-bc-societies-annual-report" && agmFacts.annualMeetingDate) {
      const match = annualReportForAgm(filings ?? [], agmFacts.annualMeetingDate);
      return match;
    }
    if (obligation.ruleId === "compliance-ca-bc-societies-no-agm-annual-report") {
      const match = noAgmAnnualReportForYear(filings ?? [], Number(obligation.dueDate.slice(0, 4)) - 1);
      return match;
    }
    return null;
  };
  const filingIsComplete = (obligation: (typeof obligations)[number]) => filingForObligation(obligation)?.filing?.status === "Filed";
  const decisionsByRuleId = new Map((decisions ?? []).map((decision) => [decision.ruleId, decision]));
  // Only a dismissed recommendation (a good-practice review occurrence) leaves
  // the calculated-date tiles. A requirement (filings, statutory deadlines)
  // stays counted when it is acknowledged or snoozed, or when it was
  // dismissed before it was protected (shared/dashboardFindingPolicy.ts).
  const isDismissedObligation = (obligation: (typeof obligations)[number]) => decisionWaivesFinding(obligation.occurrenceKey, decisionsByRuleId.get(obligation.occurrenceKey));
  // A review-only obligation (no filing to submit) is done once someone records
  // the review; it leaves the open-workflow count. Filing obligations stay open
  // until the filing itself is marked filed.
  const isReviewedWorkflow = (obligation: (typeof obligations)[number]) => !obligation.creates?.filingKind && decisionsByRuleId.get(obligation.occurrenceKey)?.status === "resolved";
  const countable = (obligation: (typeof obligations)[number]) => !filingIsComplete(obligation) && !isDismissedObligation(obligation) && !isReviewedWorkflow(obligation);
  const ruleStatuses = [...new Set(obligations.map((obligation) => obligation.ruleStatus))];
  // Every row usually shares one rule status ("Draft rule"); say it once in the section header.
  const sharedRuleStatus = ruleStatuses.length === 1 ? ruleStatuses[0] : null;
  const overdue = obligations.filter((obligation) => obligation.status === "overdue" && countable(obligation)).length;
  const dueToday = obligations.filter((obligation) => obligation.status === "due_today" && countable(obligation)).length;

  const trackFiling = async (obligation: (typeof obligations)[number]) => {
    const filingKind = obligation.creates?.filingKind;
    if (!filingKind) return;
    const existing = filingForObligation(obligation)?.filing;
    if (existing) {
      await markObligationReviewed(obligation, {
        targetTable: "filings",
        targetId: existing._id,
        notes: `Filing linked from compliance obligation ${obligation.obligationKey}.`,
      });
      toast.info("Filing already tracked", `${existing.kind} is already scheduled for ${formatDate(existing.dueDate)}.`);
      return;
    }
    const filingId = await createFiling({
      societyId: society._id,
      kind: filingKind,
      jurisdictionCode: obligation.jurisdictionCode,
      contextKind: obligation.contextKind,
      sourceRegistrationId: obligation.sourceRegistrationId,
      periodLabel: obligation.title,
      dueDate: obligation.dueDate,
      status: "Upcoming",
      submissionChecklist: obligation.creates?.checklist?.length ? obligation.creates.checklist : undefined,
      notes: [
        `Created from compliance obligation ${obligation.obligationKey}.`,
        `Rule: ${obligation.ruleId}`,
        obligation.sourceRegistrationId ? `Registration: ${obligation.sourceRegistrationId}` : "",
        `Source: ${obligation.authority.displayCitation}`,
        "This is a nominal calculated date. Review statutory holidays, location, filing-office closures and submission-channel rules before treating it as the final deadline.",
      ].filter(Boolean).join("\n"),
    });
    await markObligationReviewed(obligation, {
      targetTable: "filings",
      targetId: filingId,
      notes: `Filing created from compliance obligation ${obligation.obligationKey}.`,
    });
    toast.success("Filing created", `${obligation.title} is now tracked in Filings.`);
  };

  const stageDocumentPacket = async (obligation: (typeof obligations)[number], filingId?: string) => {
    try {
    const result = await stagePacket({
      societyId: society._id,
      obligationKey: obligation.obligationKey,
      obligationRuleId: obligation.ruleId,
      obligationTitle: obligation.title,
      filingKind: obligation.creates?.filingKind,
      dueDate: obligation.dueDate,
      filingId,
      sourceRegistrationId: obligation.sourceRegistrationId,
      notes: [
        `Staged from compliance obligation ${obligation.obligationKey}.`,
        `Rule: ${obligation.ruleId}`,
        `Source: ${obligation.authority.displayCitation}`,
      ].join("\n"),
    }) as any;
    await markObligationReviewed(obligation, {
      targetTable: "legalPrecedentRuns",
      targetId: result.runId,
      notes: `Document packet staged from compliance obligation ${obligation.obligationKey}.`,
    });
    toast.success("Packet staged", `Open ${obligation.title} in Template Engine to review the documents.`);
    } catch (error) {
      toast.error("Could not stage the document packet", error instanceof Error ? error.message : String(error));
    }
  };

  const markObligationReviewed = async (
    obligation: (typeof obligations)[number],
    target?: { targetTable?: string; targetId?: string; notes?: string },
  ) => {
    await markReviewed({
      ...decisionPayload(society._id, obligation),
      targetTable: target?.targetTable,
      targetId: target?.targetId,
      notes: target?.notes ?? `Reviewed compliance workflow ${obligation.obligationKey}.`,
    });
  };

  const acknowledgeWorkflow = async (obligation: (typeof obligations)[number]) => {
    try {
      await markObligationReviewed(obligation);
      toast.success("Workflow reviewed", obligation.title);
    } catch (error) {
      toast.error("Could not review obligation", error instanceof Error ? error.message : String(error));
    }
  };

  const dismissObligation = async (obligation: (typeof obligations)[number]) => {
    // Dismissing only hides this occurrence (the next one still shows) and
    // restoring is one call, so act straight away and offer Undo.
    await undoable({
      message: "Recommendation dismissed",
      description: `${obligation.title} (${formatDate(obligation.dueDate)}) leaves the counts. The next one still shows.`,
      errorMessage: "Could not dismiss obligation",
      dedupeKey: `obligation-dismiss-${obligation.obligationKey}`,
      run: () => dismissDecision({
        ...decisionPayload(society._id, obligation),
        notes: `Dismissed compliance obligation ${obligation.obligationKey}.`,
      }),
      undo: () => reopenDecision(decisionPayload(society._id, obligation)),
      undoneMessage: "Recommendation restored",
    });
  };

  // "Remind me later" on a requirement: it stays in the counts, sorted after the others.
  const snoozeTarget = (obligation: (typeof obligations)[number]) => ({
    id: obligation.occurrenceKey,
    level: decisionPayload(society._id, obligation).flagLevel,
    text: `${obligation.title} (${formatDate(obligation.dueDate)})`,
  });
  const snoozeObligation = (obligation: (typeof obligations)[number]) => snoozing.snooze(snoozeTarget(obligation), obligation.title);
  const cancelObligationSnooze = (obligation: (typeof obligations)[number]) => snoozing.cancelSnooze(snoozeTarget(obligation));

  const acknowledgeObligation = async (obligation: (typeof obligations)[number]) => {
    const note = await prompt({
      title: "Acknowledge this obligation?",
      message: (
        <>
          <p style={{ margin: "0 0 8px" }}>“{obligation.title}” ({formatDate(obligation.dueDate)})</p>
          <p style={{ margin: 0 }}>This records that you've seen it. It stays in the counts until it's filed or reviewed.</p>
        </>
      ),
      placeholder: "Note (optional)",
      confirmLabel: "Acknowledge",
    });
    if (note === null) return;
    await undoable({
      message: "Obligation acknowledged",
      description: "It stays in the counts until it's filed or reviewed.",
      errorMessage: "Could not acknowledge the obligation",
      dedupeKey: `obligation-acknowledge-${obligation.obligationKey}`,
      run: () => acknowledgeDecision({ ...decisionPayload(society._id, obligation), notes: note.trim() || undefined }),
      undo: () => reopenDecision(decisionPayload(society._id, obligation)),
      undoneMessage: "Acknowledgement withdrawn",
    });
  };

  const withdrawAcknowledgement = async (obligation: (typeof obligations)[number]) => {
    try {
      await reopenDecision(decisionPayload(society._id, obligation));
      toast.success("Acknowledgement withdrawn", obligation.title);
    } catch (error) {
      toast.error("Could not withdraw the acknowledgement", error instanceof Error ? error.message : String(error));
    }
  };

  const restoreObligation = async (obligation: (typeof obligations)[number]) => {
    try {
      await reopenDecision(decisionPayload(society._id, obligation));
      toast.success("Recommendation restored", obligation.title);
    } catch (error) {
      toast.error("Could not restore the recommendation", error instanceof Error ? error.message : String(error));
    }
  };

  // Snoozed requirements stay in the table and the counts, after the others.
  const packVersions = new Map(packs.map((pack) => [pack.packId, pack.version]));
  const obligationRecords: ObligationRecord[] = snoozedLast(obligations.map((obligation): ObligationRecord => {
    const packVersion = packVersions.get(obligation.packId);
    const ruleFinding = packVersion ? obligationRuleFinding(obligation, packVersion, today) : undefined;
    const filingKind = obligation.creates?.filingKind;
    const filingMatch = filingForObligation(obligation);
    const existingFiling = filingMatch?.filing ?? null;
    const decision: ObligationDecision | undefined = decisionsByRuleId.get(obligation.occurrenceKey);
    // The home registration is the default; only name other contexts (extra-provincial, branch…).
    const contextSummary = obligation.contextLabel && obligation.contextKey !== obligation.ruleId
      ? obligation.contextLabel
      : contextKindLabel(obligation.contextKind) !== "Home" ? contextKindLabel(obligation.contextKind) : null;
    const details = [
      `Context: ${contextKindLabel(obligation.contextKind)}`,
      `Jurisdiction: ${obligation.jurisdictionCode}`,
      `Obligation key: ${obligation.obligationKey}`,
      ruleFinding ? `Rule pack: ${ruleFinding.packId} · ${ruleFinding.packVersion}` : "",
      obligation.windowStartDate ? `Window opens: ${formatDate(obligation.windowStartDate)}` : "",
      filingKind ? `Filing kind: ${filingKind}` : "",
      obligation.caveat ? `Rule limits: ${obligation.caveat}` : "",
      obligation.creates?.requiredEvidence?.length
        ? `Evidence: ${obligation.creates.requiredEvidence.join(", ")}`
        : "",
      obligation.authority.guideRuleIds.length ? `Guide rules: ${obligation.authority.guideRuleIds.join(", ")}` : "",
    ].filter(Boolean).join("\n");
    const status: ObligationDisplayStatus = existingFiling?.status === "Filed"
      ? (filingMatch?.timingReviewRequired ? "filed_timing" : "filed")
      : isDismissedObligation(obligation) ? "dismissed"
        : isReviewedWorkflow(obligation) ? "reviewed"
          : obligation.status;
    const policy = findingPolicy(obligation.occurrenceKey);
    const open = status === obligation.status;
    const snooze = policy.protected && open
      ? activeSnooze(decision, { level: decisionPayload(society._id, obligation).flagLevel, subjectKey: obligation.occurrenceKey }, today)
      : undefined;
    return {
      _id: obligation.occurrenceKey,
      title: obligation.title,
      dueDate: obligation.dueDate,
      status,
      source: obligation.authority.displayCitation,
      jurisdictionCode: obligation.jurisdictionCode,
      contextKind: obligation.contextKind ?? "home",
      ruleStatus: obligation.ruleStatus,
      filingKind: filingKind ?? null,
      contextSummary,
      details,
      filingMatch,
      decision,
      // Unclassified ids are requirements (fail closed).
      basis: policy.basis ?? "statutory",
      snooze,
      obligation,
      ruleFinding,
    };
  }));

  /** What a row offers: its one main action inline, the rest in its "…" menu. */
  const obligationActions = ({ obligation, filingMatch, decision, snooze }: ObligationRecord) => {
    const filingKind = obligation.creates?.filingKind;
    const existingFiling = filingMatch?.filing ?? null;
    // Corporation packets do not apply to societies (staging one
    // throws), so only offer Packet where the catalog applies.
    const packet = corporate ? corporationPacketForComplianceObligation({
      filingKind,
      obligationKey: obligation.obligationKey,
      ruleId: obligation.ruleId,
      organization,
    }) : undefined;
    const isDismissed = isDismissedObligation(obligation);
    const isReviewed = decision?.status === "resolved" || Boolean(existingFiling);
    const hasStagedPacket = decision?.targetTable === "legalPrecedentRuns";
    // Requirements (statutory filings, deadlines, anything citing a section)
    // are acknowledged or snoozed, never dismissed; they stay in the counts.
    // Good-practice reviews are recommendations: each occurrence can be dismissed.
    const isRequirement = findingPolicy(obligation.occurrenceKey).protected;
    const acknowledged = Boolean(activeAcknowledgement(decision, { subjectKey: obligation.occurrenceKey }));
    const attentionActions: MenuItem[] = isReviewed ? [] : isRequirement
      ? [
          acknowledged
            ? { id: "withdraw-acknowledgement", label: "Withdraw acknowledgement", icon: <RotateCcw size={14} />, disabled: !canReview, onSelect: () => void withdrawAcknowledgement(obligation) }
            : { id: "acknowledge", label: "Acknowledge", icon: <CheckCheck size={14} />, disabled: !canReview, onSelect: () => void acknowledgeObligation(obligation) },
          snooze
            ? { id: "cancel-snooze", label: "Cancel snooze", icon: <RotateCcw size={14} />, disabled: !canReview, onSelect: () => void cancelObligationSnooze(obligation) }
            : { id: "snooze", label: "Remind me later", icon: <AlarmClock size={14} />, disabled: !canReview, onSelect: () => void snoozeObligation(obligation) },
        ]
      : [{ id: "dismiss", label: "Dismiss", icon: <X size={14} />, disabled: !canReview, onSelect: () => void dismissObligation(obligation) }];
    const secondaryActions: MenuItem[] = isDismissed ? [] : [
      ...(hasStagedPacket
        ? [{ id: "packet", label: "Open document packet", icon: <BookTemplate size={14} />, onSelect: () => navigate("/app/template-engine") }]
        : packet
          ? [{ id: "packet", label: "Stage document packet", icon: <BookTemplate size={14} />, disabled: !canStage, onSelect: () => void stageDocumentPacket(obligation, existingFiling?._id) }]
          : []),
      ...attentionActions,
    ];
    return { filingKind, existingFiling, isDismissed, isReviewed, secondaryActions };
  };

  function exportFindings() {
    try {
      const entries = obligationRecords.flatMap(({ obligation, ruleFinding, status, basis, contextSummary }) => {
        if (!ruleFinding) return [];
        return [{
          id: obligation.occurrenceKey,
          subject: contextSummary ?? contextKindLabel(obligation.contextKind),
          details: [
            { label: "Nominal date", value: obligation.dueDate },
            { label: "Workflow status", value: OBLIGATION_STATUS_LABEL[status] },
            { label: "Requirement basis", value: REQUIREMENT_BASIS_LABEL[basis] },
            { label: "Calendar review", value: "Required" },
            ...(obligation.windowStartDate ? [{ label: "Window opens", value: obligation.windowStartDate }] : []),
          ],
          finding: ruleFinding,
        }];
      });
      const issues = obligationRecords.filter(({ ruleFinding }) => !ruleFinding)
        .map(({ obligation }) => ({ subject: obligation.title, message: "The obligation has no available pack version." }));
      const text = encodeFindingsReport({ format: FINDINGS_REPORT_FORMAT, producer: "societyer", title: "Compliance obligations", entries, issues });
      const href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = href;
      link.download = "compliance-obligations.findings.json";
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
    } catch (error) {
      toast.error("Could not export findings", error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="Compliance obligations"
        icon={<ClipboardList size={16} />}
        iconColor="green"
        subtitle={`Nominal dates computed from draft rule packs for ${jurisdictionCopy.entityLabel} workspaces.`}
        actions={
          <>
            <button type="button" className="btn-action" onClick={exportFindings} disabled={!obligationRecords.length}>
              <Download size={12} /> Download obligation findings
            </button>
            <Link className="btn-action" to="/app/filings">
              <ExternalLink size={12} /> Open filings
            </Link>
          </>
        }
      />

      <p className="muted" role="status">
        <ExpandableText lines={6} phoneLines={2} label="the review note">
          These calculated dates require review of statutory holidays, the applicable location, filing-office closures and submission-channel rules.
          A rule-pack or workflow review does not establish the final legal deadline. Filing completion is recorded separately from its timeliness.
        </ExpandableText>
      </p>

      <div className="stat-grid" style={{ marginBottom: 16 }}>
        <StatTile label="Active packs" value={packs.length} />
        <StatTile label="Computed obligations" value={obligations.length} />
        <StatTile label="Calculated for today" value={dueToday} />
        <StatTile label="Past calculated date" value={overdue} />
      </div>

      {missingFacts.length || facts?.formationInferredFromRecords ? (
        <p className="muted" role="status">
          {facts?.formationInferredFromRecords ? "Computed provisionally from meeting records. " : ""}
          {missingFacts.length ? <>Missing facts: {missingFacts.join("; ")}. </> : null}
          <Link to="/app/compliance-settings">Rule packs and facts in Compliance settings</Link>
        </p>
      ) : null}


      <section className="card">
        <div className="card__head">
          <div>
            <h2 className="card__title">Obligation results</h2>
            <span className="card__subtitle">Nominal dates and sources; legal calendar review is separate.</span>
          </div>
          {sharedRuleStatus && <Badge tone={ruleStatusTone(sharedRuleStatus)}>{sharedRuleStatus === "draft" ? "Draft rules" : ruleStatusLabel(sharedRuleStatus)}</Badge>}
        </div>
        <RecordListTable<ObligationRecord>
          variant="card"
          table={OBLIGATIONS}
          tableId="compliance-obligations"
          label="Obligations"
          icon={<ClipboardList size={14} />}
          records={obligationRecords}
          renderCell={({ record: row, field }) => {
            const { obligation } = row;
            if (field.name === "title") return (
              <div className={`record-table__identifier-lines${row.snooze ? " obligation--snoozed" : ""}`} title={row.details}>
                <strong className="record-table__identifier-primary">{obligation.title}</strong>
                <div className="record-table__identifier-secondary muted">
                  {[REQUIREMENT_BASIS_LABEL[row.basis], row.contextSummary].filter(Boolean).join(" · ")}
                </div>
              </div>
            );
            if (field.name === "dueDate") return (
              <div className="record-table__identifier-lines">
                <span className="record-table__identifier-primary">{formatDate(obligation.dueDate)}</span>
                <div className="record-table__identifier-secondary muted">Nominal · {relative(obligation.dueDate)}</div>
              </div>
            );
            if (field.name === "status") {
              const notes = [
                row.filingMatch?.timingReviewRequired && row.filingMatch.nominalDaysPastDue > 0
                  ? `${row.filingMatch.nominalDaysPastDue} days after the nominal date; legal calendar review required.`
                  : "",
                (() => {
                  const acknowledgement = activeAcknowledgement(row.decision, { subjectKey: obligation.occurrenceKey });
                  return acknowledgement ? acknowledgementText(acknowledgement) : row.decision?.updatedAtISO && row.status !== obligation.status ? relative(row.decision.updatedAtISO) : "";
                })(),
                row.snooze ? snoozeText(row.snooze, today) : "",
              ].filter(Boolean).join(" · ");
              const badge = <Badge tone={OBLIGATION_STATUS_TONE[row.status]}>{OBLIGATION_STATUS_LABEL[row.status]}</Badge>;
              if (!notes) return badge;
              return (
                <div className="record-table__identifier-lines" title={notes}>
                  <span className="record-table__identifier-primary">{badge}</span>
                  <div className="record-table__identifier-secondary muted">{notes}</div>
                </div>
              );
            }
            if (field.name === "source") return (
              <div className="record-table__identifier-lines" title={obligation.authority.displayCitation}>
                <span className="record-table__identifier-primary row" style={{ gap: 6, flexWrap: "nowrap" }}>
                  <span>{obligation.authority.displayCitation}</span>
                  {!sharedRuleStatus && <Badge tone={ruleStatusTone(obligation.ruleStatus)}>{ruleStatusLabel(obligation.ruleStatus)}</Badge>}
                </span>
                {row.ruleFinding?.citations.length ? (
                  <div className="record-table__identifier-secondary row" style={{ gap: 4, flexWrap: "wrap" }} onClick={(event) => event.stopPropagation()}>
                    {row.ruleFinding.citations.slice(0, 2).map((source) => (
                      <CitationBadge key={source.sourceId} reference={source} />
                    ))}
                  </div>
                ) : null}
              </div>
            );
            return undefined;
          }}
          renderPhoneCard={(row, { field, selecting }) => {
            const citations = selecting ? [] : row.ruleFinding?.citations.slice(0, 2) ?? [];
            return (
              <div className="obligation-phone-card">
                <RecordTablePhoneCard
                  title={row.obligation.title}
                  wrapTitle
                  badge={field("status")}
                  meta={[formatDate(row.obligation.dueDate), `Nominal · ${relative(row.obligation.dueDate)}`]}
                  detail={[[REQUIREMENT_BASIS_LABEL[row.basis], row.contextSummary].filter(Boolean).join(" · "), !citations.length && row.obligation.authority.displayCitation]}
                  selecting={selecting}
                />
                {citations.length > 0 && (
                  <div className="obligation-phone-card__sources">
                    {citations.map((source) => <CitationBadge key={source.sourceId} reference={source} />)}
                  </div>
                )}
              </div>
            );
          }}
          renderRowActions={(record) => {
            const { obligation } = record;
            const { filingKind, existingFiling, isDismissed, isReviewed } = obligationActions(record);
            if (isDismissed) return (
              <button className="btn btn--sm" disabled={!canReview} onClick={() => void restoreObligation(obligation)}>
                <RotateCcw size={12} /> Restore
              </button>
            );
            if (existingFiling) return <Link className="btn btn--sm" to="/app/filings">Tracked</Link>;
            if (filingKind) return (
              <button className="btn btn--sm" disabled={!canTrack} onClick={() => trackFiling(obligation)}>
                <Plus size={12} /> Track
              </button>
            );
            if (isReviewed) return null;
            return (
              <button className="btn btn--sm" disabled={!canReview} onClick={() => acknowledgeWorkflow(obligation)}>
                <CheckCircle2 size={12} /> Review
              </button>
            );
          }}
          rowMenuSections={(record) => [{ id: "actions", items: obligationActions(record).secondaryActions }]}
          emptyState={
            <RecordTableEmpty
              title="No computed obligations yet"
              description="This jurisdiction/entity pair does not have a matching executable pack yet, or the workspace is missing the date facts needed by the draft rules."
            />
          }
        />
      </section>
      {snoozing.dialog}
    </div>
  );
}

// Entity types are stored as option keys ("corporation__business_"); show their label.


function filingMatchKey(kind: string, dueDate: string, sourceRegistrationId?: string | null) {
  return `${kind}\u0000${dueDate}\u0000${sourceRegistrationId ?? "home"}`;
}

function decisionPayload(societyId: any, obligation: ReturnType<typeof computeComplianceObligations>[number]) {
  return {
    societyId,
    ruleId: obligation.occurrenceKey,
    flagLevel: obligation.status === "overdue" || obligation.status === "due_today" ? "warn" : "info",
    flagText: obligation.title,
    evidenceRequired: obligation.creates?.requiredEvidence ?? [],
  };
}


function statusTone(status: ComplianceObligationStatus) {
  if (status === "overdue") return "warn";
  if (status === "due_today") return "warn";
  return "info";
}

function statusLabel(status: ComplianceObligationStatus) {
  if (status === "due_today") return "Calculated for today";
  if (status === "overdue") return "Past calculated date";
  return "Upcoming calculated date";
}

function ruleStatusTone(status: ReturnType<typeof computeComplianceObligations>[number]["ruleStatus"]) {
  if (status === "accepted") return "success";
  if (status === "reviewed") return "info";
  if (status === "deprecated") return "neutral";
  return "warn";
}

function ruleStatusLabel(status: ReturnType<typeof computeComplianceObligations>[number]["ruleStatus"]) {
  if (status === "accepted") return "Accepted";
  if (status === "reviewed") return "Reviewed rule";
  if (status === "deprecated") return "Deprecated";
  return "Draft rule";
}

function contextKindLabel(contextKind: ReturnType<typeof computeComplianceObligations>[number]["contextKind"]) {
  if (contextKind === "extra_provincial") return "Extra-provincial";
  if (contextKind === "branch") return "Branch";
  if (contextKind === "business_name") return "Business name";
  return "Home";
}
