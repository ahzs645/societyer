import { Segmented } from "@/components/primitives";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { COPY_LABELS, type CopyAudience } from "../lib/minutesAudience";
import { usePermissions } from "@/hooks/usePermissions";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { FileDown, FileText, Printer } from "lucide-react";
import { Badge, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Checkbox } from "../../../components/Controls";
import { LegalGuideInline, LegalGuideTrackList } from "../../../components/LegalGuide";
import {
  MINUTES_EXPORT_STYLES,
  type MinutesExportStyleId,
} from "../lib/minutesExportStyles";
import { formatDate } from "../../../lib/format";
import { resolveJurisdictionCode } from "../../../lib/jurisdictionGuideTracks";
import { organizationVocabulary } from "../../../lib/organizationVocabulary";
import {
  Check,
  Detail,
  SourceDocumentRow,
  gapStatusLabel,
  gapStatusTone,
  isAgmStepDone,
  sourceLabelForExternalId,
} from "./MeetingDetailSupport";
import { MeetingTranscriptCard } from "./MeetingTranscriptCard";
import { hasStartedMinutesDraft } from "../lib/meetingDetailHelpers";
import { formatMeetingDate, meetingDatePrecision } from "../../../../shared/meetingDates";
import { useIsMobile } from "../../../lib/useIsMobile";
import { meetingRecordKind } from "../../../../shared/meetingRecordKind";
import { SourceOriginalDownload } from "./SourceOriginalDownload";
import { NOTICE_CALENDAR_REVIEW_CAVEAT } from "../../../../shared/legalMeetingNotice";

