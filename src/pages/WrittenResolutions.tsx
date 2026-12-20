import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { RecordFormDrawer } from "../components/RecordFormDrawer";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { legalGovernanceProfile } from "../../shared/legalGovernanceProfiles";
import { resolutionCountUnitLabel } from "../../shared/writtenResolutionEvidence";
import { CitationBadge } from "../components/CitationTooltip";
import { useSociety } from "../hooks/useSociety";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { Progress } from "../components/primitives";
import { Plus, PenLine, Trash2 } from "lucide-react";
import { formatDate } from "../lib/format";
import { useToast } from "../components/Toast";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { useMemo } from "react";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTablePhoneCard,
  recordText,
  useObjectRecordTableData,
  type RecordTableCardRecord,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";

type ResolutionStatusRecord = {
  status?: string;
  circulatedAtISO?: string;
  noticeProgress?: { overdue?: boolean };
  nonSignerNoticeStatus?: string;
};

function resolutionStatusBadge(record: ResolutionStatusRecord) {
  if (record.status === "Review required") return <Badge tone="warn">Review required</Badge>;
  if (record.status === "Count certification required") return <Badge tone="warn">Voting closed · certify count</Badge>;
  if (record.noticeProgress?.overdue) return <Badge tone="danger">{record.status} · notice overdue</Badge>;
  if (record.nonSignerNoticeStatus === "Required") return <Badge tone="warn">{record.status} · notice required</Badge>;
  if (record.nonSignerNoticeStatus === "Deadline review required") return <Badge tone="warn">{record.status} · notice date review</Badge>;
  if (record.nonSignerNoticeStatus === "Complete late") return <Badge tone="warn">{record.status} · notice recorded late</Badge>;
  const daysCirculating = record.circulatedAtISO
    ? Math.floor((Date.now() - new Date(record.circulatedAtISO).getTime()) / 86_400_000)
    : null;
  const isStale = record.status === "Circulating" && daysCirculating !== null && daysCirculating > 30;
  // A long-circulating resolution says so in its status chip rather than in a second red line.
  if (isStale) return <Badge tone="danger">{`Circulating · ${daysCirculating} days`}</Badge>;
  return <Badge tone={record.status === "Carried" ? "success" : record.status === "Failed" ? "danger" : "warn"}>{record.status}</Badge>;
}

