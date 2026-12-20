import { summarizeMinutes } from "./minutesSummaries";
import { isNotesDraftTemplateId } from "../ai/notesDraft";
import { FOLLOW_UP_RECEIPT_FIELDS, followUpMotionFingerprint, followUpMotionSelection, followUpRequestDigest } from "../followUpScheduling";
import { sameMeetingBody, isWorkingMeeting } from "../meetingBody";
import { mergeMinutesNotes, type NotesTransfer, type NoteActionItem } from "../meetingNoteActions";
import { inCameraFacts, isInCameraMotion, IN_CAMERA_ACCESS_PERMISSION } from "../minutesPrivacy";
import { carryForwardToMeetingPortable } from "./motionBacklog";
import { bylawBaselineForOrganization } from "../bylawBaselines";
import { bylawRuleSetForDate } from "../bylawRuleSelection";
import type { MeetingDateLike } from "../meetingDates";
/**
 * PORTABLE FUNCTIONS: the meetings domain
 * (list / get / create / applyTemplate / update / markSourceReview /
 *  setPackageReviewStatus / remove).
 *
 * Reads/writes the `meetings`, `agendas`, `agendaItems`, `minutes`,
 * `meetingTemplates`, `motionTemplates`, `bylawRuleSets`, `members`,
 * `directors`, and `activity` tables over `ctx.db`. Each handler runs unchanged
 * on hosted Convex, the local Dexie runtime, and the convex-test oracle.
 *
 * The bylaw-rule / quorum helpers are inlined portable copies of the pure
 * `ctx.db` helpers from `convex/lib/bylawRules.ts` (which import `_generated`).
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requiredQuorumForMeeting } from "../bodyQuorumPortable";
import { type OwnedPortableRow, getOwned, requireOwnedRow, principalUserId, requireSocietyMembership } from "./access";
import { createPortable as createMinutesPortable, resolveMinutesMotions, syncMotionsForMinutes, updatePortable as updateMinutesPortable } from "./minutes";
import { requirePermissionPortable } from "./permissions";
import { canonicalMeetingJson, assertMeetingFieldsUnchanged, meetingFieldValuesMatch, meetingExpectedFields, type MeetingExpectedFields } from "../meetingConcurrency";
import { meetingForReader } from "./minutesPrivacy";
import { discussionSeededWithNotes, isMeetingRecordKind, meetingRecordKind, MEETING_WORKING_NOTES_MAX_LENGTH, type MeetingRecordKind } from "../meetingRecordKind";

/* ----------------------- Inlined bylaw / quorum helpers ----------------------- */

type ResolvedBylawRuleSet = Record<string, any> & { isFallback?: boolean };

type QuorumSnapshot = {
  bylawRuleSetId?: string;
  quorumRuleVersion?: number;
  quorumRuleEffectiveFromISO?: string;
  quorumSourceLabel: string;
  quorumRequired?: number;
  quorumComputedAtISO: string;
};


export function getDefaultBylawRules(societyId: string, organization?: any) {
  return bylawBaselineForOrganization(organization, societyId);
}

async function buildQuorumSnapshot(
  ctx: PortableQueryCtx | PortableMutationCtx,
  args: {
    societyId: string;
    committeeId?: string;
    meeting: MeetingDateLike;
    meetingType?: string;
    quorumRequiredOverride?: number;
  },
): Promise<QuorumSnapshot> {
  const now = new Date().toISOString();
  const rules: ResolvedBylawRuleSet = await bylawRuleSetForDate(ctx, args.societyId, args.meeting);
  // A working meeting is not a meeting of a governing body: no bylaw quorum.
  if (isWorkingMeeting(args.meetingType)) {
    return {
      bylawRuleSetId: rules._id,
      quorumSourceLabel: "No quorum: working meeting",
      quorumRequired: args.quorumRequiredOverride,
      quorumComputedAtISO: now,
    };
  }
  const { required: ruleRequired, articlesLabel } = await computeRequiredQuorum(ctx, rules, args);
  const quorumRequired =
    args.quorumRequiredOverride ?? ruleRequired;
  // A BC company's recorded articles describe the shareholder quorum (persons
  // and voting shares); a manual override keeps the generic label.
  const label = articlesLabel && args.quorumRequiredOverride == null ? articlesLabel : quorumSourceLabel(
    rules,
    quorumRequired != null &&
      ruleRequired != null &&
      quorumRequired !== ruleRequired,
  );

  return {
    bylawRuleSetId: rules._id,
    quorumRuleVersion: articlesLabel ? undefined : rules.version,
    quorumRuleEffectiveFromISO: rules.effectiveFromISO,
    quorumSourceLabel: label,
    quorumRequired,
    quorumComputedAtISO: now,
  };
}

async function computeRequiredQuorum(
  ctx: PortableQueryCtx | PortableMutationCtx,
  rules: ResolvedBylawRuleSet,
  args: {
    societyId: string;
    meetingType?: string;
    committeeId?: string;
  },
) {
  // A3: per-body rules (general / board / each committee) with the legacy
  // society rule as the fallback. See shared/bodyQuorum.ts.
  return requiredQuorumForMeeting(ctx, rules, args);
}

function quorumSourceLabel(
  rules: ResolvedBylawRuleSet,
  hasManualOverride: boolean,
) {
  const prefix = hasManualOverride ? "Manual quorum override; " : "";
  if (rules.isFallback || !rules._id) {
    return `${prefix}${(rules as any).baselineLabel ?? "Statutory draft baseline; governing instrument review required"}`;
  }
  const effective = rules.effectiveFromISO
    ? `, effective ${rules.effectiveFromISO.slice(0, 10)}`
    : "";
  return `${prefix}Bylaw rules v${rules.version}${effective}`;
}

/** A13/A18 field checks shared by create and update. */
export const MEETING_DATE_PRECISIONS = ["date", "datetime"] as const;
export const MEETING_HOST_BODIES = ["own", "external"] as const;
function assertMeetingExtension(fields: { scheduledAtPrecision?: string; hostBody?: string; externalOrganization?: string; timeZone?: string; recordKind?: string; notesTemplate?: string; workingNotes?: string }) {
  if (fields.notesTemplate !== undefined && !isNotesDraftTemplateId(fields.notesTemplate)) throw new Error("Unknown meeting notes format.");
  if (fields.recordKind !== undefined && !isMeetingRecordKind(fields.recordKind)) {
    throw new Error("A meeting keeps just the meeting, notes, or minutes.");
  }
  if (fields.workingNotes !== undefined && fields.workingNotes.length > MEETING_WORKING_NOTES_MAX_LENGTH) {
    throw new Error("Meeting notes are too long. Move long material into a document or the transcript.");
  }
  if (fields.scheduledAtPrecision !== undefined && !(MEETING_DATE_PRECISIONS as readonly string[]).includes(fields.scheduledAtPrecision)) {
    throw new Error("Meeting date precision must be date or datetime.");
  }
  if (fields.hostBody !== undefined && !(MEETING_HOST_BODIES as readonly string[]).includes(fields.hostBody)) {
    throw new Error("Meeting host body must be own or external.");
  }
  if (fields.hostBody === "external" && !String(fields.externalOrganization ?? "").trim()) {
    throw new Error("Name the external organization that held this meeting.");
  }
  if (fields.timeZone) {
    try { new Intl.DateTimeFormat("en", { timeZone: fields.timeZone }); } catch { throw new Error(`Unknown time zone: ${fields.timeZone}`); }
  }
}

