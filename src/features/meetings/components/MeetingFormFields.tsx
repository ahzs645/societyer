import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { NOTES_DRAFT_TEMPLATES } from "../../../../shared/ai/notesDraft";
/**
 * Meeting create/edit form — the fields, the derived scheduling data, and the
 * default-draft factory, extracted from MeetingsPage so the same form can be
 * reused by the page Drawer and the global "Create meeting" popup
 * (MeetingCreateModal).
 */
import { isWorkingMeeting } from "../../../../shared/meetingBody";
import { MEETING_STATUS_OPTIONS } from "../../../../shared/meetingStatus";
import { bodyPatchForValue, bodyValueForMeeting, meetingBodyOptions } from "../../../../shared/meetingBodyPicker";
import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Field } from "@/components/ui";
import { Select } from "@/components/Select";
import { DateTimeInput } from "@/components/DateTimeInput";
import { Checkbox, Toggle } from "@/components/Controls";
import { NameAutocomplete } from "@/components/NameAutocomplete";
import { MarkdownEditor } from "@/components/MarkdownEditor";
import { AlertTriangle, BookMarked } from "lucide-react";
import { formatDateTime, toDateTimeLocalValue } from "@/lib/format";
import { usePermissions } from "@/hooks/usePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { useBylawRules } from "@/hooks/useBylawRules";
import { useSociety } from "@/hooks/useSociety";
import { organizationVocabulary } from "@/lib/organizationVocabulary";
import { daysUntil, isGeneralMeeting, meetingScheduleConflicts, meetsNominalNoticeWindow, noticeWindowLabel, defaultNewMeetingStart } from "../lib/noticeWindow";
import { NOTICE_CALENDAR_REVIEW_CAVEAT } from "../../../../shared/legalMeetingNotice";
import { useHiddenSuggestions, looksLikeLink } from "@/lib/hiddenSuggestions";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { formatMeetingDate } from "../../../../shared/meetingDates";
import { suggestedMeetingTitle } from "../lib/meetingDetailHelpers";
import { defaultRecordKindForType, meetingRecordKind, type MeetingRecordKind } from "../../../../shared/meetingRecordKind";
import { MeetingRecordKindPicker } from "./MeetingRecordKindPicker";

export type MeetingDraft = {
  type: string;
  title: string;
  scheduledAt: string;
  location: string;
  electronic: boolean;
  quorumRequired: string;
  status: string;
  attendeeIds: string[];
  meetingTemplateId: string;
  committeeId: string;
  conflictAcknowledged: boolean;
  notes?: string;
  /** B8: a special meeting of the board or a committee. */
  special?: boolean;
  /** What the meeting keeps. Follows the body's default until picked. */
  recordKind?: MeetingRecordKind;
  notesTemplate?: string;
  /** Form-only: the user chose `recordKind`, so a body change keeps it. Strip before saving. */
  recordKindPicked?: boolean;
};

type BylawRules = ReturnType<typeof useBylawRules>["rules"];

export type MeetingFormData = {
  meetings: Doc<"meetings">[] | undefined;
  meetingTemplates: Doc<"meetingTemplates">[] | undefined;
  committees: Doc<"committees">[] | undefined;
  defaultTemplate: Doc<"meetingTemplates"> | undefined;
  rules: BylawRules;
  effectiveRules: BylawRules;
  noticeMinDays: number;
  noticeMaxDays: number;
  effectiveNoticeMinDays: number;
  effectiveNoticeMaxDays: number;
  recentLocations: string[];
  hideLocationSuggestion: (value: string) => void;
};

/**
 * Loads and derives everything the meeting form needs: the bylaw rule set (both
 * the current rules and the date-specific rules for the drafted meeting date),
 * templates, notice windows, and recent-location suggestions.
 */