function localDateTimeInput(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function localDateInput(date = new Date()) {
  return localDateTimeInput(date).slice(0, 10);
}
function optionalTimestamp(value?: string) {
  return value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : undefined;
}
function actualTimestamp(value: string) {
  if (!value || !Number.isFinite(new Date(value).getTime())) throw new Error("Enter the actual event date and time.");
  return new Date(value).toISOString();
}
function eventTime(value?: string) {
  return value && Number.isFinite(new Date(value).getTime()) ? `${new Date(value).toLocaleString()} (${value})` : "Not established";
}

export function WrittenResolutionsPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("motions:write");
  const items = useQuery(api.writtenResolutions.list, society ? { societyId: society._id } : "skip");
  const create = usePermissionedMutation(api.writtenResolutions.create, canWrite);
  const sign = usePermissionedMutation(api.writtenResolutions.sign, canWrite);
  const markFailed = usePermissionedMutation(api.writtenResolutions.markFailed, canWrite);
  const { moveOne } = useRecycleRecords();
  const remove = usePermissionedMutation(api.writtenResolutions.remove, canWrite);
  const recordNotice = usePermissionedMutation(api.writtenResolutions.recordNotice, canWrite);
  const certifyVoteCount = usePermissionedMutation(api.writtenResolutions.certifyVoteCount, canWrite);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>(null);
  const [consent, setConsent] = useState<any>(null);
  const [notice, setNotice] = useState<any>(null);
  const [details, setDetails] = useState<any>(null);
  const [certify, setCertify] = useState<any>(null);
  const preview = useQuery(api.writtenResolutions.preview, society && open && form ? {
    societyId: society._id, body: form.body, kind: form.kind, recordDateISO: form.recordDateISO || undefined, specialMajority: form.specialMajority || undefined,
    circulatedAtISO: optionalTimestamp(form.circulatedAtLocal), route: form.body === "members" ? form.route : undefined,
    directorsOverride: form.body === "directors" && form.directorsOverrideEnabled ? { numerator: Number(form.overrideNumerator), denominator: Number(form.overrideDenominator) } : undefined,
  } : "skip");
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "writtenResolution",
    viewId: currentViewId,
  });
  // Status can read "Circulating · 186 days"; give it room.
  const hydratedView = useMemo(() => tableData.hydratedView ? {
    ...tableData.hydratedView,
    columns: tableData.hydratedView.columns.map((column) => column.field.name === "status" ? { ...column, size: Math.max(column.size, 190) } : column),
  } : null, [tableData.hydratedView]);
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  const records = useMemo(
    () => (items ?? []).map((r: any) => ({ ...r, signatureCount: r.signatures?.length ?? 0 })),
    [items],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const vocab = organizationVocabulary(society);
  const profile = legalGovernanceProfile(society);

  const openNew = () => {
    if (!canWrite) return;
    setForm({
      title: "",
      text: "",
      kind: "Special",
      body: vocab.isCorporation ? "shareholders" : "members",
      // The organization's calendar date of circulation; the server checks it in the organization's time zone.
      recordDateISO: localDateInput(),
      circulatedAtLocal: localDateTimeInput(),
      // The BC company special majority is a default to check against the articles, never preselected.
      specialMajority: "",
      route: "written_consent", votingRouteEvidence: "", votingClosesAtLocal: "",
      directorsOverrideEnabled: false, overrideNumerator: "", overrideDenominator: "", directorsOverrideEvidence: "",
      governingInstrumentEvidence: "", electorateEvidence: "", circulationEvidence: "", authorityReviewed: false,
    });
    setOpen(true);
  };
  const save = async () => {
    if (!canWrite) return;
    try {
      const { circulatedAtLocal, votingClosesAtLocal, route, votingRouteEvidence, directorsOverrideEnabled, overrideNumerator, overrideDenominator, directorsOverrideEvidence, specialMajority, ...payload } = form;
      const voteRoute = payload.body === "members" && route === "mail_electronic_vote";
      const override = payload.body === "directors" && directorsOverrideEnabled;
      await create({ societyId: society._id, ...payload, circulatedAtISO: actualTimestamp(circulatedAtLocal),
        ...(specialMajority ? { specialMajority } : {}),
        ...(voteRoute ? { route, votingRouteEvidence, votingClosesAtISO: actualTimestamp(votingClosesAtLocal) } : {}),
        ...(override ? { directorsOverride: { numerator: Number(overrideNumerator), denominator: Number(overrideDenominator) }, directorsOverrideEvidence } : {}),
      });
      setOpen(false);
      toast.success("Circulation and the legal electorate recorded.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to record the resolution."); }
  };

  return (
    <div className="page">
      <PageHeader
        title="Written resolutions"
        icon={<PenLine size={16} />}
        iconColor="purple"
        description={vocab.isCorporation
          ? "Directors' and shareholders' resolutions passed in writing instead of at a meeting."
          : vocab.societyLaw
            ? "Members' resolutions passed in writing instead of at a meeting."
            : "Resolutions passed in writing instead of at a meeting."}
        info={<p>{vocab.societyLaw ? "Ordinary member resolutions in writing require at least two-thirds of voting members; special resolutions require all voting members. " : "The governing Act and the reviewed articles or by-laws determine the electorate and written-consent threshold. "}Record circulation to every eligible voter and retain evidence of each consent. Annual waivers, special class rights and director conflict exceptions need specific review.</p>}
        actions={
          <button className="btn-action btn-action--primary" disabled={!canWrite} onClick={openNew}>
            <Plus size={12} /> New resolution
          </button>
        }
      />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="written resolution" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="writtenResolutions"
          objectMetadata={tableData.objectMetadata}
          hydratedView={hydratedView}
          records={records}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<PenLine size={14} />}
            label="All written resolutions"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || items === undefined}
            renderPhoneCard={(record: RecordTableCardRecord, { selecting }) => (
              <RecordTablePhoneCard
                title={recordText(record.title)}
                badge={resolutionStatusBadge(record as ResolutionStatusRecord)}
                meta={[recordText(record.kind), formatDate(recordText(record.circulatedAtISO))]}
                onOpen={() => setDetails(record)}
                selecting={selecting}
                variant="auto"
              />
            )}
            renderCell={({ record, field }) => {
              if (field.name === "kind") return <Badge tone={record.kind === "Special" ? "warn" : "neutral"}>{record.kind}</Badge>;
              if (field.name === "circulatedAtISO") return <span style={{ whiteSpace: "nowrap" }}>{formatDate(record.circulatedAtISO)}</span>;
              if (field.name === "signatureCount") {
                if (record.voteProgress) return <span className="muted" style={{ fontSize: "var(--fs-xs)", whiteSpace: "nowrap" }}>{record.voteProgress.count} for · {record.voteProgress.against} against{record.voteProgress.cast ? ` · ${record.voteProgress.requiredCount} needed` : ""}</span>;
                const count = record.consentProgress?.count ?? 0;
                // Count and bar on one line, centred in the row.
                return (
                  <div className="row row--nowrap" style={{ gap: 8, alignItems: "center", minWidth: 120 }}>
                    <span className="muted" style={{ fontSize: "var(--fs-xs)", whiteSpace: "nowrap" }}>{count} / {record.requiredCount} {resolutionCountUnitLabel(record.requiredCount, record.countUnit && record.countUnit !== "people" ? record.countUnit : undefined)}</span>
                    <div style={{ flex: 1, minWidth: 48 }}>
                      <Progress value={Math.min(100, (count / Math.max(1, record.requiredCount)) * 100)} tone={record.consentProgress?.thresholdMet ? "success" : undefined} />
                    </div>
                  </div>
                );
              }
              if (field.name === "status") return resolutionStatusBadge(record);
              return undefined;
            }}
            renderRowActions={(r) => (
              <>
                <button className="btn btn--ghost btn--sm" onClick={() => setDetails(r)}>Evidence</button>
                {(["Circulating", "Review required", "Carried"].includes(r.status) || (r.status === "Count certification required" && !r.voteCountCertifiedAtISO)) && !r.legacyEvidence && r.consentProgress?.people < r.electorate?.length && (
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={!canWrite}
                    onClick={() => setConsent({ record: r, electorKey: "", evidence: "", signedAtLocal: "", vote: r.voteProgress ? "" : undefined })}
                  >
                    <PenLine size={12} /> {r.voteProgress ? "Record vote" : "Record consent"}
                  </button>
                )}
                {r.voteProgress?.closed && !r.voteCountCertifiedAtISO && r.status !== "Failed" && (
                  <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => setCertify({ record: r, evidence: "" })}>Certify count</button>
                )}
                {r.noticeProgress?.required && <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => setNotice({ record: r, selectedKeys: [], givenAtLocal: "", evidence: "", dueDateISO: r.noticeProgress.deadlineReviewed ? r.nonSignerNoticeDueDateISO : "", calendarEvidence: r.noticeProgress.deadlineReviewed ? r.nonSignerNoticeCalendarEvidence : "", timeZone: r.nonSignerNoticeTimeZone ?? "America/Toronto" })}>Notice records</button>}
                {r.status === "Circulating" && (
                  <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => canWrite && markFailed({ id: r._id })}>Mark failed</button>
                )}
                <button className="btn btn--ghost btn--sm btn--icon" aria-label={`Move ${r.title} to Recycle Bin`} disabled={!canWrite || (r.signatures?.length ?? 0) > 0} onClick={() => canWrite && moveOne(() => remove({ id: r._id }))}><Trash2 size={12} /></button>
              </>
            )}
          />
        </RecordTableScope>
      ) : null}

      <RecordFormDrawer
        open={open && canWrite}
        onClose={() => setOpen(false)}
        title="New written resolution"
        draft={form}
        onSave={save} disabled={!canWrite || !preview || !form?.authorityReviewed}
        saveLabel="Record circulation"
        allowShortcut={false}
      >
        {form && (
          <div>
            <Field label="Title"><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
            <Field label="Resolution text"><MarkdownEditor rows={4} value={form.text} onChange={(markdown) => setForm({ ...form, text: markdown })} /></Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Decision body"><Select value={form.body} onChange={(body) => setForm({ ...form, body, requiredCount: undefined })} options={[{ value: vocab.isCorporation ? "shareholders" : "members", label: vocab.isCorporation ? "Shareholders" : "Members" }, { value: "directors", label: "Directors" }]} /></Field>
              <Field label="Kind"><Select value={form.kind} onChange={(kind) => setForm({ ...form, kind, requiredCount: undefined })} options={[{ value: "Ordinary", label: "Ordinary" }, { value: "Special", label: "Special" }]} /></Field>
            </div>
            <Field label="Actual circulation date and time" hint={`Enter your local time. Record a new circulation within 72 hours after it occurred; dates are checked on the organization's calendar${preview?.timeZone ? ` (${preview.timeZone})` : ""}. Keep historical signed resolutions with their original electorate evidence; the current register cannot prove a historical electorate.`}><input className="input" type="datetime-local" step="1" max={localDateTimeInput()} value={form.circulatedAtLocal} onChange={(e) => setForm({ ...form, circulatedAtLocal: e.target.value })} /></Field>
            <Field label="Electorate record date" hint={form.body === "shareholders" ? "On or before the circulation date and within the record-date window. Historical shareholder dates require a reconciled transaction history." : `Must be the circulation date${preview?.circulationDateISO ? ` (${preview.circulationDateISO})` : ""}. The current member or director register is frozen when circulation is recorded.`}><input className="input" type="date" value={form.recordDateISO} onChange={(e) => setForm({ ...form, recordDateISO: e.target.value })} /></Field>
            {profile?.id === "bc_company" && form.kind === "Ordinary" && form.body === "shareholders" && <Field label="Special majority set by the articles" hint="Two-thirds is the statutory default only when the articles are silent. The articles may set up to three-quarters, and specified legacy companies use three-quarters. Check the articles before choosing."><Select value={form.specialMajority} onChange={(specialMajority) => setForm({ ...form, specialMajority, requiredCount: undefined })} options={[{ value: "", label: "Check the articles, then choose" }, { value: "two_thirds", label: "Two-thirds (statutory default; articles checked)" }, { value: "three_quarters", label: "Three-quarters (articles or legacy company)" }]} /></Field>}
            {profile?.resolutions.memberMailElectronicVote && form.body === "members" && <>
              <Field label="Decision route" hint="Voting by mail or electronic means is available only where the bylaws authorize it. It counts votes cast: a simple majority for an ordinary resolution, at least two-thirds for a special resolution."><Select value={form.route} onChange={(route) => setForm({ ...form, route, requiredCount: undefined })} options={[{ value: "written_consent", label: "Written consent of voting members" }, { value: "mail_electronic_vote", label: "Vote by mail or electronic means (bylaws authorize)" }]} /></Field>
              {form.route === "mail_electronic_vote" && <>
                <Field label="Bylaw provision and voting procedure"><textarea className="input" value={form.votingRouteEvidence} onChange={(e) => setForm({ ...form, votingRouteEvidence: e.target.value })} placeholder="Bylaw clause authorizing mail or electronic voting, ballot method and how votes are verified" /></Field>
                <Field label="Voting closes" hint="Enter your local time. Votes cast after this time are not counted."><input className="input" type="datetime-local" step="1" value={form.votingClosesAtLocal} onChange={(e) => setForm({ ...form, votingClosesAtLocal: e.target.value })} /></Field>
              </>}
            </>}
            {profile?.resolutions.directorsWrittenOverride && form.body === "directors" && <>
              <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={form.directorsOverrideEnabled} onChange={(e) => setForm({ ...form, directorsOverrideEnabled: e.target.checked, requiredCount: undefined })} />The {vocab.isCorporation ? "articles" : "bylaws"} set a lesser number than all directors</label>
              {form.directorsOverrideEnabled && <>
                <p className="muted">{profile.resolutions.directorsWrittenOverride.provision} Unanimous consent remains the default.</p>
                <div className="row" style={{ gap: 12 }}>
                  <Field label="Directors required (numerator)"><input className="input" type="number" min={1} value={form.overrideNumerator} onChange={(e) => setForm({ ...form, overrideNumerator: e.target.value })} /></Field>
                  <Field label="Out of (denominator)"><input className="input" type="number" min={2} value={form.overrideDenominator} onChange={(e) => setForm({ ...form, overrideDenominator: e.target.value })} /></Field>
                </div>
                <Field label="Governing-instrument clause"><textarea className="input" value={form.directorsOverrideEvidence} onChange={(e) => setForm({ ...form, directorsOverrideEvidence: e.target.value })} placeholder="Document version and clause that sets the lesser number" /></Field>
              </>}
            </>}
            {preview && <div className="notice"><p>{preview.electorate.length} eligible {resolutionCountUnitLabel(preview.electorate.length, "people")} · {preview.total} {resolutionCountUnitLabel(preview.total, preview.rule.unit)}. {preview.rule.basis === "votes_cast" ? `Required: ${preview.rule.strict ? "more than" : "at least"} ${preview.rule.numerator}/${preview.rule.denominator} of votes cast.` : `Required: ${preview.requiredCount} ${resolutionCountUnitLabel(preview.requiredCount, preview.rule.unit)}.`}</p>{preview.rule.sourceIds.map((id: string) => <CitationBadge key={id} citationId={id} />)}{preview.caveat && <p>{preview.caveat}</p>}{preview.issues.map((issue: string) => <p key={issue}>{issue}</p>)}{(preview.reviewNotes ?? []).map((note: string) => <p key={note} className="muted">{note}</p>)}</div>}
            {preview?.rule.basis !== "votes_cast" && <Field label="Higher required count, if the governing documents require one" hint="The server rejects a count below the statutory baseline."><input className="input" type="number" min={preview?.requiredCount ?? 1} max={preview?.total} value={form.requiredCount ?? ""} placeholder={String(preview?.requiredCount ?? "")} onChange={(e) => setForm({ ...form, requiredCount: e.target.value ? Number(e.target.value) : undefined })} /></Field>}
            <Field label="Articles / by-laws and threshold evidence"><textarea className="input" value={form.governingInstrumentEvidence} onChange={(e) => setForm({ ...form, governingInstrumentEvidence: e.target.value })} placeholder="Document version, clause, and any higher majority or unanimous agreement" /></Field>
            <Field label="Electorate and authority review"><textarea className="input" value={form.electorateEvidence} onChange={(e) => setForm({ ...form, electorateEvidence: e.target.value })} placeholder="Register completeness, record-date authority, voting classes, and director conflicts where relevant" /></Field>
            <Field label="Evidence of circulation to every eligible voter"><textarea className="input" value={form.circulationEvidence} onChange={(e) => setForm({ ...form, circulationEvidence: e.target.value })} placeholder="Recipients, dispatch date, and the exact circulated text or document reference" /></Field>
            <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={form.authorityReviewed} onChange={(e) => setForm({ ...form, authorityReviewed: e.target.checked })} />I reviewed the decision rule, legal electorate and any separate class, conflict or annual waiver requirements.</label>
          </div>
        )}
      </RecordFormDrawer>
      <Drawer open={!!consent && canWrite} onClose={() => setConsent(null)} title="Record consent evidence" footer={<><button className="btn" onClick={() => setConsent(null)}>Cancel</button><button className="btn btn--accent" disabled={!consent?.electorKey || !consent?.evidence?.trim() || !consent?.signedAtLocal || (consent?.vote !== undefined && !consent?.vote)} onClick={async () => {
        try { await sign({ id: consent.record._id, electorKey: consent.electorKey, consentEvidence: consent.evidence, signedAtISO: actualTimestamp(consent.signedAtLocal), ...(consent.vote ? { vote: consent.vote } : {}) }); setConsent(null); toast.success(consent.vote ? "Vote evidence and its actual time recorded." : "Consent evidence and its actual date recorded."); } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to record consent."); }
      }}>{consent?.vote !== undefined ? "Record vote" : "Record consent"}</button></>}>
        {consent?.vote !== undefined && <Field label="Vote cast" hint="Votes cast by mail or electronic means count for or against; members who did not vote are not counted."><Select value={consent.vote} onChange={(vote) => setConsent({ ...consent, vote })} options={[{ value: "", label: "Choose" }, { value: "for", label: "For" }, { value: "against", label: "Against" }]} /></Field>}
        {consent && <><p>Record consent already given by the named voter. Keep the signed counterpart or verified electronic consent with the organization’s records. Your account and the time of entry are recorded separately from the signer's actual consent time.</p><Field label="Signer from the frozen electorate"><Select value={consent.electorKey} onChange={(electorKey) => setConsent({ ...consent, electorKey })} options={[{ value: "", label: "Choose a signer" }, ...consent.record.electorate.filter((elector: any) => !consent.record.signatures.some((signature: any) => signature.electorKey === elector.key)).map((elector: any) => ({ value: elector.key, label: `${elector.name} · ${elector.weight} ${consent.record.countUnit}` }))]} /></Field><Field label="Actual consent date and time" hint={`Enter local time from the evidence. Circulation: ${eventTime(consent.record.circulatedAtISO)}. Passage is determined from the chronological consent evidence, including consents entered later.`}><input className="input" type="datetime-local" step="1" max={localDateTimeInput()} value={consent.signedAtLocal} onChange={(e) => setConsent({ ...consent, signedAtLocal: e.target.value })} /></Field><Field label="Consent evidence"><textarea className="input" value={consent.evidence} onChange={(e) => setConsent({ ...consent, evidence: e.target.value })} placeholder="Signed document or counterpart reference, actual consent date, and verification details" /></Field></>}
      </Drawer>
      <Drawer open={!!notice && canWrite} onClose={() => setNotice(null)} title="Notice to non-signing shareholders" footer={<><button className="btn" onClick={() => setNotice(null)}>Cancel</button><button className="btn btn--accent" onClick={async () => {
        try {
          const notices = notice.selectedKeys.map((electorKey: string) => ({ electorKey, givenAtISO: actualTimestamp(notice.givenAtLocal), evidence: notice.evidence }));
          await recordNotice({ id: notice.record._id, notices, ...(notice.dueDateISO || notice.calendarEvidence ? { dueDateISO: notice.dueDateISO, calendarEvidence: notice.calendarEvidence, timeZone: notice.timeZone } : {}) });
          setNotice(null); toast.success("Individual notice evidence and deadline review recorded.");
        } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to record notice."); }
      }}>Save notice record</button></>}>
        {notice && <>
          <p>OBCA s.104(3) requires written notice within {notice.record.nonSignerNoticeBusinessDays} business days after the statutory share majority signed. Give each non-signer the resolution and a description of and reasons for the business. This records evidence of notice already given.</p>
          <p><strong>Statutory majority reached:</strong> {eventTime(notice.record.noticeProgress.triggeredAtISO)}<br /><strong>Reviewed passage threshold reached:</strong> {eventTime(notice.record.completedAtISO)}</p>
          {notice.record.requiredCount > notice.record.statutoryRequiredCount && <p className="notice">The governing documents require a higher passage threshold. The notice reminder conservatively starts at the earlier statutory share-majority event. Review the interaction with the articles or unanimous shareholder agreement.</p>}
          <Field label="Reviewed notice deadline" hint="Review the 10-business-day period using the applicable Ontario holidays and any special proclamation. This field records your reviewed date; it is not a weekday-only calculator."><input className="input" type="date" value={notice.dueDateISO} onChange={(e) => setNotice({ ...notice, dueDateISO: e.target.value })} /></Field>
          <Field label="Time zone for the deadline"><Select value={notice.timeZone} onChange={(timeZone) => setNotice({ ...notice, timeZone })} options={[{ value: "America/Toronto", label: "Ontario — Eastern time" }, { value: "America/Winnipeg", label: "Northwestern Ontario — Central time" }]} /></Field>
          <Field label="Business-day and holiday calendar evidence"><textarea className="input" value={notice.calendarEvidence} onChange={(e) => setNotice({ ...notice, calendarEvidence: e.target.value })} placeholder="Reviewed 10-business-day calculation, applicable holidays, source and governing-document interaction" /></Field>
          <Field label="Recipients covered by this evidence" hint="Select each shareholder to whom this notice was actually given. Previously recorded recipients remain in the audit history."><div className="stack">{notice.record.noticeProgress.recipients.map((elector: any) => <label key={elector.key} className="row" style={{ gap: 8 }}><input type="checkbox" checked={notice.selectedKeys.includes(elector.key)} onChange={(e) => setNotice({ ...notice, selectedKeys: e.target.checked ? [...notice.selectedKeys, elector.key] : notice.selectedKeys.filter((key: string) => key !== elector.key) })} />{elector.name}{elector.recorded ? ` — notice recorded ${formatDate(elector.givenAtISO)}` : " — notice outstanding"}</label>)}</div></Field>
          <Field label="Actual date and time written notice was given" hint="Enter local time and retain evidence of the delivery method and any applicable deemed-delivery rule. Entry time is recorded separately."><input className="input" type="datetime-local" step="1" max={localDateTimeInput()} value={notice.givenAtLocal} onChange={(e) => setNotice({ ...notice, givenAtLocal: e.target.value })} /></Field>
          <Field label="Notice evidence"><textarea className="input" value={notice.evidence} onChange={(e) => setNotice({ ...notice, evidence: e.target.value })} placeholder="Recipients, delivery method and proof, exact resolution, description and reasons, and document reference" /></Field>
          <p>You can save a deadline review without selecting recipients. Notice coverage is complete only when individual evidence covers every required recipient. Timing remains under review until a deadline is reviewed.</p>
        </>}
      </Drawer>
      <Drawer open={!!certify && canWrite} onClose={() => setCertify(null)} title="Certify the count of votes cast" footer={<><button className="btn" onClick={() => setCertify(null)}>Cancel</button><button className="btn btn--accent" disabled={!certify?.evidence?.trim()} onClick={async () => {
        try { const result = await certifyVoteCount({ id: certify.record._id, evidence: certify.evidence }); setCertify(null); toast.success(`Count certified: ${result?.status ?? "recorded"}.`); } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to certify the count."); }
      }}>Certify count</button></>}>
        {certify && <><p>Voting closed {eventTime(certify.record.votingClosesAtISO)}. Recorded: {certify.record.voteProgress?.count ?? 0} for, {certify.record.voteProgress?.against ?? 0} against. Certify only when every vote cast by mail or electronic means is recorded; no votes can be added afterwards.</p><Field label="Scrutineer or officer report"><textarea className="input" value={certify.evidence} onChange={(e) => setCertify({ ...certify, evidence: e.target.value })} placeholder="Who counted, the ballot system or mail log, rejected or late votes, and the report reference" /></Field></>}
      </Drawer>
      <Drawer open={!!details} onClose={() => setDetails(null)} title={details?.title ?? "Resolution evidence"}>
        {details && <>
          <p><strong>Status:</strong> {details.status}{details.legacyEvidence ? ` (original record: ${details.originalStatus})` : ""}</p>
          {details.legacyEvidence && <p className="notice">The original record is preserved. Its electorate or actual event chronology has not been established by this evidence workflow, so an old “Carried” label is not treated as verified passage.</p>}
          <p><strong>Actual circulation:</strong> {eventTime(details.circulatedAtISO)}<br /><strong>Circulation recorded:</strong> {eventTime(details.circulationRecordedAtISO)}<br /><strong>Actual passage from consent evidence:</strong> {details.passageDateVerified ? eventTime(details.completedAtISO) : "Not verified"}<br /><strong>Electorate record date:</strong> {details.recordDateISO ?? "Not established"}</p>
          <p>{details.consentProgress?.count ?? 0} of {details.requiredCount} required {resolutionCountUnitLabel(details.requiredCount, details.countUnit)}; {details.electorateTotal ?? "unknown"} total eligible {resolutionCountUnitLabel(details.electorateTotal, details.countUnit)}.</p>
          <p>{details.text}</p>
          <details><summary>Frozen electorate and governing evidence</summary><p>{details.governingInstrumentEvidence}</p><p>{details.electorateEvidence}</p><p>{details.circulationEvidence}</p><ul>{(details.electorate ?? []).map((elector: any) => <li key={elector.key}>{elector.name}: {elector.weight} {resolutionCountUnitLabel(elector.weight, details.countUnit)} · {elector.key}</li>)}</ul></details>
          <h3>Individual consent evidence</h3>
          {(details.signatures ?? []).map((signature: any, index: number) => <div key={`${signature.electorKey ?? "legacy"}:${index}`} className="notice"><strong>{signature.signerName}</strong><p>Actual consent: {eventTime(signature.signedAtISO)}<br />Recorded: {eventTime(signature.recordedAtISO)}<br />Recorded by account: {signature.recordedByUserId ?? "Not recorded"}</p><p>{signature.consentEvidence ?? "No verified consent evidence recorded."}</p></div>)}
          {details.noticeProgress?.required && <><h3>Notice to non-signers</h3><p>{details.noticeProgress.recordedCount} of {details.noticeProgress.requiredCount} recipients have evidence. {details.noticeProgress.deadlineReviewed ? `Reviewed deadline: ${details.noticeProgress.dueDateISO}.` : "Deadline review required."} {details.noticeProgress.lateCount ? `${details.noticeProgress.lateCount} notice records are later than the reviewed deadline.` : ""}</p><p>Statutory-majority trigger: {eventTime(details.noticeProgress.triggeredAtISO)}</p><p>{details.nonSignerNoticeCalendarEvidence}</p>{(details.nonSignerNotices ?? []).map((entry: any, index: number) => <div className="notice" key={`${entry.electorKey}:${index}`}><strong>{details.electorate?.find((elector: any) => elector.key === entry.electorKey)?.name ?? entry.electorKey}</strong><p>Notice given: {eventTime(entry.givenAtISO)}<br />Recorded: {eventTime(entry.recordedAtISO)}<br />Recorded by account: {entry.recordedByUserId}</p><p>{entry.evidence}</p></div>)}</>}
          {(details.completionHistory?.length ?? 0) > 1 && <><h3>Passage-date evidence history</h3><p>Later entry of earlier consent can change the date established by the chronological evidence. The entry history remains preserved.</p><ul>{details.completionHistory.map((entry: any, index: number) => <li key={index}>Passage {eventTime(entry.completedAtISO)} — recorded {eventTime(entry.recordedAtISO)}</li>)}</ul></>}
        </>}
      </Drawer>
    </div>
  );
}