/* ------------------------------ Template helpers ------------------------------ */

type TemplateItem = {
  title: string;
  depth: 0 | 1;
  sectionType?: string;
  presenter?: string;
  details?: string;
  motionTemplateId?: any;
  motionText?: string;
  adoptsPreviousMinutes?: boolean;
};

/** Governance grouping for "previous meeting" resolution: a board meeting
 *  adopts the previous BOARD meeting's minutes, and general meetings (AGM/SGM)
 *  adopt the previous GENERAL meeting's minutes — not just whatever meeting
 *  happened most recently. */
export function meetingTypeCategory(type: string | undefined | null): string {
  const value = String(type ?? "").trim().toLowerCase();
  if (value === "agm" || value === "sgm") return "general";
  return value || "other";
}

/** The meeting whose minutes a new meeting of `meetingType` would adopt: the
 *  most recent prior non-cancelled meeting, preferring the same type category
 *  and falling back to any prior meeting when the society has no history in
 *  that category yet. Exported for unit testing. */
export function pickPreviousMeeting(
  meetings: Array<{ scheduledAt?: string; status?: string; type?: string }>,
  scheduledAt: string,
  meetingType?: string,
) {
  const scheduledTs = new Date(scheduledAt).getTime();
  // Compare as timestamps, not strings — stored values mix naive local
  // ("2026-07-15T19:00") and UTC ("...Z") formats, which don't sort together.
  const candidates = meetings
    .filter((meeting) => {
      if (meeting.status === "Cancelled" || !meeting.scheduledAt) return false;
      const ts = new Date(meeting.scheduledAt).getTime();
      return Number.isFinite(ts) && Number.isFinite(scheduledTs) && ts < scheduledTs;
    })
    .sort((a, b) => new Date(b.scheduledAt!).getTime() - new Date(a.scheduledAt!).getTime());
  const category = meetingTypeCategory(meetingType);
  return candidates.find((meeting) => meetingTypeCategory(meeting.type) === category) ?? candidates[0];
}

/** Whether a template/agenda item is the "adopt the previous meeting's
 *  minutes" motion. Explicit flag wins; legacy items are detected from their
 *  wording (placeholder tokens or adopt/approve + previous + minutes). */
export function isPreviousMinutesAdoptionItem(item: {
  adoptsPreviousMinutes?: boolean;
  motionText?: string;
  title?: string;
}): boolean {
  if (item?.adoptsPreviousMinutes === true) return true;
  const text = `${item?.title ?? ""} ${item?.motionText ?? ""}`.toLowerCase();
  if (!text.includes("minute")) return false;
  if (text.includes("{{previousmeetingtitle}}") || text.includes("{{previousmeetingdate}}")) return true;
  const referencesPrevious =
    text.includes("previous") || text.includes("prior meeting") || text.includes("last meeting") || text.includes("last agm");
  const adopts = text.includes("adopt") || text.includes("approv");
  return referencesPrevious && adopts;
}

function normalizeTemplateItems(items: any[]): TemplateItem[] {
  const normalized: TemplateItem[] = [];
  let hasRoot = false;
  for (const item of items ?? []) {
    const title = String(item?.title ?? "").trim();
    if (!title) continue;
    const depth: 0 | 1 = item?.depth === 1 && hasRoot ? 1 : 0;
    normalized.push({
      title,
      depth,
      sectionType: item?.sectionType || undefined,
      presenter: item?.presenter || undefined,
      details: item?.details || undefined,
      motionTemplateId: item?.motionTemplateId,
      motionText: item?.motionText || undefined,
      adoptsPreviousMinutes: item?.adoptsPreviousMinutes === true || undefined,
    });
    if (depth === 0) hasRoot = true;
  }
  return normalized;
}

function normalizeAgendaJsonItems(agendaJson?: string) {
  if (!agendaJson) return [];
  try {
    const parsed = JSON.parse(agendaJson);
    const values = Array.isArray(parsed) ? parsed : [];
    const items: Array<{ title: string; depth: 0 | 1; type?: string; details?: string; presenter?: string; motionTemplateId?: any; motionText?: string; adoptsMinutesId?: string }> = [];
    let hasRoot = false;
    for (const value of values) {
      const title = typeof value === "string" ? value.trim() : String(value?.title ?? "").trim();
      if (!title) continue;
      const depth: 0 | 1 = typeof value === "object" && value?.depth === 1 && hasRoot ? 1 : 0;
      items.push({
        title,
        depth,
        type: typeof value === "object" ? value?.type ?? value?.sectionType : undefined,
        details: typeof value === "object" ? value?.details : undefined,
        presenter: typeof value === "object" ? value?.presenter : undefined,
        motionTemplateId: typeof value === "object" ? value?.motionTemplateId : undefined,
        motionText: typeof value === "object" ? value?.motionText : undefined,
        // Not stored on the agendaItems row — consumed when seeding the
        // adoption motion into minutes.motions below.
        adoptsMinutesId: typeof value === "object" ? value?.adoptsMinutesId : undefined,
      });
      if (depth === 0) hasRoot = true;
    }
    return items;
  } catch {
    return [];
  }
}

async function buildTemplateMotions(
  ctx: any,
  items: TemplateItem[],
  templateContext: Record<string, string>,
  societyId: string,
  previousMinutesId?: string,
) {
  const motions: any[] = [];
  const now = new Date().toISOString();
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    let text = item.motionText;
    let resolutionType = "Ordinary";
    if (item.motionTemplateId) {
      const template = await getOwned(ctx, "motionTemplates", item.motionTemplateId, societyId);
      text = text || template.body;
      resolutionType = template.requiresSpecialResolution ? "Special" : "Ordinary";
      await ctx.db.patch(template._id, {
        usageCount: (template.usageCount ?? 0) + 1,
        updatedAtISO: now,
      });
    }
    text = resolveTemplateText(text, templateContext);
    if (!text?.trim()) continue;
    const motion: any = {
      text: text.trim(),
      outcome: "Pending",
      resolutionType,
      sectionIndex: index,
      sectionTitle: item.title,
    };
    // The "adopt previous minutes" item resolves to a live reference to the
    // actual minutes record being adopted; carrying the motion later stamps
    // that record's approval automatically.
    if (previousMinutesId && isPreviousMinutesAdoptionItem(item)) {
      motion.adoptsMinutesId = previousMinutesId;
    }
    motions.push(motion);
  }
  return motions;
}

