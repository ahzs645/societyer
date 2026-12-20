import { Modal } from "@/components/Modal";
import type { NoteActionItem } from "../../../../shared/meetingNoteActions";
/**
 * "AI notes" on the Notes tab: the person's notes plus the transcript become
 * a summary, sections shaped by a template, decisions and open questions
 * (shared/ai/notesDraft.ts). Suggested action items land in the Action items
 * card below. The person's own notes are never changed, except when they
 * choose "Add to team notes".
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Bot, CheckCircle2, Copy, NotebookPen, Play, Quote, RefreshCw, Sparkles, Trash2, User } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Select } from "@/components/Select";
import { useConfirm } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { formatDateTime } from "@/lib/format";
import {
  NOTES_DRAFT_TEMPLATES,
  notesDraftMarkdown,
  notesDraftTemplate,
  isNotesDraftTemplateId,
  formatClock,
  type NotesDraftQuote,
  type NotesDraftTemplateId,
} from "../../../../shared/ai/notesDraft";
import { notesTranscriptSearch } from "../transcript/transcriptQuote";
import { ManualNotesDraftDialog } from "./ManualNotesDraftDialog";
import { isDraftCancelled, useDeviceDraftProgress, deviceDraftLabel } from "../deviceDraftProgress";
import { useNotesDraft, type NotesDraftMeeting } from "../useNotesDraft";
import type { Id } from "../../../../convex/_generated/dataModel";
import { NotesDraftSuggestions, SkillRosterDisclosure, type SpeakerSuggestion } from "./NotesDraftSuggestions";
import { DEVICE_AI_SETTINGS_HREF } from "../../../lib/localAi/useDeviceAi";

export type StoredNotesDraft = {
  template: string;
  summary: string;
  sections: { heading: string; points: string[] }[];
  decisions: string[];
  openQuestions: string[];
  quotes?: NotesDraftQuote[];
  generatedAtISO: string;
  generatedBy: string;
  usedNotes: boolean;
  usedTranscript: boolean;
  speakerSuggestions?: SpeakerSuggestion[];
};

export function MeetingNotesDraftCard({
  meeting,
  draft,
  notes, teamNotes, actions,
  transcriptRow,
  hasTranscript,
  canReadTranscript,
  canWrite,
  flushNotes,
  onAddToNotes,
  preferredTemplate,
  onOpenTranscript,
}: {
  meeting: NotesDraftMeeting & { societyId: Id<"societies"> };
  draft: StoredNotesDraft | undefined;
  /** The notes as currently typed. */
  notes: string;
  teamNotes: string;
  actions: NoteActionItem[];
  transcriptRow: unknown;
  hasTranscript: boolean;
  canReadTranscript: boolean;
  canWrite: boolean;
  /** Saves pending note edits first, so the server drafts from what is on screen. */
  flushNotes: () => Promise<unknown>;
  onAddToNotes: (markdown: string) => void;
  /** The template the notes were started from, for the first draft. */
  preferredTemplate?: NotesDraftTemplateId;
  /** The notes surface's Transcript view, where a recording or transcript is added. */
  onOpenTranscript?: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const notesDraft = useNotesDraft(canWrite);
  const discard = usePermissionedMutation(api.meetings.discardNotesDraft, canWrite);
  const progress = useDeviceDraftProgress(meeting._id);
  const [template, setTemplate] = useState<NotesDraftTemplateId>(
    isNotesDraftTemplateId(draft?.template) ? draft!.template : preferredTemplate ?? "general",
  );
  const templatePicked = useRef(false);
  useEffect(() => {
    if (!draft && preferredTemplate && !templatePicked.current) setTemplate(preferredTemplate);
  }, [draft, preferredTemplate]);
  // Follow the stored draft's template (another tab, or a draft saved after this mounted).
  useEffect(() => {
    if (isNotesDraftTemplateId(draft?.template)) setTemplate(draft.template);
  }, [draft?.template]);
  const [running, setRunning] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  // AI notes made from the transcript are only sent to people who may read it.
  const withheld = !draft && Boolean((meeting as { notesDraftWithheld?: boolean }).notesDraftWithheld);
  const hasNotes = notes.trim().length > 0;
  const canDraft = canWrite && !withheld && notesDraft.available && (hasNotes || (hasTranscript && canReadTranscript)) && !running;

  const runDraft = async () => {
    if (!canDraft) return;
    if (draft) {
      const ok = await confirm({
        title: "Replace the AI notes?",
        message: "The summary is redrafted. Action items you added, edited or turned into tasks are kept; untouched suggestions are replaced.",
        confirmLabel: "Redraft",
      });
      if (!ok) return;
    }
    setRunning(true);
    try {
      await flushNotes();
      const result = await notesDraft.run({ meeting, template, notes, transcriptRow });
      const added = result?.actionItemsAdded ?? 0;
      toast.success("Notes drafted.", added ? `${added} suggested action item${added === 1 ? "" : "s"} added below.` : undefined);
    } catch (error) {
      if (isDraftCancelled(error)) toast.info("Draft cancelled. Nothing was changed.");
      else toast.error("Could not draft the notes", error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };

  const markdown = draft ? notesDraftMarkdown(draft) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      toast.success("Copied as Markdown.");
    } catch {
      toast.error("Could not copy", "Your browser blocked the clipboard.");
    }
  };

  return (
    <section className="card meeting-ai-notes" aria-labelledby="meeting-ai-notes-title">
      <div className="card__head meeting-ai-notes__head">
        <h2 className="card__title" id="meeting-ai-notes-title">
          <Sparkles size={14} aria-hidden="true" /> AI notes
        </h2>
        {canWrite && !withheld && (
          <div className="meeting-ai-notes__controls">
            <div className="meeting-ai-notes__template">
              <Select
                aria-label="Notes template"
                value={template}
                onChange={(value) => {
                  templatePicked.current = true;
                  setTemplate(isNotesDraftTemplateId(value) ? value : "general");
                }}
                options={NOTES_DRAFT_TEMPLATES.map((entry) => ({ value: entry.id, label: entry.label, hint: entry.hint }))}
              />
            </div>
            <button type="button" className="btn-action btn-action--primary" onClick={() => { void runDraft(); }} disabled={!canDraft} title={!notesDraft.available ? notesDraft.unavailableReason : undefined}>
              {draft ? <RefreshCw size={12} aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />}
              {running ? (progress ? deviceDraftLabel(progress) : "Drafting…") : draft ? "Redraft" : "Draft notes"}
            </button>
            <button type="button" className="btn-action" onClick={() => setManualOpen(true)} disabled={running} title="Copy a prompt into ChatGPT, Claude or another AI, then paste back what it returns">
              <Bot size={12} aria-hidden="true" /> Use your own AI
            </button>
          </div>
        )}
        {manualOpen && (
          <ManualNotesDraftDialog
            open
            onClose={() => setManualOpen(false)}
            meetingId={meeting._id}
            template={template}
            notes={notes}
            transcriptRow={transcriptRow}
            canReadTranscript={canReadTranscript}
            hasDraft={Boolean(draft)}
            flushNotes={flushNotes}
          />
        )}
      </div>
      <div className="card__body meeting-ai-notes__body">
        {withheld && (
          <p className="muted">
            These AI notes require transcript access.
          </p>
        )}
        {canWrite && !draft && !withheld && (
          <p className="muted meeting-ai-notes__empty">
            {canReadTranscript && hasTranscript
              ? hasNotes ? "Uses team notes, shared notes and the transcript." : "Uses the transcript."
              : hasNotes ? "Uses team and shared notes." : "Add notes to start."}
            {canReadTranscript && !hasTranscript && onOpenTranscript && (
              <>
                {" "}
                <button type="button" className="text-link meeting-ai-notes__link" onClick={onOpenTranscript}>
                  Add a recording or transcript
                </button>
              </>
            )}
          </p>
        )}
        {canWrite && !withheld && !draft && !notesDraft.available && (
          <p className="muted meeting-ai-notes__empty">
            <span>
              No AI connected. Choose <strong>Use your own AI</strong> or{" "}
              <Link to={DEVICE_AI_SETTINGS_HREF}>set up on-device AI</Link>.
            </span>
          </p>
        )}
        {!canWrite && !draft && !withheld && <p className="muted">No AI notes yet.</p>}
        {draft && (
          <NotesDraftView
            draft={draft}
            canWrite={canWrite}
            onAddToNotes={() => setReviewOpen(true)}
            onCopy={() => { void copy(); }}
            suggestions={
              <NotesDraftSuggestions
                societyId={meeting.societyId}
                meetingId={meeting._id}
                speakers={draft.speakerSuggestions ?? []}
                transcript={transcriptRow as any}
                canWrite={canWrite}
                canNameSpeakers={canReadTranscript}
              />
            }
            onDiscard={async () => {
              const ok = await confirm({
                title: "Discard the AI notes?",
                message: "The draft and any suggested action items nobody has touched are removed. Your notes and tasks stay.",
                confirmLabel: "Discard",
                tone: "danger",
              });
              if (ok) await discard({ id: meeting._id });
            }}
          />
        )}
        {reviewOpen && draft && canWrite && <ReviewProposals key={draft.generatedAtISO} draft={draft} current={teamNotes}
          actions={actions} onClose={() => setReviewOpen(false)} onApply={text => { onAddToNotes(text); setReviewOpen(false); }} />}
        {canWrite && <SkillRosterDisclosure meetingId={meeting._id} />}
      </div>
    </section>
  );
}