export function useMeetingFormData(
  societyId: Id<"societies"> | undefined,
  scheduledAt?: string,
): MeetingFormData {
  const { can } = usePermissions();
  const canCreate = !!societyId && can("meetings:write");
  const { rules } = useBylawRules(!!societyId);
  const seedMeetingTemplates = usePermissionedMutation(api.meetingTemplates.seedDefaults, canCreate);
  const templateSeedRequested = useRef(false);
  const meetings = useQuery(api.meetings.list, societyId && can("meetings:read") ? { societyId } : "skip") as
    | Doc<"meetings">[]
    | undefined;
  const meetingTemplates = useQuery(
    api.meetingTemplates.list,
    societyId && can("meetings:read") ? { societyId } : "skip",
  ) as Doc<"meetingTemplates">[] | undefined;
  const committees = useQuery(
    api.committees.list,
    societyId && can("committees:read") ? { societyId } : "skip",
  ) as Doc<"committees">[] | undefined;
  const formRules = useQuery(
    api.bylawRules.getForDate,
    societyId && scheduledAt && can("documents:read") ? { societyId, dateISO: scheduledAt } : "skip",
  );
  useEffect(() => {
    if (!canCreate || !societyId || meetingTemplates === undefined || templateSeedRequested.current) return;
    const hasBoard = meetingTemplates.some((template) => template.meetingType === "Board");
    const hasAgm = meetingTemplates.some((template) => template.meetingType === "AGM");
    if (hasBoard && hasAgm) return;
    templateSeedRequested.current = true;
    void seedMeetingTemplates({ societyId }).catch(() => {
      templateSeedRequested.current = false;
    });
  }, [canCreate, meetingTemplates, seedMeetingTemplates, societyId]);
  const { hide: hideLocationSuggestion, isHidden: isHiddenLocation } =
    useHiddenSuggestions("meeting-location");

  const noticeMinDays = rules?.generalNoticeMinDays ?? 14;
  const noticeMaxDays = rules?.generalNoticeMaxDays ?? 60;
  const effectiveRules = (formRules ?? rules) as BylawRules;
  const effectiveNoticeMinDays = effectiveRules?.generalNoticeMinDays ?? noticeMinDays;
  const effectiveNoticeMaxDays = effectiveRules?.generalNoticeMaxDays ?? noticeMaxDays;

  const recentLocations = useMemo(() => {
    const sorted = (meetings ?? [])
      .filter((m) => m.location && m.location.trim())
      .sort((a, b) => (b.scheduledAt ?? "").localeCompare(a.scheduledAt ?? ""));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const m of sorted) {
      const loc = m.location!.trim();
      const key = loc.toLowerCase();
      if (seen.has(key)) continue;
      if (looksLikeLink(loc)) continue;
      if (isHiddenLocation(loc)) continue;
      seen.add(key);
      out.push(loc);
    }
    return out;
  }, [meetings, isHiddenLocation]);

  const defaultTemplate = meetingTemplatesForType(meetingTemplates, "Board").find((template) => template.isDefault) ??
    meetingTemplatesForType(meetingTemplates, "Board")[0];

  return {
    meetings,
    meetingTemplates,
    committees,
    defaultTemplate,
    rules,
    effectiveRules,
    noticeMinDays,
    noticeMaxDays,
    effectiveNoticeMinDays,
    effectiveNoticeMaxDays,
    recentLocations,
    hideLocationSuggestion,
  };
}

/**
 * A blank meeting draft that needs no loaded data — used to seed the form
 * synchronously (so a resizable dialog can measure its full height on open,
 * before rules/templates arrive). `makeMeetingDraft` refines it once data loads.
 */
export function blankMeetingDraft(overrides: Partial<MeetingDraft> = {}): MeetingDraft {
  const scheduled = new Date();
  scheduled.setDate(scheduled.getDate() + 14);
  return {
    type: "Board",
    title: "",
    scheduledAt: toDateTimeLocalValue(scheduled),
    location: "",
    electronic: false,
    quorumRequired: "",
    status: "Scheduled",
    attendeeIds: [],
    meetingTemplateId: "",
    committeeId: "",
    conflictAcknowledged: false,
    recordKind: defaultRecordKindForType(overrides.type ?? "Board"),
    ...overrides,
  };
}

/** Build a blank meeting draft for the "new meeting" flow, using the loaded
 * bylaw rules / default template. */
