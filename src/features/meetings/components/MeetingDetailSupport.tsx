import { DocumentPreviewButton } from "../../../components/DocumentFilePreview";
import { usePermissions } from "@/hooks/usePermissions";
import { isLocalDataRuntime } from "../../../lib/staticRuntime";
import { useState } from "react";
import { Link } from "react-router-dom";
import { entityHref } from "../../../components/HoverCard/entityRefs";
import { useQuery } from "convex/react";
import { Download, ExternalLink, FileText, RefreshCw } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useToast } from "../../../components/Toast";
import { Badge, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { MarkdownEditor } from "../../../components/MarkdownEditor";
import { formatDate } from "../../../lib/format";
import { bylawRuleEffectiveDay } from "../../../../shared/bylawRuleSelection";
import { formatMeetingDate } from "../../../../shared/meetingDates";
import { useWorkspaceStoragePolicy } from "../../../hooks/useWorkspaceStoragePolicy";
import { type StructuredMinutesEdit } from "../lib/structuredMinutes";
import { minutesQuorumLabel } from "../../../../shared/minutesQuorum";
import { materialEffectiveStatus } from "../lib/meetingMaterialAccess";
import { NameAutocomplete } from "../../../components/NameAutocomplete";
import { SourceLink } from "../../../components/SourceLink";
import { usePaperless } from "../../../hooks/usePaperless";
import { PAPERLESS_UNREACHABLE_TITLE, SourceUnavailableError } from "../../../lib/sourceReachability";
import {
  APPENDIX_COLUMNS,
  DIRECTOR_APPOINTMENT_COLUMNS,
  SESSION_SEGMENT_COLUMNS,
  SPECIAL_RESOLUTION_EXHIBIT_COLUMNS,
  StructuredRowsField,
} from "./StructuredRowsField";

export function AttendanceDetails({
  present,
  absent,
  people,
}: {
  present: string[];
  absent: string[];
  people: PersonLinkCandidate[];
}) {
  const rows = [
    ...present.map((name) => ({ status: "Present", ...parseAttendanceName(name) })),
    ...absent.map((name) => ({ status: "Absent / Regrets", ...parseAttendanceName(name) })),
  ];

  if (rows.length === 0) {
    return (
      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
        No attendance names recorded yet.
      </div>
    );
  }

  return (
    <div className="attendance-list">
      {rows.map((row, index) => (
        <div key={`${row.status}-${row.name}-${index}`} className="attendance-list__item">
          <div className="attendance-list__person">
            <LinkedPersonName name={row.name} people={people} />
            {row.role && <span className="muted">{row.role}</span>}
          </div>
          <Badge tone={row.status === "Present" ? "success" : "neutral"}>{row.status}</Badge>
        </div>
      ))}
    </div>
  );
}

/**
 * Call-to-order / adjournment stamps are stored as ISO instants (or as text
 * typed from a source). Show a clock time, not "2025-06-19T18:32:00.000Z";
 * free text passes through unchanged.
 */
function minutesClockLabel(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return text;
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) return text;
  return new Intl.DateTimeFormat("en-CA", { timeStyle: "short" }).format(date);
}

function minutesDateTimeLabel(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return text;
  return formatMeetingDate({ scheduledAt: text }) || text;
}

export function StructuredMinutesSummary({ minutes, hideNextMeetingAt = false }: { minutes: any; hideNextMeetingAt?: boolean }) {
  const chips = [
    minutes.quorumStatus && `Quorum: ${minutesQuorumLabel(minutes)}`,
    minutes.chairName && `Chair: ${minutes.chairName}`,
    minutes.secretaryName && `Secretary: ${minutes.secretaryName}`,
    minutes.recorderName && `Recorder: ${minutes.recorderName}`,
    minutes.calledToOrderAt && `Called to order: ${minutesClockLabel(minutes.calledToOrderAt)}`,
    minutes.adjournedAt && `Adjourned: ${minutesClockLabel(minutes.adjournedAt)}`,
    minutes.remoteParticipation?.url && "Remote link",
    minutes.remoteParticipation?.meetingId && `Meeting ID: ${minutes.remoteParticipation.meetingId}`,
    (minutes.detailedAttendance ?? []).length ? `${minutes.detailedAttendance.length} detailed attendance rows` : "",
    (minutes.sections ?? []).length ? `${minutes.sections.length} minute sections` : "",
    (minutes.sessionSegments ?? []).length ? `${minutes.sessionSegments.length} session segments` : "",
    (minutes.appendices ?? []).length ? `${minutes.appendices.length} appendices` : "",
    // The structured next-meeting rows are shown separately when present.
    !hideNextMeetingAt && minutes.nextMeetingAt && `Next: ${minutesDateTimeLabel(minutes.nextMeetingAt)}`,
    minutes.agmDetails?.financialStatementsPresented && "Financials presented",
    (minutes.agmDetails?.directorAppointments ?? []).length ? `${minutes.agmDetails.directorAppointments.length} director appointments` : "",
  ].filter(Boolean);

  if (!chips.length) {
    return (
      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
        No optional structured details recorded yet. Add these to generate richer minutes styles and omit blank sections automatically.
      </div>
    );
  }

  return (
    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
      {chips.map((chip) => <Badge key={String(chip)} tone="neutral">{chip}</Badge>)}
    </div>
  );
}

