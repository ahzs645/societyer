import { recordSaveShortcut } from "@/lib/dialogForm";
import { useRegisterDraft } from "@/features/governance/useRegisterDraft";
import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { requiredResidentCanadianDirectors } from "../../shared/legalGovernanceProfiles";
import { calendarDateKey } from "../lib/calendarDates";
import { BoardRosterCard } from "../features/people/BoardRosterCard";
import {PersonRecordLinks} from "../components/PersonRecordLinks";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { useRevealOnFieldLeave } from "../hooks/useRevealOnFieldLeave";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field, Flag, InspectorNote } from "../components/ui";
import { InfoPopover } from "../components/InfoPopover";
import { SourceProvenanceButton } from "../components/SourceProvenanceButton";
import { directorProblems, directorTermLapsed, eligibilityScopeFor, roleHolderEligibility, sharedOfficeWarnings } from "../../shared/registerValidation";
import { CustomFieldsPanel } from "../components/CustomFieldsPanel";
import { Select } from "../components/Select";
import { DatePicker } from "../components/DatePicker";
import { Segmented } from "../components/primitives";
import { Checkbox } from "../components/Controls";
import { Modal, useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { Archive, ChevronRight, FileSignature, Plus, UserCog } from "lucide-react";
import { formatDate } from "../lib/format";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { entityHref } from "../components/HoverCard/entityRefs";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTableBulkBar,
  RecordTablePhoneCard,
  RecordListTable,
  staticRecordTable,
  FIELD_TYPES,
  recordPersonName,
  recordText,
  useObjectRecordTableData,
  type RecordTableCardRenderer,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { directorComplianceProfile } from "../../shared/directorCompliance";
import { isCorporation } from "../../shared/organizationDomain";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { todayDateOnly } from "../../shared/dateOnly";
import { StatStrip, StatTile } from "../components/StatTile";
import {
  DIRECTOR_CONSENT_HISTORY_HREF,
  DirectorConsentSection,
  useConsentRegisterReadable,
  useDirectorConsentForms,
  type ConsentRegisterRow,
  type DirectorConsentStateRow,
} from "../features/people/DirectorConsentSection";
import { unverifiedConsentSentence, type DirectorConsentState } from "../../shared/directorConsentRecords";

const CURRENT_DIRECTORS_VIEW = "Current directors";

/** The parts of a director row the consent actions read. */
type DirectorName = { _id: string; firstName?: string; lastName?: string };

export function DirectorsPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canManage = loaded && can("directors:write");
  const directorProfile = directorComplianceProfile(society);
  const directors = useQuery(api.directors.list, society ? { societyId: society._id } : "skip");
  const members = useQuery(api.members.list, society ? { societyId: society._id } : "skip");
  const orgHistory = useQuery(api.organizationHistory.list, society ? { societyId: society._id } : "skip");
  // The consent register backs the drawer's "Consent to act" section.
  const consentRegisterReadable = useConsentRegisterReadable(society);
  const consentRows = useQuery(
    api.businessEvidence.list,
    society && consentRegisterReadable ? { societyId: society._id, register: "directorConsents" } : "skip",
  ) as ConsentRegisterRow[] | undefined;
  // Each director's consent evidence state, derived on the server from the
  // register; only "verified" counts as consent on file.
  const consentStates = useQuery(
    api.directors.consentStates,
    society && loaded && can("directors:read") ? { societyId: society._id } : "skip",
  ) as DirectorConsentStateRow[] | undefined;
  const consentStateById = useMemo(() => new Map((consentStates ?? []).map((row) => [row.directorId, row])), [consentStates]);
  const consentForms = useDirectorConsentForms(society);
  const create = useMutation(api.directors.create);
  const update = useMutation(api.directors.update);
  const endTerms = useMutation(api.directors.endTerms);
  const [departure,setDeparture] = useState<{ids:string[]; status:string; termEnd:string}>();
  const [ending,setEnding] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const editor = useRegisterDraft<any>("director details");
  const { selected, setSelected, saving, setSaving, begin } = editor;
  const advanced = useInterfaceMode() === "advanced";
  const directorFieldsRef = useRef<HTMLDivElement>(null);
  // A new record's "Required before saving" note waits until a field has
  // been left or Save was pressed, so an empty form doesn't open in red.
  const [problemsRevealed, setProblemsRevealed] = useState(false);
  const revealProblemsOnLeave = useRevealOnFieldLeave(() => setProblemsRevealed(true));
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  // ?intent=consent (dashboard "Review consents") opens the first active
  // director whose consent basis isn't verified instead of the generic list (G-24).
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("intent") !== "consent" || directors === undefined || consentStates === undefined) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("intent");
      return next;
    }, { replace: true });
    const missing = (directors ?? []).filter((director: any) => director.status === "Active" && consentStateById.get(String(director._id))?.state !== "verified");
    if (!missing.length) {
      toast.info("Every active director's consent basis is verified");
      return;
    }
    void begin(missing[0]);
    toast.info(
      `${missing.length} active director${missing.length === 1 ? "'s" : "s'"} consent basis not verified`,
      missing.map((director: any) => `${director.firstName ?? ""} ${director.lastName ?? ""}`.trim()).join(", "),
    );
  }, [directors, consentStates, consentStateById, params, setParams, toast, begin]);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "director",
    viewId: currentViewId,
  });
  // The register opens on "Current directors" (former directors filtered
  // out); choosing another view — or clearing the filter — sticks.
  const defaultViewApplied = useRef(false);
  const currentDirectorsView = tableData.views.find((view) => view.name === CURRENT_DIRECTORS_VIEW);
  useEffect(() => {
    if (defaultViewApplied.current || currentViewId || !currentDirectorsView) return;
    defaultViewApplied.current = true;
    setCurrentViewId(currentDirectorsView._id as Id<"views">);
  }, [currentDirectorsView, currentViewId]);
  // Workspaces seeded before the view existed get it once; the seed mutation
  // is idempotent and adds missing views by name.
  const ensureMetadata = useMutation(api.seedRecordTableMetadata.ensureForSociety);
  const metadataHealRef = useRef<string | null>(null);
  useEffect(() => {
    if (!society?._id || !tableData.objectMetadata || !loaded || !can("settings:write")) return;
    if (currentDirectorsView || metadataHealRef.current === String(society._id)) return;
    metadataHealRef.current = String(society._id);
    void ensureMetadata({ societyId: society._id }).catch(() => undefined);
  }, [society?._id, tableData.objectMetadata, currentDirectorsView, loaded, can, ensureMetadata]);

  const active = (directors ?? []).filter((d: any) => d.status === "Active");
  const bcResidents = active.filter((d: any) => d.isBCResident).length;
  const consentStatesLoaded = consentStates !== undefined;
  const activeConsentStates: DirectorConsentState[] = active.map((d: any) => consentStateById.get(String(d._id))?.state ?? "none");
  const missingConsent = consentStatesLoaded ? active.filter((d: any) => consentStateById.get(String(d._id))?.state !== "verified") : [];
  // Directors with no usable basis on record get a consent form to sign;
  // those awaiting review or disputed need the evidence checked instead.
  const needsConsentForm = missingConsent.filter((d: any) => ["none", "withdrawn", "legacy_flag_only"].includes(consentStateById.get(String(d._id))?.state ?? "none"));
  const unverifiedConsentText = consentStatesLoaded ? unverifiedConsentSentence(activeConsentStates) : undefined;
  const canadianResidents = active.filter((d: any) => d.residentCanadianStatus === "yes").length;
  const canadianRequired = requiredResidentCanadianDirectors(active.length);
  const canadianUnknown = active.filter((d: any) => !d.residentCanadianStatus || d.residentCanadianStatus === "unknown").length;
  const minimumMissing = directorProfile.minimumActiveDirectors != null && active.length < directorProfile.minimumActiveDirectors;
  const residencyMissing = directorProfile.requiresBcResidentDirector && bcResidents < 1;
  const canadianMissing = directorProfile.showCanadianResidentField && canadianResidents < canadianRequired;
  // While the directors query is still resolving, every count is 0 and the
  // compliance flags would flash red for a frame before real data arrives.
  // Skip the warning UI until we know the actual numbers.
  const directorsLoaded = directors !== undefined;
  // The BC-resident column is the Societies Act s.40 residency check; hide it
  // where the director rules do not track residency (e.g. corporations).
  const showBcResidentField = directorProfile.showBcResidentField;
  const directorsView = useMemo(() => {
    const view = tableData.hydratedView;
    if (!view) return view;
    return {
      ...view,
      columns: view.columns.map((column) => {
        if (column.field?.name === "consentOnFile") return { ...column, field: consentFieldFromRegister(column.field) };
        if (!showBcResidentField && column.field?.name === "isBCResident") return { ...column, isVisible: false };
        return column;
      }),
    };
  }, [tableData.hydratedView, showBcResidentField]);
  // The preview panel reads fields from the object metadata, so the same
  // read-only consent field is applied there too.
  const directorsObjectMetadata = useMemo(() => {
    const metadata = tableData.objectMetadata;
    if (!metadata) return metadata;
    return { ...metadata, fields: metadata.fields.map((field) => field.name === "consentOnFile" ? consentFieldFromRegister(field) : field) };
  }, [tableData.objectMetadata]);
  const roleTerms = useMemo(() => {
    return (orgHistory?.boardTerms ?? [])
      .slice()
      .sort((a: any, b: any) => String(b.startDate ?? "").localeCompare(String(a.startDate ?? "")));
  }, [orgHistory]);
  const legalDirectorTerms = roleTerms.filter((term: any) =>
    /director|president|treasurer|secretary|chair/i.test(`${term.position ?? ""} ${term.committeeName ?? ""}`),
  );
  const archivedRoleTerms = roleTerms.filter((term: any) => term.status === "Archived");
  const unresolvedRoleTerms = roleTerms.filter((term: any) => !["Archived", "Verified"].includes(term.status));
  // Current directors by name, so a historical role naming one links to them.
  const currentDirectorIds = new Map<string, string>(active.map((director: { _id: string; firstName?: string; lastName?: string }) => [personNameKey(`${director.firstName} ${director.lastName}`), String(director._id)]));

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  // Opens the first active director whose consent isn't verified, as ?intent=consent does.
  const reviewMissingConsent = () => {
    if (!missingConsent.length) return;
    setProblemsRevealed(false);
    void begin(missingConsent[0]);
  };

  // One draft with a consent form per director with no basis on record, each effective from their term start.
  const prepareMissingConsentForms = async () => {
    const names = needsConsentForm.map((director: DirectorName) => `${director.firstName ?? ""} ${director.lastName ?? ""}`.trim() || "Unnamed director");
    const ok = await confirm({
      title: needsConsentForm.length === 1 ? "Prepare a consent form?" : `Prepare ${needsConsentForm.length} consent forms?`,
      message: `One editable draft with a "Consent to act as director" form for ${names.join(", ")}, each effective from the director's term start. Review it, then have each director sign their own form.`,
      confirmLabel: "Prepare",
    });
    if (!ok) return;
    await consentForms.prepare(needsConsentForm.map((director: DirectorName) => String(director._id)), todayDateOnly());
  };

  // "Correct director record" in the consent section moves focus to the director's own fields.
  const focusDirectorFields = () => {
    const input = directorFieldsRef.current?.querySelector("input");
    input?.scrollIntoView({ block: "center", behavior: "smooth" });
    input?.focus({ preventScroll: true });
  };

  const openNew = () => {
    setProblemsRevealed(false);
    void begin({
      firstName: "", lastName: "", email: "",
      position: "Director", isBCResident: false, residentCanadianStatus: "unknown",
      termStart: todayDateOnly(),
      consentOnFile: false, status: "Active", aliases: [],
    });
  };

  const selectedProblems = selected ? directorProblems(selected) : [];
  // The position the open director has on the register now (a change needs its effective day and source).
  const originalPosition = selected?._id ? (directors ?? []).find((director: any) => director._id === selected._id)?.position : undefined;
  const positionChanged = Boolean(selected?._id && originalPosition !== undefined && selected.position !== originalPosition);
  const positionChangeKind: "correction" | "change" = selected?.positionChangeEvidence?.kind ?? "change";
  const showSelectedProblems = selectedProblems.length > 0 && (Boolean(selected?._id) || problemsRevealed);
  const endSelectedTerms = async () => {
    if (!society || !departure || ending || !canManage) return;
    setEnding(true);
    try {
      await endTerms({...departure,societyId:society._id});
      toast.success("Director register updated");
      setDeparture(undefined);
    } catch (error) {
      toast.error("Could not end terms",error instanceof Error ? error.message : "Check each term.");
    } finally {
      setEnding(false);
    }
  };

  const save = async () => {
    if (!selected || !canManage || saving) return;
    if (selectedProblems.length) {
      setProblemsRevealed(true);
      toast.error("Director not saved", selectedProblems[0]);
      return;
    }
    if (positionChanged && positionChangeKind === "change") {
      const evidence = selected.positionChangeEvidence ?? {};
      const sourceUrl = String(evidence.sourceUrl ?? "").trim();
      if (!evidence.effectiveDate) {
        toast.error("Position not changed yet", `Choose the day the change to ${selected.position} took effect, or mark it as correcting a mistake.`);
        return;
      }
      if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) {
        toast.error("Position not changed yet", "The source link needs to start with https://, or leave it empty and add it later.");
        return;
      }
      if (evidence.effectiveDate > todayDateOnly()) {
        toast.error("Position not changed yet", "The effective day can't be in the future; record a future appointment in the person's history.");
        return;
      }
    }
    setSaving(true);
    try {
      if (selected._id) {
        // Consent on file follows the consent register (set when a consent is
        // recorded), so the drawer never writes back the copy it opened with.
        const { _id, _creationTime, societyId, directoryPersonId, entityId, consentOnFile, ...patch } = selected;
        if (!positionChanged) delete patch.positionChangeEvidence;
        else if (patch.positionChangeEvidence) {
          const { kind = "change", effectiveDate, sourceUrl, sourceReference } = patch.positionChangeEvidence;
          patch.positionChangeEvidence = kind === "correction"
            ? { kind }
            : { kind, effectiveDate, ...(sourceUrl?.trim() ? { sourceUrl: sourceUrl.trim(), sourceReference: sourceReference?.trim() || undefined, reviewStatus: "verified" } : {}) };
        }
        patch.aliases = cleanAliases(patch.aliases);
        await update({ id: _id, patch });
      } else {
        await create({ societyId: society._id, ...selected, aliases: cleanAliases(selected.aliases) });
      }
      editor.finish();
    } catch (error: unknown) {
      toast.error("Director not saved", error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const records = (directors ?? []) as any[];
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  return (
    <div className="page">
      <PageHeader
        title="Directors"
        icon={<UserCog size={16} />}
        iconColor="blue"
        description="The legal director register."
        info={
          <>
            <p>{directorProfile.subtitle}</p>
            <p>
              Officers and past terms live in <Link to="/app/role-holders">Role holders</Link>.
            </p>
          </>
        }
        actions={
          <>
            {isCorporation(society) && can("documents:read") && (
              <Link className="btn-action" to="/app/role-holders?tab=combined">People by person</Link>
            )}
            {consentRegisterReadable && (
              <Link className="btn-action" to={DIRECTOR_CONSENT_HISTORY_HREF}>
                <FileSignature size={12} /> Consent history
              </Link>
            )}
            <button className="btn-action btn-action--primary" onClick={openNew} disabled={!canManage}>
              <Plus size={12} /> New director
            </button>
          </>
        }
      />

      <BoardRosterCard societyId={society._id} activeDirectorCount={active.length} />
      <StatStrip ariaLabel="Director summary">
        <StatTile
          label="Active directors"
          value={directorsLoaded ? active.length : "—"}
          tone={directorsLoaded && directorProfile.minimumActiveDirectors != null && active.length < directorProfile.minimumActiveDirectors ? "danger" : undefined}
          sub={directorProfile.activeDirectorsSubtext}
        />
        <StatTile
          label={directorProfile.residencyMetricLabel}
          value={directorsLoaded ? (directorProfile.showCanadianResidentField ? `${canadianResidents}/${canadianRequired}` : directorProfile.showBcResidentField ? bcResidents : directorProfile.minimumActiveDirectors === undefined ? "Review" : "Not required") : "—"}
          tone={directorsLoaded && directorProfile.requiresBcResidentDirector && bcResidents < 1 ? "danger" : undefined}
          sub={directorProfile.residencyMetricSubtext}
        />
        <StatTile
          label="Consent verified"
          value={directorsLoaded && consentStatesLoaded ? `${active.length - missingConsent.length}/${active.length}` : "—"}
          tone={directorsLoaded && missingConsent.length ? "warn" : undefined}
        />
        <StatTile
          label="Change of directors"
          value={directorProfile.directorChangeMetric}
          sub={directorProfile.directorChangeSubtext}
        />
      </StatStrip>

      {directorsLoaded && (minimumMissing || residencyMissing || canadianMissing || missingConsent.length > 0) && (
        <div className="col" style={{ marginBottom: 16, gap: 6 }}>
          {minimumMissing && <Flag level="err" citationId={directorProfile.citationIds[0]}>Fewer than {directorProfile.minimumActiveDirectors} active legal directors are recorded.</Flag>}
          {residencyMissing && <Flag level="err" citationId="BC-SOC-DIRECTORS-BC-RESIDENT">Record at least one director ordinarily resident in BC.</Flag>}
          {canadianMissing && <Flag level={canadianUnknown ? "warn" : "err"} citationId={directorProfile.citationIds[0]}>{canadianResidents} confirmed resident Canadians; at least {canadianRequired} required for this board. {canadianUnknown} {canadianUnknown === 1 ? "assessment" : "assessments"} outstanding. Check regulated-sector exceptions.</Flag>}
          {missingConsent.length > 0 && (
            <Flag
              level="warn"
              citationIds={[...directorProfile.consentCitationIds]}
              actions={
                <>
                  <button type="button" className="btn btn--sm" onClick={reviewMissingConsent}>Review</button>
                  {consentForms.available && needsConsentForm.length > 0 && (
                    <button type="button" className="btn btn--sm" disabled={consentForms.busy} onClick={prepareMissingConsentForms}>
                      {consentForms.busy ? "Preparing…" : needsConsentForm.length === 1 ? "Generate consent form" : "Generate consent forms"}
                    </button>
                  )}
                </>
              }
            >
              {unverifiedConsentText}{" "}
              <InfoPopover label="How director consent is recorded">{directorProfile.consentRule}</InfoPopover>
            </Flag>
          )}
        </div>
      )}

      {showMetadataWarning ? (
          <RecordTableMetadataEmpty societyId={society?._id} objectLabel="director" />
        ) : tableData.objectMetadata ? (
          <RecordTableScope
            tableId="directors"
            objectMetadata={directorsObjectMetadata ?? tableData.objectMetadata}
            hydratedView={directorsView}
            records={records}
            onRecordClick={(_, record) => {
              void begin(record);
            }}
            onUpdate={canManage ? async ({ recordId, fieldName, value }) => {
              // Consent follows the consent register; it is recorded in the drawer.
              if (fieldName === "consentOnFile") return;
              // A position change on the legal register needs its effective day and source:
              // open the director with the new position so they can be recorded, not a bare save.
              if (fieldName === "position") {
                const record = records.find((row) => String(row._id) === String(recordId));
                if (record && value !== record.position) {
                  void begin({ ...record, position: value }, record);
                  toast.info("Confirm the position change", "Say whether this corrects a mistake or is a real change (with the day it took effect), then save.");
                }
                return;
              }
              await update({
                id: recordId as Id<"directors">,
                patch: { [fieldName]: value } as any,
              });
            } : undefined}
          >
            <RecordTableViewToolbar
              societyId={society._id}
              objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
              icon={<UserCog size={14} />}
              label="Current legal director register"
              views={tableData.views}
              currentViewId={currentViewId ?? currentDirectorsView?._id ?? tableData.views[0]?._id ?? null}
              onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
              onOpenFilter={() => setFilterOpen((x) => !x)}
            />
            <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
            <RecordTableFilterChips />
            <RecordTable
              selectable={canManage}
              loading={tableData.loading || directors === undefined}
              renderCell={({ field, record }) => field.name === "firstName" ? (
                <button type="button" className="record-table__identifier-button" onClick={() => { void begin(record); }}>
                  {record.firstName || record.lastName || "Unnamed director"}
                  {directorTermLapsed(record, calendarDateKey(new Date())) ? (
                    <span className="badge badge--warn" style={{ marginLeft: 6 }} title={`Term ended ${record.termEnd}; record a re-election or resignation.`}>Term ended</span>
                  ) : null}
                </button>
              ) : undefined}
              renderPhoneCard={directorPhoneCard}
            />
            <RecordTableBulkBar
              actions={canManage ? [
                {
                  id: "end-terms",
                  label: "End terms",
                  icon: <Archive size={12} />,
                  onRun: (_ids, rows) => {
                    if (rows.some(row => row.status !== "Active")) {
                      toast.error("Select only active directors.");
                      return;
                    }
                    setDeparture({ids:rows.map(row=>row._id),status:"Resigned",termEnd:""});
                  },
                },
              ] : []}
            />
          </RecordTableScope>
        ) : (
          <div className="record-table__loading">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="record-table__loading-row" />
            ))}
          </div>
      )}

      {roleTerms.length > 0 && (
        <ArchivedRoleEvidenceView
          roleTerms={roleTerms}
          legalDirectorTerms={legalDirectorTerms}
          archivedRoleTerms={archivedRoleTerms}
          unresolvedRoleTerms={unresolvedRoleTerms}
          currentDirectorIds={currentDirectorIds}
        />
      )}

      {departure && <Modal open title="End director terms" onClose={()=>{if(!ending)setDeparture(undefined);}} footer={<>
        <button className="btn" disabled={ending} onClick={()=>setDeparture(undefined)}>Cancel</button>
        <button className="btn btn--accent" disabled={ending || !departure.termEnd} onClick={endSelectedTerms}>End terms</button>
      </>}>
        <div className="col">
          <span>Keep the term history of {departure.ids.length} selected director{departure.ids.length===1 ? "" : "s"} on the register.</span>
          <Field label="Status"><Select value={departure.status} options={["Resigned","Removed"].map(value=>({value,label:value}))} onChange={status=>setDeparture({...departure,status})} /></Field>
          <Field label="Last day in office"><DatePicker value={departure.termEnd} max={todayDateOnly()} onChange={termEnd=>setDeparture({...departure,termEnd})}/></Field>
        </div>
      </Modal>}
      <Drawer
        open={!!selected}
        onClose={editor.cancel}
        headerActions={!advanced && <InfoPopover label="Director register">{directorProfile.directorChangeNote}</InfoPopover>}
        title={selected?._id ? (canManage ? "Edit director" : "View director") : "Add director"}
        footer={
          <>
            {selected?._id && canManage && selected.status === "Active" && (
              <button type="button" className="btn" style={{ marginRight:"auto" }} disabled={saving} onClick={()=>{
                setSelected({...selected,status:"Resigned",termEnd:todayDateOnly()});
                document.getElementById("director-term-fields")?.scrollIntoView({block:"center"});
              }}>End term</button>
            )}
            <button className="btn" onClick={editor.cancel} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" {...recordSaveShortcut} onClick={save} disabled={!canManage || saving || showSelectedProblems}>{saving ? "Saving…" : "Save"}</button>
          </>
        }
      >
        {selected?._id && <SourceProvenanceButton table="directors" id={selected._id} style={{ marginBottom: 8 }} />}
        {selected && (
          <fieldset disabled={!canManage || saving} {...revealProblemsOnLeave} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            {showSelectedProblems && (
              <InspectorNote tone="danger" title="Required before saving">
                {selectedProblems.join(" ")}
              </InspectorNote>
            )}
            {(() => {
              // Corporations only: BC company directors must be individuals
              // (BCA s. 124 (1)); single offices held twice are flagged. A
              // society's director register keeps the Societies Act rules.
              const scope = eligibilityScopeFor(society);
              if (scope === "not_corporation") return null;
              const fullName = `${selected.firstName ?? ""} ${selected.lastName ?? ""}`.trim();
              const status = ["Resigned", "Removed"].includes(selected.status) ? "former" : "current";
              const eligibility = roleHolderEligibility({ roleType: "director", status, fullName, startDate: selected.termStart }, scope, calendarDateKey(new Date()));
              const others = (directors ?? []).filter((d: any) => d._id !== selected._id);
              const shared = sharedOfficeWarnings([...others, selected].map((d: any) => ({ id: d._id, fullName: `${d.firstName ?? ""} ${d.lastName ?? ""}`.trim(), status: d.status, position: d.position })))
                .filter((warning) => warning.includes(fullName || "Unnamed"));
              const warnings = [...eligibility.warnings, ...shared];
              return (
                <>
                  {warnings.length > 0 && <InspectorNote tone="warn" title="Check before saving">{warnings.join(" ")}</InspectorNote>}
                  {eligibility.notes.length > 0 && <InspectorNote tone="info" title="Qualifications">{eligibility.notes.join(" ")}</InspectorNote>}
                </>
              );
            })()}
            {directorTermLapsed(selected, calendarDateKey(new Date())) && (
              <InspectorNote tone="warn" title="Term has ended">
                This director's term ended {selected.termEnd} but the record is still Active. Record the re-election (new term end) or the date they left office.
              </InspectorNote>
            )}
            {advanced && (
              <InspectorNote tone="info" title="Director register">
                Keep this register current. {directorProfile.directorChangeNote}
              </InspectorNote>
            )}
            <div className="row mobile-pair" style={{ gap: 12 }} ref={directorFieldsRef}>
              <Field label="First name"><input className="input" value={selected.firstName} onChange={(e) => setSelected({ ...selected, firstName: e.target.value })} /></Field>
              <Field label="Last name"><input className="input" value={selected.lastName} onChange={(e) => setSelected({ ...selected, lastName: e.target.value })} /></Field>
            </div>
            <Field label="Email"><input className="input" type="email" autoComplete="off" value={selected.email ?? ""} onChange={(e) => setSelected({ ...selected, email: e.target.value })} /></Field>
            <Field label="Linked member">
              <Select
                value={selected.memberId ?? ""}
                onChange={(value) => setSelected({ ...selected, memberId: value || undefined })}
                options={[
                  { value: "", label: "No linked member" },
                  ...(members ?? []).map((member: any) => ({
                    value: member._id,
                    label: `${member.firstName} ${member.lastName}${member.email ? ` · ${member.email}` : ""}`,
                  })),
                ]}
              />
            </Field>
            <Field label="Board position" hint={advanced ? "Officer appointments are recorded in Role holders." : undefined}>
              <Select
                value={selected.position}
                onChange={(v) => setSelected({ ...selected, position: v })}
                options={["President", "Vice President", "Treasurer", "Secretary", "Director"].map((p) => ({ value: p, label: p }))}
              />
            </Field>
            {positionChanged && <div className="director-position-change col" style={{ gap: 8 }}>
              <p className="muted">Changing the position from {originalPosition} to {selected.position}. The previous value is kept in the person's history.</p>
              <Segmented<"correction" | "change">
                aria-label="Why the position is changing"
                value={positionChangeKind}
                onChange={(kind) => setSelected({ ...selected, positionChangeEvidence: { ...selected.positionChangeEvidence, kind } })}
                items={[{ id: "change", label: "The position changed" }, { id: "correction", label: "Correcting a mistake" }]}
              />
              {positionChangeKind === "correction" ? (
                <p className="muted">Saved as a correction: the register was wrong and {selected.position} is what it should have said. No date or source needed.</p>
              ) : <>
                <Field label="Effective day" hint="The day the change took effect; today or earlier. A future appointment is recorded in history instead.">
                  <DatePicker value={selected.positionChangeEvidence?.effectiveDate ?? ""} max={todayDateOnly()} onChange={(effectiveDate) => setSelected({ ...selected, positionChangeEvidence: { ...selected.positionChangeEvidence, kind: "change", effectiveDate } })} />
                </Field>
                <Field label="Source link (optional)" hint="The resolution or minutes, for example the document's link in Documents. Without one the change still saves; its history entry waits for evidence.">
                  <input className="input" type="url" placeholder="https://" value={selected.positionChangeEvidence?.sourceUrl ?? ""} onChange={(e) => setSelected({ ...selected, positionChangeEvidence: { ...selected.positionChangeEvidence, kind: "change", sourceUrl: e.target.value } })} />
                </Field>
                {Boolean(selected.positionChangeEvidence?.sourceUrl?.trim()) && (
                  <Field label="Citation (optional)" hint="Where in the source: a resolution number, page or section.">
                    <input className="input" placeholder="Resolution 2026-04, item 3" value={selected.positionChangeEvidence?.sourceReference ?? ""} onChange={(e) => setSelected({ ...selected, positionChangeEvidence: { ...selected.positionChangeEvidence, kind: "change", sourceReference: e.target.value } })} />
                  </Field>
                )}
              </>}
            </div>}
            <div id="director-term-fields" className="row director-drawer__pair mobile-pair">
              <Field label="Term start">
                <DatePicker value={selected.termStart} onChange={(v) => setSelected({ ...selected, termStart: v })} />
              </Field>
              <Field label="Term end">
                <DatePicker value={selected.termEnd ?? ""} onChange={(v) => setSelected({ ...selected, termEnd: v })} />
              </Field>
            </div>
            <Field label="Status" hint={["Resigned", "Removed"].includes(selected.status) && !selected.termEnd ? "Set Term end to the day they left office." : undefined}>
              <Select
                value={selected.status}
                onChange={(v) => setSelected({ ...selected, status: v })}
                options={["Active", "NeedsReview", "Resigned", "Removed"].map((s) => ({ value: s, label: s === "NeedsReview" ? "Needs review (from a source roster)" : s }))}
              />
            </Field>
            {directorProfile.showBcResidentField && (
              <Checkbox
                checked={!!selected.isBCResident}
                onChange={(v) => setSelected({ ...selected, isBCResident: v })}
                label="BC resident"
              />
            )}
            {directorProfile.showCanadianResidentField && <>
              <Field label="Resident Canadian under the CBCA" hint="Apply the statutory definition in s. 2(1). A BC address or citizenship alone does not answer every part of the test.">
                <Select value={selected.residentCanadianStatus ?? "unknown"} onChange={value => setSelected({ ...selected, residentCanadianStatus: value })} options={[{ value: "unknown", label: "Not assessed" }, { value: "yes", label: "Confirmed resident Canadian" }, { value: "no", label: "Not a resident Canadian" }]} />
              </Field>
              <Field label="Residency assessment evidence"><input className="input" value={selected.residentCanadianEvidence ?? ""} onChange={e => setSelected({ ...selected, residentCanadianEvidence: e.target.value })} /></Field>
            </>}
            {selected._id ? (
              <DirectorConsentSection
                organization={society}
                director={(directors ?? []).find((director: DirectorName) => director._id === selected._id) ?? selected}
                consentRows={consentRows}
                consentState={consentStateById.get(String(selected._id))}
                onCorrectRecord={canManage ? focusDirectorFields : undefined}
                registerReadable={consentRegisterReadable}
                canManage={canManage}
              />
            ) : (
              <p className="muted director-consent__note">Consent to act can be recorded after the director is saved.</p>
            )}
            <details className="form-details" open={advanced || !!editor.original?.aliases?.length || !!editor.original?.notes}>
              <summary>Aliases and notes</summary>
              <Field label="Aliases">
                <input
                  className="input"
                  value={Array.isArray(selected.aliases) ? selected.aliases.join(", ") : selected.aliases ?? ""}
                  onChange={(e) => setSelected({ ...selected, aliases: e.target.value })}
                  placeholder="Alex Smith, A. J. Smith"
                />
              </Field>
              <Field label="Notes"><MarkdownEditor readOnly={!canManage || saving} rows={4} value={selected.notes ?? ""} onChange={(markdown) => setSelected({ ...selected, notes: markdown })} /></Field>
            </details>
            {selected._id && (
              <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px dashed var(--border)" }}>
                <CustomFieldsPanel
                  societyId={society._id}
                  entityType="directors"
                  entityId={selected._id}
                />
              </div>
            )}
          </fieldset>
        )}
        {selected?._id && (
          <PersonRecordLinks
            societyId={society._id}
            recordTable="directors"
            recordId={selected._id}
            personName={`${selected.firstName} ${selected.lastName}`}
            observedDate={selected.termStart}
            compactConfirmed
            currentPagePath="/app/directors"
          />
        )}
      </Drawer>
    </div>
  );
}

