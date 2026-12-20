import { serverActionErrorMessage, serverActionsUnavailable, serverConnectionMessage } from "../lib/serverConnection";
import { isModuleEnabled } from "../lib/modules";
import { authenticatedFetch } from "@/lib/authToken";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "convex/react";
import { usePaperless } from "../hooks/usePaperless";
import { PAPERLESS_UNREACHABLE_TITLE, SourceUnavailableError } from "../lib/sourceReachability";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { useUrlTab } from "../hooks/useUrlTab";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { ImportCandidatesNotice } from "../components/ImportCandidatesNotice";
import { Badge, Field } from "../components/ui";
import { Segmented } from "../components/primitives";
import { CreateMenu } from "../components/CreateMenu";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { InfoPopover } from "../components/InfoPopover";
import { useIsMobile } from "../lib/useIsMobile";
import { useToast } from "../components/Toast";
import {
  BookOpen,
  FileDown,
  GitCompare,
  ChevronRight,
  ChevronDown,
  ClipboardCheck,
  Flag,
  Undo2,
  PenLine,
  MessageSquare,
  CheckCircle2,
  Bot,
  Database,
  FileSearch,
  X,
} from "lucide-react";
import { formatDateTime, formatDate, relative } from "../lib/format";
import { exportWordDocx } from "../lib/docx";
import { escapeHtml } from "../lib/html";
import { wordCount } from "../lib/wordDiff";
import { diffBylawSections } from "../lib/bylawSections";
import { SectionRedline } from "../components/SectionRedline";
import { StatTile } from "../components/StatTile";

function textChangeSummary(oldText: string, newText: string): string {
  const oldWords = wordCount(oldText);
  const newWords = wordCount(newText);
  const delta = newWords - oldWords;
  if (delta === 0) return `${newWords.toLocaleString()} words`;
  return `${newWords.toLocaleString()} words (${delta > 0 ? "+" : ""}${delta.toLocaleString()})`;
}

// Section-aware redline for a filed amendment. Aligning by heading means a
// re-added cover page or relocated mission statement shows as "moved,
// unchanged" rather than inflating the diff. Each section word-diffs
// independently, so the per-section LCS stays small even for big documents.
function DiffView({ oldText, newText }: { oldText: string; newText: string }) {
  const diffs = useMemo(() => diffBylawSections(oldText, newText), [oldText, newText]);
  const summary = useMemo(() => {
    let adds = 0, dels = 0, changed = 0, added = 0, removed = 0, moved = 0;
    for (const d of diffs) {
      adds += d.adds;
      dels += d.dels;
      if (d.status === "changed") changed += 1;
      if (d.status === "added") added += 1;
      if (d.status === "removed") removed += 1;
      if (d.status === "moved") moved += 1;
    }
    return { adds, dels, changed, added, removed, moved };
  }, [diffs]);

  return (
    <>
      <div className="muted" style={{ marginBottom: 8, fontSize: "var(--fs-sm)" }}>
        <span style={{ color: "var(--success)" }}>+{summary.adds}</span>{" "}
        <span style={{ color: "var(--danger)" }}>−{summary.dels}</span> words changed ·{" "}
        {summary.changed} changed · {summary.added} added · {summary.removed} removed
        {summary.moved > 0 ? ` · ${summary.moved} moved` : ""}
      </div>
      <SectionRedline diffs={diffs} />
    </>
  );
}

// ============================================================================

const VIEWS = ["timeline", "current"] as const;
type View = (typeof VIEWS)[number];