type TemplateContextResult = {
  context: Record<string, string>;
  /** The minutes record an "adopt previous minutes" motion should link to. */
  previousMinutesId?: string;
};

async function buildTemplateContext(
  ctx: any,
  societyId: any,
  scheduledAt: string,
  body: Parameters<typeof sameMeetingBody>[0],
): Promise<TemplateContextResult> {
  const meetings = await ctx.db
    .query("meetings")
    .withIndex("by_society_date", (q: any) => q.eq("societyId", societyId))
    .order("desc")
    .collect();
  const previous = pickPreviousMeeting(meetings.filter((row: any) =>
    sameMeetingBody(row, body) && meetingRecordKind(row) === "minutes" && row.status === "Held"
  ), scheduledAt, body.type);
  let previousMinutesId: string | undefined;
  if (previous) {
    const rows = await ctx.db
      .query("minutes")
      .withIndex("by_meeting", (q: any) => q.eq("meetingId", (previous as any)._id))
      .collect();
    previousMinutesId = rows[0]?._id && !rows[0].approvedAt && summarizeMinutes(rows[0]).started ? String(rows[0]._id) : undefined;
  }
  return {
    context: {
      previousMeetingTitle: (previous as any)?.title ?? "the previous meeting",
      previousMeetingDate: previous?.scheduledAt ? formatLongDate(previous.scheduledAt) : "the previous meeting date",
      // "{{previousMeetingTitle}} of {{previousMeetingDate}}" with no earlier
      // meeting on record reads "the previous meeting", not "previous meeting
      // of the previous meeting date".
      previousMeetingReference: previous
        ? `${(previous as any).title ?? "the previous meeting"}${previous.scheduledAt ? ` of ${formatLongDate(previous.scheduledAt)}` : ""}`
        : "the previous meeting",
      calledToOrderTime: "[time]",
      adjournedAt: "[time]",
    },
    previousMinutesId,
  };
}

function resolveTemplateText(value: string | undefined, context: Record<string, string>) {
  if (!value) return "";
  return value
    .replace(/\{\{\s*previousMeetingTitle\s*\}\}\s+(?:of|on|held(?:\s+on)?)\s+\{\{\s*previousMeetingDate\s*\}\}/g, "{{previousMeetingReference}}")
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => context[key] ?? "");
}

function formatLongDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value.slice(0, 10);
  return date.toLocaleDateString("en-CA", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Vancouver",
  });
}

function inferAgendaSectionType(title: string) {
  const lower = title.toLowerCase();
  if (lower.includes("motion") || lower.includes("adopt") || lower.includes("approve") || lower.includes("adjourn")) return "motion";
  if (lower.includes("report") || lower.includes("financial statement")) return "report";
  if (lower.includes("decision") || lower.includes("resolution")) return "decision";
  return "discussion";
}

/* --------------------------------- Handlers --------------------------------- */

export async function listPortable(
  ctx: PortableQueryCtx,
  { societyId, scheduledFrom, scheduledThrough }: { societyId: string; scheduledFrom?: string; scheduledThrough?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("meetings")
    .withIndex("by_society_date", (q) => {
      let range = q.eq("societyId", societyId);
      if (scheduledFrom) range = range.gte("scheduledAt", scheduledFrom);
      return scheduledThrough ? range.lte("scheduledAt", scheduledThrough + "\uffff") : range;
    })
    .order("desc")
    // Working notes can be long and no list view reads them; the detail page loads them via `get`.
    // Replay receipts are internal bookkeeping and never part of a reader's view.
    .omitFields("workingNotes", ...FOLLOW_UP_RECEIPT_FIELDS)
    .collect();
  // AI notes follow the transcript's read rule (meetingForReader); a list only says they exist.
  return rows.map((row: any) => {
    if (!row.notesDraft) return row;
    const { notesDraft: _draft, ...rest } = row;
    return { ...rest, hasNotesDraft: true };
  });
}

export async function getPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  // A formal-minutes meeting's working notes follow the in-camera rule (decision A3).
  return meetingForReader(ctx, await requireOwnedRow(ctx, "meetings", id));
}