/** A board, masthead or editorial role from org history (`organizationHistory.list` boardTerms). */
type HistoricalRoleTerm = {
  _id: string;
  personName?: string;
  position?: string;
  committeeName?: string;
  startDate?: string;
  endDate?: string;
  status?: string;
};

type RoleTermRecord = {
  _id: string;
  personName: string;
  position: string;
  committeeName: string;
  observed: string | null;
  register: "current" | "historical";
  status: string;
  /** The current director with this name, if any. */
  directorId: string | null;
};

const ROLE_TERMS_TABLE = staticRecordTable({
  id: "directors-role-history",
  nameSingular: "historicalRole",
  namePlural: "historicalRoles",
  labelSingular: "Historical role",
  labelPlural: "Historical roles",
  labelIdentifierFieldName: "personName",
  fields: [
    { name: "personName", label: "Person", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "position", label: "Position", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "committeeName", label: "Board/group", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "observed", label: "Observed", fieldType: FIELD_TYPES.DATE, size: 120 },
    {
      name: "register",
      label: "Register",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      config: {
        options: [
          { value: "current", label: "Current register", color: "blue" },
          { value: "historical", label: "Historical only", color: "gray" },
        ],
      },
    },
    {
      name: "status",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 130,
      config: {
        options: [
          { value: "Verified", label: "Verified", color: "green" },
          { value: "NeedsReview", label: "Needs Review", color: "amber" },
          { value: "Draft", label: "Draft", color: "gray" },
          { value: "Archived", label: "Archived", color: "gray" },
        ],
      },
    },
  ],
});