function NotesDraftView({
  draft,
  canWrite,
  onAddToNotes,
  onCopy,
  onDiscard,
  suggestions,
}: {
  draft: StoredNotesDraft;
  canWrite: boolean;
  onAddToNotes: () => void;
  onCopy: () => void;
  suggestions?: ReactNode;
  onDiscard: () => Promise<void>;
}) {
  return (
    <article className="meeting-ai-notes__draft" aria-label="AI notes draft">
      {draft.summary && <p className="meeting-ai-notes__summary">{draft.summary}</p>}
      {draft.decisions.length > 0 && (
        <section className="meeting-ai-notes__decisions" aria-label="Decisions">
          <h3><CheckCircle2 size={13} aria-hidden="true" /> Decisions</h3>
          <ul>{draft.decisions.map((item, index) => <li key={`${index}-${item.slice(0, 24)}`}>{item}</li>)}</ul>
        </section>
      )}
      <DraftSections sections={draft.sections} />
      <DraftList heading="Open questions" items={draft.openQuestions} />
      <DraftQuotes quotes={draft.quotes ?? []} />
      {suggestions}
      <p className="meeting-ai-notes__meta">
        {notesDraftTemplate(draft.template).label} · drafted {formatDateTime(draft.generatedAtISO)} by {draft.generatedBy}
        {" · from "}
        {[draft.usedNotes ? "your notes" : "", draft.usedTranscript ? "the transcript" : ""].filter(Boolean).join(" and ") || "the meeting"}.
        {" "}Check it before you share it.
      </p>
      <div className="meeting-ai-notes__actions">
        {canWrite && (
          <button type="button" className="btn-action" onClick={onAddToNotes}>
            <NotebookPen size={12} aria-hidden="true" /> Add to team notes
          </button>
        )}
        <button type="button" className="btn-action" onClick={onCopy}>
          <Copy size={12} aria-hidden="true" /> Copy
        </button>
        {canWrite && (
          <button
            type="button"
            className="btn-action"
            onClick={() => { void onDiscard(); }}
          >
            <Trash2 size={12} aria-hidden="true" /> Discard
          </button>
        )}
      </div>
    </article>
  );
}