export function makeMeetingDraft(
  data: MeetingFormData,
  overrides: Partial<MeetingDraft> = {},
): MeetingDraft {
  const type = overrides.type ?? "Board";
  const template = meetingTemplatesForType(data.meetingTemplates, type).find((row) => row.isDefault) ??
    meetingTemplatesForType(data.meetingTemplates, type)[0];
  // A working meeting needs no notice: it is usually happening now.
  const scheduled = isWorkingMeeting(type)
    ? new Date(Math.floor(Date.now() / 900_000) * 900_000)
    : defaultNewMeetingStart(data.noticeMinDays + ((data.rules as any)?.noticeRequiresClearDays ? 1 : 0));
  return blankMeetingDraft({
    type,
    scheduledAt: toDateTimeLocalValue(scheduled),
    electronic: !!data.rules?.allowElectronicMeetings,
    meetingTemplateId: template?._id ? String(template._id) : "",
    ...overrides,
  });
}

/** Build the meeting draft for editing an existing meeting. */
export function meetingToDraft(meeting: Doc<"meetings">): MeetingDraft {
  return {
    type: meeting.type,
    title: meeting.title,
    scheduledAt: meeting.scheduledAt ? toDateTimeLocalValue(new Date(meeting.scheduledAt)) : "",
    location: meeting.location ?? "",
    electronic: !!meeting.electronic,
    quorumRequired: meeting.quorumRequired != null ? String(meeting.quorumRequired) : "",
    status: meeting.status,
    attendeeIds: meeting.attendeeIds ?? [],
    meetingTemplateId: meeting.meetingTemplateId ? String(meeting.meetingTemplateId) : "",
    committeeId: meeting.committeeId ? String(meeting.committeeId) : "",
    conflictAcknowledged: false,
    notes: meeting.notes ?? "",
    special: !!(meeting as any).special,
    recordKind: meetingRecordKind(meeting),
    recordKindPicked: true,
  };
}

export function meetingTemplatesForType(
  templates: Doc<"meetingTemplates">[] | undefined,
  type: string,
) {
  // Untyped templates are governance agendas; a working meeting only uses its own.
  if (isWorkingMeeting(type)) return (templates ?? []).filter((template) => isWorkingMeeting(template.meetingType));
  return (templates ?? []).filter((template) => !template.meetingType || template.meetingType === type);
}

