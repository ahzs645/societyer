/**
 * Overview line for a meeting that keeps no write-up (`recordKind:
 * "meeting"`): an unobtrusive way to start notes or formal minutes later.
 */
import { useState } from "react";
import { Modal } from "@/components/Modal";
import { MinutesTransferFields, minutesSelection } from "./MinutesTransferFields";
import type { NoteActionItem, NotesTransfer } from "../../../../shared/meetingNoteActions";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useToast } from "@/components/Toast";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";

export function MeetingRecordKindPrompt({
  meetingId, notes, decisions, actionItems, discussion, canReadTranscript,
  canWrite,
  canStartMinutes,
  onSwitched,
}: {
  meetingId: Id<"meetings">;
  notes?: string;
  decisions?: string[];
  actionItems?: NoteActionItem[];
  discussion?: string;
  canReadTranscript: boolean;
  /** meetings:write */
  canWrite: boolean;
  /** meetings:write and minutes:write */
  canStartMinutes: boolean;
  onSwitched: (tab: "notes" | "minutes") => void;
}) {
  const toast = useToast();
  const update = usePermissionedMutation(api.meetings.update, canWrite);
  const startMinutesFromNotes = usePermissionedMutation(api.meetings.startMinutesFromNotes, canStartMinutes);
  const [review, setReview] = useState<NotesTransfer | null>(null);
  const [busy, setBusy] = useState(false);

  const switchTo = async (kind: "notes" | "minutes") => {
    if (!canWrite || busy || (kind === "minutes" && !canStartMinutes)) return;
    if (kind === "minutes" && !review && (notes?.trim() || decisions?.length || actionItems?.length)) {
      setReview(minutesSelection(notes, decisions, actionItems));
      return;
    }
    setBusy(true);
    try {
      // Notes kept earlier (before this meeting dropped its write-up) go into the
      // minutes draft, and the template's recurring motions are added.
      if (kind === "minutes" && canStartMinutes) {
        await startMinutesFromNotes({ id: meetingId, selection: review ?? minutesSelection() });
      } else {
        await update({ id: meetingId, patch: { recordKind: kind } });
      }
      onSwitched(kind);
    } catch (error) {
      toast.error("Could not change what this meeting keeps", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="record-kind-prompt">
      {review && <Modal open title="Review saved notes" onClose={() => { if (!busy) setReview(null); }} footer={<>
        <button className="btn" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        <button className="btn btn--accent" disabled={busy} onClick={() => void switchTo("minutes")}>Start minutes</button>
      </>}>
        <MinutesTransferFields meetingId={meetingId} notes={notes} decisions={decisions} actionItems={actionItems}
          discussion={discussion} review={review} setReview={setReview} canReadTranscript={canReadTranscript} />
      </Modal>}
      <span className="record-kind-prompt__text">This meeting keeps no write-up.</span>
      {canWrite && (
        <span className="record-kind-prompt__actions">
          <button type="button" className="btn-action" onClick={() => { void switchTo("notes"); }} disabled={busy}>
            Add notes
          </button>
          {canStartMinutes && <button type="button" className="btn-action" onClick={() => { void switchTo("minutes"); }} disabled={busy}>
            Start minutes
          </button>}
        </span>
      )}
    </div>
  );
}