export function StructuredMinutesEditor({
  value,
  onChange,
  isAgm,
  includeRecordArrays: _includeRecordArrays = false,
  peopleNames = [],
  presentAttendees = [],
}: {
  value: StructuredMinutesEdit;
  onChange: (value: StructuredMinutesEdit) => void;
  isAgm: boolean;
  includeRecordArrays?: boolean;
  /** People-directory names suggested for chair / secretary / recorder. */
  peopleNames?: string[];
  /** Present attendees (name, role, affiliation) offered for AGM director appointments. */
  presentAttendees?: Array<{ name: string; roleTitle?: string; affiliation?: string }>;
}) {
  const patch = (diff: Partial<StructuredMinutesEdit>) => onChange({ ...value, ...diff });
  return (
    <div className="structured-minutes-editor">
      <Field label="Quorum evidence" hint="Record what the minutes establish; quorum not recorded is kept distinct from quorum not being met.">
        <Select<StructuredMinutesEdit["quorumStatus"]>
          value={value.quorumStatus}
          onChange={quorumStatus => patch({ quorumStatus })}
          options={[
            { value: "confirmed", label: "Quorum confirmed" },
            { value: "not_met", label: "Quorum not met" },
            { value: "not_recorded", label: "Not recorded" },
          ]}
        />
      </Field>
      <div className="structured-minutes-editor__grid">
        <Field label="Chair">
          <NameAutocomplete value={value.chairName} onChange={(chairName) => patch({ chairName })} options={peopleNames} ariaLabel="Chair" placeholder="Name as written" />
        </Field>
        <Field label="Secretary">
          <NameAutocomplete value={value.secretaryName} onChange={(secretaryName) => patch({ secretaryName })} options={peopleNames} ariaLabel="Secretary" placeholder="Name as written" />
        </Field>
        <Field label="Recorder / minute-taker">
          <NameAutocomplete value={value.recorderName} onChange={(recorderName) => patch({ recorderName })} options={peopleNames} ariaLabel="Recorder" placeholder="Name as written" />
        </Field>
        <Field label="Called to order" hint="Time as written, e.g. 3:04 PM.">
          <input className="input" value={value.calledToOrderAt} onChange={(event) => patch({ calledToOrderAt: event.target.value })} aria-label="Called to order" />
        </Field>
        <Field label="Adjourned" hint="Time as written, e.g. 4:45 PM.">
          <input className="input" value={value.adjournedAt} onChange={(event) => patch({ adjournedAt: event.target.value })} aria-label="Adjourned" />
        </Field>
        <Field label="Next meeting (as written)" hint="Structured next meetings are listed below.">
          <input className="input" value={value.nextMeetingAt} onChange={(event) => patch({ nextMeetingAt: event.target.value })} />
        </Field>
      </div>

      <div className="structured-minutes-editor__grid">
        <Field label="Remote URL">
          <input className="input" value={value.remoteUrl} onChange={(event) => patch({ remoteUrl: event.target.value })} />
        </Field>
        <Field label="Remote meeting ID">
          <input className="input" value={value.remoteMeetingId} onChange={(event) => patch({ remoteMeetingId: event.target.value })} />
        </Field>
        <Field label="Remote passcode">
          <input className="input" value={value.remotePasscode} onChange={(event) => patch({ remotePasscode: event.target.value })} />
        </Field>
      </div>

      <Field label="Remote instructions">
        <MarkdownEditor rows={2} value={value.remoteInstructions} onChange={(markdown) => patch({ remoteInstructions: markdown })} />
      </Field>

      {/* Attendance and agenda sections have dedicated editors (attendance grid,
          section editor); they are never edited as raw text here (B4). */}

      <details className="structured-minutes-editor__group">
        <summary>Session segments (in camera, closed sessions)</summary>
        <StructuredRowsField title="Session segments" value={value.sessionSegments} onChange={(sessionSegments) => patch({ sessionSegments })} columns={SESSION_SEGMENT_COLUMNS} />
      </details>

      <details className="structured-minutes-editor__group">
        <summary>Appendices / attachments</summary>
        <StructuredRowsField title="Appendices" value={value.appendices} onChange={(appendices) => patch({ appendices })} columns={APPENDIX_COLUMNS} />
      </details>

      <div className="structured-minutes-editor__grid">
        <Field label="Next meeting location">
          <input className="input" value={value.nextMeetingLocation} onChange={(event) => patch({ nextMeetingLocation: event.target.value })} />
        </Field>
        <Field label="Next meeting notes">
          <input className="input" value={value.nextMeetingNotes} onChange={(event) => patch({ nextMeetingNotes: event.target.value })} />
        </Field>
      </div>

      {isAgm && (
        <>
          <Field label="Financial statements presented">
            <Select
              value={value.financialStatementsPresented == null ? "" : String(value.financialStatementsPresented)}
              onChange={(next) => patch({ financialStatementsPresented: next === "" ? undefined : next === "true" })}
              options={[
                { value: "", label: "Not recorded" },
                { value: "true", label: "Yes" },
                { value: "false", label: "No" },
              ]}
            />
          </Field>
          <Field label="Financial statement notes">
            <MarkdownEditor rows={3} value={value.financialStatementsNotes} onChange={(markdown) => patch({ financialStatementsNotes: markdown })} />
          </Field>
          <Field label="Director election / appointment notes">
            <MarkdownEditor rows={3} value={value.directorElectionNotes} onChange={(markdown) => patch({ directorElectionNotes: markdown })} />
          </Field>
          <StructuredRowsField
            title="Director appointments"
            value={value.directorAppointments}
            onChange={(directorAppointments) => patch({ directorAppointments })}
            columns={DIRECTOR_APPOINTMENT_COLUMNS}
            fill={presentAttendees.length ? {
              label: `Add the ${presentAttendees.length} members present`,
              rows: () => presentAttendees.map((row) => ({ name: row.name, roleTitle: row.roleTitle || undefined, affiliation: row.affiliation || undefined })),
            } : undefined}
          />
          <StructuredRowsField title="Special-resolution exhibits" value={value.specialResolutionExhibits} onChange={(specialResolutionExhibits) => patch({ specialResolutionExhibits })} columns={SPECIAL_RESOLUTION_EXHIBIT_COLUMNS} />
        </>
      )}
    </div>
  );
}