export function MeetingSidebarColumn({
  meeting,
  minutes,
  society,
  sourceHeaderText,
  visiblePanels = ["details", "export", "quorum", "sources", "transcript", "agm"],
  selectedMinutesExportStyle,
  minutesExportStyle,
  setMinutesExportStyle,
  sourceFidelityInExport,
  setSourceFidelityInExport,
  includeTranscriptInExport,
  setIncludeTranscriptInExport,
  includeActionItemsInExport,
  setIncludeActionItemsInExport,
  includeDiscussionSummaryInExport,
  setIncludeDiscussionSummaryInExport,
  includeApprovalInExport,
  setIncludeApprovalInExport,
  includeSignaturesInExport,
  setIncludeSignaturesInExport,
  includePlaceholdersInExport,
  setIncludePlaceholdersInExport,
  exportToWord,
  exportToPdf,
  printMinutes,
  publicCopyMode,
  audience, setAudience,
  minutesExportGaps,
  formalExportBlockers,
  minutesRecorded,
  showExportGaps = false,
  exportControlsReadOnly = false,
  quorumSnapshot,
  quorumLegalGuides,
  legalGuideDateISO,
  linkedSourceCount,
  sourceDocuments,
  minutesSourceExternalIds,
  vttInputRef,
  audioInputRef,
  transcriptOnFile,
  transcriptProvider,
  transcriptionJob,
  transcriptStatusTone,
  transcriptEdit,
  savingTranscript,
  pipelineBusy,
  audioFile,
  importNote,
  setTranscriptEdit,
  setAudioFile,
  importTranscriptVtt,
  saveTranscriptEditText,
  uploadAudioAndRun,
  draftFromTranscript,
  draftingFromTranscript = false,
}: {
  meeting: any;
  minutes: any;
  society: any;
  sourceHeaderText?: string;
  visiblePanels?: Array<"details" | "export" | "quorum" | "sources" | "transcript" | "agm">;
  selectedMinutesExportStyle: any;
  minutesExportStyle: MinutesExportStyleId;
  setMinutesExportStyle: (value: MinutesExportStyleId) => void;
  sourceFidelityInExport: boolean;
  setSourceFidelityInExport: (value: boolean) => void;
  includeTranscriptInExport: boolean;
  setIncludeTranscriptInExport: (value: boolean) => void;
  includeActionItemsInExport: boolean;
  setIncludeActionItemsInExport: (value: boolean) => void;
  includeDiscussionSummaryInExport: boolean;
  setIncludeDiscussionSummaryInExport: (value: boolean) => void;
  includeApprovalInExport: boolean;
  setIncludeApprovalInExport: (value: boolean) => void;
  includeSignaturesInExport: boolean;
  setIncludeSignaturesInExport: (value: boolean) => void;
  includePlaceholdersInExport: boolean;
  setIncludePlaceholdersInExport: (value: boolean) => void;
  exportToWord: () => void;
  exportToPdf: () => void;
  printMinutes: () => void;
  publicCopyMode: boolean;
  audience: CopyAudience;
  setAudience: (value: CopyAudience) => void;
  minutesExportGaps: any[];
  formalExportBlockers: string[];
  minutesRecorded: boolean;
  showExportGaps?: boolean;
  /**
   * When true, disables every export control except the style picker. Used on
   * the overview tab so the panel reads as a checklist of what the report
   * would include without doubling as an export-action surface — that lives
   * on the dedicated Export tab.
   */
  exportControlsReadOnly?: boolean;
  quorumSnapshot: any;
  quorumLegalGuides: any[];
  legalGuideDateISO: string;
  linkedSourceCount: number;
  sourceDocuments: any[] | undefined;
  minutesSourceExternalIds: string[];
  vttInputRef: any;
  audioInputRef: any;
  transcriptOnFile: string;
  transcriptProvider: string | null;
  transcriptionJob: any;
  transcriptStatusTone: "success" | "danger" | "warn";
  transcriptEdit: string | null;
  savingTranscript: boolean;
  pipelineBusy: boolean;
  audioFile: File | null;
  importNote: string | null;
  setTranscriptEdit: (value: string | null) => void;
  setAudioFile: (value: File | null) => void;
  importTranscriptVtt: (file: File) => Promise<void>;
  saveTranscriptEditText: () => Promise<void>;
  uploadAudioAndRun: (draftMinutes: boolean) => Promise<void> | void;
  /** Optional — passing it enables the "Draft from transcript" button. */
  draftFromTranscript?: () => Promise<void> | void;
  draftingFromTranscript?: boolean;
}) {
  const { can } = usePermissions();
  const advanced = useInterfaceMode() === "advanced";
  const canDownload = can("exports:download");
  const show = (panel: NonNullable<typeof visiblePanels>[number]) => visiblePanels.includes(panel);
  const keepsMinutes = meetingRecordKind(meeting) === "minutes";
  // Phones keep only the date in the page header, so the time and place are listed here.
  const isPhone = useIsMobile();
  // The 14–60 day notice and 30-day annual report windows are BC Societies Act
  // defaults; other entities follow their Act, articles/by-laws and registry.
  const societyLaw = organizationVocabulary(society).societyLaw;
  const minutesExportBlocked = formalExportBlockers.length > 0;
  const selectedOptions = [
    includeActionItemsInExport,
    includeDiscussionSummaryInExport,
    includeApprovalInExport,
    !publicCopyMode && includeSignaturesInExport,
    includePlaceholdersInExport,
  ].filter(Boolean).length;
  const sourceDocumentsAccessible = can("documents:read") && (minutes?.sourceDocumentIds ?? []).every((id: string) => (sourceDocuments ?? []).some((document: any) => document._id === id));
  const agmRun = useQuery(
    api.agm.runForMeeting,
    can("meetings:read") && meeting?.type === "AGM" && show("agm") ? { meetingId: meeting._id } : "skip",
  );
  return (
        <div className="col" style={{ gap: 16 }}>
          {show("details") && (
          <div className="card">
            <div className="card__head"><h2 className="card__title">Meeting details</h2></div>
            <div className="card__body col">
              {/* Body, date and location are in the page subtitle; this card holds the rest. */}
              {isPhone && meeting.scheduledAt && <Detail label="When">{formatMeetingDate(meeting, { dateStyle: "long" })}</Detail>}
              {isPhone && (meeting.location || meeting.electronic) && <Detail label="Where">{meeting.location || "Online"}</Detail>}
              {meetingDatePrecision(meeting) === "date" && <Detail label="Time">Not recorded (date only)</Detail>}
              {meeting.timeZone && <Detail label="Time zone">{meeting.timeZone}</Detail>}
              {isPhone && sourceHeaderText && (
                <Detail label="As written in source">
                  <span className="muted meeting-detail-source-header">{sourceHeaderText}</span>
                </Detail>
              )}
              <Detail label="Electronic">{meeting.electronic ? "Yes" : "No"}</Detail>
              {/* Quorum is part of formal minutes; notes and no-write-up meetings don't record it. */}
              {keepsMinutes && (
                <>
                  <Detail label="Quorum required">{quorumSnapshot.required ?? meeting.quorumRequired ?? "—"}</Detail>
                  <Detail label="Quorum rule">{quorumSnapshot.label || meeting.quorumSourceLabel || "—"}</Detail>
                  <Detail label="Legal guide">
                    <LegalGuideInline rules={quorumLegalGuides} />
                  </Detail>
                </>
              )}
            </div>
          </div>
          )}

          {show("export") && (
            <div className="card meeting-share-panel">
              <div className="card__head">
                <h2 className="card__title">
                  {exportControlsReadOnly ? "Export readiness" : "Minutes export"}
                </h2>
              </div>
              <div className="card__body meeting-share-fields">
                {minutes && !minutes.approvedAt && <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>{minutes.sourceMeetingRecord || minutes.sourceTransposition ? "Source record · approval not recorded" : "Draft minutes · approval not recorded"}</span>}
                {minutesExportBlocked && (
                  <div className="callout callout--warn" role="status">
                    <div className="callout__body callout__body--list">
                      <strong className="callout__title">Final export blocked</strong>
                      <ul className="callout__list">
                        {formalExportBlockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                      </ul>
                      <div className="callout__note">Preview remains available while you complete the record.</div>
                    </div>
                  </div>
                )}
                {!exportControlsReadOnly && (
                  <>
                    <div className="copy-audience">
                      <span className="field__label">Audience</span>
                      <Segmented<CopyAudience>
                        aria-label="Copy audience"
                        value={audience}
                        onChange={setAudience}
                        items={(Object.keys(COPY_LABELS) as CopyAudience[]).map(id => ({
                          id, label: COPY_LABELS[id], disabled: minutesExportStyle === "board-public" && id !== "public",
                        }))}
                      />
                      <small>{audience === "public" ? "Names and contact details are screened. Review before sharing." :
                        audience === "members" ? "Includes names. Excludes hidden sections, closed sessions, sources and transcripts." :
                        "May include restricted discussions. Keep this copy internal."}</small>
                      {minutesExportStyle === "board-public" && <small>Board Public always uses the public copy.</small>}
                    </div>
                    <Field label="Style">
                      <Select
                        value={minutesExportStyle}
                        onChange={(value) => setMinutesExportStyle(value as MinutesExportStyleId)}
                        options={MINUTES_EXPORT_STYLES.map((style) => ({
                          value: style.id,
                          label: style.label,
                          hint: style.tone,
                        }))}
                      />
                    </Field>
                    {advanced && <p className="muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
                      {selectedMinutesExportStyle.tone}
                    </p>}
                    <details className="disclosure meeting-share-options" open={advanced}>
                      <summary>Document options<span>{selectedOptions} selected</span></summary>
                      <div className="minutes-preview-options" style={{ marginTop: 8 }}>
                        <Checkbox
                          checked={includeActionItemsInExport}
                          onChange={setIncludeActionItemsInExport}
                          label="Include action items"
                        />
                        <Checkbox
                          checked={includeDiscussionSummaryInExport}
                          onChange={setIncludeDiscussionSummaryInExport}
                          label="Include discussion summary"
                        />
                        <Checkbox
                          checked={includeApprovalInExport}
                          onChange={setIncludeApprovalInExport}
                          label="Include approval block"
                        />
                        {(!publicCopyMode || advanced) && <Checkbox
                          disabled={publicCopyMode}
                          checked={!publicCopyMode && includeSignaturesInExport}
                          onChange={setIncludeSignaturesInExport}
                          label="Include signature lines"
                        />}
                        <Checkbox
                          checked={includePlaceholdersInExport}
                          onChange={setIncludePlaceholdersInExport}
                          label="Show not-recorded placeholders"
                        />
                      </div>
                    </details>
                    {/* Sensitive inclusions stay visible whenever the audience permits them. */}
                    {(!publicCopyMode || advanced) && <div className="minutes-preview-options">
                      {(minutes?.sourceMeetingRecord || minutes?.sourceTransposition) && <Checkbox
                        checked={sourceFidelityInExport && !publicCopyMode && minutesExportStyle !== "board-public"}
                        onChange={setSourceFidelityInExport}
                        disabled={publicCopyMode || minutesExportStyle === "board-public"}
                        label="Complete source record"
                      />}
                      <Checkbox
                        disabled={publicCopyMode}
                        checked={!publicCopyMode && includeTranscriptInExport}
                        onChange={setIncludeTranscriptInExport}
                        label="Include transcript"
                      />
                    </div>}
                    <div className="meeting-share-actions" role="group" aria-label="Export minutes">
                      <button type="button" className="btn" aria-label="Export Word" onClick={exportToWord} disabled={!canDownload || !minutes || minutesExportBlocked}>
                        <FileText aria-hidden="true" /> Word
                      </button>
                      <button type="button" className="btn" aria-label="Download PDF" onClick={exportToPdf} disabled={!canDownload || !minutes || minutesExportBlocked}>
                        <FileDown aria-hidden="true" /> PDF
                      </button>
                      <button type="button" className="btn" onClick={printMinutes} disabled={!canDownload || !minutes || minutesExportBlocked}>
                        <Printer aria-hidden="true" /> Print
                      </button>
                    </div>
                  </>
                )}
                {showExportGaps && (() => {
                  // Lead with what's missing; the full checklist is one tap away.
                  const ready = minutesExportGaps.filter((gap) => gap.status === "available").length;
                  const open = minutesExportGaps.filter((gap) => gap.status !== "available");
                  return (
                    <div className="minutes-export-summary">
                      <div className="minutes-export-summary__head">
                        <strong>{ready} of {minutesExportGaps.length} ready</strong>
                        <div className="minutes-export-summary__bar" aria-hidden="true"><span style={{ width: `${minutesExportGaps.length ? (ready / minutesExportGaps.length) * 100 : 0}%` }} /></div>
                      </div>
                      {open.length > 0 && (
                        <ul className="minutes-export-summary__open">
                          {open.map((gap) => (
                            <li key={`${gap.status}-${gap.label}`}>
                              <Badge tone={gapStatusTone(gap.status)}>{gapStatusLabel(gap.status)}</Badge>
                              <span>{gap.label}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <details className="minutes-export-summary__all">
                        <summary>Show all checks</summary>
                        <div className="minutes-export-gaps">
                          {minutesExportGaps.map((gap) => (
                            <div key={`${gap.status}-${gap.label}`} className="minutes-export-gap">
                              <div className="row" style={{ gap: 6, justifyContent: "space-between", alignItems: "flex-start" }}>
                                <strong>{gap.label}</strong>
                                <Badge tone={gapStatusTone(gap.status)}>{gapStatusLabel(gap.status)}</Badge>
                              </div>
                              <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>{gap.detail}</div>
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  );
                })()}
              </div>
            </div>
          )}

          {quorumLegalGuides.length > 0 && show("quorum") && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Quorum guide tracks</h2>
                <span className="card__subtitle">{formatDate(legalGuideDateISO)}</span>
              </div>
              <div className="card__body">
                <LegalGuideTrackList
                  rules={quorumLegalGuides}
                  jurisdictionCode={resolveJurisdictionCode(society)}
                  dateISO={legalGuideDateISO}
                />
              </div>
            </div>
          )}

          {minutes && show("sources") && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Source documents</h2>
                <span className="card__subtitle">
                  {linkedSourceCount ? `${linkedSourceCount} linked` : "None linked"}
                </span>
              </div>
              <div className="card__body source-document-list">
                {(sourceDocuments ?? []).map((document: any) => (
                  <SourceDocumentRow
                    key={document._id}
                    document={document}
                    societyId={meeting.societyId}
                  />
                ))}
                {(sourceDocuments ?? []).length === 0 && minutesSourceExternalIds.map((externalId) => (
                  <div key={externalId} className="source-document source-document--placeholder">
                    <FileText className="source-document__icon" size={14} />
                    <div className="source-document__main">
                      <div className="source-document__title">{sourceLabelForExternalId(externalId)}</div>
                      <div className="source-document__meta">
                        <Badge tone={externalId.startsWith("paperless:") ? "info" : "neutral"}>Source reference</Badge>
                        <Badge tone="warn">No local copy</Badge>
                      </div>
                    </div>
                  </div>
                ))}
                {(sourceDocuments ?? []).length === 0 && minutesSourceExternalIds.length === 0 && (
                  <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                    Import minutes to link their source documents.
                  </div>
                )}
                {sourceDocumentsAccessible && (minutes.sourceMeetingRecord?.documents ?? []).map((document: any) => <SourceOriginalDownload key={document.documentId} source={document} />)}
                {sourceDocumentsAccessible && minutes.sourceTransposition?.originalText && <details style={{ marginTop: 12 }}>
                  <summary>Source extraction audit</summary>
                  <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 480, overflow: "auto" }}>{minutes.sourceTransposition.originalText}</pre>
                </details>}
              </div>
            </div>
          )}

          {show("transcript") && (
          <MeetingTranscriptCard
            meetingId={meeting._id}
            vttInputRef={vttInputRef}
            audioInputRef={audioInputRef}
            transcriptOnFile={transcriptOnFile}
            transcriptProvider={transcriptProvider}
            transcriptionJob={transcriptionJob}
            transcriptStatusTone={transcriptStatusTone}
            transcriptEdit={transcriptEdit}
            savingTranscript={savingTranscript}
            pipelineBusy={pipelineBusy}
            audioFile={audioFile}
            importNote={importNote}
            hasMinutes={hasStartedMinutesDraft(minutes)}
            draftingFromTranscript={draftingFromTranscript}
            setTranscriptEdit={setTranscriptEdit}
            setAudioFile={setAudioFile}
            onImportVtt={importTranscriptVtt}
            onSaveTranscript={saveTranscriptEditText}
            onUploadAudioAndRun={uploadAudioAndRun}
            onDraftFromTranscript={draftFromTranscript}
          />
          )}

          {meeting.type === "AGM" && show("agm") && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">AGM checklist</h2>
                <Link className="card__subtitle" to={`/app/meetings/${meeting._id}/agm`}>
                  Open AGM workflow
                </Link>
              </div>
              <div className="card__body">
                {/*
                  This is a quick, at-a-glance summary only — it reads a few raw
                  meeting/minutes fields, not the AGM run's step state. The AGM
                  workflow page (linked above) tracks step-by-step completion and
                  is the authoritative source; always defer to it over this card
                  when the two disagree.
                */}
                <Check ok={!!meeting.noticeSentAt}>Notice dispatch recorded</Check>
                <Check ok={meeting.status === "Held"}>Meeting held</Check>
                <Check ok={minutesRecorded}>Minutes recorded</Check>
                <Check ok={!!minutes?.approvedAt}>Minutes approved at next meeting</Check>
                <Check ok={isAgmStepDone(agmRun, "annualReportFiled")}>{societyLaw ? "Annual report filing recorded" : "Annual registry filing recorded"}</Check>
                <div className="muted" style={{ fontSize: "var(--fs-sm)", marginTop: 8 }}>
                  Notice timing requires a separate review. {NOTICE_CALENDAR_REVIEW_CAVEAT}
                </div>
              </div>
            </div>
          )}
        </div>
  );
}
