import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { ArrowLeft, Download } from "lucide-react";
import { SiteEvidenceReview } from "@ahzs645/legalkit/site-evidence-react";
import "@ahzs645/legalkit/site-evidence.css";
import { decodeSiteEvidence, encodeSiteEvidence, MAX_SITE_EVIDENCE_BYTES, type GisSiteEvidence } from "@ahzs645/legalkit/site-evidence";
import { api } from "@/lib/convexApi";
import type { Doc } from "../../convex/_generated/dataModel";
import { formatMeetingDate } from "../../shared/meetingDates";
import { organizationTimeZone } from "../../shared/organizationDomain";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { useThemePreference } from "../hooks/useThemePreference";
import { appRouteBasePath } from "../lib/appRouteHref";
import { getAuthMode } from "../lib/authMode";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { boardDecisionChoices, canPrepareBoardEvidence, isSiteBoardMeeting, siteBoardEvidence, type SiteBoardMeeting, type SiteBoardMinutes } from "../lib/siteBoardEvidence";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";

const STATUS_LABELS = {
  approved: "Approved in adopted board minutes",
  declined: "Defeated in adopted board minutes",
  draft: "Draft or unverified record",
  withdrawn: "Withdrawn",
  superseded: "Superseded",
} as const;

function downloadEvidence(json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "societyer-board-site-evidence.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function MotionSiteEvidencePage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  if (society === undefined || (society && !loaded)) return <PageLoading />;
  if (!society) return <SeedPrompt />;
  const authorized = canPrepareBoardEvidence(can);

  return (
    <div className="page">
      <PageHeader
        title="Site evidence"
        actions={<Link className="btn-action" to="/app/motions"><ArrowLeft size={14} aria-hidden="true" /> Motions</Link>}
      />
      {authorized
        ? <BoardEvidenceWorkspace key={society._id} society={society} />
        : <p className="notice">You need permission to read board records and download exports to prepare site evidence.</p>}
    </div>
  );
}