export async function createPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    /** Optional atomic, replay-safe scheduling of a follow-up meeting. */
    followUp?: { requestId: string; sourceMeetingId: string; sourceMinutesId?: string; motionIndexes: number[]; sourceMotionFingerprint?: string };
    committeeId?: string;
    type: string;
    title: string;
    scheduledAt: string;
    location?: string;
    electronic: boolean;
    remoteUrl?: string;
    remoteMeetingId?: string;
    remotePasscode?: string;
    remoteInstructions?: string;
    quorumRequired?: number;
    bylawRuleSetId?: string;
    quorumRuleVersion?: number;
    quorumRuleEffectiveFromISO?: string;
    quorumSourceLabel?: string;
    quorumComputedAtISO?: string;
    status: string;
    attendeeIds: string[];
    agendaJson?: string;
    meetingTemplateId?: string;
    sourceReviewStatus?: string;
    sourceReviewNotes?: string;
    sourceReviewedAtISO?: string;
    sourceReviewedByUserId?: string;
    packageReviewStatus?: string;
    packageReviewNotes?: string;
    packageReviewedAtISO?: string;
    packageReviewedByUserId?: string;
    notes?: string;
    scheduledAtPrecision?: string;
    localStartText?: string;
    localEndText?: string;
    timeZone?: string;
    hostBody?: string;
    externalOrganization?: string;
    sourceTitle?: string;
    special?: boolean;
    recordKind?: MeetingRecordKind;
    notesTemplate?: string;
    workingNotes?: string;
  },
) {
  assertMeetingExtension(args);
  await requireSocietyMembership(ctx, args.societyId);
  const actorUserId = await principalUserId(ctx, args.societyId);
  const request = args; // Hash the submitted values, before inheriting the source meeting’s record kind.
  if (args.followUp) {
    await requirePermissionPortable(ctx, args.societyId, "meetings:write");
    const followUp = args.followUp;
    if (typeof followUp.requestId !== "string" || !/^[a-zA-Z0-9-]{20,80}$/.test(followUp.requestId)) throw new Error("Invalid follow-up request ID.");
    if (!Array.isArray(followUp.motionIndexes) || followUp.motionIndexes.length > 1000 || followUp.motionIndexes.some((index) => !Number.isSafeInteger(index) || index < 0)) throw new Error("Invalid carried-forward motion selection.");
    const origin = await getOwned<OwnedPortableRow & { type: string; recordKind?: string }>(ctx, "meetings", followUp.sourceMeetingId, args.societyId);
    args = { ...args, recordKind: args.recordKind ?? meetingRecordKind(origin) };
    if (followUp.motionIndexes.length && (args.recordKind !== "minutes" || meetingRecordKind(origin) !== "minutes" || !sameMeetingBody(origin, args))) {
      throw new Error("Only formal meetings of the same body can carry forward motions.");
    }
    if (followUp.sourceMinutesId) {
      await requirePermissionPortable(ctx, args.societyId, "minutes:read");
      const source = await getOwned(ctx, "minutes", followUp.sourceMinutesId, args.societyId);
      if (String(source.meetingId) !== followUp.sourceMeetingId) throw new Error("The source minutes belong to a different meeting.");
    }
    if (followUp.motionIndexes.length) {
      if (!followUp.sourceMinutesId) throw new Error("Source minutes are required to carry forward motions.");
      await requirePermissionPortable(ctx, args.societyId, "motions:write");
    }
    // Convex serializes concurrent claims; PortableRuntime does so inside its
    // transaction too. The same request cannot create a second graph after a
    // lost acknowledgement. A key cannot be rebound to different inputs.
    const previous = await ctx.db.query("meetings")
      .withIndex("by_society_follow_up_request", (q) => q.eq("societyId", args.societyId).eq("followUpRequestId", followUp.requestId)).first();
    if (previous) {
      // Rows written before the digest receipt kept a JSON copy; compare either form.
      const sameRequest = typeof previous.followUpRequestDigest === "string"
        ? previous.followUpRequestDigest === await followUpRequestDigest(request)
        : typeof previous.followUpRequestJson === "string" && meetingFieldValuesMatch(JSON.parse(previous.followUpRequestJson), request);
      if (previous.followUpActorId !== actorUserId || !sameRequest) {
        throw new Error("This scheduling request was already used with different details. Review the existing meeting before starting another request.");
      }
      return String(previous._id);
    }
    if (followUp.sourceMinutesId && followUp.motionIndexes.length) {
      const source = await getOwned(ctx, "minutes", followUp.sourceMinutesId, args.societyId);
      const motions = await resolveMinutesMotions(ctx, source);
      const selected = followUpMotionSelection(motions, followUp.motionIndexes);
      if (followUp.motionIndexes.some((index) => isInCameraMotion(motions[index], inCameraFacts(source)))) {
        await requirePermissionPortable(ctx, args.societyId, IN_CAMERA_ACCESS_PERMISSION);
      }
      if (followUp.sourceMotionFingerprint !== await followUpMotionFingerprint(selected)) {
        throw new Error("The selected source motions changed. Reopen scheduling and review them; no meeting was created.");
      }
    }
  }
  await Promise.all([
    args.committeeId ? getOwned(ctx, "committees", args.committeeId, args.societyId) : Promise.resolve(),
    args.bylawRuleSetId ? getOwned(ctx, "bylawRuleSets", args.bylawRuleSetId, args.societyId) : Promise.resolve(),
    args.meetingTemplateId ? getOwned(ctx, "meetingTemplates", args.meetingTemplateId, args.societyId) : Promise.resolve(),
  ]);
  const rules = await bylawRuleSetForDate(ctx, args.societyId, args);
  // Bylaw rules on electronic participation govern meetings of the society's
  // bodies, not a staff check-in or a call with a partner.
  if (args.electronic && !rules.allowElectronicMeetings && !isWorkingMeeting(args.type)) {
    throw new Error(
      "Electronic participation is disabled by the bylaw rule set effective for this meeting date.",
    );
  }

  const snapshot = await buildQuorumSnapshot(ctx, {
    societyId: args.societyId,
    committeeId: args.committeeId,
    meeting: args,
    meetingType: args.type,
    quorumRequiredOverride: args.quorumRequired,
  });

  const template = args.meetingTemplateId
    ? await getOwned(ctx, "meetingTemplates", args.meetingTemplateId, args.societyId)
    : null;
  if (args.meetingTemplateId && !template) {
    throw new Error("Meeting template not found.");
  }
  if (template && template.societyId !== args.societyId) {
    throw new Error("Meeting template belongs to a different society.");
  }
  // A follow-up uses the explicit approval choice, never a second template adoption.
  const templateItems = template ? normalizeTemplateItems(template.items).filter(item =>
    !args.followUp || !isPreviousMinutesAdoptionItem(item)) : [];
  // Only formal minutes get motions. Notes and no-write-up meetings keep the
  // template's agenda topics (they group materials) and its snapshot; "Turn
  // notes into minutes" adds the motions from that snapshot later.
  const keepsMinutes = meetingRecordKind(args) === "minutes";
  // Resolved even without a template: the agendaJson path ("Schedule next
  // meeting") can also seed an adoption motion, and both need the previous
  // same-category meeting's minutes id.
  const { context: templateContext, previousMinutesId } = await buildTemplateContext(
    ctx,
    args.societyId,
    args.scheduledAt,
    args,
  );
  const templateMotions = template && keepsMinutes
    ? await buildTemplateMotions(ctx, templateItems, templateContext, args.societyId, previousMinutesId)
    : [];
  const templateSnapshotJson = template
    ? JSON.stringify({
        templateId: template._id,
        name: template.name,
        description: template.description,
        meetingType: template.meetingType,
        items: templateItems,
        capturedAtISO: new Date().toISOString(),
      })
    : undefined;

  const { agendaJson: _agendaJsonInput, followUp, ...meetingArgs } = args;
  const meetingId = await ctx.db.insert("meetings", {
    ...meetingArgs,
    ...(followUp ? { followUpRequestId: followUp.requestId, followUpActorId: actorUserId,
      followUpRequestDigest: await followUpRequestDigest(request), followUpSourceMeetingId: followUp.sourceMeetingId } : {}),
    sourceReviewedByUserId: args.sourceReviewedByUserId ? actorUserId : undefined,
    packageReviewedByUserId: args.packageReviewedByUserId ? actorUserId : undefined,
    templateSnapshotJson,
    bylawRuleSetId: args.bylawRuleSetId ?? snapshot.bylawRuleSetId,
    quorumRuleVersion: args.quorumRuleVersion ?? snapshot.quorumRuleVersion,
    quorumRuleEffectiveFromISO:
      args.quorumRuleEffectiveFromISO ??
      snapshot.quorumRuleEffectiveFromISO,
    quorumSourceLabel: args.quorumSourceLabel ?? snapshot.quorumSourceLabel,
    quorumRequired: args.quorumRequired ?? snapshot.quorumRequired,
    quorumComputedAtISO:
      args.quorumComputedAtISO ?? snapshot.quorumComputedAtISO,
  });
  const agendaJsonItems = (!templateItems.length || followUp) ? normalizeAgendaJsonItems(args.agendaJson) : [];
  if (followUp) {
    for (const item of agendaJsonItems) {
      if (!item.adoptsMinutesId && !isPreviousMinutesAdoptionItem(item)) continue;
      const origin = await getOwned<OwnedPortableRow & { type: string; recordKind?: string }>(ctx, "meetings", followUp.sourceMeetingId, args.societyId);
      const previous = followUp.sourceMinutesId && await getOwned(ctx, "minutes", followUp.sourceMinutesId, args.societyId);
      if (!keepsMinutes || !previous || item.adoptsMinutesId !== followUp.sourceMinutesId || previous.approvedAt || !summarizeMinutes(previous).started ||
        meetingRecordKind(origin) !== "minutes" || origin.status !== "Held" || !sameMeetingBody(origin, args) ||
        !(Date.parse(origin.scheduledAt) < Date.parse(args.scheduledAt))) {
        throw new Error("Review the previous meeting before scheduling an approval.");
      }
    }
  }
  await Promise.all(agendaJsonItems.flatMap((item) => [
    item.motionTemplateId
      ? getOwned(ctx, "motionTemplates", item.motionTemplateId, args.societyId)
      : Promise.resolve(),
    item.adoptsMinutesId
      ? getOwned(ctx, "minutes", item.adoptsMinutesId, args.societyId)
      : Promise.resolve(),
  ]));
  const initialAgendaItems = [...templateItems.map((item) => ({
    title: resolveTemplateText(item.title, templateContext),
    depth: item.depth,
    type: item.sectionType ?? inferAgendaSectionType(item.title),
    details: item.details ? resolveTemplateText(item.details, templateContext) : undefined,
    presenter: item.presenter || undefined,
    motionTemplateId: item.motionTemplateId,
    motionText: item.motionText ? resolveTemplateText(item.motionText, templateContext) : undefined,
  })), ...agendaJsonItems];
  if (templateItems.length > 0 || args.agendaJson) {
    const agendaId = await ctx.db.insert("agendas", {
      societyId: args.societyId,
      meetingId,
      title: `${args.title} agenda`,
      status: "Draft",
      createdAtISO: new Date().toISOString(),
      updatedAtISO: new Date().toISOString(),
    });
    for (let order = 0; order < initialAgendaItems.length; order++) {
      const item = initialAgendaItems[order];
      await ctx.db.insert("agendaItems", {
        societyId: args.societyId,
        agendaId,
        order,
        type: item.type ?? inferAgendaSectionType(item.title),
        title: item.title,
        depth: item.depth,
        details: item.details,
        presenter: item.presenter,
        motionTemplateId: item.motionTemplateId,
        motionText: item.motionText,
        createdAtISO: new Date().toISOString(),
      });
    }
  }
  // agendaJson items carrying motion text (e.g. the adoption-of-minutes item
  // seeded by "Schedule next meeting") become real motions immediately, same
  // as template items do — otherwise they'd only materialize on the first
  // agenda re-save. `adoptsMinutesId` may be supplied explicitly by the caller
  // or fall back to the resolved previous same-category meeting's minutes.
  const agendaJsonMotions = agendaJsonItems
    .map((item, index) => ({ item, index: index + templateItems.length }))
    .filter(({ item }) => String(item.motionText ?? "").trim())
    .map(({ item, index }) => {
      const motion: any = {
        text: String(item.motionText).trim(),
        outcome: "Pending",
        resolutionType: "Ordinary",
        sectionIndex: index,
        sectionTitle: item.title,
      };
      const adoptsId =
        item.adoptsMinutesId ??
        (previousMinutesId && isPreviousMinutesAdoptionItem({ title: item.title, motionText: item.motionText })
          ? previousMinutesId
          : undefined);
      if (adoptsId) motion.adoptsMinutesId = adoptsId;
      return motion;
    });
  // A roster or invitation is not evidence of presence. Preserve explicitly
  // recorded attendance only when recording a held meeting; scheduled meeting
  // invitees remain on the meeting row until attendance is actually recorded.
  const attendees = args.status === "Held" && Array.isArray(args.attendeeIds)
    ? [...new Set(args.attendeeIds.map(String))] : [];

  const quorumRequired = args.quorumRequired ?? snapshot.quorumRequired;
  // Motions are materialized into the table (Phase 4C — not stored on the minutes
  // row); reads resolve from motionIds.
  const scaffoldedMotions = !keepsMinutes ? [] : [...templateMotions, ...agendaJsonMotions];
  const minutesId = await ctx.db.insert("minutes", {
    societyId: args.societyId,
    meetingId,
    heldAt: args.scheduledAt,
    attendees,
    absent: [],
    quorumMet: false,
    quorumStatus: "not_recorded",
    quorumRequired: quorumRequired ?? undefined,
    bylawRuleSetId: args.bylawRuleSetId ?? snapshot.bylawRuleSetId,
    quorumRuleVersion: args.quorumRuleVersion ?? snapshot.quorumRuleVersion,
    quorumRuleEffectiveFromISO:
      args.quorumRuleEffectiveFromISO ??
      snapshot.quorumRuleEffectiveFromISO,
    quorumSourceLabel: args.quorumSourceLabel ?? snapshot.quorumSourceLabel,
    quorumComputedAtISO:
      args.quorumComputedAtISO ?? snapshot.quorumComputedAtISO,
    discussion: "",
    sections: initialAgendaItems.map(item => ({
      title: item.title,
      type: item.type ?? inferAgendaSectionType(item.title),
      presenter: item.presenter || undefined,
      discussion: item.details ?? "",
      decisions: [],
      actionItems: [],
      depth: item.depth,
    })),
    decisions: [],
    actionItems: [],
  });
  await ctx.db.patch(meetingId, { minutesId });
  if (scaffoldedMotions.length) {
    await syncMotionsForMinutes(ctx, {
      societyId: args.societyId,
      minutesId,
      meetingId,
      motions: scaffoldedMotions,
    });
  }
  if (followUp?.sourceMinutesId && followUp.motionIndexes.length) {
    // Deliberately inside this same transaction: failure rolls back the meeting,
    // minutes, agenda, seeded approval, and every carried-forward item together.
    await carryForwardToMeetingPortable(ctx, {
      meetingId, sourceMinutesId: followUp.sourceMinutesId,
      motionIndexes: [...new Set(followUp.motionIndexes)],
    });
  }
  return meetingId;
}

