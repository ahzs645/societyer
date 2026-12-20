import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { NOTES_DRAFT_TEMPLATES } from "../../../../shared/ai/notesDraft";
import { meetingRecordKind, MEETING_RECORD_KIND_OPTIONS, type MeetingRecordKind } from "../../../../shared/meetingRecordKind";
import { hasStartedMinutesDraft } from "../lib/meetingDetailHelpers";
import { followUpMotionFingerprint, followUpMotionSelection } from "../../../../shared/followUpScheduling";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { formatMeetingDate } from "../../../../shared/meetingDates";
import { Modal } from "../../../components/Modal";
import { Field } from "../../../components/ui";
import { DateTimeInput } from "../../../components/DateTimeInput";
import { useToast } from "../../../components/Toast";
import { usePermissionedMutation } from "../../../hooks/usePermissionedMutation";
import { toDateTimeLocalValue } from "../../../lib/format";
import { useMeetingFormDraft } from "../useMeetingFormDraft";
import { MeetingDraftRecovery } from "../useMeetingDraft";
import { useDirtyCloseGuard } from "../lib/useDirtyCloseGuard";

type Draft = {
  notesTemplate?: string; recordKind?: MeetingRecordKind; approvePrevious?: boolean; reuseTemplate?: boolean;
  title: string; type: string; scheduledAt: string; location: string; carryForward: boolean;
  requestId: string; sourceMeetingId: string; sourceMinutesId?: string; motionIndexes: number[];
  electronic: boolean; agendaJson: string;
  sourceMotions: ReturnType<typeof followUpMotionSelection>;
};
function validDraft(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const row = value as Draft;
  return ["title", "type", "scheduledAt", "location", "requestId", "sourceMeetingId", "agendaJson"].every((key) => typeof row[key as keyof Draft] === "string")
    && typeof row.carryForward === "boolean" && typeof row.electronic === "boolean"
    && (row.sourceMinutesId === undefined || typeof row.sourceMinutesId === "string")
    && Array.isArray(row.sourceMotions)
    && Array.isArray(row.motionIndexes) && row.motionIndexes.every((index) => Number.isSafeInteger(index) && index >= 0);
}