function BoardEvidenceWorkspace({ society }: { society: Doc<"societies"> }) {
  const { resolvedTheme } = useThemePreference();
  const [gis, setGis] = useState<GisSiteEvidence>();
  const [gisError, setGisError] = useState<string>();
  const [exportError, setExportError] = useState<string>();
  const [meetingId, setMeetingId] = useState("");
  const [motionId, setMotionId] = useState("");
  const [attestedKey, setAttestedKey] = useState("");
  const [includeSourceLink, setIncludeSourceLink] = useState(false);
  const importVersion = useRef(0);
  const allMeetings = useQuery(api.meetings.list, { societyId: society._id }) as SiteBoardMeeting[] | undefined;
  const meetings = useMemo(() => allMeetings?.filter((meeting) => isSiteBoardMeeting(meeting, society._id)) ?? [], [allMeetings, society._id]);
  const meeting = meetings.find(({ _id }) => _id === meetingId);
  const minutes = useQuery(api.minutes.getByMeeting, meeting ? { meetingId: meeting._id } : "skip") as SiteBoardMinutes | null | undefined;
  const zone = organizationTimeZone(society);
  const decisions = useMemo(() => meeting && minutes ? boardDecisionChoices(society._id, meeting, minutes, zone) : [], [society._id, meeting, minutes, zone]);
  const decision = decisions.find(({ recordId }) => recordId === motionId);
  const reviewKey = gis && decision ? JSON.stringify([gis.site, gis.source, decision.recordId, decision.recordVersion, decision.status, decision.decidedAt, decision.text]) : "";
  const attested = Boolean(reviewKey && reviewKey === attestedKey);
  const trustedRestrictedOrigin = window.location.protocol === "https:" && !isLocalDataRuntime() && getAuthMode() !== "none"
    ? window.location.origin : undefined;
  const sourceUrl = includeSourceLink && trustedRestrictedOrigin && meeting
    ? `${trustedRestrictedOrigin}${appRouteBasePath()}/app/meetings/${encodeURIComponent(meeting._id)}`
    : undefined;
  const board = useMemo(() => attested && gis && decision ? siteBoardEvidence(gis.site, decision, sourceUrl) : undefined, [attested, gis, decision, sourceUrl]);

  function clearConfirmation() {
    setAttestedKey("");
    setIncludeSourceLink(false);
    setExportError(undefined);
  }

  async function readGisFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    const request = ++importVersion.current;
    setGis(undefined);
    setGisError(undefined);
    clearConfirmation();
    if (!file) return;
    try {
      if (file.size > MAX_SITE_EVIDENCE_BYTES) throw new Error("Choose a GIS evidence file no greater than 64 KiB.");
      const evidence = decodeSiteEvidence(await file.text());
      if (evidence.kind !== "gis") throw new Error("Choose the GIS evidence file for the current site revision.");
      if (request === importVersion.current) setGis(evidence);
    } catch (error) {
      if (request === importVersion.current) setGisError(error instanceof Error ? error.message : "The GIS evidence file could not be read.");
    }
  }

  function exportBoard() {
    if (!board) return;
    try {
      downloadEvidence(encodeSiteEvidence(board, { includeRestrictedSourceUrl: Boolean(sourceUrl) }));
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "The board evidence could not be exported.");
    }
  }

  return (
    <>
      <section className="card board-evidence" aria-labelledby="board-evidence-heading">
        <div className="card__head"><h2 id="board-evidence-heading" className="card__title">Prepare board evidence</h2></div>
        <div className="card__body col" style={{ gap: 12 }}>
          <p className="muted">Choose a GIS file and a recorded motion, then confirm they refer to the same site. To check existing files instead, open the review below.</p>
          <div className="col" style={{ gap: 4 }}>
            <label htmlFor="gis-site-file">GIS evidence file</label>
            <input id="gis-site-file" className="input" type="file" accept=".json,application/json" onChange={(event) => void readGisFile(event)} />
            {gisError && <p role="alert">{gisError}</p>}
            {gis && <p><strong>Site</strong> {gis.site.siteId} · <strong>Boundary revision</strong> {gis.site.boundaryVersion}</p>}
          </div>
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            <div className="col" style={{ gap: 4 }}>
              <label htmlFor="site-board-meeting">Board meeting</label>
              <select id="site-board-meeting" className="input" disabled={!meetings.length} value={meetingId} onChange={(event) => { setMeetingId(event.target.value); setMotionId(""); clearConfirmation(); }}>
                <option value="">{allMeetings === undefined ? "Loading meetings…" : meetings.length ? "Choose a held board meeting" : "No held board meetings"}</option>
                {meetings.map((item) => <option value={item._id} key={item._id}>{item.title} · {formatMeetingDate(item, { withTime: false, timeZone: zone })}</option>)}
              </select>
            </div>
            {meeting && (
              <div className="col" style={{ gap: 4 }}>
                <label htmlFor="site-board-motion">Board motion</label>
                <select id="site-board-motion" className="input" value={motionId} disabled={!decisions.length} onChange={(event) => { setMotionId(event.target.value); clearConfirmation(); }}>
                  <option value="">{minutes === undefined ? "Loading minutes…" : decisions.length ? "Choose a motion to inspect" : "No eligible motions"}</option>
                  {decisions.map((item) => <option value={item.recordId} key={item.recordId}>{item.title}</option>)}
                </select>
              </div>
            )}
          </div>
          {decision && (
            <div className="col" style={{ gap: 8 }}>
              <p><strong>{STATUS_LABELS[decision.status]}</strong>{decision.decidedAt && ` · ${decision.decidedAt}`}</p>
              <blockquote style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{decision.text}</blockquote>
              <Link to={decision.sourcePath}>Open motion in Societyer</Link>
              <label>
                <input type="checkbox" disabled={!gis} checked={attested} onChange={(event) => setAttestedKey(event.target.checked ? reviewKey : "")} />{" "}
                I reviewed the motion and confirm it applies to this site and boundary revision
              </label>
              {trustedRestrictedOrigin && <label>
                <input type="checkbox" disabled={!attested} checked={includeSourceLink} onChange={(event) => setIncludeSourceLink(event.target.checked)} />{" "}
                Include Societyer link (requires sign-in)
              </label>}
              <p className="muted">The export contains the recorded outcome and your association with the site. The motion text stays in Societyer.</p>
            </div>
          )}
          <div>
            <button type="button" className="btn" disabled={!board} onClick={exportBoard}><Download size={14} aria-hidden="true" /> Download board evidence</button>
            {exportError && <p role="alert">{exportError}</p>}
          </div>
        </div>
      </section>
      <details className="card site-evidence-review">
        <summary>Review site evidence</summary>
        <div className="card__body">
          <p className="review-project-note">
            Your GIS file and confirmed board decision appear here automatically. Files you open below take their place for this review until you remove them.
          </p>
          <SiteEvidenceReview showHeading={false} gisEvidence={gis} boardEvidence={board} theme={resolvedTheme} trustedRestrictedOrigin={trustedRestrictedOrigin} />
        </div>
      </details>
    </>
  );
}