function ArchivedRoleEvidenceView({
  roleTerms,
  legalDirectorTerms,
  archivedRoleTerms,
  unresolvedRoleTerms,
  currentDirectorIds,
}: {
  roleTerms: HistoricalRoleTerm[];
  legalDirectorTerms: HistoricalRoleTerm[];
  archivedRoleTerms: HistoricalRoleTerm[];
  unresolvedRoleTerms: HistoricalRoleTerm[];
  currentDirectorIds: Map<string, string>;
}) {
  const currentOverlap = new Set(
    legalDirectorTerms
      .filter((term) => currentDirectorIds.has(personNameKey(term.personName)))
      .map((term) => personNameKey(term.personName)),
  ).size;
  const legalEvidencePeople = new Set(legalDirectorTerms.map((term) => personNameKey(term.personName)).filter(Boolean)).size;
  const records = roleTerms.map((term): RoleTermRecord => {
    const directorId = currentDirectorIds.get(personNameKey(term.personName)) ?? null;
    return {
      _id: term._id,
      personName: term.personName ?? "",
      position: term.position ?? "",
      committeeName: term.committeeName ?? "",
      observed: term.startDate ?? term.endDate ?? null,
      register: directorId ? "current" : "historical",
      status: term.status ?? "NeedsReview",
      directorId,
    };
  });
  const registerBadge = (record: RoleTermRecord) => {
    const badge = (
      <Badge tone={record.directorId ? "info" : "neutral"}>
        {record.directorId ? "Current register" : "Historical only"}
      </Badge>
    );
    const href = record.directorId ? entityHref({ kind: "director", id: record.directorId }) : null;
    return href ? <Link to={href} aria-label={`Open ${record.personName} in the director register`}>{badge}</Link> : badge;
  };
  const statusBadge = (record: RoleTermRecord) => (
    <Badge tone={roleStatusTone(record.status)}>{record.status === "NeedsReview" ? "Needs Review" : record.status}</Badge>
  );

  return (
    <details className="card directors-history">
      <summary className="card__head directors-history__summary">
        <ChevronRight size={14} className="directors-history__chevron" aria-hidden="true" />
        <Archive size={14} aria-hidden="true" />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 className="card__title">Role history evidence</h2>
          <p className="card__subtitle">
            {roleTerms.length} historical role{roleTerms.length === 1 ? "" : "s"} · {archivedRoleTerms.length} archived · {unresolvedRoleTerms.length} unresolved
          </p>
        </div>
        <Link className="btn-action" to="/app/org-history?section=people" onClick={(event) => event.stopPropagation()}>
          Open history
        </Link>
      </summary>
      <div className="card__body" style={{ paddingBottom: 0 }}>
        <p className="muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
          Board, masthead and editorial observations for comparison only.{" "}
          {currentOverlap} match a current director; {Math.max(legalEvidencePeople - currentOverlap, 0)} appear only historically.
        </p>
      </div>
      {roleTerms.length > 0 ? (
        <RecordListTable<RoleTermRecord>
          variant="card"
          table={ROLE_TERMS_TABLE}
          tableId="directors-role-history"
          label="Role history"
          icon={<Archive size={14} />}
          records={records}
          renderCell={({ record, field }) => {
            if (field.name === "personName") return <strong>{record.personName}</strong>;
            if (field.name === "committeeName") return <span className="muted">{record.committeeName || "—"}</span>;
            if (field.name === "register") return registerBadge(record);
            if (field.name === "status") return statusBadge(record);
            return undefined;
          }}
          renderPhoneCard={(record, { selecting }) => (
            <RecordTablePhoneCard
              title={record.personName}
              badge={statusBadge(record)}
              meta={[record.position, record.committeeName, record.observed ? formatDate(record.observed) : ""]}
              detail={[registerBadge(record)]}
              selecting={selecting}
            />
          )}
        />
      ) : null}
    </details>
  );
}