// Apply (or re-apply) a meeting template's agenda + minutes scaffolding onto an
// EXISTING meeting. create() only materializes a template at creation time, so a
// meeting made without one — or one that needs a different template — could
// never get the standardized agenda/section scaffolding. Safe by default:
// refuses to overwrite existing agenda items unless `replace` is set, and only
// fills minutes sections/motions when they are still empty (never clobbers
// recorded minutes) unless `replace` is set.
export async function applyTemplatePortable(
  ctx: PortableMutationCtx,
  { meetingId, meetingTemplateId, replace }: {
    meetingId: string;
    meetingTemplateId: string;
    replace?: boolean;
  },
) {
  const meeting = await requireOwnedRow(ctx, "meetings", meetingId);
  const societyId = String(meeting.societyId);
  const template = await getOwned(ctx, "meetingTemplates", meetingTemplateId, societyId);
  if (template.societyId !== meeting.societyId) {
    throw new Error("Meeting template belongs to a different society.");
  }

  const templateItems = normalizeTemplateItems(template.items);
  if (templateItems.length === 0) {
    throw new Error("This template has no agenda items to apply.");
  }
  const { context: templateContext, previousMinutesId } = await buildTemplateContext(
    ctx,
    meeting.societyId,
    meeting.scheduledAt,
    { ...meeting, type: meeting.type },
  );
  const formal = meetingRecordKind({ recordKind: meeting.recordKind }) === "minutes";
  const templateMotions = !formal ? [] : await buildTemplateMotions(
    ctx,
    templateItems,
    templateContext,
    societyId,
    previousMinutesId,
  );
  const now = new Date().toISOString();

  // Resolve (or create) the meeting's agenda.
  const agendas = await ctx.db
    .query("agendas")
    .withIndex("by_meeting", (q) => q.eq("meetingId", meetingId))
    .collect();
  agendas.sort((a, b) => String(a.createdAtISO).localeCompare(String(b.createdAtISO)));
  let agendaId = agendas[0]?._id;
  if (!agendaId) {
    agendaId = await ctx.db.insert("agendas", {
      societyId: meeting.societyId,
      meetingId,
      title: `${meeting.title} agenda`,
      status: "Draft",
      createdAtISO: now,
      updatedAtISO: now,
    });
  }

  // Guard existing agenda items.
  const existingItems = await ctx.db
    .query("agendaItems")
    .withIndex("by_agenda", (q) => q.eq("agendaId", agendaId))
    .collect();
  if (existingItems.length > 0) {
    if (!replace) {
      throw new Error(
        "This meeting already has agenda items. Re-apply with replace to overwrite them.",
      );
    }
    for (const it of existingItems) await ctx.db.delete(it._id);
  }

  const resolvedItems = templateItems.map((item) => ({
    title: resolveTemplateText(item.title, templateContext),
    depth: item.depth,
    type: item.sectionType ?? inferAgendaSectionType(item.title),
    details: item.details ? resolveTemplateText(item.details, templateContext) : undefined,
    presenter: item.presenter || undefined,
    motionTemplateId: item.motionTemplateId,
    motionText: item.motionText ? resolveTemplateText(item.motionText, templateContext) : undefined,
  }));
  for (let order = 0; order < resolvedItems.length; order++) {
    const item = resolvedItems[order];
    await ctx.db.insert("agendaItems", {
      societyId: meeting.societyId,
      agendaId,
      order,
      type: item.type,
      title: item.title,
      depth: item.depth,
      details: item.details,
      presenter: item.presenter,
      motionTemplateId: item.motionTemplateId,
      motionText: item.motionText,
      createdAtISO: now,
    });
  }

  // Scaffold minutes sections/motions, but never clobber recorded minutes
  // unless the caller explicitly asked to replace.
  let minutesScaffolded = false;
  if (formal && meeting.minutesId) {
    const minutes = await getOwned(ctx, "minutes", meeting.minutesId, societyId);
    const hasSections = Array.isArray(minutes?.sections) && minutes.sections.length > 0;
    // Read motions from the first-class table (Phase 2C) so this "don't clobber
    // recorded minutes" guard still detects motions once the embedded array is
    // dropped. No-op on data without motionIds (falls back to the embedded array).
    const hasMotions = (await resolveMinutesMotions(ctx, minutes)).length > 0;
    if (minutes && !minutes.approvedAt && !minutes.adoptedSnapshot && (replace || (!hasSections && !hasMotions))) {
      await ctx.db.patch(meeting.minutesId, {
        sections: templateItems.map((item) => ({
          title: resolveTemplateText(item.title, templateContext),
          type: item.sectionType ?? inferAgendaSectionType(item.title),
          presenter: item.presenter || undefined,
          discussion: item.details ? resolveTemplateText(item.details, templateContext) : "",
          decisions: [],
          actionItems: [],
          depth: item.depth,
        })),
      });
      // Materialize the scaffolded motions into the table (Phase 4C).
      if (templateMotions.length) {
        await syncMotionsForMinutes(ctx, {
          societyId: meeting.societyId,
          minutesId: meeting.minutesId,
          meetingId,
          motions: templateMotions,
        });
      }
      minutesScaffolded = true;
    }
  }

  const templateSnapshotJson = JSON.stringify({
    templateId: template._id,
    name: template.name,
    description: template.description,
    meetingType: template.meetingType,
    items: templateItems,
    capturedAtISO: now,
  });
  await ctx.db.patch(meetingId, { meetingTemplateId, templateSnapshotJson });

  return { agendaId, items: resolvedItems.length, minutesScaffolded };
}