export type PersonLinkCandidate = {
  id: string;
  name: string;
  aliases: string[];
  kind: "member" | "director";
  role?: string;
  status?: string;
};

export function personLinkCandidates(members: any[] | undefined, directors: any[] | undefined): PersonLinkCandidate[] {
  return [
    ...(members ?? []).map((member: any) => ({
      id: String(member._id),
      name: `${member.firstName} ${member.lastName}`.trim(),
      aliases: Array.isArray(member.aliases) ? member.aliases : [],
      kind: "member" as const,
    })),
    ...(directors ?? []).map((director: any) => ({
      id: String(director._id),
      name: `${director.firstName} ${director.lastName}`.trim(),
      aliases: Array.isArray(director.aliases) ? director.aliases : [],
      kind: "director" as const,
      role: director.position,
      status: director.status,
    })),
  ];
}

function LinkedPersonName({ name, people }: { name: string; people: PersonLinkCandidate[] }) {
  const key = normalizePersonName(name);
  const match = people.find((person) =>
    [person.name, ...person.aliases].some((candidate) => normalizePersonName(candidate) === key),
  );
  if (!match) return <span>{name}</span>;
  // Link styling already conveys "this name resolves to a record" — no badge needed.
  return (
    <Link
      to={entityHref({ kind: match.kind, id: match.id, name: match.name }) ?? (match.kind === "director" ? "/app/directors" : "/app/members")}
      title={[match.role, match.status].filter(Boolean).join(" · ") || undefined}
    >
      {name}
    </Link>
  );
}