/**
 * Consent to act is kept in step with the consent register (recorded from the
 * director drawer), so the table and preview panel show it read-only.
 */
function consentFieldFromRegister<T extends { label: string; isReadOnly: boolean }>(field: T): T {
  return { ...field, label: "Consent verified", isReadOnly: true };
}

function cleanAliases(value: unknown) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(",");
  return Array.from(new Set(items.map((item) => String(item).trim()).filter(Boolean)));
}

function personNameKey(value: unknown) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function roleStatusTone(status?: string) {
  if (status === "Verified") return "success";
  if (status === "NeedsReview") return "warn";
  return "neutral";
}

/**
 * Phones: name, status, and position · term end; the card opens the director.
 * A lapsed term reads as a warning, as the table's "Term ended" badge does.
 */
const directorPhoneCard: RecordTableCardRenderer = (record, { open, field, selecting }) => {
  const termEnd = recordText(record.termEnd);
  const lapsed = directorTermLapsed({ status: recordText(record.status), termEnd }, calendarDateKey(new Date()));
  const term = !termEnd
    ? "No term end"
    : lapsed
      ? <span className="record-phone-card__warn">Term ended {formatDate(termEnd)}</span>
      : `Term ends ${formatDate(termEnd)}`;
  return (
    <RecordTablePhoneCard
      title={recordPersonName(record) ?? "Unnamed director"}
      badge={field("status")}
      meta={[recordText(record.position), term]}
      onOpen={open}
      selecting={selecting}
    />
  );
};
