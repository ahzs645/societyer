import { Link } from "react-router-dom";
import { formatClock } from "../../../../shared/ai/notesDraft";
import { canonicalMeetingJson } from "../../../../shared/meetingConcurrency";
import type { NoteActionItem, NotesTransfer } from "../../../../shared/meetingNoteActions";
import { notesTranscriptSearch } from "../transcript/transcriptQuote";

export function minutesSelection(notes = "", decisions: string[] = [], actions: NoteActionItem[] = []): NotesTransfer {
  return { includeDiscussion: true, decisions, actionIds: actions.map(item => item.id),
    expected: canonicalMeetingJson([notes.trim(), decisions, actions]) };
}

export function MinutesTransferFields({ meetingId, notes = "", decisions = [], actionItems = [], discussion,
  review, setReview, canReadTranscript }: {
  meetingId: string;
  notes?: string;
  decisions?: string[];
  actionItems?: NoteActionItem[];
  discussion?: string;
  review: NotesTransfer;
  setReview: (value: NotesTransfer) => void;
  canReadTranscript: boolean;
}) {
  return <div className="meeting-choices">
    <p>Choose what to add to the draft. Existing content and linked tasks stay in place. Private notes stay private.</p>
    {discussion?.trim() && <details><summary>Current minutes discussion</summary><pre>{discussion}</pre></details>}
    {notes.trim() && <label><input type="checkbox" checked={review.includeDiscussion} onChange={() => setReview({ ...review, includeDiscussion: !review.includeDiscussion })} /> Team notes as discussion</label>}
    {notes.trim() && <pre>{notes}</pre>}
    {decisions.length > 0 && <strong>Proposed decisions</strong>}
    {decisions.map((value, index) => <label key={index}><input type="checkbox" checked={review.decisions.includes(value)}
      onChange={event => setReview({ ...review, decisions: event.target.checked ? [...review.decisions, value] : review.decisions.filter(item => item !== value) })} />{value}</label>)}
    {actionItems.length > 0 && <strong>Action items</strong>}
    {actionItems.map(item => <div key={item.id}><label><input type="checkbox" checked={review.actionIds.includes(item.id)}
      onChange={event => setReview({ ...review, actionIds: event.target.checked ? [...review.actionIds, item.id] : review.actionIds.filter(id => id !== item.id) })} />
      {[item.text, item.assignee, item.dueDate, item.taskId && "Linked task"].filter(Boolean).join(" · ")}</label>
      {item.transcriptRef && canReadTranscript && <Link target="_blank" rel="noopener" to={{ pathname: `/app/meetings/${meetingId}`, search: notesTranscriptSearch("", item.transcriptRef.startSec) }}>Check transcript at {formatClock(item.transcriptRef.startSec)}</Link>}</div>)}
  </div>;
}
