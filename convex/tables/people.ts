import { defineTable } from "convex/server";
import { v } from "convex/values";
import { quorumRuleValidator, signingAuthorityTierValidator } from "../validators/meetingModel";
import { cadenceRuleValidator, committeeMandateVersionValidator } from "../validators/gaps";

/**
 * People & governance tables (members, directors, board role assignments/changes, signing authorities, committees, committee members, org-chart assignments), extracted from convex/schema.ts. Spread back into defineSchema; byte-identical.
 */
export const peopleTables = {
  memberHistoryEvents: defineTable({
    societyId: v.id("societies"), memberId: v.id("members"),
    effectiveDate: v.string(), endDate: v.optional(v.string()),
    kind: v.string(), title: v.string(), details: v.optional(v.string()),
    reviewStatus: v.string(), sourceUrl: v.optional(v.string()),
    sourceReference: v.optional(v.string()), sourceExternalId: v.optional(v.string()),
    createdAtISO: v.string(), createdByUserId: v.string(),
  }).index("by_society", ["societyId"]).index("by_member", ["societyId", "memberId"]),
  members: defineTable({
    directoryPersonId: v.optional(v.id("peopleDirectory")),
    societyId: v.id("societies"),
    firstName: v.string(),
    lastName: v.string(),
    email: v.optional(v.string()),
    aliases: v.optional(v.array(v.string())),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    membershipClass: v.string(),
    status: v.string(),
    joinedAt: v.string(),
    leftAt: v.optional(v.string()),
    votingRights: v.boolean(),
    notes: v.optional(v.string()),
    // A2: an organization can hold membership and appoint representatives
    // (organizationSeats.memberId + representative terms). Absent = individual.
    memberKind: v.optional(v.string()), // individual | organization
    organizationName: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  directors: defineTable({
    directoryPersonId: v.optional(v.id("peopleDirectory")),
    societyId: v.id("societies"),
    memberId: v.optional(v.id("members")),
    firstName: v.string(),
    lastName: v.string(),
    email: v.optional(v.string()),
    aliases: v.optional(v.array(v.string())),
    position: v.string(),
    isBCResident: v.boolean(),
    residentCanadianStatus: v.optional(v.union(v.literal("yes"), v.literal("no"), v.literal("unknown"))),
    residentCanadianEvidence: v.optional(v.string()),
    termStart: v.string(),
    termEnd: v.optional(v.string()),
    consentOnFile: v.boolean(),
    resignedAt: v.optional(v.string()),
    status: v.string(),
    notes: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  boardRoleAssignments: defineTable({
    societyId: v.id("societies"),
    personName: v.string(),
    personKey: v.optional(v.string()),
    memberId: v.optional(v.id("members")),
    directorId: v.optional(v.id("directors")),
    roleTitle: v.string(),
    roleGroup: v.optional(v.string()),
    roleType: v.string(), // director | officer | committee | staff | observed
    startDate: v.string(),
    endDate: v.optional(v.string()),
    status: v.string(), // Observed | Verified | Superseded | Rejected
    confidence: v.string(),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    importedFrom: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_start", ["societyId", "startDate"])
    .index("by_person", ["societyId", "personKey"]),

  boardRoleChanges: defineTable({
    societyId: v.id("societies"),
    effectiveDate: v.string(),
    changeType: v.string(), // added | removed | renamed | appointed | resigned | elected
    roleTitle: v.string(),
    personName: v.optional(v.string()),
    previousPersonName: v.optional(v.string()),
    memberId: v.optional(v.id("members")),
    directorId: v.optional(v.id("directors")),
    previousMemberId: v.optional(v.id("members")),
    previousDirectorId: v.optional(v.id("directors")),
    meetingId: v.optional(v.id("meetings")),
    minutesId: v.optional(v.id("minutes")),
    motionEvidenceId: v.optional(v.string()),
    status: v.string(),
    confidence: v.string(),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_meeting", ["meetingId"])
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "effectiveDate"]),

  signingAuthorities: defineTable({
    societyId: v.id("societies"),
    personName: v.string(),
    roleTitle: v.optional(v.string()),
    institutionName: v.optional(v.string()),
    accountLabel: v.optional(v.string()),
    authorityType: v.string(), // signing | banking | card | online-banking | other
    // A17: amount tiers ("one signature up to $5,000; two above").
    tiers: v.optional(v.array(signingAuthorityTierValidator)),
    directoryPersonId: v.optional(v.id("peopleDirectory")),
    effectiveDate: v.string(),
    endDate: v.optional(v.string()),
    status: v.string(),
    confidence: v.string(),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "effectiveDate"]),

  committees: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    description: v.optional(v.string()),
    mission: v.optional(v.string()),
    cadence: v.string(),
    cadenceNotes: v.optional(v.string()),
    // A4: structured body model. `cadence` stays as the display label.
    kind: v.optional(v.string()), // standing | ad_hoc | working_group | executive | advisory
    parentBody: v.optional(v.string()), // board | members | committee
    parentCommitteeId: v.optional(v.id("committees")),
    cadenceRule: v.optional(cadenceRuleValidator),
    mandateVersions: v.optional(v.array(committeeMandateVersionValidator)),
    nextMeetingAt: v.optional(v.string()),
    chairDirectorId: v.optional(v.id("directors")),
    // A3: the committee's own quorum rule (e.g. "all 5 members").
    quorumRule: v.optional(quorumRuleValidator),
    // Normalized body key used to match imported meetings ("executive").
    bodyKey: v.optional(v.string()),
    color: v.string(),
    status: v.string(),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  committeeMembers: defineTable({
    committeeId: v.id("committees"),
    societyId: v.id("societies"),
    name: v.string(),
    email: v.optional(v.string()),
    role: v.string(),
    directorId: v.optional(v.id("directors")),
    memberId: v.optional(v.id("members")),
    // A1: people-directory link for members who are not directors/members.
    personId: v.optional(v.id("peopleDirectory")),
    // Organization the committee member represents (seat).
    representedOrganization: v.optional(v.string()),
    joinedAt: v.string(),
    leftAt: v.optional(v.string()),
    // P15: roster rows built from a source roster sheet stay pending until a
    // person confirms them; the seat observation they came from is kept.
    reviewStatus: v.optional(v.string()), // pending | verified
    sourceSeatId: v.optional(v.id("organizationSeats")),
    sourceObservationId: v.optional(v.string()),
    observedDate: v.optional(v.string()),
    sourceReference: v.optional(v.string()),
  })
    .index("by_committee", ["committeeId"])
    .index("by_society", ["societyId"]),

  orgChartAssignments: defineTable({
    societyId: v.id("societies"),
    subjectType: v.string(), // director | employee | volunteer
    subjectId: v.string(),
    subjectName: v.string(),
    managerType: v.optional(v.string()), // director | employee | volunteer
    managerId: v.optional(v.string()),
    managerName: v.optional(v.string()),
    internalTitle: v.optional(v.string()),
    notes: v.optional(v.string()),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_subject", ["societyId", "subjectType", "subjectId"]),

  // Append-only bitemporal history of org-chart assignments (mirrors
  // roleHolderRevisions): each edit closes the open revision and opens a new one,
  // so the chart can be reconstructed as of any past date. History starts from
  // the first edit after this table existed.
  orgChartAssignmentRevisions: defineTable({
    societyId: v.id("societies"),
    subjectType: v.string(),
    subjectId: v.string(),
    subjectName: v.string(),
    managerType: v.optional(v.string()),
    managerId: v.optional(v.string()),
    managerName: v.optional(v.string()),
    internalTitle: v.optional(v.string()),
    notes: v.optional(v.string()),
    enteredAtISO: v.string(),
    supersededAtISO: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_subject", ["societyId", "subjectType", "subjectId"]),
};