export async function updatePortable(
  ctx: PortableMutationCtx,
  { id, patch, expected }: {
    id: string;
    expected?: MeetingExpectedFields;
    patch: {
      type?: string;
      committeeId?: string;
      title?: string;
      scheduledAt?: string;
      location?: string;
      electronic?: boolean;
      remoteUrl?: string;
      remoteMeetingId?: string;
      remotePasscode?: string;
      remoteInstructions?: string;
      noticeSentAt?: string;
      quorumRequired?: number;
      bylawRuleSetId?: string;
      quorumRuleVersion?: number;
      quorumRuleEffectiveFromISO?: string;
      quorumSourceLabel?: string;
      quorumComputedAtISO?: string;
      status?: string;
      attendeeIds?: string[];
      meetingTemplateId?: string;
      templateSnapshotJson?: string;
      minutesId?: string;
      sourceReviewStatus?: string;
      sourceReviewNotes?: string;
      sourceReviewedAtISO?: string;
      sourceReviewedByUserId?: string;
      packageReviewStatus?: string;
      packageReviewNotes?: string;
      packageReviewedAtISO?: string;
      packageReviewedByUserId?: string;
      notes?: string;
      clearNoticeSent?: boolean;
      clearCommitteeId?: boolean;
      scheduledAtPrecision?: string;
      localStartText?: string;
      localEndText?: string;
      timeZone?: string;
      hostBody?: string;
      externalOrganization?: string;
      sourceTitle?: string;
      special?: boolean;
      recordKind?: MeetingRecordKind;
      notesTemplate?: string;
      workingNotes?: string;
    };
  },
) {
  const authorizedRow = await requireOwnedRow(ctx, "meetings", id);
  assertMeetingFieldsUnchanged(authorizedRow, expected, "meeting");
  assertMeetingExtension({ ...authorizedRow, ...patch });
  if (patch.recordKind && patch.recordKind !== "minutes" && meetingRecordKind({ recordKind: authorizedRow.recordKind }) === "minutes") {
    const records = await ctx.db.query("minutes").withIndex("by_meeting", q => q.eq("meetingId", id)).collect();
    if (records.some(row => row.approvedAt)) throw new Error("Approved minutes must remain a formal record.");
  }
  const societyId = String(authorizedRow.societyId);
  await Promise.all([
    patch.committeeId ? getOwned(ctx, "committees", patch.committeeId, societyId) : Promise.resolve(),
    patch.bylawRuleSetId ? getOwned(ctx, "bylawRuleSets", patch.bylawRuleSetId, societyId) : Promise.resolve(),
    patch.meetingTemplateId ? getOwned(ctx, "meetingTemplates", patch.meetingTemplateId, societyId) : Promise.resolve(),
    patch.minutesId ? getOwned(ctx, "minutes", patch.minutesId, societyId) : Promise.resolve(),
  ]);
  const actorUserId = await principalUserId(ctx, societyId);
  const { clearNoticeSent, clearCommitteeId, ...rest } = patch;
  const next: Record<string, unknown> = { ...rest };
  if (rest.sourceReviewedByUserId) next.sourceReviewedByUserId = actorUserId;
  if (rest.packageReviewedByUserId) next.packageReviewedByUserId = actorUserId;
  if (clearNoticeSent) next.noticeSentAt = undefined;
  if (clearCommitteeId) next.committeeId = undefined;
  const existing = rest.scheduledAt !== undefined
    ? await getOwned(ctx, "meetings", id, societyId)
    : null;
  await ctx.db.patch(id, next);
  // Rescheduling: keep the auto-created minutes stub in step. Only touch
  // minutes whose heldAt still mirrors the old scheduledAt and that aren't
  // approved — a manually recorded or approved heldAt must never move.
  if (
    existing &&
    rest.scheduledAt &&
    rest.scheduledAt !== existing.scheduledAt
  ) {
    const minutesRows = await ctx.db
      .query("minutes")
      .withIndex("by_meeting", (q) => q.eq("meetingId", id))
      .collect();
    for (const row of minutesRows) {
      if (!row.approvedAt && row.heldAt === existing.scheduledAt) {
        await ctx.db.patch(row._id, { heldAt: rest.scheduledAt });
      }
    }
  }
  // Return only fields the editor compared, after applying normalized changes.
  // A later subscription may already include somebody else's edit and must
  // never become the baseline for this acknowledgement.
  return { expected: meetingExpectedFields({ ...authorizedRow, ...next }, Object.keys(expected ?? {})) };
}