export function BylawsHistoryPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canEditBylaws = loaded && can("documents:write") && can("settings:write");
  // The Paperless scan shows only once this workspace has connected Paperless.
  const paperless = usePaperless(society?._id, { enabled: loaded && can("documents:read") });
  const paperlessNeedsToken = paperless.browserMode && !paperless.hasDeviceToken;
  const canScanPaperless = canEditBylaws && paperless.active;
  // The BC Registry bylaws connector reads BC society bylaw filings (Societies
  // Online). Other entity types do not file bylaws there.
  const docs = organizationVocabulary(society);
  const registryBylawsApply = docs.societyLaw;
  // Staging from BC Registry drives the browser connector, which this deployment may not run.
  const registryStagingAvailable = registryBylawsApply && isModuleEnabled(society, "browserConnectors");
  const canStageRegistry = loaded && can("settings:manage") && registryStagingAvailable;
  const toast = useToast();
  const amendments = useQuery(
    api.bylawAmendments.list,
    society ? { societyId: society._id } : "skip",
  );

  const [view, setView] = useUrlTab<View>(VIEWS, "timeline");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [paperlessQuery, setPaperlessQuery] = useState("bylaws by-laws constitution special resolution");
  const [paperlessLimit, setPaperlessLimit] = useState(500);
  const [paperlessBusy, setPaperlessBusy] = useState(false);
  const [registryBusy, setRegistryBusy] = useState(false);
  const [lastBotSessionId, setLastBotSessionId] = useState<string | null>(null);
  // The import tools stay out of the way until asked for from the ⋯ menu.
  const [importOpen, setImportOpen] = useState(false);
  const navigate = useNavigate();
  const isPhone = useIsMobile();

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  // Order: Filed amendments, oldest first. Treat `filedAtISO` as the event date.
  const filed = (amendments ?? [])
    .filter((a: any) => a.status === "Filed" && a.filedAtISO)
    .sort((a: any, b: any) => (a.filedAtISO ?? "").localeCompare(b.filedAtISO ?? ""));

  const inFlight = (amendments ?? [])
    .filter((a: any) => a.status === "Draft" || a.status === "Consultation" || a.status === "ResolutionPassed")
    .sort((a: any, b: any) => b.updatedAtISO.localeCompare(a.updatedAtISO));

  const withdrawn = (amendments ?? []).filter((a: any) => a.status === "Withdrawn" || a.status === "Superseded");

  // Current bylaws = the proposedText of the most recently filed amendment.
  // (If you model per-section amendments, swap this for a "merge all filed" routine.)
  const current = filed[filed.length - 1];
  const firstFiledAt = filed[0]?.filedAtISO;

  const exportCurrent = () => {
    if (!current) return;
    const bodyHtml = `
      <h1>${escapeHtml(society.name)} — ${docs.bylawsTitle} (current)</h1>
      <p class="meta">Effective ${escapeHtml(formatDate(current.filedAtISO))} · Last amended ${escapeHtml(formatDateTime(current.filedAtISO))}</p>
      ${registryBylawsApply ? `<p class="meta">Filed via Societies Online.</p>` : ""}
      <pre style="font-family: inherit; white-space: pre-wrap; font-size: 11pt; line-height: 1.5;">${escapeHtml(current.proposedText)}</pre>
      <h2>Amendment history</h2>
      <ol>
        ${filed.map((a: any) => `<li>${escapeHtml(formatDate(a.filedAtISO))} — ${escapeHtml(a.title)} (For ${a.votesFor ?? "?"} · Against ${a.votesAgainst ?? 0} · Abstain ${a.abstentions ?? 0})</li>`).join("")}
      </ol>
    `;
    void exportWordDocx({
      filename: "bylaws-current.docx",
      title: `${society.name} — ${docs.bylawsTitle}`,
      bodyHtml,
    });
  };

  const needsServer = serverActionsUnavailable();
  const runPaperlessBot = async () => {
    if (!canScanPaperless || paperlessBusy) return;
    if (needsServer) {
      toast.info("Paperless scan unavailable here", serverConnectionMessage("Scanning Paperless"));
      return;
    }
    setPaperlessBusy(true);
    try {
      const result = await paperless.runImport("bylawsHistory", {
        query: paperlessQuery.trim() || undefined,
        maxDocuments: paperlessLimit,
      });
      if (!result?.sessionId) throw new Error("No offline handler returned a review session.");
      setLastBotSessionId(result.sessionId);
      toast.success(
        `Paperless ${docs.bylawsNoun} review staged`,
        `${result.bylawAmendments ?? 0} candidate version(s), ${result.visionQueue ?? 0} needing page review`,
      );
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error(`Could not scan Paperless ${docs.bylawsNoun}`, serverActionErrorMessage("Scanning Paperless", error, "Check the Paperless connection and try again."));
    } finally {
      setPaperlessBusy(false);
    }
  };

  const runRegistryBot = async () => {
    if (!canStageRegistry || registryBusy) return;
    if (needsServer) {
      toast.info("BC Registry staging unavailable here", serverConnectionMessage("Staging BC Registry bylaws"));
      return;
    }
    setRegistryBusy(true);
    try {
      const response = await authenticatedFetch("/api/v1/browser-connectors/bylaws-history/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          societyId: society._id,
          corpNum: society.incorporationNumber,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? payload?.message ?? `Request failed with ${response.status}`);
      }
      const data = payload.data ?? {};
      if (data.sessionId) {
        setLastBotSessionId(data.sessionId);
        toast.success(
          "BC Registry bylaws review staged",
          `${data.bylawAmendments ?? 0} candidate version(s), ${data.visionQueue ?? 0} needing page review`,
        );
      } else {
        toast.warn(
          "No BC Registry bylaws staged",
          data.missing?.map?.((item: any) => item.message ?? item.reason).filter(Boolean).join(" ") ?? "No matching rows were found.",
        );
      }
    } catch (error: any) {
      toast.error("Could not stage BC Registry bylaws", serverActionErrorMessage("Staging BC Registry bylaws", error, "Open a BC Registry browser session and try again."));
    } finally {
      setRegistryBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title={`${docs.bylawsTitle} history`}
        icon={<BookOpen size={16} />}
        iconColor="purple"
        description="Every filed amendment, with the diff at each step."
        info={<p>Every filed amendment from incorporation to today — with the diff at each step and the assembled current text.</p>}
        actions={
          <>
            {canEditBylaws ? (
              <CreateMenu items={[{ id: "amendment", label: "New amendment", onSelect: () => navigate("/app/bylaw-diff") }]} />
            ) : (
              <Link to="/app/bylaw-diff" className="btn-action"><GitCompare size={12} /> Review amendments</Link>
            )}
            <MoreActionsMenu
              label={isPhone ? "" : "More"}
              items={[
                ...(current ? [{ id: "export", label: `Export current ${docs.bylawsNoun}`, icon: <FileDown size={12} />, onSelect: exportCurrent }] : []),
                ...(canScanPaperless || canStageRegistry
                  ? [{
                      id: "import",
                      label: canScanPaperless && canStageRegistry ? "Import from Paperless or BC Registry…" : canScanPaperless ? "Import from Paperless…" : "Import from BC Registry…",
                      icon: <Bot size={12} />,
                      hint: needsServer ? "Needs a server connection" : undefined,
                      disabled: needsServer,
                      onSelect: () => setImportOpen(true),
                    }]
                  : []),
              ]}
            />
          </>
        }
      />

      <div style={{ marginBottom: "var(--s-4)" }}>
        <Segmented<View>
          aria-label="Governing document view"
          value={view}
          onChange={setView}
          items={[
            { id: "timeline", label: "Timeline" },
            { id: "current", label: `Current ${docs.bylawsNoun}` },
          ]}
        />
      </div>

      <ImportCandidatesNotice noun={docs.bylawAmendmentNoun} targets={["bylawAmendments"]} kinds={["bylawAmendment", "bylawRuleSet"]} documentCategory="Bylaws" emptyRegister={filed.length === 0} />
      <div className="stat-grid">
        <StatTile compact label="Filed amendments" value={String(filed.length)} />
        <StatTile compact label="In flight" value={String(inFlight.length)} sub="Drafts + active consultations" />
        {/* With one filing the first and latest dates are the same; show it once. */}
        {!(firstFiledAt && current && formatDate(firstFiledAt) === formatDate(current.filedAtISO)) && <StatTile compact
          label="First filing"
          value={firstFiledAt ? formatDate(firstFiledAt) : "—"}
          sub={firstFiledAt ? relative(firstFiledAt) : undefined}
        />}
        <StatTile compact
          label="Last amended"
          value={current ? formatDate(current.filedAtISO) : "—"}
          sub={current ? relative(current.filedAtISO) : undefined}
        />
      </div>

      {(importOpen || lastBotSessionId) && (
      <div className="card">
        <div className="card__head">
          <h2 className="card__title"><Bot size={14} /> Import bylaw versions</h2>
          <InfoPopover label="About importing bylaw versions">
            <p>{registryStagingAvailable && paperless.active ? "Stage BC Registry and Paperless sources" : registryStagingAvailable ? "Stage BC Registry sources" : "Stage Paperless sources"} as markdown {docs.bylawsNoun} versions, then approve them in Import Sessions before they update this timeline.</p>
            <p>Digital OCR is normalized into Markdown automatically. Scan-only PDFs are queued for page-by-page vision transcription and should stay pending until a reviewer confirms the text.</p>
          </InfoPopover>
          <div className="row" style={{ gap: 6, marginLeft: "auto" }}>
            {lastBotSessionId && (
              <Link to="/app/imports" className="btn-action">
                <FileSearch size={12} /> Review staged records
              </Link>
            )}
            <button className="btn-action btn-action--icon" type="button" aria-label="Close import tools" onClick={() => { setImportOpen(false); setLastBotSessionId(null); }}>
              <X size={12} />
            </button>
          </div>
        </div>
        <div className="card__body col" style={{ gap: 12 }}>
          <p className="muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>Staged versions wait for review in Import Sessions.</p>
          {paperlessNeedsToken && (
            <p className="muted" role="status" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
              Add your Paperless token on this device on the <Link to="/app/paperless">Paperless-ngx page</Link> to scan from here.
            </p>
          )}
          <div className="row" style={{ gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
            {paperless.active && (<>
            <Field label="Paperless search">
              <input
                className="input"
                disabled={!canScanPaperless}
                value={paperlessQuery}
                onChange={(event) => setPaperlessQuery(event.target.value)}
              />
            </Field>
            <Field label="Max documents">
              <input
                className="input"
                type="number"
                min={1}
                max={1179}
                disabled={!canScanPaperless}
                value={paperlessLimit}
                onChange={(event) => setPaperlessLimit(Number(event.target.value) || 1)}
              />
            </Field>
            <button className="btn-action btn-action--primary" disabled={!canScanPaperless || paperlessBusy || needsServer || paperlessNeedsToken} title={needsServer ? serverConnectionMessage("Scanning Paperless") : undefined} onClick={runPaperlessBot}>
              <Database size={12} /> {paperlessBusy ? "Scanning..." : "Scan Paperless"}
            </button>
            </>)}
            {registryStagingAvailable && (
              <button className="btn-action" disabled={!canStageRegistry || registryBusy || needsServer} title={needsServer ? serverConnectionMessage("Staging BC Registry bylaws") : undefined} onClick={runRegistryBot}>
                <FileDown size={12} /> {registryBusy ? "Staging..." : "Stage BC Registry"}
              </button>
            )}
          </div>
        </div>
      </div>
      )}

      {view === "current" && (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Current {docs.bylawsNoun}</h2>
            <span className="card__subtitle">
              {current
                ? `Effective ${formatDate(current.filedAtISO)} — last amendment: ${current.title}`
                : "No amendments filed yet."}
            </span>
          </div>
          <div className="card__body">
            {current ? (
              <pre
                style={{
                  margin: 0,
                  whiteSpace: "pre-wrap",
                  fontFamily: "var(--font-mono)",
                  fontSize: "var(--fs-sm)",
                  background: "var(--bg-subtle)",
                  padding: 16,
                  borderRadius: 6,
                  lineHeight: 1.5,
                }}
              >
                {current.proposedText}
              </pre>
            ) : (
              <div className="muted">Upload the original bylaws as a bylaw amendment to start the history.</div>
            )}
          </div>
        </div>
      )}

      {view === "timeline" && (
        <>
          {inFlight.length > 0 && (
            <div className="card">
              <div className="card__head"><h2 className="card__title">In flight</h2></div>
              <div className="card__body col" style={{ gap: 6 }}>
                {inFlight.map((a: any) => (
                  <Link
                    key={a._id}
                    to={`/app/bylaw-diff`}
                    onClick={() => {
                      // nudge the BylawDiff page to focus this one via query param
                    }}
                    className="row"
                    style={{
                      padding: 10,
                      border: "1px dashed var(--accent)",
                      background: "var(--accent-soft)",
                      borderRadius: 6,
                      gap: 8,
                    }}
                  >
                    <StatusIcon status={a.status} />
                    <strong style={{ flex: 1 }}>{a.title}</strong>
                    <Badge tone={statusTone(a.status)}>{statusLabel(a.status)}</Badge>
                    <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>Updated {relative(a.updatedAtISO)}</span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card__head"><h2 className="card__title">Filed history</h2></div>
            <div className="card__body">
              {filed.length === 0 && <div className="muted">No filed amendments yet.</div>}
              <div className="timeline-vertical">
                {filed.map((a: any, i: number) => {
                  const isExpanded = expanded.has(a._id);
                  return (
                    <div className="timeline-vertical__item" key={a._id}>
                      <span className="timeline-vertical__dot" style={{ borderColor: "var(--success)", background: "var(--success)" }} />
                      <div className="row" style={{ gap: 8 }}>
                        <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                          {formatDate(a.filedAtISO)}
                        </span>
                        <Badge tone="success">v{i + 1} · Filed</Badge>
                        {a.votesFor != null && (
                          <Badge>
                            For {a.votesFor} · Against {a.votesAgainst ?? 0} · Abstain {a.abstentions ?? 0}
                          </Badge>
                        )}
                      </div>
                      <div className="timeline-vertical__title" style={{ marginTop: 4 }}>
                        <strong>{a.title}</strong>
                      </div>
                      <div className="timeline-vertical__desc">
                        {textChangeSummary(a.baseText, a.proposedText)} · consultation {a.consultationStartedAtISO ? formatDate(a.consultationStartedAtISO) : "—"} → resolution {a.resolutionPassedAtISO ? formatDate(a.resolutionPassedAtISO) : "—"}
                      </div>
                      <div className="row" style={{ marginTop: 8, gap: 4 }}>
                        <button
                          className="btn-action"
                          onClick={() => {
                            const next = new Set(expanded);
                            if (next.has(a._id)) next.delete(a._id);
                            else next.add(a._id);
                            setExpanded(next);
                          }}
                        >
                          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          {isExpanded ? "Hide diff" : "Show diff"}
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="col" style={{ gap: 12, marginTop: 12 }}>
                          <div className="card" style={{ background: "var(--bg-subtle)" }}>
                            <div className="card__head" style={{ padding: "6px 10px" }}>
                              <h3 className="card__title" style={{ fontSize: "var(--fs-sm)" }}>Redline</h3>
                            </div>
                            <div className="card__body" style={{ padding: 12 }}>
                              <DiffView oldText={a.baseText} newText={a.proposedText} />
                            </div>
                          </div>

                          <div className="card" style={{ background: "var(--bg-base)" }}>
                            <div className="card__head" style={{ padding: "6px 10px" }}>
                              <h3 className="card__title" style={{ fontSize: "var(--fs-sm)" }}>Lifecycle</h3>
                            </div>
                            <div className="card__body" style={{ padding: 12 }}>
                              <div className="timeline-vertical">
                                {a.history
                                  .slice()
                                  .reverse()
                                  .map((ev: any, j: number) => (
                                    <div className="timeline-vertical__item" key={j}>
                                      <span className="timeline-vertical__dot" style={{ borderColor: eventColor(ev.action) }} />
                                      <div className="row">
                                        <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>{formatDateTime(ev.atISO)}</span>
                                        <Badge tone={eventTone(ev.action)}>
                                          {eventIcon(ev.action)} {eventLabel(ev.action)}
                                        </Badge>
                                      </div>
                                      <div className="timeline-vertical__title"><strong>{ev.actor}</strong></div>
                                      {ev.note && <div className="timeline-vertical__desc">{ev.note}</div>}
                                    </div>
                                  ))}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {withdrawn.length > 0 && (
            <>
              <div className="spacer-6" />
              <div className="card">
                <div className="card__head"><h2 className="card__title">Withdrawn / superseded</h2></div>
                <div className="card__body col" style={{ gap: 6 }}>
                  {withdrawn.map((a: any) => (
                    <div key={a._id} className="row" style={{ padding: 8, border: "1px solid var(--border)", borderRadius: 6 }}>
                      <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                        {formatDate(a.updatedAtISO)}
                      </span>
                      <strong style={{ flex: 1 }}>{a.title}</strong>
                      <Badge tone="danger">{statusLabel(a.status)}</Badge>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function statusLabel(s: string): string {
  switch (s) {
    case "Draft": return "Draft";
    case "Consultation": return "In consultation";
    case "ResolutionPassed": return "Resolution passed";
    case "Filed": return "Filed";
    case "Withdrawn": return "Withdrawn";
    case "Superseded": return "Superseded";
    default: return s;
  }
}
function statusTone(s: string): any {
  if (s === "Filed" || s === "ResolutionPassed") return "success";
  if (s === "Withdrawn" || s === "Superseded") return "danger";
  if (s === "Consultation") return "warn";
  return "accent";
}
function StatusIcon({ status }: { status: string }) {
  if (status === "Draft") return <PenLine size={14} style={{ color: "var(--accent)" }} />;
  if (status === "Consultation") return <MessageSquare size={14} style={{ color: "var(--warn)" }} />;
  if (status === "ResolutionPassed") return <CheckCircle2 size={14} style={{ color: "var(--success)" }} />;
  return <Flag size={14} />;
}

function eventLabel(action: string): string {
  switch (action) {
    case "created": return "Draft created";
    case "edited": return "Edited";
    case "consultation_started": return "Consultation started";
    case "resolution_passed": return "Resolution passed";
    case "filed": return "Filed";
    case "withdrawn": return "Withdrawn";
    default: return action;
  }
}
function eventTone(action: string): any {
  if (action === "resolution_passed" || action === "filed") return "success";
  if (action === "consultation_started") return "warn";
  if (action === "withdrawn") return "danger";
  return "accent";
}
function eventColor(action: string): string {
  if (action === "resolution_passed" || action === "filed") return "var(--success)";
  if (action === "consultation_started") return "var(--warn)";
  if (action === "withdrawn") return "var(--danger)";
  return "var(--accent)";
}
function eventIcon(action: string) {
  const size = 10;
  if (action === "consultation_started") return <MessageSquare size={size} />;
  if (action === "resolution_passed") return <ClipboardCheck size={size} />;
  if (action === "filed") return <Flag size={size} />;
  if (action === "withdrawn") return <Undo2 size={size} />;
  return <PenLine size={size} />;
}
