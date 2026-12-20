import { Segmented } from "@/components/primitives";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { useState } from "react";
import { Copy, Download, Printer } from "lucide-react";
import { useToast } from "@/components/Toast";
import { triggerBlobDownload } from "@/lib/zip";
import { printPdfDocument } from "@/lib/pdf";
import { escapeHtml } from "@/lib/html";
import { notesExportFileName, notesRecapText, type NotesExportInput } from "../../../../shared/meetingNotesExport";

export function RecapPanel({ input, canExport, canReadTranscript, version, onReview }: {
  input: NotesExportInput; canExport: boolean; canReadTranscript: boolean; version?: string; onReview: () => void;
}) {
  const advanced = useInterfaceMode() === "advanced";
  const toast = useToast();
  const [internal, setInternal] = useState(false);
  const [sections, setSections] = useState({ summary: true, decisions: true, actions: true, questions: true, notes: false, transcript: false });
  const { draft, meeting } = input;
  const body = notesRecapText({
    meeting,
    draft: draft && { ...draft, summary: sections.summary ? draft.summary : "", decisions: sections.decisions ? draft.decisions : [],
      openQuestions: sections.questions ? draft.openQuestions : [] },
    actionItems: sections.actions ? input.actionItems : [],
  });
  const text = [
    body,
    internal && sections.notes && input.notes && "Team and shared notes\n" + input.notes,
    internal && sections.transcript && canReadTranscript && input.transcript && "Transcript\n" + input.transcript,
  ].filter(Boolean).join("\n\n");
  const disabled = !canExport || text === notesRecapText({ meeting });
  const labels = { summary: "Summary", decisions: "Decisions", actions: "Open actions", questions: "Open questions", notes: "Team and shared notes", transcript: "Transcript" };
  return <div className="meeting-export-layout">
    <section className="card meeting-share-panel"><div className="card__head"><h2 className="card__title">Prepare recap</h2></div>
      <div className="card__body meeting-choices meeting-share-fields">
        <div className="copy-audience">
          <span className="field__label">Audience</span>
          <Segmented<"participants" | "internal">
            aria-label="Recap audience"
            value={internal ? "internal" : "participants"}
            items={[{ id: "participants", label: "Participants" }, { id: "internal", label: "Internal" }]}
            onChange={audience => {
              setInternal(audience === "internal");
              if (audience === "participants") setSections({ ...sections, notes: false, transcript: false });
            }}
          />
        </div>
        {(Object.keys(labels) as Array<keyof typeof labels>).map(key => {
          if ((key === "notes" || key === "transcript") && !internal) return null;
          const available = { summary: draft?.summary, decisions: draft?.decisions.length, actions: input.actionItems?.some(item => !item.done && !["completed","cancelled"].includes(item.status ?? "")),
            questions: draft?.openQuestions.length, notes: input.notes?.trim(), transcript: canReadTranscript && input.transcript }[key];
          if (!advanced && !available) return null;
          return <label key={key}><input type="checkbox" disabled={!available} checked={!!available && sections[key]}
            onChange={event => setSections({ ...sections, [key]: event.target.checked })}/>{labels[key]}</label>;
        })}
        <small>Private notes excluded. Nothing is sent. Review names and wording before sharing.</small>
        <button className="btn" onClick={onReview}>Review notes and actions</button>
      </div>
    </section>
    <section className="card meeting-share-panel"><div className="card__head"><h2 className="card__title">{internal ? "Internal" : "Participant"} copy</h2></div>
      <div className="card__body meeting-choices meeting-share-fields">
        <small>{version ? "AI draft · " + new Date(version).toLocaleString() : "Current meeting details"}</small>
        <pre className="recap-text">{text}</pre>
        {disabled && <p role="status">{canExport ? "Choose a section with content or add notes and actions first." : "Download access is required to export."}</p>}
        <div role="group" aria-label="Export recap" className="meeting-share-actions">
          <button className="btn" disabled={disabled} onClick={async () => {
            try { await navigator.clipboard.writeText(text); toast.success("Recap copied."); }
            catch { toast.error("Clipboard unavailable. Select and copy the preview text."); }
          }}><Copy aria-hidden="true" /> Copy<span className="sr-only"> recap</span></button>
          <button className="btn" aria-label="Download Markdown" disabled={disabled} onClick={() => triggerBlobDownload(new Blob([text], { type: "text/markdown" }), notesExportFileName(meeting, "md"))}><Download aria-hidden="true" /> Markdown</button>
          <button className="btn" aria-label="Print or save as PDF" disabled={disabled} onClick={() => void printPdfDocument({ title: meeting.title, bodyHtml: "<p>" + escapeHtml(text).replaceAll("\n", "<br>") + "</p>" })}><Printer aria-hidden="true" /> Print</button>
        </div>
      </div>
    </section>
  </div>;
}
