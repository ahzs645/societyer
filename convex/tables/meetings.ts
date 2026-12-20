import { meetingHistoryFields } from "../validators/meetingHistory";
import {
  detailedAttendanceValidator,
  meetingExtensionFields,
  meetingNoteActionItemValidator,
  meetingNotesDraftValidator,
  minutesActionItemValidator,
  motionExtensionFields,
  nextMeetingValidator,
} from "../validators/meetingModel";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const meetingTables = {
  meetings: defineTable({
    recoveryReviewPending: v.optional(v.boolean()),
    recycleEntryId: v.optional(v.id("recycleEntries")),
    societyId: v.id("societies"),
    // Internal replay receipt for the atomic next-meeting scheduling command.
    followUpRequestId: v.optional(v.string()),
    followUpActorId: v.optional(v.string()),
    followUpRequestDigest: v.optional(v.string()),
    // Legacy receipt copy: no longer written, kept so existing rows validate. Never returned to readers.
    followUpRequestJson: v.optional(v.string()),
    followUpSourceMeetingId: v.optional(v.id("meetings")),
    committeeId: v.optional(v.id("committees")),
    type: v.string(),
    title: v.string(),
    scheduledAt: v.string(),
    location: v.optional(v.string()),
    electronic: v.boolean(),
    remoteUrl: v.optional(v.string()),
    remoteMeetingId: v.optional(v.string()),
    remotePasscode: v.optional(v.string()),
    remoteInstructions: v.optional(v.string()),
    noticeSentAt: v.optional(v.string()),
    quorumRequired: v.optional(v.number()),
    bylawRuleSetId: v.optional(v.id("bylawRuleSets")),
    quorumRuleVersion: v.optional(v.number()),
    quorumRuleEffectiveFromISO: v.optional(v.string()),
    quorumSourceLabel: v.optional(v.string()),
    quorumComputedAtISO: v.optional(v.string()),
    archived: v.optional(v.boolean()),
    status: v.string(),
    attendeeIds: v.array(v.string()),
    // Deprecated: legacy stored agenda blob removed in 9bdf80b. Kept here as an
    // optional pass-through so pre-existing rows still validate; nothing reads
    // or writes it now. Strip + delete this entry once the field is gone from
    // every meeting row.
    agendaJson: v.optional(v.string()),
    meetingTemplateId: v.optional(v.id("meetingTemplates")),
    templateSnapshotJson: v.optional(v.string()),
    minutesId: v.optional(v.id("minutes")),
    sourceReviewStatus: v.optional(v.string()), // imported_needs_review | source_reviewed | rejected
    sourceReviewNotes: v.optional(v.string()),
    sourceReviewedAtISO: v.optional(v.string()),
    sourceReviewedByUserId: v.optional(v.id("users")),
    packageReviewStatus: v.optional(v.string()), // draft | needs_review | ready | released
    packageReviewNotes: v.optional(v.string()),
    packageReviewedAtISO: v.optional(v.string()),
    packageReviewedByUserId: v.optional(v.id("users")),
    notes: v.optional(v.string()),
    ...meetingExtensionFields,
    // Written only by meetings:saveNotesDraft / setNoteActionItems, never by meetings:update.
    notesDraft: v.optional(meetingNotesDraftValidator),
    noteActionItems: v.optional(v.array(meetingNoteActionItemValidator)),
  })
    .index("by_follow_up_source", ["followUpSourceMeetingId"])
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "scheduledAt"])
    .index("by_society_follow_up_request", ["societyId", "followUpRequestId"])
    .index("by_committee", ["committeeId"]),

  meetingTemplates: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    societyId: v.id("societies"),
    name: v.string(),
    description: v.optional(v.string()),
    meetingType: v.optional(v.string()),
    isDefault: v.optional(v.boolean()),
    items: v.array(
      v.object({
        title: v.string(),
        depth: v.optional(v.union(v.literal(0), v.literal(1))),
        sectionType: v.optional(v.string()),
        presenter: v.optional(v.string()),
        details: v.optional(v.string()),
        motionTemplateId: v.optional(v.id("motionTemplates")),
        motionText: v.optional(v.string()),
        // Marks this item as the "adopt previous meeting's minutes" motion.
        // Resolved at meeting-creation time into a live `adoptsMinutesId` link
        // on the seeded motion (the template can't know which minutes yet).
        adoptsPreviousMinutes: v.optional(v.boolean()),
      }),
    ),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_default", ["societyId", "isDefault"]),

  minutes: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    consentItems: v.optional(v.array(v.any())),
    conditionalDecisions: v.optional(v.array(v.any())),
    decisionRequirements: v.optional(v.array(v.any())),
    attendanceEvents: v.optional(v.array(v.any())),
    quorumCheckpoints: v.optional(v.array(v.any())),
    futureMeetingSuggestions: v.optional(v.array(v.any())),
    adoptedSnapshot: v.optional(v.any()),
    adoptedRevision: v.optional(v.number()),
    adoptionHistory: v.optional(v.array(v.any())),
    ...meetingHistoryFields,
    societyId: v.id("societies"),
    meetingId: v.id("meetings"),
    heldAt: v.string(),
    chairName: v.optional(v.string()),
    secretaryName: v.optional(v.string()),
    recorderName: v.optional(v.string()),
    calledToOrderAt: v.optional(v.string()),
    adjournedAt: v.optional(v.string()),
    remoteParticipation: v.optional(
      v.object({
        url: v.optional(v.string()),
        meetingId: v.optional(v.string()),
        passcode: v.optional(v.string()),
        instructions: v.optional(v.string()),
      }),
    ),
    detailedAttendance: v.optional(v.array(detailedAttendanceValidator)),
    attendees: v.array(v.string()),
    absent: v.array(v.string()),
    quorumMet: v.boolean(),
    quorumStatus: v.optional(v.union(v.literal("confirmed"), v.literal("not_met"), v.literal("not_recorded"))),
    quorumRequired: v.optional(v.number()),
    bylawRuleSetId: v.optional(v.id("bylawRuleSets")),
    quorumRuleVersion: v.optional(v.number()),
    quorumRuleEffectiveFromISO: v.optional(v.string()),
    quorumSourceLabel: v.optional(v.string()),
    quorumComputedAtISO: v.optional(v.string()),
    discussion: v.string(),
    sourceTransposition: v.optional(v.any()),
    // Ordered source document blocks and literal metadata; separate from legal adoption.
    sourceMeetingRecord: v.optional(v.any()),
    sections: v.optional(
      v.array(
        v.object({
          title: v.string(),
          agendaItemId: v.optional(v.id("agendaItems")),
          type: v.optional(v.string()), // discussion | motion | report | break | executive_session | other
          presenter: v.optional(v.string()),
          discussion: v.optional(v.string()),
          motionText: v.optional(v.string()),
          motionTemplateId: v.optional(v.id("motionTemplates")),
          motionId: v.optional(v.id("motions")),
          reportSubmitted: v.optional(v.boolean()),
          decisions: v.optional(v.array(v.string())),
          actionItems: v.optional(v.array(minutesActionItemValidator)),
          linkedTaskIds: v.optional(v.array(v.id("tasks"))),
          // 0 = root agenda item, 1 = sub-item nested under the most recent
          // preceding root. Absent on legacy data, treated as 0.
          depth: v.optional(v.union(v.literal(0), v.literal(1))),
          // Absent or true → included in the redacted "Public copy" export.
          // false → kept in internal minutes but stripped from the public copy.
          publicVisible: v.optional(v.boolean()),
          sourceReference: v.optional(v.string()),
          sourceReviewStatus: v.optional(v.string()),
          sourceKind: v.optional(v.string()),
          sourceEvidence: v.optional(v.any()),
          // Section title exactly as imported, kept when cleanup changed it.
          sourceTitle: v.optional(v.string()),
        }),
      ),
    ),
    // DEPRECATED (Phase 4): the motions table + minutes.motionIds are the source
    // of truth. No longer written or read; the seed clears it so no doc carries
    // it. Kept as an empty optional pass-through pending its final removal.
    motions: v.optional(v.array(
      v.object({
        name: v.optional(v.string()),
        text: v.string(),
        movedBy: v.optional(v.string()),
        movedByMemberId: v.optional(v.id("members")),
        movedByDirectorId: v.optional(v.id("directors")),
        secondedBy: v.optional(v.string()),
        secondedByMemberId: v.optional(v.id("members")),
        secondedByDirectorId: v.optional(v.id("directors")),
        outcome: v.string(),
        votesFor: v.optional(v.number()),
        votesAgainst: v.optional(v.number()),
        abstentions: v.optional(v.number()),
        resolutionType: v.optional(v.string()), // Ordinary | Special | Unanimous | Procedural
        // How the motion was decided: vote | consent | automatic. Procedural
        // motions (adjournment, approve-minutes) default to consent — carried
        // without a recorded tally. See shared/proceduralMotions.ts.
        decidedBy: v.optional(v.string()),
        sectionIndex: v.optional(v.number()),
        sectionTitle: v.optional(v.string()),
        motionTemplateId: v.optional(v.id("motionTemplates")),
        motionId: v.optional(v.id("motions")),
        // Which minutes record this motion adopts (the "approval of previous
        // minutes" motion). When the motion carries, the referenced minutes are
        // automatically stamped approvedAt/approvedInMeetingId.
        adoptsMinutesId: v.optional(v.id("minutes")),
        ...motionExtensionFields,
      }),
    )),
    // Immutable snapshot of motions[] frozen when the minutes are approved, so
    // later edits to the (now first-class) motions never rewrite the approved
    // legal record. See docs/motions-first-class-object-design.md.
    motionSnapshots: v.optional(
      v.array(
        v.object({
          name: v.optional(v.string()),
          text: v.string(),
          movedBy: v.optional(v.string()),
          movedByMemberId: v.optional(v.id("members")),
          movedByDirectorId: v.optional(v.id("directors")),
          secondedBy: v.optional(v.string()),
          secondedByMemberId: v.optional(v.id("members")),
          secondedByDirectorId: v.optional(v.id("directors")),
          outcome: v.string(),
          votesFor: v.optional(v.number()),
          votesAgainst: v.optional(v.number()),
          abstentions: v.optional(v.number()),
          resolutionType: v.optional(v.string()),
          decidedBy: v.optional(v.string()),
          sectionIndex: v.optional(v.number()),
          sectionTitle: v.optional(v.string()),
          motionTemplateId: v.optional(v.id("motionTemplates")),
          motionId: v.optional(v.id("motions")),
          adoptsMinutesId: v.optional(v.id("minutes")),
          tags: v.optional(v.array(v.string())),
          ...motionExtensionFields,
        }),
      ),
    ),
    motionSnapshotAtISO: v.optional(v.string()),
    // Ordered references into the first-class `motions` table, maintained by the
    // dual-write (syncMotionsForMinutes) alongside the embedded motions[]. The
    // array preserves render order. Phase 1 of finishing the motions migration
    // (docs/motions-migration-finish-scope.md, Option A); reads flip onto it in
    // Phase 2. Optional until the reseed populates every minutes.
    motionIds: v.optional(v.array(v.id("motions"))),
    decisions: v.array(v.string()),
    actionItems: v.array(minutesActionItemValidator),
    approvedAt: v.optional(v.string()),
    approvedInMeetingId: v.optional(v.id("meetings")),
    nextMeetingAt: v.optional(v.string()),
    nextMeetingLocation: v.optional(v.string()),
    nextMeetingNotes: v.optional(v.string()),
    // A16: several scheduled next meetings (the single nextMeetingAt stays the first).
    nextMeetings: v.optional(v.array(nextMeetingValidator)),
    sessionSegments: v.optional(
      v.array(
        v.object({
          type: v.string(), // public | in_camera | executive_session | closed | other
          title: v.optional(v.string()),
          startedAt: v.optional(v.string()),
          endedAt: v.optional(v.string()),
          notes: v.optional(v.string()),
          // A2: where an in-camera session sits in the recording, in seconds.
          recordingStartSec: v.optional(v.number()),
          recordingEndSec: v.optional(v.number()),
        }),
      ),
    ),
    appendices: v.optional(
      v.array(
        v.object({
          title: v.string(),
          type: v.optional(v.string()),
          reference: v.optional(v.string()),
          notes: v.optional(v.string()),
        }),
      ),
    ),
    agmDetails: v.optional(
      v.object({
        financialStatementsPresented: v.optional(v.boolean()),
        financialStatementsNotes: v.optional(v.string()),
        directorElectionNotes: v.optional(v.string()),
        directorAppointments: v.optional(
          v.array(
            v.object({
              name: v.string(),
              roleTitle: v.optional(v.string()),
                affiliation: v.optional(v.string()),
                term: v.optional(v.string()),
                consentRecorded: v.optional(v.boolean()),
                votesReceived: v.optional(v.number()),
                elected: v.optional(v.boolean()),
                status: v.optional(v.string()),
                notes: v.optional(v.string()),
              }),
          ),
        ),
        specialResolutionExhibits: v.optional(
          v.array(
            v.object({
              title: v.string(),
              reference: v.optional(v.string()),
              notes: v.optional(v.string()),
            }),
          ),
        ),
      }),
    ),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    sourceReviewStatus: v.optional(v.string()), // imported_needs_review | source_reviewed | rejected
    sourceReviewNotes: v.optional(v.string()),
    sourceReviewedAtISO: v.optional(v.string()),
    sourceReviewedByUserId: v.optional(v.id("users")),
    draftTranscript: v.optional(v.string()),
  })
    .index("by_approval_meeting", ["approvedInMeetingId"])
    .index("by_society", ["societyId"])
    .index("by_meeting", ["meetingId"]),

  meetingAttendanceRecords: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    directoryPersonId:v.optional(v.id("peopleDirectory")),
    identityReviewStatus:v.optional(v.string()),
    societyId: v.id("societies"),
    meetingId: v.optional(v.id("meetings")),
    minutesId: v.optional(v.id("minutes")),
    meetingTitle: v.string(),
    meetingDate: v.string(),
    personName: v.string(),
    memberId: v.optional(v.id("members")),
    directorId: v.optional(v.id("directors")),
    roleTitle: v.optional(v.string()),
    // A1: affiliation / represented organization as recorded for this meeting.
    affiliation: v.optional(v.string()),
    representedOrganization: v.optional(v.string()),
    attendanceStatus: v.string(), // present | absent | regrets | guest | needs_review
    quorumCounted: v.optional(v.boolean()),
    confidence: v.string(),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_meeting", ["meetingId"])
    .index("by_society_date", ["societyId", "meetingDate"]),

  motionEvidence: defineTable({
    societyId: v.id("societies"),
    meetingId: v.optional(v.id("meetings")),
    minutesId: v.optional(v.id("minutes")),
    meetingTitle: v.string(),
    meetingDate: v.string(),
    motionText: v.string(),
    movedBy: v.optional(v.string()),
    movedByMemberId: v.optional(v.id("members")),
    movedByDirectorId: v.optional(v.id("directors")),
    secondedBy: v.optional(v.string()),
    secondedByMemberId: v.optional(v.id("members")),
    secondedByDirectorId: v.optional(v.id("directors")),
    outcome: v.string(),
    voteSummary: v.optional(v.string()),
    pageRef: v.optional(v.string()),
    evidenceText: v.optional(v.string()),
    confidence: v.string(),
    status: v.string(), // Extracted | Verified | Rejected
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_meeting", ["meetingId"])
    .index("by_society_date", ["societyId", "meetingDate"]),
};