/** Words kept as said, each with who said it and a link to that moment in the transcript. */
function DraftQuotes({ quotes }: { quotes: readonly NotesDraftQuote[] }) {
  const location = useLocation();
  if (!quotes.length) return null;
  return (
    <section className="meeting-ai-notes__section meeting-ai-notes__quotes" aria-label="Key quotes">
      <h3><Quote size={12} aria-hidden="true" /> Key quotes</h3>
      {quotes.map((quote) => (
        <figure key={quote.text} className="meeting-ai-notes__quote">
          <blockquote>“{quote.text}”</blockquote>
          <figcaption className="notes-meta">
            {quote.speaker && <span className="notes-meta-item"><User size={12} aria-hidden="true" /> {quote.speaker}</span>}
            {quote.atSec !== undefined && (
              <Link
                className="notes-meta-item is-link"
                to={{ pathname: location.pathname, search: notesTranscriptSearch(location.search, quote.atSec) }}
                aria-label={`Open the transcript at ${formatClock(quote.atSec)}`}
              >
                <Play size={12} aria-hidden="true" /> {formatClock(quote.atSec)}
              </Link>
            )}
          </figcaption>
        </figure>
      ))}
    </section>
  );
}

/** Discussion topics: short ones in full; many points fold, the first topic open. */
function DraftSections({ sections }: { sections: ReadonlyArray<{ heading: string; points: string[] }> }) {
  const total = sections.reduce((sum, section) => sum + section.points.length, 0);
  if (total <= 10) return <>{sections.map((section) => <DraftList key={section.heading} heading={section.heading} items={section.points} />)}</>;
  return (
    <div className="meeting-ai-notes__topics">
      {sections.map((section, index) => (
        <details key={section.heading} className="meeting-ai-notes__topic" open={index === 0}>
          <summary><span>{section.heading}</span> <span className="muted">{section.points.length}</span></summary>
          <ul>{section.points.map((point, at) => <li key={`${at}-${point.slice(0, 24)}`}>{point}</li>)}</ul>
        </details>
      ))}
    </div>
  );
}