/**
 * "Turn notes into minutes": the meeting now keeps formal minutes, and its
 * working notes seed the minutes discussion so nothing typed is lost. Creates
 * the minutes draft when there is none, the same empty skeleton the meeting
 * page bootstraps. Approved minutes are never touched. No AI runs here.
 */
export async function startMinutesFromNotesPortable(ctx: PortableMutationCtx, { id, selection }: { id: string; selection?: NotesTransfer }) {
  const meeting = await requireOwnedRow(ctx, "meetings", id);
  const societyId = String(meeting.societyId);
  await requirePermissionPortable(ctx, societyId, "minutes:write");
  await requirePermissionPortable(ctx, societyId, "meetings:write");
  const readable = await meetingForReader(ctx, meeting);
  const sourceNotes = String(readable.workingNotes ?? "").trim();
  const actions: NoteActionItem[] = readable.noteActionItems ?? [];
  const decisions: string[] = readable.notesDraft?.decisions ?? [];
  if (selection && selection.expected !== canonicalMeetingJson([sourceNotes, decisions, actions])) {
    throw new Error("The notes changed during review. Review the current version before continuing.");
  }
  const notes = selection?.includeDiscussion === false ? "" : sourceNotes;
  const minutesRows = await ctx.db
    .query("minutes")
    .withIndex("by_meeting", (q) => q.eq("meetingId", id))
    .collect();
  // The meeting page shows the first minutes row; seed that one.
  const existing = minutesRows[0];
  const locked = Boolean(existing?.approvedAt || existing?.adoptedSnapshot || Array.isArray(existing?.motionSnapshots));
  const merged = mergeMinutesNotes(existing, decisions.filter(value => !selection || selection.decisions.includes(value)),
    actions.filter(item => !selection || selection.actionIds.includes(item.id)));
  // Recurring motions skipped when the meeting was created as notes: only for
  // a draft that has none yet (never approved or adopted minutes).
  const motionsToSeed =
    locked || (await resolveMinutesMotions(ctx, existing)).length
      ? []
      : await deferredScaffoldMotions(ctx, meeting);
  let minutesId: string;
  let seeded = false;
  if (!existing) {
    const attendees = meeting.status === "Held" && Array.isArray(meeting.attendeeIds) ? meeting.attendeeIds.map(String) : [];
    minutesId = String(await createMinutesPortable(ctx, {
      societyId,
      meetingId: id,
      heldAt: meeting.scheduledAt,
      attendees,
      absent: [],
      quorumMet: false,
      quorumStatus: "not_recorded",
      discussion: notes,
      sections: [],
      motions: [],
      decisions: merged.decisions,
      actionItems: merged.actionItems,
    }));
    seeded = notes.length > 0 || merged.changed;
  } else {
    minutesId = String(existing._id);
    const discussion = discussionSeededWithNotes(existing.discussion, notes);
    if (!locked && (discussion !== null || merged.changed)) {
      await updateMinutesPortable(ctx, { id: minutesId, patch: {
        ...(discussion !== null ? { discussion } : {}),
        ...(merged.changed ? { decisions: merged.decisions, actionItems: merged.actionItems } : {}),
      } });
      seeded = true;
    }
  }
  if (motionsToSeed.length) {
    await syncMotionsForMinutes(ctx, { societyId, minutesId, meetingId: id, motions: motionsToSeed });
  }
  await ctx.db.patch(id, { recordKind: "minutes" });
  return { minutesId, seeded, approved: Boolean(existing?.approvedAt), motionsSeeded: motionsToSeed.length };
}

/**
 * The motions a notes or no-write-up meeting skipped at creation, built the
 * same way creation builds them for formal minutes: from the template snapshot
 * (`templateSnapshotJson`), or, for a meeting made without a template, from its
 * agenda items that carry motion text ("Schedule next meeting").
 */