export function numberOrUndefined(value: unknown) {
  if (value === "" || value == null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** What the chosen template brings. Only formal minutes get its recurring motions now. */
function templateSummary(template: Doc<"meetingTemplates"> | undefined, recordKind: MeetingRecordKind) {
  if (!template) return "Template details are loading.";
  const items = Array.isArray(template.items) ? template.items : [];
  const motionCount = items.filter((item) => item.motionTemplateId || item.motionText).length;
  const topics = `${items.length} agenda topic${items.length === 1 ? "" : "s"}`;
  if (recordKind !== "minutes") {
    return motionCount ? `${topics} · motions are added if you switch to minutes.` : `${topics}.`;
  }
  return `${topics}${
    motionCount ? `, ${motionCount} recurring motion${motionCount === 1 ? "" : "s"}` : ""
  }.`;
}

export function MeetingFormFields({
  value,
  onChange,
  data,
  editingId = null,
}: {
  value: MeetingDraft;
  onChange: (patch: Partial<MeetingDraft>) => void;
  data: MeetingFormData;
  /** Present when editing an existing meeting — hides create-only sections and
   * excludes the meeting itself from the conflict check. */
  editingId?: Id<"meetings"> | null;
}) {
  const {
    meetingTemplates,
    effectiveRules,
    effectiveNoticeMinDays,
    effectiveNoticeMaxDays,
    recentLocations,
    hideLocationSuggestion,
    meetings,
    committees,
  } = data;
  const advanced = useInterfaceMode() === "advanced";
  const availableTemplates = meetingTemplatesForType(meetingTemplates, value.type);
  const overlaps = meetingScheduleConflicts(meetings, value.scheduledAt, editingId);
  const corporate = organizationVocabulary(useSociety()).isCorporation;

  return (
    <div className="meeting-form">
      {!editingId && (daysUntil(value.scheduledAt) ?? 0) < 0 && (
        <div className="flag" role="status" style={{ marginBottom: 12 }}>
          <div>Past date. This meeting will be marked held without a notice check.</div>
        </div>
      )}
      {isGeneralMeeting(value.type) &&
      (daysUntil(value.scheduledAt) ?? 0) >= 0 &&
      !meetsNominalNoticeWindow(value.scheduledAt, effectiveNoticeMinDays, effectiveNoticeMaxDays, effectiveRules) ? (
        <div className="flag flag--warn" style={{ marginBottom: 12 }}>
          <AlertTriangle />
          <div>
            The proposed date is outside the nominal planning window if notice is given today:
            {" "}{noticeWindowLabel(effectiveNoticeMinDays, effectiveNoticeMaxDays, effectiveRules)}.
          </div>
        </div>
      ) : null}
      {isGeneralMeeting(value.type) && (
        <p className="muted" role="status" style={{ marginBottom: 12 }}>
          {NOTICE_CALENDAR_REVIEW_CAVEAT}
        </p>
      )}
      <Field label="Title" hint={editingId || !advanced ? undefined : "Leave blank to use the suggested title."}>
        <input
          className="input"
          value={value.title}
          placeholder={editingId ? undefined : suggestedMeetingTitle(value, committees) || undefined}
          onChange={(e) => onChange({ title: e.target.value })}
        />
      </Field>
      <div className="row" style={{ gap: 12 }}>
        <Field label="Body" hint={advanced ? "The meeting body sets the starting record type and agenda template." : undefined}>
          <Select
            value={bodyValueForMeeting({ type: value.type, committeeId: value.committeeId || null, special: value.special })}
            searchable
            aria-label="Meeting body"
            onChange={(v) => {
              const body = bodyPatchForValue(v);
              const templates = meetingTemplatesForType(meetingTemplates, body.type);
              const template = templates.find((row) => row.isDefault) ?? templates[0];
              onChange({
                type: body.type,
                committeeId: body.committeeId ?? "",
                special: body.special,
                meetingTemplateId: editingId ? value.meetingTemplateId : template ? String(template._id) : "",
                ...(editingId || value.recordKindPicked ? {} : { recordKind: defaultRecordKindForType(body.type) }),
              });
            }}
            options={meetingBodyOptions((committees ?? []).map((committee) => ({ _id: String(committee._id), name: committee.name, status: (committee as any).status })))
              .filter((option) => option.value !== "external")
              .map((option) => ({ value: option.value, label: meetingTypeLabel(option.value, option.label, corporate), hint: meetingBodyGroup(option.group, corporate) }))}
          />
        </Field>
        <Field label="Scheduled">
          <DateTimeInput
            value={value.scheduledAt}
            onChange={(v) => onChange({ scheduledAt: v, conflictAcknowledged: false })}
          />
        </Field>
      </div>
      <MeetingRecordKindPicker
        value={value.recordKind ?? defaultRecordKindForType(value.type)}
        onChange={(recordKind) => onChange({ recordKind, recordKindPicked: true })}
      />
      {!editingId && value.recordKind === "notes" && <Field label="Recap format" hint={advanced ? "You can change this format when reviewing AI notes." : undefined}>
        <Select value={value.notesTemplate ?? "general"} onChange={notesTemplate => onChange({ notesTemplate })}
          options={NOTES_DRAFT_TEMPLATES.map(item => ({ value: item.id, label: item.label }))} />
      </Field>}
      {!editingId && (advanced || availableTemplates.length > 0 || value.meetingTemplateId) && (
        <div className="meeting-template-picker">
          <Field label="Agenda template">
            <Select
              value={value.meetingTemplateId}
              onChange={(v) => onChange({ meetingTemplateId: v })}
              options={[
                { value: "", label: "Blank meeting" },
                ...availableTemplates.map((template) => ({
                  value: String(template._id),
                  label: `${template.name}${template.isDefault ? " (default)" : ""}`,
                })),
              ]}
            />
          </Field>
          {value.meetingTemplateId ? (
            <p className="meeting-template-picker__summary">
              <BookMarked size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
              {templateSummary(
                availableTemplates.find(
                  (template) => String(template._id) === value.meetingTemplateId,
                ),
                value.recordKind ?? defaultRecordKindForType(value.type),
              )}
            </p>
          ) : advanced && (
            <p className="meeting-template-picker__summary">You can add topics after saving.</p>
          )}
        </div>
      )}
      {editingId && (
        <Field label="Status">
          <Select
            value={value.status}
            onChange={(v) => onChange({ status: v })}
            options={MEETING_STATUS_OPTIONS}
          />
        </Field>
      )}
      <Field label="Venue / link">
        <NameAutocomplete
          value={value.location}
          onChange={(v) => onChange({ location: v })}
          options={recentLocations}
          onRemoveOption={hideLocationSuggestion}
          placeholder={value.electronic ? "Zoom, Teams, or join link…" : "Where is it being held?"}
          ariaLabel="Venue or join link"
        />
      </Field>
      {!isWorkingMeeting(value.type) && <Toggle
        checked={value.electronic}
        onChange={(v) => onChange({ electronic: v })}
        disabled={!effectiveRules?.allowElectronicMeetings}
        label="Electronic participation permitted"
      />}
      {!isWorkingMeeting(value.type) && <Field label="Quorum required">
        <input
          className="input"
          type="number"
          placeholder={
            (effectiveRules as any)?.quorumRequiresLegalRegister ? "Legal electorate review required" : effectiveRules?.quorumType === "fixed"
              ? String(effectiveRules?.quorumValue ?? "")
              : "Computed for AGM/SGM"
          }
          value={value.quorumRequired ?? ""}
          onChange={(e) => onChange({ quorumRequired: e.target.value })}
        />
      </Field>}
      <Field label="Preparation notes" hint="For organisers. Excluded from notes and minutes.">
        <MarkdownEditor
          rows={4}
          value={value.notes ?? ""}
          onChange={(markdown) => onChange({ notes: markdown })}
        />
      </Field>
      {value.type === "AGM" && (
        <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
          Reminder: AGM notice must be sent {effectiveNoticeMinDays}–{effectiveNoticeMaxDays} days
          in advance.
          {effectiveRules?.requireAgmFinancialStatements
            ? " Financial statements must be presented."
            : ""}
          {effectiveRules?.requireAgmElections
            ? " Elections are expected under the effective rule set."
            : ""}
        </div>
      )}
      {overlaps.length > 0 && (
          <div
            id={MEETING_CONFLICT_ID}
            style={{
              marginTop: 8,
              padding: 10,
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg-subtle)",
              fontSize: 13,
            }}
          >
            <AlertTriangle
              size={12}
              style={{ verticalAlign: -1, color: "var(--warn, #c78b00)", marginRight: 4 }}
            />
            <strong>Schedule conflict:</strong> {overlaps.length} other meeting
            {overlaps.length === 1 ? "" : "s"} within 2h of this time:
            <ul style={{ margin: "4px 0 0 20px" }}>
              {overlaps.map((m) => (
                <li key={m._id} className="muted">
                  {m.title} — {formatMeetingDate(m)}
                </li>
              ))}
            </ul>
            <div style={{ marginTop: 8 }}>
              <Checkbox
                checked={value.conflictAcknowledged}
                onChange={(conflictAcknowledged) => onChange({ conflictAcknowledged })}
                label="I reviewed this conflict and want to schedule anyway."
              />
            </div>
          </div>
      )}
    </div>
  );
}

const MEETING_CONFLICT_ID = "meeting-form-conflict";
export const MEETING_CONFLICT_NOTE_ID = "meeting-form-conflict-note";

/**
 * Sits beside the disabled Schedule button while a time conflict is not yet
 * acknowledged: says why, and takes the user to the acknowledgement, which can
 * be far up the form.
 */
export function MeetingConflictFooterNote({ count }: { count: number }) {
  if (!count) return null;
  const review = () => {
    const box = document.getElementById(MEETING_CONFLICT_ID);
    if (!box) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
    box.querySelector<HTMLInputElement>("input[type=checkbox]")?.focus({ preventScroll: true });
  };
  return (
    <span className="meeting-conflict-note" id={MEETING_CONFLICT_NOTE_ID} role="status">
      <AlertTriangle size={12} aria-hidden="true" />
      <span>
        Overlaps {count} other meeting{count === 1 ? "" : "s"}.{" "}
        <button type="button" className="link-button" onClick={review}>Review conflict</button>
      </span>
    </span>
  );
}

/** Stored bodies stay agm/sgm; corporations see shareholder-meeting labels. */
function meetingTypeLabel(value: string, label: string, corporate: boolean): string {
  if (!corporate) return label;
  if (value === "agm") return "Annual shareholder meeting (AGM)";
  if (value === "sgm") return "Special shareholder meeting (SGM)";
  return label;
}

function meetingBodyGroup(group: string, corporate: boolean): string {
  return corporate && group === "Members" ? "Shareholders" : group;
}
