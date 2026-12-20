import { defineTable } from "convex/server";
import { v } from "convex/values";
import { bodyQuorumRuleValidator, transcriptRefValidator } from "../validators/meetingModel";
import { taskRecurrenceValidator } from "../validators/taskRecurrence";

export const policyTables = {
  policies: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    societyId: v.id("societies"),
    policyName: v.string(),
    policyNumber: v.optional(v.string()),
    owner: v.optional(v.string()),
    effectiveDate: v.optional(v.string()),
    reviewDate: v.optional(v.string()),
    ceasedDate: v.optional(v.string()),
    docxDocumentId: v.optional(v.id("documents")),
    pdfDocumentId: v.optional(v.id("documents")),
    adoptedAtMeetingId: v.optional(v.id("meetings")),
    adoptedInMinutesId: v.optional(v.id("minutes")),
    adoptingMotionEvidenceId: v.optional(v.id("motionEvidence")),
    html: v.optional(v.string()),
    requiredSigners: v.array(v.string()),
    signatureRequired: v.boolean(),
    jurisdictions: v.array(v.string()),
    entityTypes: v.array(v.string()),
    status: v.string(), // Draft | Active | ReviewDue | Superseded | Ceased
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_society_review", ["societyId", "reviewDate"]),

  conflicts: defineTable({
    societyId: v.id("societies"),
    // A1: optional so representatives who are not `directors` rows can declare.
    directorId: v.optional(v.id("directors")),
    personId: v.optional(v.id("peopleDirectory")),
    personName: v.optional(v.string()),
    declaredAt: v.string(),
    contractOrMatter: v.string(),
    natureOfInterest: v.string(),
    abstainedFromVote: v.boolean(),
    leftRoom: v.boolean(),
    resolvedAt: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Optional link to the meeting (and specific motion) the recusal applies to,
    // so declarations can be captured per-meeting and rendered into the minutes.
    meetingId: v.optional(v.id("meetings")),
    motionIndex: v.optional(v.number()),
    // Snapshot of the motion's text at declaration time. minutes.motions is a
    // positional array that gets reordered/deleted, so the index alone can go
    // stale; render-time resolution matches by this text and falls back to
    // showing the snapshot rather than attributing the recusal to the wrong
    // motion (this is a legal record).
    motionText: v.optional(v.string()),
    // Stable link to the first-class motion (supersedes motionIndex).
    motionId: v.optional(v.id("motions")),
  })
    .index("by_society", ["societyId"])
    .index("by_society_resolved", ["societyId", "resolvedAt"])
    .index("by_director", ["directorId"])
    .index("by_meeting", ["meetingId"]),

  financials: defineTable({
    societyId: v.id("societies"),
    fiscalYear: v.string(),
    periodEnd: v.string(),
    revenueCents: v.number(),
    expensesCents: v.number(),
    netAssetsCents: v.number(),
    restrictedFundsCents: v.optional(v.number()),
    auditStatus: v.string(),
    auditorName: v.optional(v.string()),
    approvedByBoardAt: v.optional(v.string()),
    presentedAtMeetingId: v.optional(v.id("meetings")),
    remunerationDisclosures: v.array(
      v.object({ role: v.string(), amountCents: v.number() }),
    ),
    statementsDocId: v.optional(v.id("documents")),
  }).index("by_society", ["societyId"]),

  bylawRuleSets: defineTable({
    societyId: v.id("societies"),
    version: v.number(),
    status: v.string(), // Draft | Active | Archived
    effectiveFromISO: v.optional(v.string()),
    sourceBylawDocumentId: v.optional(v.id("documents")),
    sourceAmendmentId: v.optional(v.id("bylawAmendments")),
    generalNoticeMinDays: v.number(),
    generalNoticeMaxDays: v.number(),
    allowElectronicMeetings: v.boolean(),
    allowHybridMeetings: v.boolean(),
    allowElectronicVoting: v.boolean(),
    allowProxyVoting: v.boolean(),
    proxyHolderMustBeMember: v.boolean(),
    proxyLimitPerGrantorPerMeeting: v.number(),
    quorumType: v.string(), // fixed | percentage
    quorumValue: v.number(),
    quorumMinimumCount: v.optional(v.number()),
    // A3: per-body quorum (general meetings, board, each committee). When a
    // body has no rule here the society-wide quorumType/quorumValue applies to
    // general meetings only, as before.
    bodyQuorumRules: v.optional(v.array(bodyQuorumRuleValidator)),
    memberProposalThresholdPct: v.number(),
    memberProposalMinSignatures: v.number(),
    memberProposalLeadDays: v.number(),
    requisitionMeetingThresholdPct: v.number(),
    annualReportDueDaysAfterMeeting: v.number(),
    requireAgmFinancialStatements: v.boolean(),
    requireAgmElections: v.boolean(),
    ballotIsAnonymous: v.boolean(),
    voterMustBeMemberAtRecordDate: v.boolean(),
    inspectionMemberRegisterByMembers: v.boolean(),
    inspectionMemberRegisterByPublic: v.boolean(),
    inspectionDirectorRegisterByMembers: v.boolean(),
    inspectionCopiesAllowed: v.boolean(),
    ordinaryResolutionThresholdPct: v.number(),
    specialResolutionThresholdPct: v.number(),
    unanimousWrittenSpecialResolution: v.boolean(),
    // Society-editable resolution-type catalogue. When absent, the three
    // statutory built-ins (Majority/Special/Unanimous) are derived from the
    // *ResolutionThresholdPct fields above (see src/lib/motionGovernance.ts).
    // `base` selects the denominator ("number of total people"). builtIn rows
    // cannot be deleted.
    resolutionTypes: v.optional(
      v.array(
        v.object({
          id: v.string(), // 'ordinary' | 'special' | 'unanimous' | custom slug
          label: v.string(),
          builtIn: v.optional(v.boolean()),
          base: v.string(), // votesCast | eligibleMembers | quorum
          thresholdPct: v.number(),
          tieBreak: v.optional(v.string()), // fails | chairCasts
          order: v.optional(v.number()),
        }),
      ),
    ),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  goals: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    societyId: v.id("societies"),
    committeeId: v.optional(v.id("committees")),
    title: v.string(),
    description: v.optional(v.string()),
    category: v.string(),
    status: v.string(),
    startDate: v.string(),
    targetDate: v.string(),
    progressPercent: v.number(),
    ownerName: v.optional(v.string()),
    milestones: v.array(
      v.object({
        title: v.string(),
        done: v.boolean(),
        dueDate: v.optional(v.string()),
      }),
    ),
    keyResults: v.array(
      v.object({
        description: v.string(),
        currentValue: v.number(),
        targetValue: v.number(),
        unit: v.string(),
      }),
    ),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_committee", ["committeeId"]),

  tasks: defineTable({
    recoveryReviewPending: v.optional(v.boolean()),
    recycleEntryId: v.optional(v.id("recycleEntries")),
    insurancePolicyId: v.optional(v.id("insurancePolicies")),
    insuranceRenewalKey: v.optional(v.string()),
    actionRegisterKey: v.optional(v.string()),
    externalActionId: v.optional(v.string()),
    sourceObservations: v.optional(v.array(v.any())),
    sourceStatusDate: v.optional(v.string()),
    sourceStatusReview: v.optional(v.string()),
    statusHistory: v.optional(v.array(v.any())),
    societyId: v.id("societies"),
    title: v.string(),
    description: v.optional(v.string()),
    status: v.string(),
    priority: v.string(),
    assignee: v.optional(v.string()),
    // A1: the person responsible (people directory) and the assignee exactly
    // as the source wrote it ("TG", "Gail / Deanna").
    assigneePersonId: v.optional(v.id("peopleDirectory")),
    sourceAssignee: v.optional(v.string()),
    responsibleUserIds: v.optional(v.array(v.id("users"))),
    dueDate: v.optional(v.string()),
    startDate: v.optional(v.string()),
    committeeId: v.optional(v.id("committees")),
    meetingId: v.optional(v.id("meetings")),
    // B6: the agenda item the action came from.
    agendaItemId: v.optional(v.id("agendaItems")),
    // Where in the meeting recording the action was agreed (notes action items).
    transcriptRef: v.optional(transcriptRefValidator),
    // P5: external action ids of carried-forward duplicates folded into this task.
    mergedExternalActionIds: v.optional(v.array(v.string())),
    goalId: v.optional(v.id("goals")),
    filingId: v.optional(v.id("filings")),
    workflowId: v.optional(v.id("workflows")),
    documentId: v.optional(v.id("documents")),
    commitmentId: v.optional(v.id("commitments")),
    eventId: v.optional(v.string()),
    tags: v.array(v.string()),
    createdAtISO: v.string(),
    completedAt: v.optional(v.string()),
    completedByUserId: v.optional(v.id("users")),
    completionNote: v.optional(v.string()),
    // Steps ticked off inside the task (see shared/taskChecklist.ts).
    checklist: v.optional(v.array(v.object({ id: v.string(), title: v.string(), done: v.boolean() }))),
    // Made from a minutes action item: the section it came from (index and
    // title, read from the minutes on the server), judged against the current
    // minutes on every read, and `inCamera: true` when that section was in
    // camera at the time (a hint for when the minutes are gone). Readers
    // without in-camera access see such a task as "In-camera action"
    // (shared/minutesPrivacy.ts `isInCameraTask`).
    minutesSectionIndex: v.optional(v.number()),
    minutesSectionTitle: v.optional(v.string()),
    inCamera: v.optional(v.boolean()),
    // Sub-tasks are one level deep: the parent task in the same workspace
    // (shared/taskSchedule.ts `subtaskParentProblem`).
    parentTaskId: v.optional(v.id("tasks")),
    // Manual order within a board column (shared/taskPosition.ts).
    position: v.optional(v.number()),
    // Repeating tasks (shared/taskRecurrence.ts): the rule, and the links
    // between one occurrence and the next. Completing a repeating task creates
    // the next one once and records it in `recurrenceNextTaskId`.
    recurrence: v.optional(taskRecurrenceValidator),
    recurrencePreviousTaskId: v.optional(v.id("tasks")),
    recurrenceNextTaskId: v.optional(v.id("tasks")),
    // The due date the due-soon and overdue alerts last went out for
    // (shared/functions/taskNotifications.ts); a new due date re-arms them.
    dueAlertsSent: v.optional(v.object({ dueSoonFor: v.optional(v.string()), overdueFor: v.optional(v.string()) })),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_committee", ["committeeId"])
    .index("by_goal", ["goalId"])
    .index("by_meeting", ["meetingId"])
    .index("by_filing", ["filingId"])
    .index("by_workflow", ["workflowId"])
    .index("by_document", ["documentId"])
    .index("by_commitment", ["commitmentId"])
    .index("by_parent", ["parentTaskId"]),
};