async function deferredScaffoldMotions(ctx: PortableMutationCtx, meeting: any): Promise<any[]> {
  let items = normalizeTemplateItems(templateSnapshotItems(meeting.templateSnapshotJson));
  if (!items.length) {
    const agenda = await ctx.db
      .query("agendas")
      .withIndex("by_meeting", (q) => q.eq("meetingId", meeting._id))
      .first();
    const agendaItems = agenda
      ? await ctx.db.query("agendaItems").withIndex("by_agenda", (q) => q.eq("agendaId", agenda._id)).collect()
      : [];
    items = normalizeTemplateItems([...agendaItems].sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)));
  }
  if (!items.some((item) => item.motionTemplateId || item.motionText)) return [];
  const { context, previousMinutesId } = await buildTemplateContext(ctx, meeting.societyId, meeting.scheduledAt, meeting);
  return buildTemplateMotions(ctx, items, context, String(meeting.societyId), previousMinutesId);
}

function templateSnapshotItems(json: unknown): any[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

export async function markSourceReviewPortable(
  ctx: PortableMutationCtx,
  { id, status, notes, actingUserId }: {
    id: string;
    status: string;
    notes?: string;
    actingUserId?: string;
  },
) {
  const meeting = await requireOwnedRow(ctx, "meetings", id);
  const societyId = String(meeting.societyId);
  const actor = await requireSocietyMembership(ctx, societyId);
  if (actingUserId && actingUserId !== actor._id) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  const now = new Date().toISOString();
  const patch: any = {
    sourceReviewStatus: status,
    sourceReviewNotes: notes || undefined,
  };
  if (status === "source_reviewed") {
    patch.sourceReviewedAtISO = now;
    patch.sourceReviewedByUserId = actor._id;
  }
  await ctx.db.patch(id, patch);

  const minutes = await ctx.db
    .query("minutes")
    .withIndex("by_meeting", (q) => q.eq("meetingId", id))
    .first();
  if (minutes) {
    await ctx.db.patch(minutes._id, {
      sourceReviewStatus: status,
      sourceReviewNotes: notes || undefined,
      sourceReviewedAtISO: status === "source_reviewed" ? now : undefined,
      sourceReviewedByUserId: status === "source_reviewed" ? actor._id : undefined,
    });
  }

  await ctx.db.insert("activity", {
    societyId: meeting.societyId,
    actor: actor?.displayName ?? "You",
    entityType: "meeting",
    subjectId: id,
    // TODO(H0-flip): drop the legacy semantic mirror once all readers use subjectId indexes.
    entityId: id,
    action: "source-review",
    summary: `Marked source review ${status.replace(/_/g, " ")} for ${meeting.title}`,
    createdAtISO: now,
  });
}

export async function setPackageReviewStatusPortable(
  ctx: PortableMutationCtx,
  { id, status, notes, actingUserId }: {
    id: string;
    status: string;
    notes?: string;
    actingUserId?: string;
  },
) {
  const meeting = await requireOwnedRow(ctx, "meetings", id);
  const societyId = String(meeting.societyId);
  const actor = await requireSocietyMembership(ctx, societyId);
  if (actingUserId && actingUserId !== actor._id) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  const now = new Date().toISOString();
  const patch: any = {
    packageReviewStatus: status,
    packageReviewNotes: notes || undefined,
  };
  if (status === "ready" || status === "released") {
    patch.packageReviewedAtISO = now;
    patch.packageReviewedByUserId = actor._id;
  }
  await ctx.db.patch(id, patch);
  await ctx.db.insert("activity", {
    societyId: meeting.societyId,
    actor: actor?.displayName ?? "You",
    entityType: "meeting",
    subjectId: id,
    // TODO(H0-flip): drop the legacy semantic mirror once all readers use subjectId indexes.
    entityId: id,
    action: "package-review",
    summary: `Marked board package ${status.replace(/_/g, " ")} for ${meeting.title}`,
    createdAtISO: now,
  });
}

export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  await requireOwnedRow(ctx, "meetings", id);
  const minutesRows = await ctx.db
    .query("minutes")
    .withIndex("by_meeting", (q) => q.eq("meetingId", id))
    .collect();
  if (minutesRows.some((row) => row.approvedAt || row.adoptedSnapshot || Array.isArray(row.motionSnapshots))) {
    throw new Error("This meeting has approved minutes. Use the minutes amendment process before removing its meeting record.");
  }
  // Cascade to the scaffolding created alongside the meeting so deletes don't
  // leave orphan minutes/agendas that render as broken links elsewhere.
  const agendas = await ctx.db
    .query("agendas")
    .withIndex("by_meeting", (q) => q.eq("meetingId", id))
    .collect();
  for (const agenda of agendas) {
    const items = await ctx.db
      .query("agendaItems")
      .withIndex("by_agenda", (q) => q.eq("agendaId", agenda._id))
      .collect();
    for (const item of items) await ctx.db.delete(item._id);
    await ctx.db.delete(agenda._id);
  }
  for (const row of minutesRows) await ctx.db.delete(row._id);
  await ctx.db.delete(id);
}

export async function backfillQuorumSnapshotPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const meeting = await requireOwnedRow(ctx, "meetings", id);
  const snapshot = await buildQuorumSnapshot(ctx, {
    societyId: String(meeting.societyId),
    meeting: { scheduledAt: meeting.scheduledAt, scheduledAtPrecision: meeting.scheduledAtPrecision, timeZone: meeting.timeZone },
    meetingType: meeting.type,
    committeeId: meeting.committeeId,
    quorumRequiredOverride: meeting.quorumRequired,
  });
  const patch: any = {};
  if (meeting.quorumRequired == null && snapshot.quorumRequired != null) {
    patch.quorumRequired = snapshot.quorumRequired;
  }
  if (!meeting.bylawRuleSetId && snapshot.bylawRuleSetId) {
    patch.bylawRuleSetId = snapshot.bylawRuleSetId;
  }
  if (meeting.quorumRuleVersion == null && snapshot.quorumRuleVersion != null) {
    patch.quorumRuleVersion = snapshot.quorumRuleVersion;
  }
  if (!meeting.quorumRuleEffectiveFromISO && snapshot.quorumRuleEffectiveFromISO) {
    patch.quorumRuleEffectiveFromISO = snapshot.quorumRuleEffectiveFromISO;
  }
  if (!meeting.quorumSourceLabel) {
    patch.quorumSourceLabel = snapshot.quorumSourceLabel;
  }
  if (!meeting.quorumComputedAtISO) {
    patch.quorumComputedAtISO = snapshot.quorumComputedAtISO;
  }
  if (Object.keys(patch).length > 0) {
    await ctx.db.patch(id, patch);
  }
  return { patched: Object.keys(patch) };
}