function DraftList({ heading, items }: { heading: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="meeting-ai-notes__section">
      <h3>{heading}</h3>
      <ul>
        {items.map((item, index) => <li key={`${index}-${item.slice(0, 24)}`}>{item}</li>)}
      </ul>
    </section>
  );
}

function ReviewProposals({ draft, current, actions, onClose, onApply }: {
  draft: StoredNotesDraft; current: string; actions: NoteActionItem[]; onClose: () => void; onApply: (markdown: string) => void;
}) {
  const location = useLocation();
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const pick = (key: string, text: string, seconds?: number) => <div key={key}>
    <label><input type="checkbox" checked={!excluded.has(key)} onChange={event => {
      const next = new Set(excluded);
      if (event.target.checked) next.delete(key); else next.add(key);
      setExcluded(next);
    }} />{text}</label>
    {seconds != null && <Link target="_blank" rel="noopener" to={{ pathname: location.pathname, search: notesTranscriptSearch(location.search, seconds) }}>
      Check at {formatClock(seconds)}
    </Link>}
  </div>;
  const chosen = notesDraftMarkdown({
    summary: excluded.has("summary") ? "" : draft.summary,
    sections: draft.sections.filter((_, i) => !excluded.has("s" + i)),
    decisions: draft.decisions.filter((_, i) => !excluded.has("d" + i)),
    openQuestions: draft.openQuestions.filter((_, i) => !excluded.has("q" + i)),
    quotes: draft.quotes?.filter((_, i) => !excluded.has("e" + i)),
    actionItems: actions.filter(item => !excluded.has(item.id)),
  });
  return <Modal open size="lg" title="Review proposed additions" onClose={onClose} footer={<>
    <button type="button" className="btn" onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn--accent" disabled={!chosen || current.includes(chosen)} onClick={() => onApply(chosen)}>Append selected</button>
  </>}>
    <p>Selected text goes below the existing notes. Tasks stay unchanged.</p>
    <div className="meeting-compare">
      <div className="meeting-choices"><strong>Current team notes</strong><pre>{current || "No team notes yet"}</pre></div>
      <div className="meeting-choices"><strong>Proposed text</strong>
        {draft.summary && pick("summary", draft.summary)}
        {draft.sections.map((section, i) => pick("s" + i, [section.heading, ...section.points].join(" · ")))}
        {!!draft.decisions.length && <strong>Decisions</strong>}
        {draft.decisions.map((text, i) => pick("d" + i, text))}
        {!!actions.length && <strong>Actions</strong>}
        {actions.map(item => pick(item.id, [item.text, item.assignee, item.dueDate].filter(Boolean).join(" · "), item.transcriptRef?.startSec))}
        {!!draft.openQuestions.length && <strong>Open questions</strong>}
        {draft.openQuestions.map((text, i) => pick("q" + i, text))}
        {!!draft.quotes?.length && <strong>Transcript evidence</strong>}
        {draft.quotes?.map((quote,i) => pick("e" + i, quote.text, quote.atSec))}
      </div>
    </div>
  </Modal>;
}