function normalizePersonName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function parseAttendanceName(value: string) {
  const [name, ...roleParts] = value.split(/\s+-\s+/);
  return {
    name: name.trim() || value,
    role: roleParts.join(" - ").trim(),
  };
}

export function SourceDocumentRow({
  document,
  societyId,
}: {
  document: any;
  societyId: Id<"societies">;
}) {
  const metadata = parseDocumentMetadata(document.content);
  const externalId = sourceExternalIdFromDocument(document, metadata);
  const sourceLabel = sourceLabelForExternalId(externalId);
  const downloadUrl = useQuery(
    api.files.getUrl,
    document.storageId ? { storageId: document.storageId } : "skip",
  );
  const { can } = usePermissions();
  const canPullSource = can("documents:write") && can("settings:write");
  // Pulling needs this workspace's Paperless connection; in browser mode, also this device's token.
  const paperless = usePaperless(societyId, { enabled: canPullSource && !!externalId?.match(/^paperless:\d+$/i) });
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // Pulling copies the Paperless file into Convex, which the no-native-storage
  // mode forbids — keep "Open Paperless" but hide the pull/refresh action.
  const nativeUploads = useWorkspaceStoragePolicy().nativeUploads;
  const canPull = canPullSource && paperless.active && !isLocalDataRuntime() && !!externalId?.match(/^paperless:\d+$/i) && nativeUploads;
  const needsDeviceToken = paperless.browserMode && !paperless.hasDeviceToken;
  const hasActions = !!document.latestVersionId || !!document.fileName || !!document.sha256 || !!downloadUrl || (!!document.url && !downloadUrl) || canPull;

  const pull = async () => {
    if (!canPull || !externalId || needsDeviceToken) return;
    setBusy(true);
    try {
      const result = await paperless.pullSource({
        documentId: document._id,
        externalId,
      });
      toast.success(`Pulled ${result.fileName} from Paperless-ngx`);
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error(error instanceof Error && error.message ? error.message : "Could not pull the Paperless source document");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="source-document">
      <FileText className="source-document__icon" size={14} />
      <div className="source-document__main">
        <div className="source-document__title">{document.title}</div>
        <div className="source-document__meta">
          {sourceLabel ? (
            <Badge tone={externalId?.startsWith("paperless:") ? "info" : "neutral"}>{sourceLabel}</Badge>
          ) : document.category ? (
            <Badge tone="neutral">{document.category}</Badge>
          ) : null}
          {document.storageId ? (
            <Badge tone="success">Local copy</Badge>
          ) : canPull ? (
            <Badge tone="warn">No local copy</Badge>
          ) : null}
        </div>
      </div>
      {hasActions && (
        <div className="source-document__actions">
          <DocumentPreviewButton document={document} />
          {downloadUrl && (
            <a className="btn btn--ghost btn--sm" href={downloadUrl} target="_blank" rel="noreferrer">
              <Download size={12} /> Open
            </a>
          )}
          {document.url && !downloadUrl ? (
            <SourceLink className="btn btn--ghost btn--sm" href={document.url}>
              <ExternalLink size={12} /> Open
            </SourceLink>
          ) : null}
          {canPull && (
            <button
              className="btn btn--ghost btn--sm"
              disabled={!canPull || busy || needsDeviceToken}
              title={needsDeviceToken ? "Add your Paperless token on this device first (Paperless-ngx page)" : undefined}
              onClick={pull}
            >
              {busy ? <RefreshCw size={12} /> : <Download size={12} />}
              {busy ? "Pulling" : document.storageId ? "Refresh" : "Pull"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export type AgendaItemEntry = { title: string; depth: 0 | 1; _id?: string };

// Structured agenda parser. Stored as JSON: either a string[] (legacy) or
// Array<{title, depth}> (current). Children (depth=1) must follow a root
// (depth=0); orphan children get coerced to depth 0 so nothing dangles.
export function parseAgendaItems(value: unknown): AgendaItemEntry[] {
  if (typeof value !== "string" || !value.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return parseLines(value).map((title) => ({ title, depth: 0 as const }));
  }
  if (!Array.isArray(parsed)) return [];
  const items: AgendaItemEntry[] = [];
  let hasRoot = false;
  for (const entry of parsed) {
    if (typeof entry === "string") {
      const title = entry.trim();
      if (!title) continue;
      items.push({ title, depth: 0 });
      hasRoot = true;
      continue;
    }
    if (entry && typeof entry === "object") {
      const title = typeof (entry as any).title === "string" ? (entry as any).title.trim() : "";
      if (!title) continue;
      const wantsChild = (entry as any).depth === 1;
      const depth: 0 | 1 = wantsChild && hasRoot ? 1 : 0;
      items.push({ title, depth });
      if (depth === 0) hasRoot = true;
    }
  }
  return items;
}

export function parseAgenda(value: unknown) {
  // Returns a flat list of all titles (roots + children) for backward compat.
  // New code that needs depth should call parseAgendaItems instead.
  return parseAgendaItems(value).map((item) => item.title);
}

export function parseLines(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function inferredPackageReviewStatus(materials: any[], sourceReviewStatus: string, meeting?: any) {
  if (getPackageReviewBlockers(materials, sourceReviewStatus, meeting).length > 0) return "needs_review";
  return materials.length > 0 ? "ready" : "draft";
}

/**
 * These blockers describe *pre-meeting* board-package prep (source data review,
 * required materials, document sign-off). They gate "mark package ready" while
 * a meeting is still upcoming. Once a meeting has already been held, that prep
 * gate is moot — nothing about "the notice binder still needs review" is
 * actionable for a meeting that happened, possibly a long time ago — so for a
 * held meeting we report zero *active* blockers rather than surfacing stale,
 * seemingly-urgent warnings. Callers that want the historical detail can use
 * `getPackageReviewHistoryNotes` instead.
 */
export function getPackageReviewBlockers(materials: any[], sourceReviewStatus: string, meeting?: any) {
  if (meeting?.status === "Held") return [];
  return computePackageReviewBlockers(materials, sourceReviewStatus);
}

/**
 * Same underlying conditions as `getPackageReviewBlockers`, but always
 * computed regardless of meeting status — for read-only, historical display
 * (e.g. "this held meeting's package was marked ready without X") rather than
 * as an active, action-demanding blocker list.
 */
export function getPackageReviewHistoryNotes(materials: any[], sourceReviewStatus: string) {
  return computePackageReviewBlockers(materials, sourceReviewStatus);
}

function computePackageReviewBlockers(materials: any[], sourceReviewStatus: string) {
  const blockers: string[] = [];
  if (sourceReviewStatus === "imported_needs_review") {
    blockers.push("Imported meeting or minutes data still needs source review.");
  }
  if (sourceReviewStatus === "rejected") {
    blockers.push("Imported source data was rejected.");
  }
  const requiredNotReady = materials.filter((material) => material.requiredForMeeting && materialNeedsAttention(material));
  if (requiredNotReady.length > 0) {
    blockers.push(`${requiredNotReady.length} required material${requiredNotReady.length === 1 ? "" : "s"} not available.`);
  }
  const documentReview = materials.filter((material) =>
    material.requiredForMeeting &&
    ["in_review", "needs_signature", "blocked"].includes(material.document?.reviewStatus ?? ""),
  );
  if (documentReview.length > 0) {
    blockers.push(`${documentReview.length} required document${documentReview.length === 1 ? "" : "s"} still in document review.`);
  }
  return blockers;
}

function materialNeedsAttention(material: any) {
  const status = materialEffectiveStatus(material);
  return status === "pending" || status === "expired" || status === "withdrawn";
}

export function sourceReviewLabel(status: string) {
  if (status === "imported_needs_review") return "Source review";
  if (status === "source_reviewed") return "Source reviewed";
  if (status === "rejected") return "Source rejected";
  return "Manual source";
}

export function sourceReviewTone(status: string) {
  if (status === "source_reviewed") return "success" as const;
  if (status === "rejected") return "danger" as const;
  if (status === "imported_needs_review") return "warn" as const;
  return "neutral" as const;
}

export function packageReviewLabel(status: string) {
  if (status === "needs_review") return "Package review";
  if (status === "ready") return "Package ready";
  if (status === "released") return "Released";
  return "Package draft";
}

export function packageReviewTone(status: string) {
  if (status === "ready" || status === "released") return "success" as const;
  if (status === "needs_review") return "warn" as const;
  return "neutral" as const;
}

export function addRedactionName(names: string[], raw?: string | null) {
  const value = String(raw ?? "").trim();
  if (!value) return;
  const withoutParenthetical = value.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const withoutRole = withoutParenthetical.split(/\s+-\s+/)[0]?.trim() ?? "";
  for (const candidate of [value, withoutParenthetical, withoutRole]) {
    const normalized = candidate.replace(/\s+/g, " ").trim();
    if (normalized.length >= 3) names.push(normalized);
    const firstName = normalized.match(/^([A-Z][a-zA-Z'-]{2,})\b/)?.[1];
    if (firstName) names.push(firstName);
  }
}

export function namesFromDiscussion(text: string) {
  const names = new Set<string>();
  for (const match of text.matchAll(/\b([A-Z][a-zA-Z'-]{2,}\s+[A-Z][a-zA-Z'-]{2,})\b/g)) {
    const value = match[1];
    if (!isLikelyNonPersonPhrase(value)) {
      names.add(value);
    }
  }
  for (const match of text.matchAll(/\bnaming\s+([^.;]+)/gi)) {
    match[1]
      .split(/,|\band\b/i)
      .map((name) => name.trim())
      .filter((name) => /^[A-Z][a-zA-Z'-]{2,}$/.test(name))
      .forEach((name) => names.add(name));
  }
  return Array.from(names);
}

function isLikelyNonPersonPhrase(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (/^[A-Z]{2,}\s+[A-Z]{2,}$/.test(normalized)) return true;
  return /\b(Source PDF|Editor Chief|Bank payment|Online payment|Blackboard link)\b/i.test(normalized);
}

export function sourceExternalIdsForMinutes(minutes: any) {
  if (!minutes) return [];
  if (Array.isArray(minutes.sourceExternalIds)) return minutes.sourceExternalIds.map(String);
  const parsed = parseDocumentMetadata(minutes.draftTranscript);
  return Array.isArray(parsed.sourceExternalIds) ? parsed.sourceExternalIds.map(String) : [];
}

export function parseDocumentMetadata(value: unknown): Record<string, any> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function isImportTranscriptMetadata(metadata: Record<string, any>) {
  return (
    typeof metadata.importSessionId === "string" ||
    Array.isArray(metadata.sourceExternalIds) ||
    /not an audio transcript/i.test(String(metadata.note ?? ""))
  );
}

export function importTranscriptNote(metadata: Record<string, any>, sourceExternalIds: string[] = []) {
  const note = typeof metadata.note === "string" ? metadata.note.trim() : "";
  // F18: older imports stamped every record "Converted from Paperless ... OCR";
  // do not claim Paperless for sources from another system.
  const ids = sourceExternalIds.length ? sourceExternalIds : (Array.isArray(metadata.sourceExternalIds) ? metadata.sourceExternalIds.map(String) : []);
  if (/paperless/i.test(note) && ids.length && !ids.some((id: string) => /^paperless:/i.test(id))) {
    const systems = [...new Set(ids.map((id: string) => id.split(":")[0]).filter(Boolean))].join(", ");
    return `Imported from source documents${systems ? ` (${systems})` : ""}; no audio transcript is attached.`;
  }
  return note || "Imported from source documents; no audio transcript is attached.";
}

export function sourceExternalIdFromDocument(document: any, metadata = parseDocumentMetadata(document.content)) {
  const externalId = typeof metadata.externalId === "string" ? metadata.externalId : "";
  if (externalId) return externalId;
  return document.tags?.find?.((tag: string) => tag.startsWith("paperless:"));
}

export function sourceLabelForExternalId(externalId: string | undefined) {
  const paperlessId = externalId?.match(/^paperless:(\d+)$/i)?.[1];
  if (paperlessId) return `Paperless #${paperlessId}`;
  return externalId ?? "";
}

export function formatSourceReferences(value: string) {
  return value.replace(/\bpaperless:(\d+)\b/gi, "Paperless #$1");
}

export function getMeetingJoinDetails(meeting: any, minutes: any) {
  const url =
    meeting.remoteUrl ??
    minutes?.remoteParticipation?.url ??
    (isUrl(meeting.location) ? meeting.location : "");
  return {
    url,
    meetingId: meeting.remoteMeetingId ?? minutes?.remoteParticipation?.meetingId ?? "",
    passcode: meeting.remotePasscode ?? minutes?.remoteParticipation?.passcode ?? "",
    instructions: meeting.remoteInstructions ?? minutes?.remoteParticipation?.instructions ?? "",
    provider: providerForUrl(url),
  };
}

function isUrl(value: unknown) {
  return /^https?:\/\//i.test(String(value ?? "").trim());
}

function providerForUrl(value: string) {
  const lower = value.toLowerCase();
  if (!lower) return "";
  if (lower.includes("zoom.")) return "Zoom";
  if (lower.includes("teams.microsoft") || lower.includes("teams.live")) return "Teams";
  if (lower.includes("webex.")) return "Webex";
  if (lower.includes("gotomeeting.") || lower.includes("goto.com")) return "GoToMeeting";
  return "Online";
}

export function getQuorumSnapshot(minutes: any, meeting: any) {
  const required = minutes?.quorumRequired ?? meeting?.quorumRequired;
  const version = minutes?.quorumRuleVersion ?? meeting?.quorumRuleVersion;
  const effective =
    minutes?.quorumRuleEffectiveFromISO ??
    meeting?.quorumRuleEffectiveFromISO;
  const sourceLabel = minutes?.quorumSourceLabel ?? meeting?.quorumSourceLabel ?? "";
  const manualPrefix = /^Manual quorum override/i.test(sourceLabel)
    ? "Manual quorum override; "
    : "";
  const label = version
    ? `${manualPrefix}Bylaw rules v${version}${effective ? `, effective ${formatDate(bylawRuleEffectiveDay(effective) ?? effective)}` : ""}`
    : humanizeQuorumSourceLabel(sourceLabel);
  return { required, label };
}

function humanizeQuorumSourceLabel(value: string) {
  return value.replace(/effective (\d{4}-\d{2}-\d{2})/i, (_match, date) => `effective ${formatDate(date)}`);
}

export function gapStatusTone(status: "available" | "missing" | "not_collected"): "success" | "warn" | "danger" {
  if (status === "available") return "success";
  if (status === "missing") return "warn";
  return "danger";
}

export function gapStatusLabel(status: "available" | "missing" | "not_collected") {
  if (status === "available") return "Ready";
  if (status === "missing") return "Missing";
  return "Not collected";
}

export function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // No wrap: a long value (a quorum rule, say) stays on the label's line, right-aligned.
    <div className="row row--nowrap" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
      <span className="muted">{label}</span>
      <span style={{ textAlign: "right" }}>{children}</span>
    </div>
  );
}

export function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <div className="row" style={{ padding: "4px 0" }}>
      <span style={{ color: ok ? "var(--success)" : "var(--text-tertiary)" }}>{ok ? "✓" : "○"}</span>
      <span style={{ color: ok ? "var(--text-primary)" : "var(--text-secondary)" }}>{children}</span>
    </div>
  );
}

/**
 * Canonical AGM step order — must mirror `STEP_ORDER` in `src/pages/AgmWorkflow.tsx`.
 * `agmRuns.step` holds the id of the most-recently-completed step, so a step at
 * index `i` is done once the run's step index is `>= i`. Kept here (rather than
 * only in AgmWorkflow.tsx) so other surfaces — like the meeting overview's AGM
 * checklist — can report the *same* completion state instead of re-deriving it
 * from raw meeting/minutes fields and drifting out of sync.
 */
export const AGM_STEP_ORDER = [
  "notice",
  "held",
  "financialsPresented",
  "electionsHeld",
  "minutesApproved",
  "annualReportFiled",
] as const;

export type AgmStep = (typeof AGM_STEP_ORDER)[number];

/** Index of the run's current step in AGM_STEP_ORDER, or -1 if there is no run yet. */
export function agmStepIndex(run: { step?: string } | null | undefined): number {
  if (!run) return -1;
  const idx = AGM_STEP_ORDER.indexOf(run.step as AgmStep);
  return idx;
}

/** Whether `step` is complete for this AGM run — matches AgmWorkflow.tsx's own `done` check. */
export function isAgmStepDone(run: { step?: string } | null | undefined, step: AgmStep): boolean {
  if (!run) return false;
  const currentIdx = Math.max(agmStepIndex(run), 0);
  const stepIdx = AGM_STEP_ORDER.indexOf(step);
  return stepIdx <= currentIdx;
}

/** Whether the whole AGM workflow has reached its final step. */
export function isAgmWorkflowComplete(run: { step?: string } | null | undefined): boolean {
  return isAgmStepDone(run, AGM_STEP_ORDER[AGM_STEP_ORDER.length - 1]);
}
