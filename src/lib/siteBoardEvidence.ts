import type { BoardSiteEvidence } from "@ahzs645/legalkit/site-evidence";
import { isInCameraMotion, inCameraFacts } from "../../shared/minutesPrivacy";
import { minutesMotionsForDisplay } from "../../shared/minutesMotions";
import { meetingCalendarDate } from "../../shared/meetingDates";
import { meetingRecordKind } from "../../shared/meetingRecordKind";
import { parseDateOnly } from "../../shared/dateOnly";
import type { Id } from "../../convex/_generated/dataModel";

export interface SiteBoardMeeting {
  _id: Id<"meetings">;
  societyId: Id<"societies">;
  title: string;
  type: string;
  status: string;
  scheduledAt: string;
  scheduledAtPrecision?: string;
  timeZone?: string;
  committeeId?: string;
  hostBody?: string;
  recordKind?: string;
  sourceReviewStatus?: string;
}

interface Motion {
  motionId?: string;
  name?: string;
  text?: string;
  outcome?: string;
  inCameraRedacted?: boolean;
}

export interface SiteBoardMinutes {
  _id: Id<"minutes">;
  _creationTime?: number;
  societyId: Id<"societies">;
  meetingId: Id<"meetings">;
  heldAt: string;
  approvedAt?: string;
  adoptedRevision?: number;
  motionSnapshotAtISO?: string;
  motionSnapshots?: Motion[];
  displayMotions?: Motion[];
  sourceReviewStatus?: string;
}

export interface SiteBoardDecision {
  recordId: string;
  recordVersion: string;
  recordedAt: string;
  title: string;
  text: string;
  status: BoardSiteEvidence["status"];
  decidedAt?: string;
  sourcePath: string;
}

export function isSiteBoardMeeting(meeting: SiteBoardMeeting, societyId: Id<"societies">) {
  return meeting.societyId === societyId && meeting.type.trim().toLowerCase() === "board" && !meeting.committeeId
    && meeting.hostBody !== "external"
    && meetingRecordKind(meeting) === "minutes" && (meeting.status === "Held" || meeting.status === "Complete");
}

export function canPrepareBoardEvidence(can: (permission: string) => boolean) {
  return ["meetings:read", "minutes:read", "motions:read", "exports:download"].every(can);
}

function evidenceDate(value: string | number | undefined) {
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)) return parseDateOnly(value) ? value : undefined;
  if (value === undefined) return undefined;
  if (typeof value === "string" && !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** Select only formal decisions from the workspace's authorized minutes projection. */
export function boardDecisionChoices(
  societyId: Id<"societies">,
  meeting: SiteBoardMeeting,
  minutes: SiteBoardMinutes,
  organizationTimeZone: string | undefined,
): SiteBoardDecision[] {
  if (!isSiteBoardMeeting(meeting, societyId) || minutes.societyId !== societyId || minutes.meetingId !== meeting._id) return [];
  const camera = inCameraFacts(minutes);
  if (camera.unlocated) return [];

  const approvedAt = evidenceDate(minutes.approvedAt);
  const frozen = Boolean(approvedAt && Array.isArray(minutes.motionSnapshots));
  const rejected = [meeting.sourceReviewStatus, minutes.sourceReviewStatus].includes("rejected");
  const pendingSource = [meeting.sourceReviewStatus, minutes.sourceReviewStatus].includes("imported_needs_review");
  const decisionDate = minutes.heldAt && meetingCalendarDate({ ...meeting, scheduledAt: minutes.heldAt }, organizationTimeZone);
  const decidedAt = decisionDate && parseDateOnly(decisionDate) ? decisionDate : undefined;
  const recordedAt = frozen
    ? evidenceDate(minutes.motionSnapshotAtISO) ?? approvedAt
    : evidenceDate(minutes._creationTime);
  if (!recordedAt) return [];
  const verifiedChronology = decidedAt && approvedAt && decidedAt <= approvedAt.slice(0, 10) && approvedAt.slice(0, 10) <= recordedAt.slice(0, 10);
  const recordVersion = frozen ? `adopted:${minutes.adoptedRevision ?? 1}:${recordedAt}` : `draft:${recordedAt}`;

  return minutesMotionsForDisplay<Motion>(minutes).flatMap((motion, index): SiteBoardDecision[] => {
    const text = motion.text?.trim();
    if (!text || motion.inCameraRedacted || isInCameraMotion(motion, camera) || (!frozen && !motion.motionId)) return [];

    const status = !frozen || rejected || pendingSource || !verifiedChronology ? "draft"
      : motion.outcome === "Carried" ? "approved"
      : motion.outcome === "Defeated" ? "declined"
      : motion.outcome === "Withdrawn" ? "withdrawn"
      : "draft";
    // A frozen snapshot's ordered slot is authoritative even if the live mirror changed after adoption.
    const motionId = frozen ? `from-minutes:${minutes._id}:${index}` : motion.motionId!;
    const sourcePath = `/app/meetings/${encodeURIComponent(meeting._id)}?tab=motions&motion=${encodeURIComponent(motionId)}`;
    return [{
      recordId: `${minutes._id}:${motion.motionId ?? `motion-${index + 1}`}`,
      recordVersion,
      recordedAt,
      title: motion.name?.trim() || `Motion ${index + 1}`,
      text,
      status,
      decidedAt: frozen && !rejected && status !== "draft" ? decidedAt : undefined,
      sourcePath,
    }];
  });
}

/** Persist the selected record facts and the reviewer's explicit site linkage only. */
export function siteBoardEvidence(site: BoardSiteEvidence["site"], decision: SiteBoardDecision, restrictedUrl?: string): BoardSiteEvidence {
  return {
    format: "legalkit-site-evidence/v1",
    kind: "board",
    site: { siteId: site.siteId, boundaryVersion: site.boundaryVersion },
    source: {
      recordId: decision.recordId,
      recordVersion: decision.recordVersion,
      recordedAt: decision.recordedAt,
      access: "restricted",
      ...(restrictedUrl ? { url: restrictedUrl } : {}),
    },
    status: decision.status,
    decidedAt: decision.decidedAt,
    linkBasis: "reviewer_attested",
  };
}