/** One mutation and one durable request ID, including after reload or an ambiguous response. */
export function ScheduleNextMeetingModal({ societyId, meeting, minutes, sourceMotions, motionIndexes, canSchedule, canCarry, onClose }: {
  societyId: Id<"societies">; meeting: any; minutes: any; sourceMotions: readonly any[]; motionIndexes: number[];
  canSchedule: boolean; canCarry: boolean; onClose: () => void;
}) {
  const advanced = useInterfaceMode() === "advanced";
  const formal = meetingRecordKind(meeting) === "minutes";
  const canApprovePrevious = formal && canCarry && meeting.status === "Held" && !!minutes && !minutes.approvedAt && hasStartedMinutesDraft(minutes);
  const create = usePermissionedMutation(api.meetings.create, canSchedule);
  const toast = useToast();
  const navigate = useNavigate();
  const form = useMeetingFormDraft<Draft, null>("next-meeting", validDraft, (value): value is null => value === null);
  const controller = form.controller;
  const draft = form.value;
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    if (controller.getSnapshot()) return;
    controller.begin({
      title: meeting.title, type: meeting.type, recordKind: meetingRecordKind(meeting),
      notesTemplate: meeting.notesDraft?.template ?? meeting.notesTemplate ?? "general",
      approvePrevious: false, reuseTemplate: !!meeting.meetingTemplateId,
      scheduledAt: minutes?.nextMeetingAt ? toDateTimeLocalValue(new Date(minutes.nextMeetingAt)) : toDateTimeLocalValue(new Date(Date.now() + 28 * 864e5)),
      location: minutes?.nextMeetingLocation ?? meeting.location ?? "",
      carryForward: formal && canCarry && motionIndexes.length > 0,
      requestId: crypto.randomUUID(), sourceMeetingId: String(meeting._id),
      sourceMinutesId: minutes?._id ? String(minutes._id) : undefined,
      motionIndexes, sourceMotions: followUpMotionSelection(sourceMotions, motionIndexes), electronic: !!meeting.electronic,
      agendaJson: JSON.stringify([{
        title: `Approval of minutes — ${meeting.title}`, type: "motion",
        motionText: `BE IT RESOLVED THAT the minutes of ${meeting.title} held ${formatMeetingDate(meeting, { withTime: false })} be approved as circulated.`,
        adoptsMinutesId: minutes?._id ? String(minutes._id) : undefined,
      }]),
    }, null);
    // Only opening this editor seeds a draft. Live query refreshes never replace typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller]);
  const close = useDirtyCloseGuard(controller.dirty(), () => { controller.discard(); onClose(); }, "next-meeting details");
  const guardedClose = () => { if (!inFlight.current) void close(); };
  const patch = (changes: Partial<Draft>) => controller.change((current) => ({ ...current, ...changes }));
  const save = async () => {
    const snapshot = controller.getSnapshot();
    if (!snapshot || !canSchedule || inFlight.current) return;
    const value = snapshot.value;
    if (!value.title.trim() || !value.scheduledAt || !Number.isFinite(new Date(value.scheduledAt).getTime())) { toast.error("Enter a title and valid meeting date."); return; }
    const recordKind = value.recordKind ?? meetingRecordKind(meeting);
    const carry = formal && recordKind === "minutes" && value.carryForward;
    const approve = recordKind === "minutes" && canApprovePrevious && value.approvePrevious;
    if (carry && !canCarry) { toast.error("Motion editing permission is required to carry forward business."); return; }
    if (value.sourceMeetingId !== String(meeting._id)) { toast.error("This draft belongs to a different source meeting."); return; }
    inFlight.current = true; setBusy(true);
    try {
      // Persist the request even when no field has changed from its defaults.
      // Do not start a write that would lose its replay key if this tab closes.
      controller.restore({ ...snapshot, requiresSave: true });
      if (!form.recovery.journal?.getSnapshot().savedOnDevice) throw new Error("Could not save scheduling recovery on this device. No meeting was created.");
      const submitted = controller.capture();
      if (!submitted) return;
      const id = await create({
        societyId, title: value.title.trim(), type: meeting.type, recordKind,
        notesTemplate: recordKind === "notes" ? value.notesTemplate : undefined,
        committeeId: meeting.committeeId, special: meeting.special, hostBody: meeting.hostBody,
        externalOrganization: meeting.externalOrganization, timeZone: meeting.timeZone,
        meetingTemplateId: value.reuseTemplate ? meeting.meetingTemplateId : undefined,
        remoteUrl: meeting.remoteUrl, scheduledAt: value.scheduledAt,
        location: value.location.trim() || undefined, electronic: value.electronic, status: "Scheduled", attendeeIds: [], agendaJson: approve ? value.agendaJson : undefined,
        followUp: { requestId: value.requestId, sourceMeetingId: value.sourceMeetingId as Id<"meetings">,
          sourceMinutesId: carry || approve ? value.sourceMinutesId as Id<"minutes"> : undefined,
          motionIndexes: carry ? value.motionIndexes : [],
          sourceMotionFingerprint: carry ? await followUpMotionFingerprint(value.sourceMotions) : undefined,
        },
      });
      if (!controller.isCurrent(submitted)) { controller.complete(submitted, null); return; }
      if (controller.complete(submitted, null)) {
        toast.success("Next meeting scheduled", "Your meeting and selected agenda items were saved together.");
        onClose(); navigate(`/app/meetings/${id}`);
      }
    } catch (error) {
      if (form.recovery.journal?.isActive()) toast.error("Next meeting was not confirmed", `${error instanceof Error ? error.message : "Please try again."} Your draft and retry key are kept.`);
    } finally { inFlight.current = false; setBusy(false); }
  };
  return <Modal open onClose={guardedClose} title="Schedule next meeting" size="md" footer={<>
    <button type="button" className="btn" disabled={busy} onClick={guardedClose}>Cancel</button>
    <button type="button" className="btn btn--accent" disabled={!canSchedule || busy || !draft?.title.trim()} onClick={() => void save()}>{busy ? "Scheduling…" : "Schedule meeting"}</button>
  </>}>
    <MeetingDraftRecovery draft={form.recovery} label="next-meeting" disabled={controller.dirty() || busy || !canSchedule} onRestore={controller.restore} />
    <p className="muted">{meeting.type} · Same host{meeting.committeeId ? " and committee" : ""}{meeting.remoteUrl ? " · Same meeting link" : ""} · No invitations will be sent</p>
    {draft && <fieldset disabled={busy || !canSchedule} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <Field label="Meeting title"><input className="input" value={draft.title} onChange={(event) => patch({ title: event.target.value })} /></Field>
      <Field label="Record"><select className="input" value={draft.recordKind ?? meetingRecordKind(meeting)} onChange={event => patch({ recordKind: event.target.value as MeetingRecordKind })}>
        {MEETING_RECORD_KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></Field>
      {draft.recordKind === "notes" && <Field label="Recap format" hint={advanced ? "Applies to the follow-up. Earlier notes stay unchanged." : undefined}>
        <select className="input" value={draft.notesTemplate ?? "general"} onChange={event => patch({ notesTemplate: event.target.value })}>
          {NOTES_DRAFT_TEMPLATES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </Field>}
      {meeting.meetingTemplateId && <label className="checkbox"><input type="checkbox" checked={!!draft.reuseTemplate} onChange={event => patch({ reuseTemplate: event.target.checked })} />Reuse the agenda template</label>}
      {canApprovePrevious && draft.recordKind === "minutes" && <label className="checkbox"><input type="checkbox" checked={!!draft.approvePrevious} onChange={event => patch({ approvePrevious: event.target.checked })} />Add a motion to approve the previous minutes</label>}
      <Field label="Date & time"><DateTimeInput value={draft.scheduledAt} onChange={(scheduledAt) => patch({ scheduledAt })} /></Field>
      <Field label="Location"><input className="input" value={draft.location} placeholder="Venue or join link" onChange={(event) => patch({ location: event.target.value })} /></Field>
      {formal && draft.recordKind === "minutes" && draft.motionIndexes.length > 0 && <label className="checkbox"><input type="checkbox" checked={draft.carryForward} disabled={!canCarry} onChange={(event) => patch({ carryForward: event.target.checked })} />
        Carry forward {draft.motionIndexes.length} tabled/deferred motions onto the agenda and motion backlog
      </label>}
    </fieldset>}
  </Modal>;
}
