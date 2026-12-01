import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { useUrlTab } from "../hooks/useUrlTab";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field, InspectorNote } from "../components/ui";
import { Checkbox } from "../components/Controls";
import { Tabs } from "../components/primitives";
import { PersonPicker, useDirectoryPeople } from "../components/PersonPicker";
import { CombinedPeopleView, type BoardRecord } from "../features/people/CombinedPeopleView";
import { eligibilityScopeFor, roleHolderEligibility, sharedOfficeWarnings } from "../../shared/registerValidation";
import { CANADIAN_STATUS_OPTIONS, SIGNIFICANCE_BASIS_OPTIONS, transparencyParticularNotes } from "../../shared/significantIndividuals";
import { legalGovernanceProfile } from "../../shared/legalGovernanceProfiles";
import { Select } from "../components/Select";
import { DatePicker } from "../components/DatePicker";
import { OptionMultiSelect, OptionSelect } from "../components/OptionSelect";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { BookTemplate, FileSignature, Landmark, Scale, Trash2, UserCheck, UsersRound } from "lucide-react";
import { CreateMenu } from "../components/CreateMenu";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { centsToDollarInput, dollarInputToCents, formatDate } from "../lib/format";
import { OPTION_SETS, optionLabel, type OptionSetName } from "../lib/orgHubOptions";
import { StructuredAddressFields } from "../components/StructuredAddressFields";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { roleHolderInlinePatch } from "../lib/roleHolderInlineEdit";
import {
  FIELD_TYPES,
  RecordListTable,
  RecordTable,
  RecordTableEmpty,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTableScope,
  RecordTableViewToolbar,
  staticRecordTable,
  useObjectRecordTableData,
  type SelectOption,
  type StaticFieldDefinition,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import {
  homeJurisdictionCode,
  isCorporation,
  isPreparingIncorporation,
  organizationLabel,
  organizationTimeZone,
} from "../../shared/organizationDomain";
import { jurisdictionDisplayCopy } from "../../shared/jurisdictionWorkspace";
import { todayDateOnly } from "../../shared/dateOnly";
import { deriveCurrentHoldings } from "../lib/equity";
import { isRedeemableClass, type StructuredShareRights } from "../../shared/equityLedger";
import { SHARE_CLASS_PRESETS } from "../../shared/shareClassPresets";
import { StatTile } from "../components/StatTile";
import { NameRequestFiles } from "../features/formation/NameRequestFiles";
import { TimeZoneSelect } from "../components/TimeZoneSelect";
import { viewerTimeZone } from "../../shared/timeZones";
import {
  NAME_APPROVAL_VALID_DAYS,
  NAME_REQUEST_STATUSES,
  NAME_REQUEST_STATUS_LABELS,
  decisionExpectedFromFields,
  decisionTimeFields,
  decisionTimeViewerHint,
  nameRequestProgressLine,
  nameRequestStatus,
  suggestedNameApprovalExpiry,
  type NameRequestStatus,
} from "../../shared/nameRequests";

type RoleHolderDraft = {
  _id?: Id<"roleHolders">;
  roleType?: string;
  status?: string;
  fullName?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  signerTag?: string;
  membershipId?: string;
  membershipClassName?: string;
  membershipClassId?: Id<"rightsClasses">;
  officerTitle?: string;
  directorTerm?: string;
  startDate?: string;
  endDate?: string;
  referenceDate?: string;
  street?: string;
  unit?: string;
  city?: string;
  provinceState?: string;
  postalCode?: string;
  country?: string;
  alternateStreet?: string;
  alternateUnit?: string;
  alternateCity?: string;
  alternateProvinceState?: string;
  alternatePostalCode?: string;
  alternateCountry?: string;
  serviceStreet?: string;
  serviceUnit?: string;
  serviceCity?: string;
  serviceProvinceState?: string;
  servicePostalCode?: string;
  serviceCountry?: string;
  ageOver18?: boolean;
  dateOfBirth?: string;
  occupation?: string;
  citizenshipResidency?: string;
  citizenshipCountries?: string[];
  citizenshipCountriesText?: string;
  taxResidenceCountries?: string[];
  taxResidenceCountriesText?: string;
  nonNaturalPerson?: boolean;
  nonNaturalPersonType?: string;
  nonNaturalJurisdiction?: string;
  natureOfControl?: string;
  significanceReason?: string;
  significanceBases?: string[];
  canadianStatus?: string;
  taxResidentHomeJurisdiction?: string;
  additionalOfficerTitles?: string[];
  gender?: string;
  pronouns?: string;
  authorizedRepresentative?: boolean;
  relatedRoleHolderId?: Id<"roleHolders">;
  relatedShareholderIds?: string[];
  relatedShareholderIdsText?: string;
  controllingIndividualIds?: string[];
  controllingIndividualIdsText?: string;
  extraProvincialRegistrationId?: Id<"organizationRegistrations">;
  directoryPersonId?: Id<"peopleDirectory">;
  sourceDocumentIds?: Id<"documents">[];
  sourceExternalIds?: string[];
  sourceExternalIdsText?: string;
  notes?: string;
};

const ROLE_HOLDER_VIEWS = ["records", "combined"] as const;

export function RoleHoldersPage() {
  const society = useSociety();
  const { can, loaded: permissionsLoaded } = usePermissions();
  const canWrite = can("documents:write");
  const [view, setView] = useUrlTab(ROLE_HOLDER_VIEWS, "records");
  const corporationWorkspace = isCorporation(society);
  const combined = corporationWorkspace && view === "combined";
  const [searchParams, setSearchParams] = useSearchParams();
  const rows = useQuery(api.legalOperations.listRoleHolders, society ? { societyId: society._id } : "skip");
  const canReadDirectors = can("directors:read");
  const canReadDirectory = can("members:read");
  const directors = useQuery(api.directors.list, society && combined && canReadDirectors ? { societyId: society._id } : "skip") as BoardRecord[] | undefined;
  const upsert = useMutation(api.legalOperations.upsertRoleHolder);
  const remove = useMutation(api.legalOperations.removeRoleHolder);
  const confirm = useConfirm();
  const toast = useToast();
  const [draft, setDraft] = useState<RoleHolderDraft | null>(null);
  const directory = useDirectoryPeople(combined || (corporationWorkspace && draft) ? society?._id : undefined);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [auditFrom, setAuditFrom] = useState("");
  const [auditTo, setAuditTo] = useState("");
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "roleHolder",
    viewId: currentViewId,
  });
  const history = useQuery(
    api.roleHolderHistory.revisionHistory,
    historyId && can("members:read") && rows?.some(row => row._id === historyId && row.historyReadable === true) ? { roleHolderId: historyId as any } : "skip",
  ) as any[] | undefined;
  useEffect(() => {
    if (historyId && (!can("members:read") || (rows && !rows.some(row => row._id === historyId && row.historyReadable === true)))) setHistoryId(null);
  }, [historyId, rows, can]);
  const auditDiff = useQuery(
    api.roleHolderHistory.changesBetween,
    society && auditFrom && auditTo
      ? { societyId: society._id, fromISO: `${auditFrom}T00:00:00`, toISO: `${auditTo}T23:59:59` }
      : "skip",
  ) as Array<{ op: string; key: string; name: string }> | undefined;
  // A new shareholder takes the share class only when exactly one exists;
  // before any class is set up there is nothing to assign.
  // Also loaded for inline edits of the class name, which relink the class id.
  const shareClassArgs = society && isCorporation(society) && (canWrite || (draft && !draft._id && draft.roleType === "shareholder")) ? { societyId: society._id } : "skip";
  const shareClassLedger = useQuery(api.legalOperations.rightsLedger, shareClassArgs) as { classes?: any[] } | undefined;
  const shareClassOptions = useMemo(
    () => (shareClassLedger?.classes ?? []).map((row: any) => ({ _id: String(row._id), className: String(row.className ?? "") })),
    [shareClassLedger],
  );
  // Filled at most once per open form, so clearing the field keeps it clear.
  const shareClassFilled = useRef(false);
  useEffect(() => {
    if (!draft) { shareClassFilled.current = false; return; }
    if (shareClassFilled.current || draft._id || draft.roleType !== "shareholder" || !shareClassLedger?.classes) return;
    shareClassFilled.current = true;
    if (draft.membershipClassName) return;
    const classes = shareClassLedger.classes.filter((row: any) => ["share", "voting", "non_voting"].includes(row.classType) && row.status !== "inactive");
    if (classes.length === 1) setDraft({ ...draft, membershipClassName: classes[0].className, membershipClassId: classes[0]._id });
  }, [draft, shareClassLedger]);
  // Setup steps link to ?role=director (or officer, shareholder, controller)
  // to open the add form with that role chosen.
  const requestedRole = searchParams.get("role");
  useEffect(() => {
    if (!requestedRole || !society || !permissionsLoaded) return;
    const corporation = isCorporation(society);
    const allowed = corporation ? ["director", "officer", "shareholder", "controller", "authorized_filer"] : ["director", "officer", "controller", "authorized_representative"];
    if (canWrite && allowed.includes(requestedRole)) setDraft(defaultRoleHolderDraft(requestedRole, corporation, isPreparingIncorporation(society)));
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete("role");
      return next;
    }, { replace: true });
  }, [requestedRole, society, permissionsLoaded, canWrite, setSearchParams]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const preparingIncorporation = isPreparingIncorporation(society);
  const jurisdictionCopy = jurisdictionDisplayCopy(society);
  const roleSummary = summarizeCorporationRoles(rows ?? []);
  const openNew = (roleType = corporationWorkspace ? "director" : "authorized_representative") =>
    setDraft(defaultRoleHolderDraft(roleType, corporationWorkspace, preparingIncorporation));
  const openOfficerFor = (personId: string, fullName: string) => setDraft({
    ...defaultRoleHolderDraft("officer", corporationWorkspace, preparingIncorporation),
    officerTitle: undefined,
    directoryPersonId: personId as Id<"peopleDirectory">,
    fullName,
  });
  const persistRoleHolder = async (roleHolder: RoleHolderDraft) => {
    if (!canWrite) return;
    await upsert({
      id: roleHolder._id,
      societyId: society._id,
      roleType: roleHolder.roleType || "authorized_representative",
      status: roleHolder.status || "current",
      fullName: roleHolder.fullName || [roleHolder.firstName, roleHolder.lastName].filter(Boolean).join(" ") || "Unnamed role holder",
      firstName: empty(roleHolder.firstName),
      middleName: empty(roleHolder.middleName),
      lastName: empty(roleHolder.lastName),
      email: empty(roleHolder.email),
      phone: empty(roleHolder.phone),
      signerTag: empty(roleHolder.signerTag),
      membershipId: empty(roleHolder.membershipId),
      membershipClassName: empty(roleHolder.membershipClassName),
      membershipClassId: roleHolder.membershipClassId,
      officerTitle: empty(roleHolder.officerTitle),
      directorTerm: empty(roleHolder.directorTerm),
      startDate: empty(roleHolder.startDate),
      endDate: empty(roleHolder.endDate),
      referenceDate: empty(roleHolder.referenceDate),
      street: empty(roleHolder.street),
      unit: empty(roleHolder.unit),
      city: empty(roleHolder.city),
      provinceState: empty(roleHolder.provinceState),
      postalCode: empty(roleHolder.postalCode),
      country: empty(roleHolder.country),
      alternateStreet: empty(roleHolder.alternateStreet),
      alternateUnit: empty(roleHolder.alternateUnit),
      alternateCity: empty(roleHolder.alternateCity),
      alternateProvinceState: empty(roleHolder.alternateProvinceState),
      alternatePostalCode: empty(roleHolder.alternatePostalCode),
      alternateCountry: empty(roleHolder.alternateCountry),
      serviceStreet: empty(roleHolder.serviceStreet),
      serviceUnit: empty(roleHolder.serviceUnit),
      serviceCity: empty(roleHolder.serviceCity),
      serviceProvinceState: empty(roleHolder.serviceProvinceState),
      servicePostalCode: empty(roleHolder.servicePostalCode),
      serviceCountry: empty(roleHolder.serviceCountry),
      ageOver18: roleHolder.ageOver18,
      dateOfBirth: empty(roleHolder.dateOfBirth),
      occupation: empty(roleHolder.occupation),
      citizenshipResidency: empty(roleHolder.citizenshipResidency),
      citizenshipCountries: csv(roleHolder.citizenshipCountriesText ?? roleHolder.citizenshipCountries),
      taxResidenceCountries: csv(roleHolder.taxResidenceCountriesText ?? roleHolder.taxResidenceCountries),
      nonNaturalPerson: roleHolder.nonNaturalPerson,
      nonNaturalPersonType: empty(roleHolder.nonNaturalPersonType),
      nonNaturalJurisdiction: empty(roleHolder.nonNaturalJurisdiction),
      natureOfControl: empty(roleHolder.natureOfControl),
      // Transparency particulars are sent only for controllers, so editing
      // another role never clears or invents them.
      ...(roleHolder.roleType === "controller" ? {
        significanceReason: empty(roleHolder.significanceReason) ?? "",
        significanceBases: roleHolder.significanceBases ?? [],
        canadianStatus: empty(roleHolder.canadianStatus) ?? "",
        taxResidentHomeJurisdiction: empty(roleHolder.taxResidentHomeJurisdiction) ?? "",
      } : {}),
      gender: empty(roleHolder.gender),
      pronouns: empty(roleHolder.pronouns),
      authorizedRepresentative: roleHolder.authorizedRepresentative,
      relatedRoleHolderId: roleHolder.relatedRoleHolderId,
      relatedShareholderIds: csv(roleHolder.relatedShareholderIdsText ?? roleHolder.relatedShareholderIds),
      controllingIndividualIds: csv(roleHolder.controllingIndividualIdsText ?? roleHolder.controllingIndividualIds),
      extraProvincialRegistrationId: roleHolder.extraProvincialRegistrationId,
      directoryPersonId: roleHolder.directoryPersonId,
      sourceDocumentIds: roleHolder.sourceDocumentIds,
      sourceExternalIds: csv(roleHolder.sourceExternalIdsText ?? roleHolder.sourceExternalIds),
      notes: empty(roleHolder.notes),
    });
  };
  const save = async () => {
    if (!draft || !canWrite) return;
    if (![draft.fullName, draft.firstName, draft.lastName].some((part) => String(part ?? "").trim())) {
      toast.error("Role holder not saved", "Enter the role holder's name.");
      return;
    }
    try {
      await persistRoleHolder(draft);
      setDraft(null);
      toast.success("Role holder saved");
    } catch (error) {
      toast.error("Role holder not saved", error instanceof Error ? error.message : String(error));
    }
  };

  const confirmDelete = async (row: any) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: "Delete role holder?",
      message: `"${row.fullName}" will be removed from the canonical role/control register.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    await remove({ id: row._id });
    toast.success("Role holder deleted");
  };
  const records = (rows ?? []) as RoleHolderDraft[];
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  return (
    <div className="page page--wide">
      <PageHeader
        title={corporationWorkspace ? "Corporation people" : "Role-holder register"}
        icon={<UsersRound size={16} />}
        iconColor="blue"
        subtitle={corporationWorkspace ? "Directors, officers, shareholders and controllers." : "Every governance role, with full history."}
        info={
          <p>
            {corporationWorkspace
              ? `Directors, officers, shareholders, controllers, and authorized filers for ${organizationLabel(society)}.`
              : "Every governance role — officers, incorporators, representatives and controllers — with full history."}{" "}
            The filing register is <Link to="/app/directors">Directors</Link>; for one person across organizations, see{" "}
            <Link to="/app/people-directory">People directory</Link>.
          </p>
        }
        actions={
          <CreateMenu
            disabled={!canWrite}
            items={[
              { id: "holder", label: corporationWorkspace ? "Director" : "Role holder", onSelect: () => openNew() },
              corporationWorkspace && { id: "officer", label: "Officer", onSelect: () => openNew("officer") },
              corporationWorkspace && { id: "shareholder", label: "Shareholder", onSelect: () => openNew("shareholder") },
              corporationWorkspace && { id: "controller", label: "Controller", onSelect: () => openNew("controller") },
              corporationWorkspace && { id: "authorized_filer", label: "Authorized filer", onSelect: () => openNew("authorized_filer") },
            ]}
          />
        }
      />

      {corporationWorkspace && <Tabs value={view} onChange={setView} ariaLabel="Corporation people view" items={[
        { id: "records", label: "By record" },
        { id: "combined", label: "By person" },
      ]} />}
      {!can("settings:read") && <p className="muted">Controller records require additional workspace access and are omitted from this view. The visible register is not a complete controller register.</p>}
      {combined ? (
        <CombinedPeopleView
          directors={directors ?? []} roles={records} directory={directory ?? []}
          canReadDirectory={canReadDirectory} canReadControllers={can("settings:read")}
          canWrite={canWrite} loading={rows === undefined || (canReadDirectors && directors === undefined)}
          onEditRole={(role) => setDraft(editRoleHolder(role))} onAddOfficer={openOfficerFor}
        />
      ) : <>
      {corporationWorkspace && (
        <>
          <div className="stat-grid" style={{ marginBottom: 16 }}>
            <StatTile label="Directors" value={roleSummary.directors} />
            <StatTile label="Officers" value={roleSummary.officers} />
            <StatTile label="Shareholders" value={roleSummary.shareholders} />
            <StatTile label="Controllers" value={roleSummary.controllers} />
          </div>

          <section className="card" style={{ marginBottom: 16 }}>
            <div className="card__head">
              <div>
                <h2 className="card__title">{sentenceCase(jurisdictionCopy.entityLabel)} register</h2>
                <span className="card__subtitle">
                  {homeJurisdictionCode(society)} people register. Link shareholders to the share register once shares are issued.
                </span>
              </div>
              <Link className="btn-action" to="/app/rights-ledger">
                <UserCheck size={12} /> Open share register
              </Link>
            </div>
            <div className="card__body">
              {/* Status only: adding any of these is the header's New menu. */}
              <div className="role-register-actions">
                {([
                  { role: "director", count: roleSummary.directors, recorded: "Directors recorded", missing: "No directors yet" },
                  { role: "officer", count: roleSummary.officers, recorded: "Officers recorded", missing: "No officers yet" },
                  { role: "shareholder", count: roleSummary.shareholders, recorded: "Shareholders recorded", missing: "No shareholders yet" },
                  { role: "controller", count: roleSummary.controllers, recorded: "Controllers recorded", missing: "No controllers yet" },
                  { role: "authorized_filer", count: roleSummary.authorizedFilers, recorded: "Authorized filers recorded", missing: "No authorized filers yet" },
                ] as const).map((item) => (
                  <Badge key={item.role} tone={item.count ? "success" : "neutral"}>{item.count ? item.recorded : item.missing}</Badge>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      <Section title="People and controllers" count={rows?.length ?? 0}>
        {showMetadataWarning ? (
          <RecordTableMetadataEmpty societyId={society._id} objectLabel="role holder" />
        ) : tableData.objectMetadata ? (
          <div className="role-holders-register">
          <RecordTableScope
            tableId="role-holders"
            objectMetadata={tableData.objectMetadata}
            hydratedView={tableData.hydratedView}
            records={records}
            onRecordClick={(_, record) => setDraft(editRoleHolder(record))}
            onUpdate={canWrite ? async ({ recordId, fieldName, value }) => {
              if (!canWrite) return;
              const record = records.find((row) => row._id === recordId);
              if (!record) return;
              // A class name edited inline relinks (or unlinks) the class id,
              // so voting power follows the name shown, as in the drawer.
              await persistRoleHolder(roleHolderInlinePatch(record, fieldName, value, shareClassOptions));
            } : undefined}
          >
            <RecordTableViewToolbar
              societyId={society._id}
              objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
              icon={<UsersRound size={14} />}
              label="People and controllers"
              views={tableData.views}
              currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
              onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
              onOpenFilter={() => setFilterOpen((open) => !open)}
            />
            <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
            <RecordTableFilterChips />
            <RecordTable
              loading={tableData.loading || rows === undefined}
              renderCell={({ field, value }) => {
                // Officer titles are stored as option keys (privacy_officer).
                if (field.name === "officerTitle" && value) return <span>{optionLabel("officerTitles", String(value))}</span>;
                return undefined;
              }}
              renderRowActions={(record) => (
                <>
                  <button className="btn btn--ghost btn--sm" disabled={!can("members:read") || record.historyReadable !== true} title={record.historyReadable === true ? undefined : "Your role cannot read this record’s complete history."} onClick={() => { if (can("members:read") && record.historyReadable === true) setHistoryId(record._id); }}>
                    History
                  </button>
                  <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => setDraft(editRoleHolder(record))}>
                    Edit
                  </button>
                  <button
                    className="btn btn--ghost btn--sm btn--icon"
                    aria-label="Delete role holder"
                    disabled={!canWrite}
                    onClick={() => confirmDelete(record)}
                  >
                    <Trash2 size={12} />
                  </button>
                </>
              )}
            />
          </RecordTableScope>
          </div>
        ) : (
          <div className="record-table__loading">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="record-table__loading-row" />
            ))}
          </div>
        )}
      </Section>

      <Section title="Audit trail — changes between two dates" count={(auditDiff ?? []).filter((d) => d.op !== "unchanged").length}>
        <div className="card__body">
          <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
            <Field label="From"><DatePicker value={auditFrom} onChange={(value) => setAuditFrom(value)} /></Field>
            <Field label="To"><DatePicker value={auditTo} onChange={(value) => setAuditTo(value)} /></Field>
          </div>
          {auditFrom && auditTo && (
            <ul style={{ marginTop: 12 }}>
              {(auditDiff ?? []).filter((d) => d.op !== "unchanged").map((d) => (
                <li key={d.key}>
                  <Badge tone={d.op === "new" ? "success" : d.op === "delete" ? "danger" : "warn"}>{d.op}</Badge>{" "}
                  {d.name || d.key}
                </li>
              ))}
              {(auditDiff ?? []).filter((d) => d.op !== "unchanged").length === 0 && (
                <li className="muted">No changes to the register in this window.</li>
              )}
            </ul>
          )}
        </div>
      </Section>
      </>}

      <Drawer
        open={Boolean(historyId)}
        onClose={() => setHistoryId(null)}
        title="Edit history"
      >
        {historyId && (
          <div>
            <p className="muted" style={{ marginTop: 0 }}>
              Every edit appends a stored version. Actor names on historical imports
              reflect the source record and may differ from the current account.
            </p>
            {(history ?? []).slice().reverse().map((version, idx) => (
              <div key={idx} className="card" style={{ marginBottom: 10, padding: 12 }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{formatDate(version.enteredAtISO)}</strong>
                  {version.isCurrent ? <Badge tone="success">current</Badge> : <Badge tone="neutral">superseded</Badge>}
                </div>
                <div className="muted">by {version.enteredByUserId || "unknown"}</div>
                <ul style={{ marginTop: 8, marginBottom: 0 }}>
                  {(version.changes ?? []).map((c: any) => (
                    <li key={c.field}>
                      <code>{c.field}</code>: {formatChangeValue(c.from)} → {formatChangeValue(c.to)}
                    </li>
                  ))}
                  {(version.changes ?? []).length === 0 && <li className="muted">No tracked field changes.</li>}
                </ul>
              </div>
            ))}
            {history && history.length === 0 && <p className="muted">No history recorded yet.</p>}
          </div>
        )}
      </Drawer>

      <Drawer
        open={Boolean(draft)}
        onClose={() => setDraft(null)}
        title={draft?._id ? "Edit role holder" : "New role holder"}
        footer={<><button className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={save}>Save</button></>}
      >
        {draft && (
          <>
            {(() => {
              const eligibility = roleHolderEligibility(draft, eligibilityScopeFor(society), todayDateOnly());
              const others = records.filter((row) => row._id !== draft._id && row.roleType === draft.roleType && ["officer", "director"].includes(String(draft.roleType)));
              const shared = corporationWorkspace && draft.roleType === "officer" ? sharedOfficeWarnings([...others, draft].map((row) => ({ id: row._id, fullName: row.fullName, status: row.status, officerTitle: row.officerTitle, additionalOfficerTitles: row.additionalOfficerTitles })))
                .filter((warning) => warning.includes(String(draft.fullName ?? "").trim() || "Unnamed")) : [];
              return (
                <>
                  {eligibility.blocking.length > 0 && <InspectorNote tone="danger" title="Not qualified">{eligibility.blocking.join(" ")}</InspectorNote>}
                  {eligibility.notes.length > 0 && <InspectorNote tone="info" title="Qualifications">{eligibility.notes.join(" ")}</InspectorNote>}
                  {[...eligibility.warnings, ...shared].length > 0 && (
                    <InspectorNote tone="warn" title="Check before saving">
                      {[...eligibility.warnings, ...shared].map((warning) => <p key={warning} style={{ margin: "0 0 4px" }}>{warning}</p>)}
                    </InspectorNote>
                  )}
                </>
              );
            })()}
            {preparingIncorporation && !draft._id && (
              <InspectorNote tone="info" title="Before incorporation">
                {corporationWorkspace
                  ? "People named now are proposed. Directors take office, and shares are issued, from the date on the certificate of incorporation."
                  : "People named now are proposed. They take office from the date on the certificate of incorporation."}
              </InspectorNote>
            )}
            <Field label="Full name"><input className="input" value={draft.fullName ?? ""} onChange={(e) => setDraft({ ...draft, fullName: e.target.value })} /></Field>
            {corporationWorkspace && canReadDirectory && (
              <Field label="Linked person" hint="Roles linked to the same profile appear together in the By person view.">
                <PersonPicker
                  people={directory} value={draft.directoryPersonId ?? ""} sourceName={draft.fullName}
                  linkedId={draft.directoryPersonId} disabled={!canWrite}
                  onChange={(personId) => setDraft({
                    ...draft,
                    directoryPersonId: (personId || undefined) as Id<"peopleDirectory"> | undefined,
                    fullName: draft.fullName || directory?.find((person) => person._id === personId)?.fullName || "",
                  })}
                />
              </Field>
            )}
            <div className="grid two">
              <OptionSelect label="Role type" setName="representativeTypes" value={draft.roleType ?? ""} onChange={(value) => setDraft({ ...draft, roleType: value })} />
              <OptionSelect label="Status" setName="roleHolderStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} />
            </div>
            <div className="grid two">
              <Field label="First name"><input className="input" value={draft.firstName ?? ""} onChange={(e) => setDraft({ ...draft, firstName: e.target.value })} /></Field>
              <Field label="Last name"><input className="input" value={draft.lastName ?? ""} onChange={(e) => setDraft({ ...draft, lastName: e.target.value })} /></Field>
            </div>
            <div className="grid two">
              <Field label="Email"><input className="input" value={draft.email ?? ""} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></Field>
              <Field label="Phone"><input className="input" value={draft.phone ?? ""} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} /></Field>
            </div>
            <div className="grid two">
              <OptionSelect label="Officer title" setName="officerTitles" value={draft.officerTitle ?? ""} emptyLabel="No title" onChange={(value) => setDraft({ ...draft, officerTitle: value })} />
              <OptionSelect label="Director term" setName="directorTerms" value={draft.directorTerm ?? ""} emptyLabel="No term" onChange={(value) => setDraft({ ...draft, directorTerm: value })} />
            </div>
            <div className="grid two">
              <Field label="Gender (for document grammar)">
                <Select value={draft.gender ?? ""} onChange={(value) => setDraft({ ...draft, gender: value })}
                  options={[{ value: "", label: "—" }, { value: "M", label: "Male (he/his)" }, { value: "F", label: "Female (she/her)" }, { value: "X", label: "Neutral (they/their)" }]} />
              </Field>
              <Field label="Stated pronouns (override gender)"><input className="input" placeholder="e.g. they/them, xe/xir" value={draft.pronouns ?? ""} onChange={(e) => setDraft({ ...draft, pronouns: e.target.value })} /></Field>
            </div>
            <div className="grid two">
              <Field label="Start date"><DatePicker value={draft.startDate ?? ""} onChange={(value) => setDraft({ ...draft, startDate: value })} /></Field>
              <Field label="End date"><DatePicker value={draft.endDate ?? ""} onChange={(value) => setDraft({ ...draft, endDate: value })} /></Field>
            </div>
            {corporationWorkspace ? (
              // A corporation has no membership; only a shareholder holds a share class.
              draft.roleType === "shareholder" && <Field label="Share class" hint="Set up share classes in the share register."><input className="input" value={draft.membershipClassName ?? ""} onChange={(e) => setDraft({ ...draft, membershipClassName: e.target.value, membershipClassId: undefined })} /></Field>
            ) : (
              <div className="grid two">
                <Field label="Membership ID"><input className="input" value={draft.membershipId ?? ""} onChange={(e) => setDraft({ ...draft, membershipId: e.target.value })} /></Field>
                <Field label="Membership/right class"><input className="input" value={draft.membershipClassName ?? ""} onChange={(e) => setDraft({ ...draft, membershipClassName: e.target.value })} /></Field>
              </div>
            )}
            <Field label="Signer tag"><input className="input" value={draft.signerTag ?? ""} onChange={(e) => setDraft({ ...draft, signerTag: e.target.value })} /></Field>
            <div className="grid two">
              <Field label="Date of birth"><DatePicker value={draft.dateOfBirth ?? ""} onChange={(value) => setDraft({ ...draft, dateOfBirth: value })} /></Field>
              <Field label="Occupation"><input className="input" value={draft.occupation ?? ""} onChange={(e) => setDraft({ ...draft, occupation: e.target.value })} /></Field>
            </div>
            <OptionSelect label="Citizenship/residency" setName="citizenshipResidencies" value={draft.citizenshipResidency ?? ""} emptyLabel="No selection" onChange={(value) => setDraft({ ...draft, citizenshipResidency: value })} />
            <div className="grid two">
              <Field label="Citizenship countries"><input className="input" value={draft.citizenshipCountriesText ?? ""} onChange={(e) => setDraft({ ...draft, citizenshipCountriesText: e.target.value })} /></Field>
              <Field label="Tax residence countries"><input className="input" value={draft.taxResidenceCountriesText ?? ""} onChange={(e) => setDraft({ ...draft, taxResidenceCountriesText: e.target.value })} /></Field>
            </div>
            <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
              <label><input type="checkbox" checked={Boolean(draft.ageOver18)} onChange={(e) => setDraft({ ...draft, ageOver18: e.target.checked })} /> Age over 18</label>
              <label><input type="checkbox" checked={Boolean(draft.authorizedRepresentative)} onChange={(e) => setDraft({ ...draft, authorizedRepresentative: e.target.checked })} /> Authorized representative</label>
              <label><input type="checkbox" checked={Boolean(draft.nonNaturalPerson)} onChange={(e) => setDraft({ ...draft, nonNaturalPerson: e.target.checked })} /> Non-natural person</label>
            </div>
            <Field label="Nature of control"><MarkdownEditor rows={4} value={draft.natureOfControl ?? ""} onChange={(markdown) => setDraft({ ...draft, natureOfControl: markdown })} /></Field>
            {draft.roleType === "controller" && corporationWorkspace && (() => {
              const bcCompany = legalGovernanceProfile(society)?.id === "bc_company";
              const notes = transparencyParticularNotes({ canadianStatus: draft.canadianStatus, citizenshipCountries: csv(draft.citizenshipCountriesText ?? draft.citizenshipCountries) });
              return (
                <>
                  <div className="grid two">
                    <Field label="Canadian citizen or permanent resident">
                      <Select value={draft.canadianStatus ?? ""} onChange={(value) => setDraft({ ...draft, canadianStatus: value })}
                        options={[{ value: "", label: "—" }, ...CANADIAN_STATUS_OPTIONS.map((option) => ({ value: option.value, label: option.label }))]} />
                    </Field>
                    <Field label="Resident in Canada for income tax purposes">
                      <Select value={draft.taxResidentHomeJurisdiction ?? ""} onChange={(value) => setDraft({ ...draft, taxResidentHomeJurisdiction: value })}
                        options={[{ value: "", label: "—" }, { value: "yes", label: "Yes" }, { value: "no", label: "No" }, { value: "unknown", label: "Not yet confirmed" }]} />
                    </Field>
                  </div>
                  <Field label="How the individual is significant">
                    <div className="col" style={{ gap: 4 }}>
                      {SIGNIFICANCE_BASIS_OPTIONS.map((option) => (
                        <Checkbox
                          key={option.value}
                          label={bcCompany ? `${option.label} (${option.section})` : option.label}
                          checked={(draft.significanceBases ?? []).includes(option.value)}
                          onChange={(checked) => setDraft({
                            ...draft,
                            significanceBases: checked
                              ? [...(draft.significanceBases ?? []), option.value]
                              : (draft.significanceBases ?? []).filter((value) => value !== option.value),
                          })}
                        />
                      ))}
                    </div>
                  </Field>
                  <Field label="Description of significance"><input className="input" value={draft.significanceReason ?? ""} onChange={(e) => setDraft({ ...draft, significanceReason: e.target.value })} /></Field>
                  {notes.map((note) => <p key={note} className="muted">{note}</p>)}
                </>
              );
            })()}
            <StructuredAddressFields value={draft} onChange={(address) => setDraft({ ...draft, ...address })} />
            <Field label="Service address"><input className="input" value={draft.serviceStreet ?? ""} onChange={(e) => setDraft({ ...draft, serviceStreet: e.target.value })} /></Field>
            <Field label={corporationWorkspace ? "Related shareholder/controller IDs" : "Related member/controller IDs"}><input className="input" value={draft.relatedShareholderIdsText ?? ""} onChange={(e) => setDraft({ ...draft, relatedShareholderIdsText: e.target.value })} /></Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={draft.notes ?? ""} onChange={(markdown) => setDraft({ ...draft, notes: markdown })} /></Field>
          </>
        )}
      </Drawer>
    </div>
  );
}

/* --------------------------------------------------------------- list tables */

/** A list row as the table reads it: the values its columns sort and filter by, plus the row. */
type ListRecord<T> = Record<string, unknown> & { _id: string; row: T };

const TONE_COLOR: Record<ReturnType<typeof toneForStatus>, NonNullable<SelectOption["color"]>> = {
  success: "green",
  warn: "amber",
  danger: "red",
  neutral: "gray",
};

/** Select options for an option set, coloured the way its status badges are toned. */
function statusOptions(setName: OptionSetName): SelectOption[] {
  return OPTION_SETS[setName].map((option) => ({ value: option.value, label: option.label, color: TONE_COLOR[toneForStatus(option.value)] }));
}

/** Select options for an option set that names kinds rather than states. */
function kindOptions(setName: OptionSetName): SelectOption[] {
  return OPTION_SETS[setName].map((option) => ({ value: option.value, label: option.label, color: "gray" as const }));
}

function legalTable(
  id: string,
  singular: string,
  plural: string,
  labelIdentifierFieldName: string,
  fields: StaticFieldDefinition[],
) {
  const name = id.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return staticRecordTable({
    id: `legal-operations:${id}`,
    nameSingular: `legal${name[0].toUpperCase()}${name.slice(1)}`,
    namePlural: `legal${name[0].toUpperCase()}${name.slice(1)}s`,
    labelSingular: singular,
    labelPlural: plural,
    labelIdentifierFieldName,
    fields,
  });
}

/** A rights or share class, as `legalOperations.rightsLedger` returns it (the fields the ledger reads). */
type LedgerClass = StructuredShareRights & {
  _id: string;
  className: string;
  classType?: string;
  status?: string;
  idPrefix?: string;
  votingRights?: string;
  conditionsToHold?: string;
  conditionsToTransfer?: string;
  startDate?: string;
  endDate?: string;
};

type LedgerRoleHolder = { _id: string; fullName?: string; roleType?: string };

/** A holding or transfer event, as `legalOperations.rightsLedger` returns it. */
type LedgerTransfer = {
  _id: string;
  transferType?: string;
  status?: string;
  transferDate?: string;
  rightsClassId?: string;
  sourceRoleHolderId?: string;
  destinationRoleHolderId?: string;
  sourceHolderName?: string;
  destinationHolderName?: string;
  quantity?: number;
  precedentRunId?: string;
};

type LedgerHolding = { rightsClassId: string; holderKey: string; quantity: number };

const RIGHTS_CLASSES_TABLE = legalTable("rights-classes", "Class", "Classes", "className", [
  { name: "className", label: "Class", fieldType: FIELD_TYPES.TEXT, size: 220, config: { groupable: false } },
  { name: "classType", label: "Type", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: kindOptions("rightsClassTypes") } },
  { name: "votingRights", label: "Voting/conditions", fieldType: FIELD_TYPES.TEXT, size: 320 },
  { name: "startDate", label: "Starts", fieldType: FIELD_TYPES.DATE, size: 120 },
  { name: "endDate", label: "Ends", fieldType: FIELD_TYPES.DATE, size: 120 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("rightsClassStatuses") } },
]);

const HOLDINGS_TABLE = legalTable("current-holdings", "Holding", "Holdings", "holderName", [
  { name: "holderName", label: "Holder", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
  { name: "className", label: "Class", fieldType: FIELD_TYPES.TEXT, size: 200 },
  { name: "quantity", label: "Quantity", fieldType: FIELD_TYPES.NUMBER, size: 120 },
  { name: "source", label: "Source", fieldType: FIELD_TYPES.TEXT, size: 140 },
]);

const TRANSFERS_TABLE = legalTable("transfers", "Ledger transfer", "Ledger transfers", "transferType", [
  { name: "transferDate", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
  { name: "transferType", label: "Type", fieldType: FIELD_TYPES.SELECT, size: 160, config: { options: kindOptions("rightsholdingTransferTypes") } },
  { name: "className", label: "Class", fieldType: FIELD_TYPES.TEXT, size: 180 },
  { name: "fromName", label: "From", fieldType: FIELD_TYPES.TEXT, size: 180 },
  { name: "toName", label: "To", fieldType: FIELD_TYPES.TEXT, size: 180 },
  { name: "quantity", label: "Quantity", fieldType: FIELD_TYPES.NUMBER, size: 110 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("rightsholdingTransferStatuses") } },
  { name: "evidence", label: "Evidence", fieldType: FIELD_TYPES.TEXT, size: 130 },
]);

const TEMPLATES_TABLE = legalTable("templates", "Template", "Templates", "name", [
  { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
  { name: "templateType", label: "Type", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: kindOptions("templateTypes") } },
  { name: "coverage", label: "Coverage", fieldType: FIELD_TYPES.TEXT, size: 240 },
  { name: "signing", label: "Signing", fieldType: FIELD_TYPES.TEXT, size: 150 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("templateStatuses") } },
]);

const PRECEDENTS_TABLE = legalTable("precedents", "Precedent", "Precedents", "packageName", [
  { name: "packageName", label: "Package", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
  { name: "timeline", label: "Timeline", fieldType: FIELD_TYPES.TEXT, size: 160 },
  { name: "deliverables", label: "Deliverables", fieldType: FIELD_TYPES.TEXT, size: 200 },
  { name: "addOnTerms", label: "Terms", fieldType: FIELD_TYPES.TEXT, size: 200 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("precedentStatuses") } },
]);

const GENERATED_DOCUMENTS_TABLE = legalTable("generated-documents", "Generated document", "Generated documents", "title", [
  { name: "title", label: "Document", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
  { name: "effectiveDate", label: "Effective", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
  { name: "sourceTemplateName", label: "Template", fieldType: FIELD_TYPES.TEXT, size: 200 },
  { name: "signingPackage", label: "Signing package", fieldType: FIELD_TYPES.TEXT, size: 170 },
  { name: "signers", label: "Signers", fieldType: FIELD_TYPES.TEXT, size: 100 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 140, config: { options: statusOptions("generatedDocumentStatuses") } },
]);

const FORMATIONS_TABLE = legalTable("formations", "Formation record", "Formation records", "nuansNumber", [
  { name: "nuansNumber", label: "NUANS", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
  { name: "nuansDate", label: "NUANS date", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
  { name: "jurisdiction", label: "Jurisdiction", fieldType: FIELD_TYPES.TEXT, size: 200 },
  { name: "purpose", label: "Purpose/classes", fieldType: FIELD_TYPES.TEXT, size: 260 },
  { name: "staffSigning", label: "Staff/signing", fieldType: FIELD_TYPES.TEXT, size: 180 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("formationStatuses") } },
]);

const NAME_REQUEST_TONE: Record<NameRequestStatus, "success" | "warn" | "danger" | "neutral"> = {
  searching: "neutral",
  submitted: "warn",
  approved: "success",
  rejected: "danger",
  withdrawn: "neutral",
};

const NAME_SEARCHES_TABLE = legalTable("name-searches", "Name search", "Name searches", "name", [
  { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, size: 280, config: { groupable: false } },
  {
    name: "result",
    label: "Status",
    fieldType: FIELD_TYPES.SELECT,
    size: 140,
    config: {
      options: NAME_REQUEST_STATUSES.map((status) => ({ value: status, label: NAME_REQUEST_STATUS_LABELS[status], color: TONE_COLOR[NAME_REQUEST_TONE[status]] })),
    },
  },
  { name: "report", label: "Report", fieldType: FIELD_TYPES.TEXT, size: 130 },
]);

const AMENDMENTS_TABLE = legalTable("amendments", "Amendment", "Amendments", "summary", [
  { name: "summary", label: "Change", fieldType: FIELD_TYPES.TEXT, size: 340, config: { groupable: false } },
  { name: "effectiveDate", label: "Effective", fieldType: FIELD_TYPES.DATE, size: 120 },
  { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("amendmentStatuses") } },
]);

/** Annual maintenance: the meeting column is the "AGM" for societies, the "Annual meeting" for corporations. */
function annualMaintenanceTable(meetingLabel: string) {
  return legalTable(`annual-maintenance-${meetingLabel === "AGM" ? "society" : "corporation"}`, "Annual maintenance record", "Annual maintenance records", "yearFilingFor", [
    { name: "yearFilingFor", label: "Year", fieldType: FIELD_TYPES.TEXT, size: 110, config: { groupable: false } },
    { name: "lastAgmDate", label: meetingLabel, fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "filingDate", label: "Filing", fieldType: FIELD_TYPES.DATE, size: 130 },
    { name: "financialStatement", label: "Financial statement", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: statusOptions("annualMaintenanceStatuses") } },
  ]);
}
const ANNUAL_SOCIETY_TABLE = annualMaintenanceTable("AGM");
const ANNUAL_CORPORATION_TABLE = annualMaintenanceTable("Annual meeting");

const JURISDICTIONS_TABLE = legalTable("jurisdiction-metadata", "Jurisdiction", "Jurisdictions", "label", [
  { name: "label", label: "Jurisdiction", fieldType: FIELD_TYPES.TEXT, size: 220, config: { groupable: false } },
  { name: "act", label: "Act", fieldType: FIELD_TYPES.TEXT, size: 220 },
  { name: "nuansJurisdictionNumber", label: "NUANS jurisdiction", fieldType: FIELD_TYPES.TEXT, size: 150 },
  { name: "nuansReservationReportTypeId", label: "Reservation report", fieldType: FIELD_TYPES.TEXT, size: 160 },
  { name: "incorporationServiceEligible", label: "Eligible", fieldType: FIELD_TYPES.BOOLEAN, size: 100 },
]);

const LOGS_TABLE = legalTable("operational-logs", "Log entry", "Log entries", "details", [
  { name: "createdAtISO", label: "When", fieldType: FIELD_TYPES.DATE, size: 120 },
  { name: "logType", label: "Type", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: kindOptions("logTypes") } },
  { name: "page", label: "Page", fieldType: FIELD_TYPES.TEXT, size: 180 },
  { name: "details", label: "Details", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
  {
    name: "severity",
    label: "Severity",
    fieldType: FIELD_TYPES.SELECT,
    size: 120,
    config: {
      options: OPTION_SETS.logSeverities.map((option) => ({
        value: option.value,
        label: option.label,
        color: option.value === "error" || option.value === "critical" ? "red" : option.value === "warning" ? "amber" : "gray",
      })),
    },
  },
]);

type TemplateRow = {
  _id: string;
  name?: string;
  owner?: string;
  documentTag?: string;
  templateType?: string;
  jurisdictions?: string[];
  entityTypes?: string[];
  signatureRequired?: boolean;
  requiredSigners?: unknown[];
  status?: string;
};

type PrecedentRow = {
  _id: string;
  packageName?: string;
  shortDescription?: string;
  partType?: string;
  timeline?: string;
  deliverables?: string;
  addOnTerms?: string;
  status?: string;
};

type GeneratedDocumentRow = {
  _id: string;
  title?: string;
  effectiveDate?: string;
  sourceTemplateName?: string;
  syngrafiiPackageId?: string;
  syngrafiiDocumentId?: string;
  signerTagsSigned?: string[];
  signerTagsRequired?: string[];
  draftDocumentId?: string;
  signedDocumentId?: string;
  status?: string;
};

type FormationRow = {
  _id: string;
  nuansNumber?: string;
  nuansDate?: string;
  jurisdiction?: string;
  purposeStatement?: string;
  classesOfMembership?: string;
  assignedStaffIds?: string[];
  signingPackageIds?: string[];
  status?: string;
};

type NameSearchRow = {
  _id: string;
  name?: string;
  suffix?: string;
  success?: boolean;
  status?: string;
  reportUrl?: string;
  rank?: number | string;
  nuansReportNumber?: string;
  expressService?: boolean;
  errors?: string[];
  descriptiveElement?: string;
  distinctiveElement?: string;
  distinctiveRationale?: string;
  registry?: string;
  requestId?: string;
  submittedOn?: string;
  decisionExpectedAtISO?: string;
  decidedOn?: string;
  expiresOn?: string;
  contactEmail?: string;
  receiptOrderNumber?: string;
  amountPaidCents?: number;
  similarNamesReviewed?: number;
  exactMatchesFound?: number;
  similarNamesNotes?: string;
  supportingDocumentIds?: string[];
  notes?: string;
};


type AmendmentRow = {
  _id: string;
  effectiveDate?: string;
  entityNameNew?: string;
  jurisdictionNew?: string;
  directorsMinimum?: number;
  directorsMaximum?: number;
  shareClassAmendmentText?: string;
  notes?: string;
  status?: string;
};

type AnnualMaintenanceRow = {
  _id: string;
  yearFilingFor?: string;
  lastAgmDate?: string;
  filingDate?: string;
  filingId?: string;
  annualFinancialStatementOption?: string;
  financialStatementReportType?: string;
  status?: string;
};

type JurisdictionMetadataRow = {
  _id: string;
  label?: string;
  jurisdiction?: string;
  actFormedUnder?: string;
  nuansJurisdictionNumber?: string;
  nuansReservationReportTypeId?: string;
  incorporationServiceEligible?: boolean;
};

type SupportLogRow = {
  _id: string;
  createdAtISO?: string;
  logType?: string;
  page?: string;
  pageLocationUrl?: string;
  errorMessage?: string;
  detailsHeading?: string;
  severity?: string;
};

const NO_CLASSES: LedgerClass[] = [];
const NO_ROLE_HOLDERS: LedgerRoleHolder[] = [];
const NO_TRANSFERS: LedgerTransfer[] = [];

/** A holding's holder: the role holder's name, else the name as written on the ledger. */
function holderLabel(holder: LedgerRoleHolder | undefined, holderKey: string) {
  return holder?.fullName || (holderKey.startsWith("name:") ? holderKey.slice("name:".length) : holderKey);
}

/** The ledger's key for one side of a transfer (as `deriveCurrentHoldings` keys holdings). */
function transferHolderKey(roleHolderId?: string, holderName?: string) {
  return roleHolderId ? `roleHolder:${roleHolderId}` : holderName ? `name:${holderName}` : null;
}

export function RightsLedgerPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  // As-of date (YYYY-MM-DD); "" = live. Reconstructs the cap table at a past date.
  const [asOf, setAsOf] = useState<string>("");
  const [holderDrill, setHolderDrill] = useState<string | null>(null);
  const ledgerArgs = society ? { societyId: society._id, ...(asOf ? { asOf } : {}) } : "skip";
  const data = useQuery(api.legalOperations.rightsLedger, ledgerArgs);
  const voting = useQuery(api.legalOperations.votingPower, ledgerArgs) as
    | { voting: any[]; nonVoting: any[]; eligibleSigners: any[]; totalVotes: number }
    | undefined;
  const upsertClass = useMutation(api.legalOperations.upsertRightsClass);
  const upsertTransfer = useMutation(api.legalOperations.upsertRightsholdingTransfer);
  const stageShareIssuancePacket = useMutation(api.legalOperations.stageShareIssuancePacket);
  const stageShareSplit = useMutation(api.legalOperations.stageShareSplitPacket);
  const removeClass = useMutation(api.legalOperations.removeRightsClass);
  const removeTransfer = useMutation(api.legalOperations.removeRightsholdingTransfer);
  const toast = useToast();
  const confirm = useConfirm();
  const [classDraft, setClassDraft] = useState<any>(null);
  const [transferDraft, setTransferDraft] = useState<any>(null);
  const [splitDraft, setSplitDraft] = useState<any>(null);
  const [presetDraft, setPresetDraft] = useState<{ presetId: string; confirmed: boolean } | null>(null);
  const currentHoldings = useMemo(() => deriveCurrentHoldings(data?.transfers ?? []), [data?.transfers]);
  const corporationWorkspace = society ? isCorporation(society) : false;
  // Corporations keep a share register; societies keep membership/rights classes.
  const classNoun = corporationWorkspace ? "share class" : "rights class";
  const registerNoun = corporationWorkspace ? "share register" : "rights ledger";
  const articlesWording = shareArticlesWording(society);
  // Evidence that can be linked to a ledger row (directors' consent to a transfer).
  const evidenceArgs = society && corporationWorkspace && transferDraft ? { societyId: society._id } : "skip";
  const documents = useQuery(api.documents.list, evidenceArgs) as any[] | undefined;
  const resolutions = useQuery(api.writtenResolutions.list, can("motions:read") ? evidenceArgs : "skip") as any[] | undefined;
  const ledgerClasses = (data?.classes ?? NO_CLASSES) as LedgerClass[];
  const ledgerRoleHolders = (data?.roleHolders ?? NO_ROLE_HOLDERS) as LedgerRoleHolder[];
  const ledgerTransfers = (data?.transfers ?? NO_TRANSFERS) as LedgerTransfer[];
  const classRecords = useMemo<ListRecord<LedgerClass>[]>(
    () =>
      ledgerClasses.map((row) => ({
        _id: row._id,
        row,
        className: row.className,
        classType: row.classType ?? "",
        votingRights: row.votingRights ?? "",
        startDate: row.startDate ?? null,
        endDate: row.endDate ?? null,
        status: row.status ?? "",
      })),
    [ledgerClasses],
  );
  const holdingRecords = useMemo<(ListRecord<LedgerHolding> & { rightsClass?: LedgerClass; holder?: LedgerRoleHolder })[]>(
    () =>
      currentHoldings.map((holding) => {
        const rightsClass = ledgerClasses.find((item) => item._id === holding.rightsClassId);
        const holder = roleHolderForHolding(ledgerRoleHolders, holding.holderKey);
        return {
          _id: `${holding.rightsClassId}:${holding.holderKey}`,
          row: holding,
          rightsClass,
          holder,
          holderName: holderLabel(holder, holding.holderKey),
          className: rightsClass?.className || holding.rightsClassId,
          quantity: holding.quantity,
          source: "Posted ledger",
        };
      }),
    [currentHoldings, ledgerClasses, ledgerRoleHolders],
  );
  const transferRecords = useMemo<(ListRecord<LedgerTransfer> & { rightsClass?: LedgerClass; fromKey: string | null; toKey: string | null })[]>(
    () =>
      ledgerTransfers.map((row) => {
        const rightsClass = ledgerClasses.find((item) => item._id === row.rightsClassId);
        const source = ledgerRoleHolders.find((item) => item._id === row.sourceRoleHolderId);
        const destination = ledgerRoleHolders.find((item) => item._id === row.destinationRoleHolderId);
        return {
          _id: row._id,
          row,
          rightsClass,
          fromKey: transferHolderKey(row.sourceRoleHolderId, row.sourceHolderName),
          toKey: transferHolderKey(row.destinationRoleHolderId, row.destinationHolderName),
          transferDate: row.transferDate ?? null,
          transferType: row.transferType ?? "",
          className: rightsClass?.className || "Unlinked",
          fromName: source?.fullName || row.sourceHolderName || "Treasury/new issue",
          toName: destination?.fullName || row.destinationHolderName || "No destination",
          quantity: row.quantity ?? null,
          status: row.status ?? "",
          evidence: row.precedentRunId ? "Packet" : corporationWorkspace && row.transferType === "issuance" ? "Stage packet" : "No packet",
        };
      }),
    [ledgerTransfers, ledgerClasses, ledgerRoleHolders, corporationWorkspace],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const saveClass = async () => {
    if (!classDraft || !canWrite) return;
    try {
    await upsertClass({
      ...(corporationWorkspace ? structuredRightsArgs(classDraft) : {}),
      id: classDraft._id,
      societyId: society._id,
      className: classDraft.className || "Unnamed class",
      classType: classDraft.classType || "membership",
      status: classDraft.status || "active",
      idPrefix: empty(classDraft.idPrefix),
      highestAssignedNumber: numberOrUndefined(classDraft.highestAssignedNumber),
      votingRights: empty(classDraft.votingRights),
      votesPerShare: numberOrUndefined(classDraft.votesPerShare),
      startDate: empty(classDraft.startDate),
      endDate: empty(classDraft.endDate),
      conditionsToHold: empty(classDraft.conditionsToHold),
      conditionsToTransfer: empty(classDraft.conditionsToTransfer),
      conditionsForRemoval: empty(classDraft.conditionsForRemoval),
      otherProvisions: empty(classDraft.otherProvisions),
      sourceExternalIds: csv(classDraft.sourceExternalIdsText ?? classDraft.sourceExternalIds),
      notes: empty(classDraft.notes),
    });
    } catch (error) {
      toast.error("Class not saved", error instanceof Error ? error.message : String(error));
      return;
    }
    setClassDraft(null);
    toast.success(corporationWorkspace ? "Share class saved" : "Rights class saved");
  };

  const createPresetClasses = async () => {
    const preset = SHARE_CLASS_PRESETS.find((row) => row.id === presetDraft?.presetId);
    if (!preset || !presetDraft?.confirmed || !canWrite) return;
    const existing = new Set((data?.classes ?? []).map((row: any) => String(row.className).trim().toLowerCase()));
    let created = 0;
    try {
      for (const cls of preset.classes) {
        if (existing.has(cls.className.toLowerCase())) continue;
        await upsertClass({
          societyId: society._id,
          className: cls.className,
          classType: cls.classType,
          // Pre-filled only: the user confirms each class against the articles, then sets it active.
          status: "needs_review",
          votesPerShare: cls.votesPerShare,
          votingRights: cls.votingRights,
          conditionsToTransfer: cls.conditionsToTransfer,
          otherProvisions: cls.otherProvisions,
          dividendEntitlement: cls.dividendEntitlement,
          redemption: cls.redemption,
          liquidationRank: cls.liquidationRank,
          preEmptiveRights: cls.preEmptiveRights,
          singularDescription: cls.singularDescription,
          pluralDescription: cls.pluralDescription,
          sourceExternalIds: [`societyer:share-class-preset:${preset.id}`],
          notes: `Created from a preset. Confirm every field against ${articlesWording.confirmAgainst}, then set the status to Active.`,
        });
        created += 1;
      }
    } catch (error) {
      toast.error("Preset not applied", error instanceof Error ? error.message : String(error));
      return;
    }
    setPresetDraft(null);
    toast.success("Preset classes added", `${created} class${created === 1 ? "" : "es"} added for review. Existing classes with the same name were left unchanged.`);
  };

  const saveTransfer = async () => {
    if (!transferDraft || !canWrite) return;
    try {
    await upsertTransfer({
      id: transferDraft._id,
      societyId: society._id,
      transferType: transferDraft.transferType || "transfer",
      status: transferDraft.status || "draft",
      transferDate: empty(transferDraft.transferDate),
      eventId: empty(transferDraft.eventId),
      precedentRunId: empty(transferDraft.precedentRunId) as any,
      rightsClassId: empty(transferDraft.rightsClassId) as any,
      sourceRoleHolderId: empty(transferDraft.sourceRoleHolderId) as any,
      destinationRoleHolderId: empty(transferDraft.destinationRoleHolderId) as any,
      sourceHolderName: empty(transferDraft.sourceHolderName),
      destinationHolderName: empty(transferDraft.destinationHolderName),
      quantity: numberOrUndefined(transferDraft.quantity),
      considerationType: empty(transferDraft.considerationType),
      considerationDescription: empty(transferDraft.considerationDescription),
      priceToOrganizationCents: cents(transferDraft.priceToOrganization),
      priceToOrganizationCurrency: empty(transferDraft.priceToOrganizationCurrency),
      priceToVendorCents: cents(transferDraft.priceToVendor),
      priceToVendorCurrency: empty(transferDraft.priceToVendorCurrency),
      sourceDocumentIds: transferDraft.sourceDocumentIds ?? [],
      sourceExternalIds: csv(transferDraft.sourceExternalIdsText ?? transferDraft.sourceExternalIds),
      notes: empty(transferDraft.notes),
      sequence: numberOrUndefined(transferDraft.sequence),
      fullyPaidConfirmedAt: empty(transferDraft.fullyPaidConfirmedAt),
      directorConsentDocumentId: empty(transferDraft.directorConsentDocumentId) as any,
      directorConsentResolutionId: empty(transferDraft.directorConsentResolutionId) as any,
      redemptionNoticeDate: empty(transferDraft.redemptionNoticeDate),
      redemptionNoticeWaivedOn: empty(transferDraft.redemptionNoticeWaivedOn),
      solvencyConfirmedAt: empty(transferDraft.solvencyConfirmedAt),
      solvencyBasis: empty(transferDraft.solvencyBasis),
    });
    } catch (error) {
      toast.error("Ledger entry not saved", error instanceof Error ? error.message : String(error));
      return;
    }
    setTransferDraft(null);
    toast.success("Ledger transfer saved");
  };

  const startRedemption = (holding?: { rightsClassId: string; holderKey: string; quantity: number }) => {
    const rightsClass = holding ? data?.classes?.find((item: any) => item._id === holding.rightsClassId) : undefined;
    const price = rightsClass?.redemption?.priceCents;
    setTransferDraft({
      transferType: "redemption",
      status: "draft",
      rightsClassId: holding?.rightsClassId,
      ...(holding?.holderKey.startsWith("roleHolder:")
        ? {
            sourceRoleHolderId: holding.holderKey.slice("roleHolder:".length),
            sourceHolderName: roleHolderForHolding(ledgerRoleHolders, holding.holderKey)?.fullName,
          }
        : holding?.holderKey.startsWith("name:") ? { sourceHolderName: holding.holderKey.slice("name:".length) } : {}),
      quantity: holding ? String(holding.quantity) : "",
      priceToVendor: typeof price === "number" && holding ? String((price * holding.quantity) / 100) : "",
      priceToOrganizationCurrency: "cad",
      priceToVendorCurrency: "cad",
    });
  };

  const deleteRow = async (kind: "class" | "transfer", row: any) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: kind === "class" ? `Delete ${classNoun}?` : "Delete ledger transfer?",
      message: `"${kind === "class" ? row.className : row.transferType}" will be removed from the ${registerNoun}.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (kind === "class") await removeClass({ id: row._id });
      else await removeTransfer({ id: row._id });
    } catch (error) {
      toast.error("Not deleted", error instanceof Error ? error.message : String(error));
      return;
    }
    toast.success("Ledger row deleted");
  };

  const stageIssuancePacket = async (row: any) => {
    if (!canWrite) return;
    await stageShareIssuancePacket({
      societyId: society._id,
      transferId: row._id,
      notes: `Staged from share register issuance ${row._id}.`,
    });
    toast.success("Packet staged", "The share issuance packet is ready in Template Engine.");
  };

  const runSplit = async () => {
    if (!splitDraft || !canWrite) return;
    const numerator = Number(splitDraft.numerator);
    const denominator = Number(splitDraft.denominator);
    try {
      const result: any = await stageShareSplit({
        societyId: society._id,
        rightsClassId: splitDraft.rightsClassId,
        numerator,
        denominator,
      });
      setSplitDraft(null);
      toast.success(
        "Split staged",
        `${result.ratioLabel}: ${result.totalBefore} → ${result.totalAfter} shares.${
          result.sharesDropped ? ` ${result.sharesDropped} share(s) dropped to rounding.` : ""
        } Resolution ready in Template Engine.`,
      );
    } catch (err: any) {
      toast.error("Could not stage split", err?.message ?? String(err));
    }
  };

  return (
    <div className="page page--wide">
      <PageHeader
        title={corporationWorkspace ? "Share register" : "Membership classes"}
        icon={<Scale size={16} />}
        iconColor="purple"
        subtitle={corporationWorkspace ? "Share classes, holdings and transfers." : "Membership classes, holdings and transfers."}
        info={
          <p>
            {corporationWorkspace
              ? "Share classes, current holdings, issuance, transfers, redemptions, cancellations, and supporting evidence."
              : "Membership/right classes plus current holdings, issuance, transfer, redemption, cancellation, and adjustment history."}
          </p>
        }
        actions={
          <>
            <CreateMenu
              disabled={!canWrite}
              items={[
                // Before incorporation the share structure is proposed: it goes into the articles.
                { id: "class", label: corporationWorkspace ? "Share class" : "Class", onSelect: () => setClassDraft({ classType: corporationWorkspace ? "share" : "membership", status: isPreparingIncorporation(society) ? "proposed" : "active" }) },
                { id: "transfer", label: corporationWorkspace ? "Issuance" : "Transfer", onSelect: () => setTransferDraft({ transferType: corporationWorkspace ? "issuance" : "transfer", status: "draft", priceToOrganizationCurrency: "cad", priceToVendorCurrency: "cad" }) },
                ...(corporationWorkspace ? [
                  { id: "redemption", label: "Redemption", onSelect: () => startRedemption() },
                  { id: "preset", label: "Share classes from a preset", onSelect: () => setPresetDraft({ presetId: SHARE_CLASS_PRESETS[0].id, confirmed: false }) },
                ] : []),
              ]}
            />
          </>
        }
      />
      <div className="register-asof">
        <label className="register-asof__date" title="Reconstruct the register at a past date">
          <span>As of</span>
          <DatePicker value={asOf} onChange={(value) => setAsOf(value)} style={{ width: 150 }} />
        </label>
        {asOf && (
          <>
            <span>Holdings and transfers as they stood that day.</span>
            <button className="btn btn--ghost btn--sm" onClick={() => setAsOf("")}>Back to live</button>
          </>
        )}
      </div>
      {!can("settings:read") && <p className="muted">Controller records require additional workspace access and are omitted from this view. The visible register is not a complete controller register.</p>}

      <Section title={corporationWorkspace ? "Share classes" : "Rights and membership classes"} count={data?.classes?.length ?? 0}>
        <RecordListTable<ListRecord<LedgerClass>>
          variant="card"
          table={RIGHTS_CLASSES_TABLE}
          tableId="rights-ledger-classes"
          label={corporationWorkspace ? "Share classes" : "Classes"}
          records={classRecords}
          loading={data === undefined}
          onOpen={canWrite ? (record) => setClassDraft(editRightsClass(record.row)) : undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "className") return <RecordTitle title={row.className} subtitle={row.idPrefix || "No ID prefix"} />;
            if (field.name === "classType") return <span>{optionLabel("rightsClassTypes", row.classType)}</span>;
            if (field.name === "votingRights") {
              const structured = corporationWorkspace ? structuredRightsSummary(row) : "";
              return (
                <TwoLines
                  primary={row.votingRights || "No voting text"}
                  secondary={[row.conditionsToHold || row.conditionsToTransfer || "No conditions", structured].filter(Boolean).join(" · ")}
                />
              );
            }
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("rightsClassStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => (
            <>
              {record.row.classType === "share" && (
                <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => setSplitDraft({ rightsClassId: record.row._id, className: record.row.className, numerator: 2, denominator: 1 })}>Split</button>
              )}
              <RowActions onEdit={() => setClassDraft(editRightsClass(record.row))} onDelete={() => deleteRow("class", record.row)} label={classNoun} />
            </>
          )}
          emptyState={<RecordTableEmpty title={corporationWorkspace ? "No share classes yet." : "No rights classes yet."} />}
        />
      </Section>

      <Section title={corporationWorkspace ? "Current share holdings" : "Current holdings"} count={currentHoldings.length}>
        <RecordListTable<ListRecord<LedgerHolding> & { rightsClass?: LedgerClass; holder?: LedgerRoleHolder }>
          variant="card"
          table={HOLDINGS_TABLE}
          tableId="rights-ledger-holdings"
          label={corporationWorkspace ? "Current share holdings" : "Current holdings"}
          records={holdingRecords}
          loading={data === undefined}
          onOpen={(record) => setHolderDrill(record.row.holderKey)}
          renderCell={({ record, field }) => {
            const { rightsClass, holder } = record;
            if (field.name === "holderName")
              return <RecordTitle title={String(record.holderName)} subtitle={holder?.roleType ? optionLabel("representativeTypes", holder.roleType) : "Unlinked holder"} />;
            if (field.name === "className")
              return (
                <TwoLines
                  primary={<ClassLink rightsClass={rightsClass} label={String(record.className)} onOpen={canWrite ? (row) => setClassDraft(editRightsClass(row)) : undefined} />}
                  secondary={rightsClass?.classType ? optionLabel("rightsClassTypes", rightsClass.classType) : "No class record"}
                />
              );
            if (field.name === "quantity") return <span>{formatQuantity(record.row.quantity)}</span>;
            if (field.name === "source") return <Badge tone="success">Posted ledger</Badge>;
            return undefined;
          }}
          renderRowActions={(record) =>
            corporationWorkspace && isRedeemableClass(record.rightsClass) ? (
              <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={() => startRedemption(record.row)}>Redeem</button>
            ) : null
          }
          emptyState={<RecordTableEmpty title={corporationWorkspace ? "No posted share holdings yet." : "No posted holdings yet."} />}
        />
      </Section>

      {corporationWorkspace && (
        <Section
          title="Voting power"
          count={voting?.voting?.length ?? 0}
        >
          <div className="table-wrap">
            <table className="table table--report">
              <thead><tr><th>Shareholder</th><th className="num">Shares</th><th className="num">% shares</th><th className="num">Votes</th><th className="num">% votes</th><th>Eligible to sign</th></tr></thead>
              <tbody>
                {(voting?.voting ?? []).map((h: any) => (
                  <tr key={h.holderKey}>
                    <td>
                      <button className="btn-link" onClick={() => setHolderDrill(h.holderKey)} style={{ font: "inherit" }}>
                        <strong>{h.holderName}</strong>
                      </button>
                    </td>
                    <td className="num">{h.totalShares}</td>
                    <td className="num">{(h.percentOfShares ?? 0).toFixed(1)}%</td>
                    <td className="num">{h.totalVotes}</td>
                    <td className="num">{(h.percentOfVotes ?? 0).toFixed(1)}%</td>
                    <td>{h.isEligibleSignatory ? <Badge tone="success">Eligible</Badge> : <Badge tone="warn">Not eligible</Badge>}</td>
                  </tr>
                ))}
                {(voting?.voting ?? []).length === 0 && <EmptyRow cols={6} label="No voting shareholders yet." />}
                {(voting?.nonVoting ?? []).map((h: any) => (
                  <tr key={h.holderKey} className="muted">
                    <td>{h.holderName}</td>
                    <td className="num">{h.totalShares}</td>
                    <td className="num">{(h.percentOfShares ?? 0).toFixed(1)}%</td>
                    <td className="num">0 (non-voting)</td>
                    <td className="num">—</td>
                    <td>—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card__body muted" style={{ fontSize: "var(--fs-sm)" }}>
            Total votes: {voting?.totalVotes ?? 0} · Eligible voting signatories:{" "}
            {voting?.eligibleSigners?.length ?? 0} (natural persons at the age of majority). Set a class's
            votes per share to weight the roll-up; otherwise it is inferred from the voting text.
          </div>
        </Section>
      )}

      <Section title="Holding and transfer events" count={data?.transfers?.length ?? 0}>
        <RecordListTable<ListRecord<LedgerTransfer> & { rightsClass?: LedgerClass; fromKey: string | null; toKey: string | null }>
          variant="card"
          table={TRANSFERS_TABLE}
          tableId="rights-ledger-transfers"
          label="Holding and transfer events"
          records={transferRecords}
          loading={data === undefined}
          onOpen={canWrite ? (record) => setTransferDraft(editTransfer(record.row)) : undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "transferType") return <span>{optionLabel("rightsholdingTransferTypes", row.transferType)}</span>;
            if (field.name === "className")
              return <ClassLink rightsClass={record.rightsClass} label={String(record.className)} onOpen={canWrite ? (rightsClass) => setClassDraft(editRightsClass(rightsClass)) : undefined} />;
            if (field.name === "fromName" || field.name === "toName") {
              const key = field.name === "fromName" ? record.fromKey : record.toKey;
              const label = String(record[field.name]);
              return key ? <button type="button" className="btn-link" onClick={() => setHolderDrill(key)} style={{ font: "inherit" }}>{label}</button> : <span>{label}</span>;
            }
            if (field.name === "quantity") return <span>{formatQuantity(row.quantity, "-")}</span>;
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("rightsholdingTransferStatuses", row.status)}</Badge>;
            if (field.name === "evidence")
              return row.precedentRunId ? (
                <Link className="btn btn--sm" to="/app/template-engine"><BookTemplate size={12} /> Packet</Link>
              ) : corporationWorkspace && row.transferType === "issuance" ? (
                <button className="btn btn--sm" disabled={!canWrite} onClick={() => stageIssuancePacket(row)}>
                  <BookTemplate size={12} /> Packet
                </button>
              ) : (
                <span className="muted">No packet</span>
              );
            return undefined;
          }}
          renderRowActions={(record) => <RowActions onEdit={() => setTransferDraft(editTransfer(record.row))} onDelete={() => deleteRow("transfer", record.row)} label="ledger transfer" />}
          emptyState={<RecordTableEmpty title="No holding transfers yet" />}
        />
      </Section>

      <Drawer
        open={Boolean(splitDraft)}
        onClose={() => setSplitDraft(null)}
        title={`Subdivide / consolidate ${splitDraft?.className ?? "shares"}`}
        footer={<><button className="btn" onClick={() => setSplitDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={runSplit}>Stage split</button></>}
      >
        {splitDraft && (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              Each holder's count becomes <code>shares × numerator ÷ denominator</code> (rounded
              down). e.g. 2 / 1 = a 2-for-1 subdivision; 1 / 3 = a 1-for-3 consolidation. This posts
              adjusted holdings and stages an editable resolution with a before/after table.
            </p>
            <div className="grid two">
              <Field label="Numerator (new)"><input className="input" type="number" min={1} value={splitDraft.numerator} onChange={(e) => setSplitDraft({ ...splitDraft, numerator: e.target.value })} /></Field>
              <Field label="Denominator (old)"><input className="input" type="number" min={1} value={splitDraft.denominator} onChange={(e) => setSplitDraft({ ...splitDraft, denominator: e.target.value })} /></Field>
            </div>
          </>
        )}
      </Drawer>

      <Drawer open={Boolean(classDraft)} onClose={() => setClassDraft(null)} title={`${classDraft?._id ? "Edit" : "New"} ${classNoun}`} footer={<><button className="btn" onClick={() => setClassDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={saveClass}>Save</button></>}>
        {classDraft && (
          <>
            <Field label="Class name"><input className="input" value={classDraft.className ?? ""} onChange={(e) => setClassDraft({ ...classDraft, className: e.target.value })} /></Field>
            <div className="grid two">
              <OptionSelect label="Class type" setName="rightsClassTypes" value={classDraft.classType ?? ""} onChange={(value) => setClassDraft({ ...classDraft, classType: value })} />
              <OptionSelect label="Status" setName="rightsClassStatuses" value={classDraft.status ?? ""} onChange={(value) => setClassDraft({ ...classDraft, status: value })} />
            </div>
            <div className="grid two">
              <Field label="ID prefix"><input className="input" value={classDraft.idPrefix ?? ""} onChange={(e) => setClassDraft({ ...classDraft, idPrefix: e.target.value })} /></Field>
              <Field label="Highest assigned number"><input className="input" value={classDraft.highestAssignedNumber ?? ""} onChange={(e) => setClassDraft({ ...classDraft, highestAssignedNumber: e.target.value })} /></Field>
              <Field label="Votes per share"><input className="input" type="number" min="0" value={classDraft.votesPerShare ?? ""} onChange={(e) => setClassDraft({ ...classDraft, votesPerShare: e.target.value })} placeholder="e.g. 1" /></Field>
            </div>
            <Field label="Voting rights"><MarkdownEditor rows={4} value={classDraft.votingRights ?? ""} onChange={(markdown) => setClassDraft({ ...classDraft, votingRights: markdown })} /></Field>
            <Field label="Holding conditions"><MarkdownEditor rows={4} value={classDraft.conditionsToHold ?? ""} onChange={(markdown) => setClassDraft({ ...classDraft, conditionsToHold: markdown })} /></Field>
            <Field label="Transfer conditions"><MarkdownEditor rows={4} value={classDraft.conditionsToTransfer ?? ""} onChange={(markdown) => setClassDraft({ ...classDraft, conditionsToTransfer: markdown })} /></Field>
            <Field label="Other provisions"><MarkdownEditor rows={4} value={classDraft.otherProvisions ?? ""} onChange={(markdown) => setClassDraft({ ...classDraft, otherProvisions: markdown })} /></Field>
            {corporationWorkspace && <StructuredRightsFields draft={classDraft} setDraft={setClassDraft} articles={articlesWording} />}
          </>
        )}
      </Drawer>

      <Drawer
        open={Boolean(presetDraft)}
        onClose={() => setPresetDraft(null)}
        title="Share classes from a preset"
        footer={<><button className="btn" onClick={() => setPresetDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || !presetDraft?.confirmed} onClick={createPresetClasses}>Add classes for review</button></>}
      >
        {presetDraft && (() => {
          const preset = SHARE_CLASS_PRESETS.find((row) => row.id === presetDraft.presetId) ?? SHARE_CLASS_PRESETS[0];
          return (
            <div className="col" style={{ gap: 12 }}>
              <Field label="Preset">
                <Select value={preset.id} onChange={(value) => setPresetDraft({ presetId: value, confirmed: false })} options={SHARE_CLASS_PRESETS.map((row) => ({ value: row.id, label: row.label }))} />
              </Field>
              <p className="muted" style={{ margin: 0 }}>{preset.description}</p>
              <div className="table-wrap">
              <table className="table table--report">
                <thead><tr><th>Class</th><th>Votes per share</th><th>Redemption</th><th>Liquidation rank</th></tr></thead>
                <tbody>
                  {preset.classes.map((cls) => (
                    <tr key={cls.className}>
                      <td>{cls.className}</td>
                      <td>{cls.votesPerShare}</td>
                      <td>{structuredRightsSummary({ redemption: cls.redemption }) || "Not redeemable"}</td>
                      <td>{cls.liquidationRank ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <p className="muted" style={{ margin: 0 }}>The classes are added with the status Needs review. Classes with the same name as an existing class are skipped.</p>
              <label className="checkbox" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" checked={presetDraft.confirmed} onChange={(event) => setPresetDraft({ ...presetDraft, confirmed: event.target.checked })} />
                {preset.confirmation}
              </label>
            </div>
          );
        })()}
      </Drawer>

      <Drawer open={Boolean(transferDraft)} onClose={() => setTransferDraft(null)} title={transferDraft?._id ? "Edit ledger transfer" : "New ledger transfer"} footer={<><button className="btn" onClick={() => setTransferDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={saveTransfer}>Save</button></>}>
        {transferDraft && (
          <>
            <div className="grid two">
              <OptionSelect label="Transfer type" setName="rightsholdingTransferTypes" value={transferDraft.transferType ?? ""} onChange={(value) => setTransferDraft({ ...transferDraft, transferType: value })} />
              <OptionSelect label="Status" setName="rightsholdingTransferStatuses" value={transferDraft.status ?? ""} onChange={(value) => setTransferDraft({ ...transferDraft, status: value })} />
            </div>
            <Field label="Transfer date"><DatePicker value={transferDraft.transferDate ?? ""} onChange={(value) => setTransferDraft({ ...transferDraft, transferDate: value })} /></Field>
            <Field label="Rights class">
              <Select value={transferDraft.rightsClassId ?? ""} onChange={(value) => setTransferDraft({ ...transferDraft, rightsClassId: value || undefined })}
                options={[{ value: "", label: "No class" }, ...(data?.classes ?? []).map((row: any) => ({ value: row._id, label: row.className }))]} />
            </Field>
            <div className="grid two">
              <Field label="Source holder"><input className="input" value={transferDraft.sourceHolderName ?? ""} onChange={(e) => setTransferDraft({ ...transferDraft, sourceHolderName: e.target.value })} /></Field>
              <Field label="Destination holder"><input className="input" value={transferDraft.destinationHolderName ?? ""} onChange={(e) => setTransferDraft({ ...transferDraft, destinationHolderName: e.target.value })} /></Field>
            </div>
            <div className="grid two">
              <Field label="Quantity"><input className="input" value={transferDraft.quantity ?? ""} onChange={(e) => setTransferDraft({ ...transferDraft, quantity: e.target.value })} /></Field>
              <Field label="Consideration type"><input className="input" value={transferDraft.considerationType ?? ""} onChange={(e) => setTransferDraft({ ...transferDraft, considerationType: e.target.value })} /></Field>
            </div>
            <Field label="Consideration description"><MarkdownEditor rows={4} value={transferDraft.considerationDescription ?? ""} onChange={(markdown) => setTransferDraft({ ...transferDraft, considerationDescription: markdown })} /></Field>
            <Field label="Same-day order" hint="Optional. Entries on the same date are applied in this order (0, 1, 2 ...), before entries without one."><input className="input" type="number" min="0" step="1" value={transferDraft.sequence ?? ""} onChange={(e) => setTransferDraft({ ...transferDraft, sequence: e.target.value })} /></Field>
            {corporationWorkspace && (
              <TransferEvidenceFields
                draft={transferDraft}
                setDraft={setTransferDraft}
                rightsClass={(data?.classes ?? []).find((row: any) => row._id === transferDraft.rightsClassId)}
                documents={documents ?? []}
                resolutions={resolutions ?? []}
              />
            )}
          </>
        )}
      </Drawer>

      <Drawer
        open={Boolean(holderDrill)}
        onClose={() => setHolderDrill(null)}
        title={corporationWorkspace ? "Shareholder" : "Rights holder"}
        footer={<button className="btn" onClick={() => setHolderDrill(null)}>Close</button>}
      >
        {holderDrill && (() => {
          const holder = roleHolderForHolding(ledgerRoleHolders, holderDrill);
          const holderName = holderLabel(holder, holderDrill);
          const holdings = currentHoldings.filter((h: any) => h.holderKey === holderDrill);
          const votingRow = [...(voting?.voting ?? []), ...(voting?.nonVoting ?? [])]
            .find((h: any) => h.holderKey === holderDrill);
          const totalAll = currentHoldings.reduce((sum: number, h: any) => sum + (Number(h.quantity) || 0), 0);
          const holderShares = holdings.reduce((sum: number, h: any) => sum + (Number(h.quantity) || 0), 0);
          const pctShares = votingRow?.percentOfShares ?? (totalAll > 0 ? (holderShares / totalAll) * 100 : 0);
          const roleHolderId = holderDrill.startsWith("roleHolder:") ? holderDrill.slice("roleHolder:".length) : null;
          const holderTransfers = (data?.transfers ?? []).filter((t: any) =>
            (roleHolderId && (t.sourceRoleHolderId === roleHolderId || t.destinationRoleHolderId === roleHolderId)) ||
            t.sourceHolderName === holderName || t.destinationHolderName === holderName,
          );
          return (
            <div className="col" style={{ gap: 16 }}>
              <div>
                <h3 style={{ margin: 0 }}>{holderName}</h3>
                <div className="muted">
                  {holder?.roleType ? optionLabel("representativeTypes", holder.roleType) : "Unlinked holder"}
                  {asOf ? ` · as of ${asOf}` : ""}
                </div>
              </div>

              <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
                <div><div className="muted" style={{ fontSize: "var(--fs-sm)" }}>Shares</div><strong style={{ fontSize: "var(--fs-lg)" }}>{holderShares}</strong></div>
                <div><div className="muted" style={{ fontSize: "var(--fs-sm)" }}>% shares</div><strong style={{ fontSize: "var(--fs-lg)" }}>{pctShares.toFixed(1)}%</strong></div>
                {votingRow && (
                  <>
                    <div><div className="muted" style={{ fontSize: "var(--fs-sm)" }}>Votes</div><strong style={{ fontSize: "var(--fs-lg)" }}>{votingRow.totalVotes}</strong></div>
                    <div><div className="muted" style={{ fontSize: "var(--fs-sm)" }}>% votes</div><strong style={{ fontSize: "var(--fs-lg)" }}>{(votingRow.percentOfVotes ?? 0).toFixed(1)}%</strong></div>
                  </>
                )}
              </div>

              <div>
                <h4 style={{ margin: "0 0 6px" }}>Holdings by class</h4>
                <table className="table table--report">
                  <thead><tr><th>Class</th><th className="num">Quantity</th></tr></thead>
                  <tbody>
                    {holdings.map((h: any) => {
                      const rc = data?.classes?.find((c: any) => c._id === h.rightsClassId);
                      return <tr key={h.rightsClassId}><td>{rc?.className || h.rightsClassId}</td><td className="num">{formatQuantity(h.quantity)}</td></tr>;
                    })}
                    {holdings.length === 0 && <EmptyRow cols={2} label="No holdings on this date." />}
                  </tbody>
                </table>
              </div>

              <div>
                <h4 style={{ margin: "0 0 6px" }}>Transfer history</h4>
                <table className="table table--report">
                  <thead><tr><th>Date</th><th>Type</th><th>Class</th><th>From → To</th><th className="num">Qty</th></tr></thead>
                  <tbody>
                    {holderTransfers.map((t: any) => {
                      const rc = data?.classes?.find((c: any) => c._id === t.rightsClassId);
                      const src = data?.roleHolders?.find((r: any) => r._id === t.sourceRoleHolderId);
                      const dst = data?.roleHolders?.find((r: any) => r._id === t.destinationRoleHolderId);
                      return (
                        <tr key={t._id}>
                          <td>{dateLabel(t.transferDate)}</td>
                          <td>{optionLabel("rightsholdingTransferTypes", t.transferType)}</td>
                          <td>{rc?.className || "—"}</td>
                          <td>{(src?.fullName || t.sourceHolderName || "Treasury")} → {(dst?.fullName || t.destinationHolderName || "—")}</td>
                          <td className="num">{formatQuantity(t.quantity, "—")}</td>
                        </tr>
                      );
                    })}
                    {holderTransfers.length === 0 && <EmptyRow cols={5} label="No transfers recorded for this holder." />}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}
      </Drawer>
    </div>
  );
}

export function TemplateEnginePage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  const data = useQuery(api.legalOperations.templateEngine, society ? { societyId: society._id } : "skip");
  const upsertField = useMutation(api.legalOperations.upsertTemplateDataField);
  const upsertTemplate = useMutation(api.legalOperations.upsertLegalTemplate);
  const upsertPrecedent = useMutation(api.legalOperations.upsertLegalPrecedent);
  const upsertRun = useMutation(api.legalOperations.upsertLegalPrecedentRun);
  const upsertDocument = useMutation(api.legalOperations.upsertGeneratedLegalDocument);
  const upsertSigner = useMutation(api.legalOperations.upsertLegalSigner);
  const seedStarterTemplates = useMutation(api.legalOperations.seedStarterPolicyTemplates);
  const seedCorporationPackets = useMutation(api.legalOperations.seedCorporationDocumentPackets);
  const removeTemplate = useMutation(api.legalOperations.removeLegalTemplate);
  const removePrecedent = useMutation(api.legalOperations.removeLegalPrecedent);
  const removeDocument = useMutation(api.legalOperations.removeGeneratedLegalDocument);
  const confirm = useConfirm();
  const toast = useToast();
  const [draft, setDraft] = useState<any>(null);
  const templateRecords = useMemo<ListRecord<TemplateRow>[]>(
    () =>
      ((data?.templates ?? []) as TemplateRow[]).map((row) => ({
        _id: row._id,
        row,
        name: row.name ?? "",
        templateType: row.templateType ?? "",
        coverage: `${row.jurisdictions?.length || 0} jurisdictions / ${row.entityTypes?.length || 0} entity types`,
        signing: row.signatureRequired ? `${row.requiredSigners?.length || 0} signer rules` : "No signature",
        status: row.status ?? "",
      })),
    [data?.templates],
  );
  const precedentRecords = useMemo<ListRecord<PrecedentRow>[]>(
    () =>
      ((data?.precedents ?? []) as PrecedentRow[]).map((row) => ({
        _id: row._id,
        row,
        packageName: row.packageName ?? "",
        timeline: row.timeline ?? "",
        deliverables: row.deliverables ?? "",
        addOnTerms: row.addOnTerms ?? "",
        status: row.status ?? "",
      })),
    [data?.precedents],
  );
  const generatedRecords = useMemo<ListRecord<GeneratedDocumentRow>[]>(
    () =>
      ((data?.generatedDocuments ?? []) as GeneratedDocumentRow[]).map((row) => ({
        _id: row._id,
        row,
        title: row.title ?? "",
        effectiveDate: row.effectiveDate ?? null,
        sourceTemplateName: row.sourceTemplateName ?? "",
        signingPackage: row.syngrafiiPackageId || row.syngrafiiDocumentId || "",
        signers: `${row.signerTagsSigned?.length || 0}/${row.signerTagsRequired?.length || 0}`,
        status: row.status ?? "",
      })),
    [data?.generatedDocuments],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const del = async (remover: (args: { id: any }) => Promise<unknown>, id: any, label: string) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: `Delete ${label}?`,
      message: `This permanently removes the ${label}. This can't be undone.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    await remover({ id });
    toast.success(`${label[0].toUpperCase()}${label.slice(1)} deleted`);
  };

  const save = async () => {
    if (!draft || !canWrite) return;
    if (draft.kind === "field") {
      await upsertField({ id: draft._id, societyId: society._id, name: draft.name || "Unnamed field", label: empty(draft.label), fieldType: empty(draft.fieldType), required: draft.required, reviewRequired: draft.reviewRequired, notes: empty(draft.notes) });
    } else if (draft.kind === "template") {
      await upsertTemplate({
        id: draft._id,
        societyId: society._id,
        templateType: draft.templateType || "document",
        name: draft.name || "Untitled template",
        status: draft.status || "draft",
        owner: empty(draft.owner),
        signatureRequired: draft.signatureRequired,
        documentTag: empty(draft.documentTag),
        entityTypes: draft.entityTypes ?? [],
        jurisdictions: draft.jurisdictions ?? [],
        requiredSigners: draft.requiredSigners ?? [],
        requiredDataFields: csv(draft.requiredDataFieldsText ?? draft.requiredDataFields),
        optionalDataFields: csv(draft.optionalDataFieldsText ?? draft.optionalDataFields),
        reviewDataFields: csv(draft.reviewDataFieldsText ?? draft.reviewDataFields),
        timeline: empty(draft.timeline),
        deliverable: empty(draft.deliverable),
        terms: empty(draft.terms),
        filingType: empty(draft.filingType),
        priceItems: csv(draft.priceItemsText ?? draft.priceItems),
        notes: empty(draft.notes),
      });
    } else if (draft.kind === "precedent") {
      await upsertPrecedent({
        id: draft._id,
        societyId: society._id,
        packageName: draft.packageName || "Untitled precedent",
        partType: empty(draft.partType),
        status: draft.status || "draft",
        description: empty(draft.description),
        shortDescription: empty(draft.shortDescription),
        timeline: empty(draft.timeline),
        deliverables: empty(draft.deliverables),
        internalNotes: empty(draft.internalNotes),
        addOnTerms: empty(draft.addOnTerms),
        templateNames: csv(draft.templateNamesText ?? draft.templateNames),
        templateFilingNames: csv(draft.templateFilingNamesText ?? draft.templateFilingNames),
        templateSearchNames: csv(draft.templateSearchNamesText ?? draft.templateSearchNames),
        templateRegistrationNames: csv(draft.templateRegistrationNamesText ?? draft.templateRegistrationNames),
        requiresAmendmentRecord: draft.requiresAmendmentRecord,
        requiresAnnualMaintenanceRecord: draft.requiresAnnualMaintenanceRecord,
        priceItems: csv(draft.priceItemsText ?? draft.priceItems),
        entityTypes: draft.entityTypes ?? [],
        jurisdictions: draft.jurisdictions ?? [],
      });
    } else if (draft.kind === "run") {
      await upsertRun({
        id: draft._id,
        societyId: society._id,
        name: draft.name || "Untitled run",
        status: draft.status || "draft",
        eventId: empty(draft.eventId),
        dateTime: empty(draft.dateTime),
        dataJson: empty(draft.dataJson),
        dataReviewed: draft.dataReviewed,
        externalNotes: empty(draft.externalNotes),
        priceItems: csv(draft.priceItemsText ?? draft.priceItems),
        notes: empty(draft.notes),
      });
    } else if (draft.kind === "document") {
      await upsertDocument({
        id: draft._id,
        societyId: society._id,
        title: draft.title || "Untitled generated document",
        status: draft.status || "draft",
        draftFileUrl: empty(draft.draftFileUrl),
        sourceTemplateName: empty(draft.sourceTemplateName),
        eventId: empty(draft.eventId),
        effectiveDate: empty(draft.effectiveDate),
        documentTag: empty(draft.documentTag),
        dataJson: empty(draft.dataJson),
        syngrafiiFileId: empty(draft.syngrafiiFileId),
        syngrafiiDocumentId: empty(draft.syngrafiiDocumentId),
        syngrafiiPackageId: empty(draft.syngrafiiPackageId),
        signerTagsRequired: csv(draft.signerTagsRequiredText ?? draft.signerTagsRequired),
        signerTagsSigned: csv(draft.signerTagsSignedText ?? draft.signerTagsSigned),
        notes: empty(draft.notes),
      });
    } else if (draft.kind === "signer") {
      await upsertSigner({
        id: draft._id,
        societyId: society._id,
        status: draft.status || "unsigned",
        fullName: draft.fullName || draft.email || "Unnamed signer",
        firstName: empty(draft.firstName),
        lastName: empty(draft.lastName),
        email: empty(draft.email),
        phone: empty(draft.phone),
        signerId: empty(draft.signerId),
        signerTag: empty(draft.signerTag),
        eventId: empty(draft.eventId),
        notes: empty(draft.notes),
      });
    }
    setDraft(null);
    toast.success("Template engine record saved");
  };

  const addStarterTemplates = async () => {
    if (!canWrite) return;
    const result = await seedStarterTemplates({ societyId: society._id });
    toast.success(
      result.inserted || result.updated
        ? `Added ${result.inserted} and refreshed ${result.updated} starter templates`
        : "Starter templates already exist",
      result.skipped ? `${result.skipped} matching custom templates were left unchanged.` : `${result.total} source templates checked.`,
    );
  };

  const addCorporationPackets = async () => {
    if (!canWrite) return;
    const result = await seedCorporationPackets({ societyId: society._id });
    const changed = result.insertedTemplates + result.updatedTemplates + result.insertedPrecedents + result.updatedPrecedents;
    toast.success(
      changed
        ? `Seeded ${result.insertedTemplates} templates and ${result.insertedPrecedents} precedents`
        : "Corporation packets already exist",
      `${result.total} packet definitions checked.`,
    );
  };

  return (
    <div className="page page--wide">
      <PageHeader
        title="Template engine"
        icon={<BookTemplate size={16} />}
        iconColor="green"
        subtitle="Templates, precedents and the drafts made from them."
        info={
          <p>
            Templates, precedents (reusable document bundles) and the package runs, drafts and signers generated from
            them.
          </p>
        }
        actions={
          <>
            <MoreActionsMenu
              label="Install"
              items={[
                { id: "starter", label: "Starter templates", icon: <FileSignature size={14} />, disabled: !canWrite, onSelect: addStarterTemplates },
                { id: "packets", label: "Corporation packets", icon: <FileSignature size={14} />, disabled: !canWrite, onSelect: addCorporationPackets },
              ]}
            />
            <CreateMenu
              disabled={!canWrite}
              items={[
                { id: "template", label: "Template", onSelect: () => setDraft({ kind: "template", templateType: "document", status: "draft" }) },
                { id: "precedent", label: "Precedent", onSelect: () => setDraft({ kind: "precedent", status: "draft" }) },
                { id: "field", label: "Field", onSelect: () => setDraft({ kind: "field" }) },
                { id: "run", label: "Package run", onSelect: () => setDraft({ kind: "run", status: "draft" }) },
                { id: "document", label: "Draft document", onSelect: () => setDraft({ kind: "document", status: "draft" }) },
                { id: "signer", label: "Signer", onSelect: () => setDraft({ kind: "signer", status: "unsigned" }) },
              ]}
            />
          </>
        }
      />

      <Section title="Templates" count={data?.templates?.length ?? 0}>
        <RecordListTable<ListRecord<TemplateRow>>
          variant="card"
          table={TEMPLATES_TABLE}
          tableId="template-engine-templates"
          label="Templates"
          records={templateRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "name") return <RecordTitle title={row.name ?? ""} subtitle={row.owner || row.documentTag || "No owner/tag"} />;
            if (field.name === "templateType") return <span>{optionLabel("templateTypes", row.templateType)}</span>;
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("templateStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="template" onDelete={() => del(removeTemplate, record.row._id, "template")} />}
          emptyState={<RecordTableEmpty title="No templates yet" />}
        />
      </Section>

      <Section
        title="Precedents and runs"
        count={(data?.precedents?.length ?? 0) + (data?.runs?.length ?? 0)}
      >
        <RecordListTable<ListRecord<PrecedentRow>>
          variant="card"
          table={PRECEDENTS_TABLE}
          tableId="template-engine-precedents"
          label="Precedents"
          records={precedentRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "packageName") return <RecordTitle title={row.packageName ?? ""} subtitle={row.shortDescription || row.partType || "No short description"} />;
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("precedentStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="precedent" onDelete={() => del(removePrecedent, record.row._id, "precedent")} />}
          emptyState={<RecordTableEmpty title="No precedents yet" />}
        />
      </Section>

      <Section
        title="Generated documents and signers"
        count={(data?.generatedDocuments?.length ?? 0) + (data?.signers?.length ?? 0)}
      >
        <RecordListTable<ListRecord<GeneratedDocumentRow>>
          variant="card"
          table={GENERATED_DOCUMENTS_TABLE}
          tableId="template-engine-generated-documents"
          label="Generated documents"
          records={generatedRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "title") {
              // The signed copy once there is one, else the draft, opens in Documents.
              const documentId = row.signedDocumentId ?? row.draftDocumentId;
              const title = row.title ?? "";
              return <RecordTitle title={title} subtitle={dateLabel(row.effectiveDate)} href={documentId ? `/app/documents/${documentId}` : undefined} />;
            }
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("generatedDocumentStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="document" onDelete={() => del(removeDocument, record.row._id, "document")} />}
          emptyState={<RecordTableEmpty title="No generated documents yet" />}
        />
      </Section>

      <Drawer open={Boolean(draft)} onClose={() => setDraft(null)} title={draftTitle(draft)} footer={<><button className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={save}>Save</button></>}>
        {draft && <TemplateDraftForm draft={draft} setDraft={setDraft} />}
      </Drawer>
    </div>
  );
}

export function FormationMaintenancePage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  const data = useQuery(api.legalOperations.formationMaintenance, society ? { societyId: society._id } : "skip");
  // Where a decision time saved without a time zone was given.
  const orgTimeZone = organizationTimeZone(society);
  const upsertFormation = useMutation(api.legalOperations.upsertFormationRecord);
  const upsertNameSearch = useMutation(api.legalOperations.upsertNameSearchItem);
  const upsertAmendment = useMutation(api.legalOperations.upsertEntityAmendment);
  const upsertAnnual = useMutation(api.legalOperations.upsertAnnualMaintenanceRecord);
  const upsertJurisdiction = useMutation(api.legalOperations.upsertJurisdictionMetadata);
  const upsertLog = useMutation(api.legalOperations.upsertSupportLog);
  const removeFormation = useMutation(api.legalOperations.removeFormationRecord);
  const removeNameSearch = useMutation(api.legalOperations.removeNameSearchItem);
  const removeAmendment = useMutation(api.legalOperations.removeEntityAmendment);
  const removeAnnual = useMutation(api.legalOperations.removeAnnualMaintenanceRecord);
  const removeJurisdiction = useMutation(api.legalOperations.removeJurisdictionMetadata);
  const removeLog = useMutation(api.legalOperations.removeSupportLog);
  const confirm = useConfirm();
  const toast = useToast();
  const [draft, setDraft] = useState<any>(null);
  // `?new=nameSearch` / `?new=amendment` opens that form directly (the setup
  // view's "Record a name search" lands here), and `?nameSearch=<id>` opens
  // that name request (the setup view's "Record the decision").
  const [searchParams, setSearchParams] = useSearchParams();
  const newKind = searchParams.get("new");
  const nameSearchId = searchParams.get("nameSearch");
  useEffect(() => {
    if (!canWrite || (newKind !== "nameSearch" && newKind !== "amendment")) return;
    setDraft(newKind === "amendment" ? { kind: "amendment", status: "draft" } : newNameSearchDraft());
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("new");
      return next;
    }, { replace: true });
  }, [canWrite, newKind, setSearchParams]);
  useEffect(() => {
    if (!canWrite || !nameSearchId || data === undefined) return;
    const row = ((data?.nameSearches ?? []) as NameSearchRow[]).find((candidate) => candidate._id === nameSearchId);
    if (row) setDraft(editNameSearch(row, orgTimeZone));
    else toast.error("Name request not found", "It may have been deleted.");
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("nameSearch");
      return next;
    }, { replace: true });
  }, [canWrite, nameSearchId, data, orgTimeZone, setSearchParams, toast]);
  const del = async (remover: (args: { id: any }) => Promise<unknown>, id: any, label: string) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: `Delete ${label}?`,
      message: `This permanently removes the ${label}. This can't be undone.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    await remover({ id });
    toast.success(`${label[0].toUpperCase()}${label.slice(1)} deleted`);
  };
  const latestJurisdictionByCode = useMemo(
    () => new Map((data?.jurisdictionMetadata ?? []).map((row: any) => [row.jurisdiction, row])),
    [data],
  );
  const formationRecords = useMemo<ListRecord<FormationRow>[]>(
    () =>
      ((data?.formations ?? []) as FormationRow[]).map((row) => ({
        _id: row._id,
        row,
        nuansNumber: row.nuansNumber || "No NUANS",
        nuansDate: row.nuansDate ?? null,
        jurisdiction: row.jurisdiction ? optionLabel("entityJurisdictions", row.jurisdiction) : "",
        purpose: row.purposeStatement || row.classesOfMembership || "",
        staffSigning: `${row.assignedStaffIds?.length || 0} staff / ${row.signingPackageIds?.length || 0} packages`,
        status: row.status ?? "",
      })),
    [data?.formations],
  );
  const nameSearchRecords = useMemo<ListRecord<NameSearchRow>[]>(
    () =>
      ((data?.nameSearches ?? []) as NameSearchRow[]).map((row) => ({
        _id: row._id,
        row,
        name: nameSearchName(row),
        result: nameRequestStatus(row),
        report: nameSearchReportUrl(row) ? "Open report" : "",
      })),
    [data?.nameSearches],
  );
  const amendmentRecords = useMemo<ListRecord<AmendmentRow>[]>(
    () =>
      ((data?.amendments ?? []) as AmendmentRow[]).map((row) => ({
        _id: row._id,
        row,
        summary: amendmentSummary(row),
        effectiveDate: row.effectiveDate ?? null,
        status: row.status ?? "",
      })),
    [data?.amendments],
  );
  const annualRecords = useMemo<ListRecord<AnnualMaintenanceRow>[]>(
    () =>
      ((data?.annualRecords ?? []) as AnnualMaintenanceRow[]).map((row) => ({
        _id: row._id,
        row,
        yearFilingFor: row.yearFilingFor ?? "",
        lastAgmDate: row.lastAgmDate ?? null,
        filingDate: row.filingDate ?? null,
        financialStatement: row.annualFinancialStatementOption
          ? optionLabel("annualFinancialStatementOptions", row.annualFinancialStatementOption)
          : row.financialStatementReportType || "",
        status: row.status ?? "",
      })),
    [data?.annualRecords],
  );
  const jurisdictionRecords = useMemo<ListRecord<JurisdictionMetadataRow>[]>(
    () =>
      ((data?.jurisdictionMetadata ?? []) as JurisdictionMetadataRow[]).map((row) => ({
        _id: row._id,
        row,
        label: row.label ?? "",
        act: row.actFormedUnder ? optionLabel("actsFormedUnder", row.actFormedUnder) : "",
        nuansJurisdictionNumber: row.nuansJurisdictionNumber ?? "",
        nuansReservationReportTypeId: row.nuansReservationReportTypeId ?? "",
        incorporationServiceEligible: Boolean(row.incorporationServiceEligible),
      })),
    [data?.jurisdictionMetadata],
  );
  const logRecords = useMemo<ListRecord<SupportLogRow>[]>(
    () =>
      ((data?.logs ?? []) as SupportLogRow[]).map((row) => ({
        _id: row._id,
        row,
        createdAtISO: row.createdAtISO ?? null,
        logType: row.logType ?? "",
        page: row.page || row.pageLocationUrl || "",
        details: row.errorMessage || row.detailsHeading || "",
        severity: row.severity ?? "",
      })),
    [data?.logs],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  const corporateMaintenance = isCorporation(society);

  const save = async () => {
    if (!draft || !canWrite) return;
    // Blank annual and log records used to save as empty rows (G-29).
    const filled = (value: unknown) => String(value ?? "").trim() !== "";
    if (draft.kind === "annual" && !filled(draft.yearFilingFor) && !filled(draft.lastAgmDate) && !filled(draft.filingDate)) {
      toast.error("Annual record not saved", "Enter the year the filing is for, the last AGM date or the filing date.");
      return;
    }
    if (draft.kind === "annual" && filled(draft.yearFilingFor) && !/^[1-9]\d{3}$/.test(String(draft.yearFilingFor).trim())) {
      toast.error("Annual record not saved", "The filing year must be a four-digit year.");
      return;
    }
    if (draft.kind === "log" && !filled(draft.detailsHeading) && !filled(draft.detailsBody) && !filled(draft.errorMessage)) {
      toast.error("Log entry not saved", "Enter a heading, details or an error message.");
      return;
    }
    try {
    if (draft.kind === "formation") {
      await upsertFormation({
        id: draft._id,
        societyId: society._id,
        status: draft.status || "draft",
        statusNumber: numberOrUndefined(draft.statusNumber),
        logStartDate: empty(draft.logStartDate),
        nuansDate: empty(draft.nuansDate),
        nuansNumber: empty(draft.nuansNumber),
        addressRental: draft.addressRental,
        stepDataInput: empty(draft.stepDataInput),
        assignedStaffIds: csv(draft.assignedStaffIdsText ?? draft.assignedStaffIds),
        signingPackageIds: csv(draft.signingPackageIdsText ?? draft.signingPackageIds),
        articlesRestrictionOnActivities: empty(draft.articlesRestrictionOnActivities),
        purposeStatement: empty(draft.purposeStatement),
        additionalProvisions: empty(draft.additionalProvisions),
        classesOfMembership: empty(draft.classesOfMembership),
        distributionOfProperty: empty(draft.distributionOfProperty),
        priceItems: csv(draft.priceItemsText ?? draft.priceItems),
        jurisdiction: empty(draft.jurisdiction),
        extraProvincialRegistrationJurisdiction: empty(draft.extraProvincialRegistrationJurisdiction),
        notes: empty(draft.notes),
      });
    } else if (draft.kind === "nameSearch") {
      const decided = draft.status === "approved" || draft.status === "rejected";
      await upsertNameSearch({ id: draft._id, societyId: society._id, name: draft.name || "Unnamed search", status: draft.status || "searching", errors: csv(draft.errorsText ?? draft.errors), reportUrl: empty(draft.reportUrl), rank: numberOrUndefined(draft.rank), expressService: draft.expressService, descriptiveElement: empty(draft.descriptiveElement), distinctiveElement: empty(draft.distinctiveElement), distinctiveRationale: empty(draft.distinctiveRationale), nuansReportNumber: empty(draft.nuansReportNumber), suffix: empty(draft.suffix), registry: empty(draft.registry), requestId: empty(draft.requestId), submittedOn: empty(draft.submittedOn), decisionExpectedAtISO: decisionExpectedFromFields({ date: draft.decisionExpectedDate, time: draft.decisionExpectedTime, timeZone: draft.decisionExpectedTimeZone }), decidedOn: decided ? empty(draft.decidedOn) : undefined, expiresOn: draft.status === "approved" ? empty(draft.expiresOn) : undefined, contactEmail: empty(draft.contactEmail), receiptOrderNumber: empty(draft.receiptOrderNumber), amountPaidCents: dollarInputToCents(draft.amountPaid), similarNamesReviewed: numberOrUndefined(draft.similarNamesReviewed), exactMatchesFound: numberOrUndefined(draft.exactMatchesFound), similarNamesNotes: empty(draft.similarNamesNotes), supportingDocumentIds: draft.supportingDocumentIds ?? [], notes: empty(draft.notes) });
    } else if (draft.kind === "amendment") {
      await upsertAmendment({ id: draft._id, societyId: society._id, status: draft.status || "draft", effectiveDate: empty(draft.effectiveDate), entityNameNew: empty(draft.entityNameNew), directorsMinimum: numberOrUndefined(draft.directorsMinimum), directorsMaximum: numberOrUndefined(draft.directorsMaximum), shareClassAmendmentText: empty(draft.shareClassAmendmentText), jurisdictionNew: empty(draft.jurisdictionNew), notes: empty(draft.notes) });
    } else if (draft.kind === "annual") {
      await upsertAnnual({ id: draft._id, societyId: society._id, status: draft.status || "draft", yearFilingFor: empty(draft.yearFilingFor), lastAgmDate: empty(draft.lastAgmDate), filingDate: empty(draft.filingDate), authorizingPhone: empty(draft.authorizingPhone), fiscalYearEndDate: empty(draft.fiscalYearEndDate), incomeTaxReturnDate: empty(draft.incomeTaxReturnDate), annualFinancialStatementType: empty(draft.annualFinancialStatementType), financialStatementReportDate: empty(draft.financialStatementReportDate), financialStatementReportType: empty(draft.financialStatementReportType), auditedFinancialStatements: draft.auditedFinancialStatements, auditedFinancialStatementsNextYear: draft.auditedFinancialStatementsNextYear, annualFinancialsEngagementLevel: empty(draft.annualFinancialsEngagementLevel), annualFinancialStatementOption: empty(draft.annualFinancialStatementOption), notes: empty(draft.notes) });
    } else if (draft.kind === "jurisdiction") {
      await upsertJurisdiction({ id: draft._id, jurisdiction: draft.jurisdiction || "foreign", label: draft.label || draft.jurisdiction || "Jurisdiction", actFormedUnder: empty(draft.actFormedUnder), nuansJurisdictionNumber: empty(draft.nuansJurisdictionNumber), nuansReservationReportTypeId: empty(draft.nuansReservationReportTypeId), incorporationServiceEligible: draft.incorporationServiceEligible, sourceOptionId: empty(draft.sourceOptionId), notes: empty(draft.notes) });
    } else if (draft.kind === "log") {
      await upsertLog({ id: draft._id, societyId: society._id, logType: draft.logType || "edit", severity: draft.severity || "info", page: empty(draft.page), pageLocationUrl: empty(draft.pageLocationUrl), relatedEventId: empty(draft.relatedEventId), relatedSubscriptionId: empty(draft.relatedSubscriptionId), relatedIncorporationId: empty(draft.relatedIncorporationId), errorCode: empty(draft.errorCode), errorMessage: empty(draft.errorMessage), detailsHeading: empty(draft.detailsHeading), detailsBody: empty(draft.detailsBody), createdAtISO: empty(draft.createdAtISO) });
    }
    setDraft(null);
    toast.success("Formation and maintenance record saved");
    } catch (error) {
      toast.error("Record not saved", error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="page page--wide">
      <PageHeader
        title="Formation and maintenance"
        icon={<Landmark size={16} />}
        iconColor="orange"
        subtitle="Formation paperwork and annual upkeep."
        info={
          <>
            <p>
              Formation packages, NUANS/name-search artifacts, amendments, annual maintenance filings, jurisdiction
              attributes, and operational event logs.
            </p>
            <p>
              Tracks formation paperwork and annual-maintenance checklist items specific to incorporation upkeep. For
              the full filings register, see <Link to="/app/filings">Filings</Link>.
            </p>
          </>
        }
        actions={
          <CreateMenu
            disabled={!canWrite}
            items={[
              { id: "formation", label: "Formation package", onSelect: () => setDraft({ kind: "formation", status: "draft" }) },
              { id: "nameSearch", label: "Name request", onSelect: () => setDraft(newNameSearchDraft()) },
              { id: "amendment", label: "Amendment", onSelect: () => setDraft({ kind: "amendment", status: "draft" }) },
              { id: "annual", label: "Annual maintenance", onSelect: () => setDraft({ kind: "annual", status: "draft" }) },
              { id: "jurisdiction", label: "Jurisdiction", onSelect: () => setDraft({ kind: "jurisdiction" }) },
              { id: "log", label: "Log entry", onSelect: () => setDraft({ kind: "log", logType: "edit", severity: "info" }) },
            ]}
          />
        }
      />

      <Section title="Formation records" count={data?.formations?.length ?? 0}>
        <RecordListTable<ListRecord<FormationRow>>
          variant="card"
          table={FORMATIONS_TABLE}
          tableId="formation-records"
          label="Formation records"
          records={formationRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "nuansNumber") return <RecordTitle title={String(record.nuansNumber)} subtitle={dateLabel(row.nuansDate)} />;
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("formationStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="formation record" onDelete={() => del(removeFormation, record.row._id, "formation record")} />}
          emptyState={<RecordTableEmpty title="No formation records yet" />}
        />
      </Section>

      <Section title="Name requests" count={data?.nameSearches?.length ?? 0}>
        <RecordListTable<ListRecord<NameSearchRow>>
          variant="card"
          table={NAME_SEARCHES_TABLE}
          tableId="formation-name-searches"
          label="Name searches"
          records={nameSearchRecords}
          loading={data === undefined}
          onOpen={canWrite ? (record) => setDraft(editNameSearch(record.row, orgTimeZone)) : undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "name") return <NameSearchCell row={row} sourceTimeZone={orgTimeZone} />;
            if (field.name === "result") {
              const status = nameRequestStatus(row);
              return <Badge tone={NAME_REQUEST_TONE[status]}>{NAME_REQUEST_STATUS_LABELS[status]}</Badge>;
            }
            if (field.name === "report") {
              const report = nameSearchReportUrl(row);
              return report ? <a href={report} target="_blank" rel="noreferrer">Open report</a> : <span className="muted">None</span>;
            }
            return undefined;
          }}
          renderRowActions={(record) => (
            <RowActions
              label="name request"
              onEdit={() => setDraft(editNameSearch(record.row, orgTimeZone))}
              onDelete={() => del(removeNameSearch, record.row._id, "name request")}
            />
          )}
          emptyState={<RecordTableEmpty title="No name requests yet" />}
        />
      </Section>

      <Section title="Amendments" count={data?.amendments?.length ?? 0}>
        <RecordListTable<ListRecord<AmendmentRow>>
          variant="card"
          table={AMENDMENTS_TABLE}
          tableId="formation-amendments"
          label="Amendments"
          records={amendmentRecords}
          loading={data === undefined}
          onOpen={canWrite ? (record) => setDraft(editAmendment(record.row)) : undefined}
          renderCell={({ record, field }) =>
            field.name === "status" ? <Badge tone={toneForStatus(record.row.status)}>{optionLabel("amendmentStatuses", record.row.status)}</Badge> : undefined
          }
          renderRowActions={(record) => (
            <RowActions
              label="amendment"
              onEdit={() => setDraft(editAmendment(record.row))}
              onDelete={() => del(removeAmendment, record.row._id, "amendment")}
            />
          )}
          emptyState={<RecordTableEmpty title="No amendments yet" />}
        />
      </Section>

      <Section title="Annual maintenance" count={data?.annualRecords?.length ?? 0}>
        <RecordListTable<ListRecord<AnnualMaintenanceRow>>
          variant="card"
          table={corporateMaintenance ? ANNUAL_CORPORATION_TABLE : ANNUAL_SOCIETY_TABLE}
          tableId="formation-annual-maintenance"
          label="Annual maintenance"
          records={annualRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            // The filing this record tracks opens in Filings.
            if (field.name === "filingDate" && row.filingId)
              return <Link to={`/app/filings?filing=${encodeURIComponent(row.filingId)}`}>{row.filingDate ? formatDate(row.filingDate) : "Open filing"}</Link>;
            if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{optionLabel("annualMaintenanceStatuses", row.status)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="annual maintenance record" onDelete={() => del(removeAnnual, record.row._id, "annual maintenance record")} />}
          emptyState={<RecordTableEmpty title="No annual maintenance records yet" />}
        />
      </Section>

      <Section title="Jurisdiction metadata" count={data?.jurisdictionMetadata?.length ?? 0}>
        <RecordListTable<ListRecord<JurisdictionMetadataRow>>
          variant="card"
          table={JURISDICTIONS_TABLE}
          tableId="formation-jurisdiction-metadata"
          label="Jurisdiction metadata"
          records={jurisdictionRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "label") return <RecordTitle title={row.label ?? ""} subtitle={row.jurisdiction} />;
            if (field.name === "incorporationServiceEligible") return <span>{row.incorporationServiceEligible ? "Yes" : "No"}</span>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="jurisdiction metadata" onDelete={() => del(removeJurisdiction, record.row._id, "jurisdiction metadata")} />}
          emptyState={<RecordTableEmpty title="No jurisdiction metadata yet" />}
        />
      </Section>

      <Section title="Operational logs" count={data?.logs?.length ?? 0}>
        <RecordListTable<ListRecord<SupportLogRow>>
          variant="card"
          table={LOGS_TABLE}
          tableId="formation-operational-logs"
          label="Operational logs"
          records={logRecords}
          loading={data === undefined}
          renderCell={({ record, field }) => {
            const { row } = record;
            if (field.name === "logType") return <span>{optionLabel("logTypes", row.logType)}</span>;
            if (field.name === "severity")
              return <Badge tone={row.severity === "error" || row.severity === "critical" ? "danger" : row.severity === "warning" ? "warn" : "neutral"}>{optionLabel("logSeverities", row.severity)}</Badge>;
            return undefined;
          }}
          renderRowActions={(record) => <DeleteCell label="log entry" onDelete={() => del(removeLog, record.row._id, "log entry")} />}
          emptyState={<RecordTableEmpty title="No operational logs yet" />}
        />
      </Section>

      <Drawer open={Boolean(draft)} onClose={() => setDraft(null)} title={formationDraftTitle(draft)} footer={<><button className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite} onClick={save}>Save</button></>}>
        {draft && <FormationDraftForm draft={draft} setDraft={setDraft} jurisdictionByCode={latestJurisdictionByCode} corporate={corporateMaintenance} societyId={society._id} />}
      </Drawer>
    </div>
  );
}

/** A name search's name with its suffix ("Northstar Holdings Inc."). */
function nameSearchName(row: NameSearchRow) {
  return [row.name, row.suffix ? optionLabel("suffixCompanyNames", row.suffix) : ""].filter(Boolean).join(" ");
}

/** The NUANS report link, when one was recorded as a web address. */
function nameSearchReportUrl(row: NameSearchRow) {
  return /^https?:\/\//i.test(String(row.reportUrl ?? "")) ? String(row.reportUrl) : "";
}

/**
 * Name request: the name, then where the request stands ("Request 21480579 ·
 * Submitted Nov 17 · Decision expected Nov 18, 2:00 p.m. PST", on the
 * viewer's clock), or for a plain search its rank, NUANS number and express
 * service.
 */
function NameSearchCell({ row, sourceTimeZone }: { row: NameSearchRow; sourceTimeZone?: string }) {
  const progress = nameRequestProgressLine(row, { today: todayDateOnly(), sourceTimeZone });
  const details = progress ? [progress] : [
    row.rank != null && row.rank !== "" ? `Choice ${row.rank}` : "",
    row.nuansReportNumber ? `NUANS ${row.nuansReportNumber}` : "",
    row.expressService ? "Express" : "",
  ].filter(Boolean);
  return <TwoLines primary={<strong>{nameSearchName(row)}</strong>} secondary={details.join(" · ")} />;
}

function newNameSearchDraft() {
  return { kind: "nameSearch", status: "searching", supportingDocumentIds: [], decisionExpectedTimeZone: viewerTimeZone() ?? "" };
}

/** `sourceTimeZone`: where a decision time saved without a zone was given (the organization's). */
function editNameSearch(row: NameSearchRow, sourceTimeZone?: string) {
  const decision = decisionTimeFields(row.decisionExpectedAtISO, { viewerTimeZone: viewerTimeZone() ?? "UTC", sourceTimeZone });
  return {
    ...row,
    kind: "nameSearch",
    status: nameRequestStatus(row),
    rank: row.rank ?? "",
    errorsText: (row.errors ?? []).join(", "),
    decisionExpectedDate: decision.date,
    decisionExpectedTime: decision.time,
    decisionExpectedTimeZone: decision.timeZone,
    amountPaid: centsToDollarInput(row.amountPaidCents),
    similarNamesReviewed: row.similarNamesReviewed ?? "",
    exactMatchesFound: row.exactMatchesFound ?? "",
    supportingDocumentIds: row.supportingDocumentIds ?? [],
  };
}

function editAmendment(row: AmendmentRow) {
  return { ...row, kind: "amendment", directorsMinimum: row.directorsMinimum ?? "", directorsMaximum: row.directorsMaximum ?? "" };
}

/** One line describing what an amendment changes. */
function amendmentSummary(row: AmendmentRow): string {
  const changes = [
    row.entityNameNew ? `New name: ${row.entityNameNew}` : "",
    row.jurisdictionNew ? `Moves to ${optionLabel("entityJurisdictions", row.jurisdictionNew)}` : "",
    row.directorsMinimum != null || row.directorsMaximum != null
      ? `Directors: ${row.directorsMinimum ?? "?"} to ${row.directorsMaximum ?? "?"}`
      : "",
    row.shareClassAmendmentText ? "Changes to share or membership classes" : "",
  ].filter(Boolean);
  return changes.join(" · ") || row.notes || "-";
}

function TemplateDraftForm({ draft, setDraft }: { draft: any; setDraft: (draft: any) => void }) {
  if (draft.kind === "field") {
    return (
      <>
        <Field label="Name"><input className="input" value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Label"><input className="input" value={draft.label ?? ""} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></Field>
        <Field label="Field type"><input className="input" value={draft.fieldType ?? ""} onChange={(e) => setDraft({ ...draft, fieldType: e.target.value })} /></Field>
        <div className="row" style={{ gap: 16 }}><label><input type="checkbox" checked={Boolean(draft.required)} onChange={(e) => setDraft({ ...draft, required: e.target.checked })} /> Required</label><label><input type="checkbox" checked={Boolean(draft.reviewRequired)} onChange={(e) => setDraft({ ...draft, reviewRequired: e.target.checked })} /> Review required</label></div>
      </>
    );
  }
  if (draft.kind === "template") {
    return (
      <>
        <Field label="Name"><input className="input" value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <div className="grid two"><OptionSelect label="Type" setName="templateTypes" value={draft.templateType ?? ""} onChange={(value) => setDraft({ ...draft, templateType: value })} /><OptionSelect label="Status" setName="templateStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} /></div>
        <OptionSelect label="Document tag" setName="documentTags" value={draft.documentTag ?? ""} emptyLabel="No tag" onChange={(value) => setDraft({ ...draft, documentTag: value })} />
        <OptionMultiSelect label="Jurisdictions" setName="entityJurisdictions" values={draft.jurisdictions ?? []} onChange={(values) => setDraft({ ...draft, jurisdictions: values })} />
        <OptionMultiSelect label="Entity types" setName="entityTypes" values={draft.entityTypes ?? []} onChange={(values) => setDraft({ ...draft, entityTypes: values })} />
        <OptionMultiSelect label="Required signers" setName="requiredSigners" values={draft.requiredSigners ?? []} onChange={(values) => setDraft({ ...draft, requiredSigners: values })} />
        <Field label="Required data fields"><input className="input" value={draft.requiredDataFieldsText ?? ""} onChange={(e) => setDraft({ ...draft, requiredDataFieldsText: e.target.value })} /></Field>
        <Field label="Optional data fields"><input className="input" value={draft.optionalDataFieldsText ?? ""} onChange={(e) => setDraft({ ...draft, optionalDataFieldsText: e.target.value })} /></Field>
        <Field label="Review-required data fields"><input className="input" value={draft.reviewDataFieldsText ?? ""} onChange={(e) => setDraft({ ...draft, reviewDataFieldsText: e.target.value })} /></Field>
        <Field label="Timeline"><input className="input" value={draft.timeline ?? ""} onChange={(e) => setDraft({ ...draft, timeline: e.target.value })} /></Field>
        <Field label="Deliverable"><input className="input" value={draft.deliverable ?? ""} onChange={(e) => setDraft({ ...draft, deliverable: e.target.value })} /></Field>
        <Field label="Terms"><MarkdownEditor rows={4} value={draft.terms ?? ""} onChange={(markdown) => setDraft({ ...draft, terms: markdown })} /></Field>
        <label><input type="checkbox" checked={Boolean(draft.signatureRequired)} onChange={(e) => setDraft({ ...draft, signatureRequired: e.target.checked })} /> Signature required</label>
      </>
    );
  }
  if (draft.kind === "precedent") {
    return (
      <>
        <Field label="Package name"><input className="input" value={draft.packageName ?? ""} onChange={(e) => setDraft({ ...draft, packageName: e.target.value })} /></Field>
        <div className="grid two"><OptionSelect label="Part type" setName="partTypes" value={draft.partType ?? ""} emptyLabel="No type" onChange={(value) => setDraft({ ...draft, partType: value })} /><OptionSelect label="Status" setName="precedentStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} /></div>
        <Field label="Short description"><input className="input" value={draft.shortDescription ?? ""} onChange={(e) => setDraft({ ...draft, shortDescription: e.target.value })} /></Field>
        <Field label="Description"><MarkdownEditor rows={4} value={draft.description ?? ""} onChange={(markdown) => setDraft({ ...draft, description: markdown })} /></Field>
        <Field label="Timeline"><input className="input" value={draft.timeline ?? ""} onChange={(e) => setDraft({ ...draft, timeline: e.target.value })} /></Field>
        <Field label="Deliverables"><MarkdownEditor rows={4} value={draft.deliverables ?? ""} onChange={(markdown) => setDraft({ ...draft, deliverables: markdown })} /></Field>
        <Field label="Price items"><input className="input" value={draft.priceItemsText ?? ""} onChange={(e) => setDraft({ ...draft, priceItemsText: e.target.value })} /></Field>
        <div className="row" style={{ gap: 16 }}><label><input type="checkbox" checked={Boolean(draft.requiresAmendmentRecord)} onChange={(e) => setDraft({ ...draft, requiresAmendmentRecord: e.target.checked })} /> Requires amendment</label><label><input type="checkbox" checked={Boolean(draft.requiresAnnualMaintenanceRecord)} onChange={(e) => setDraft({ ...draft, requiresAnnualMaintenanceRecord: e.target.checked })} /> Requires annual maintenance</label></div>
      </>
    );
  }
  if (draft.kind === "run") {
    return (
      <>
        <Field label="Run name"><input className="input" value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <OptionSelect label="Status" setName="precedentRunStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} />
        <Field label="Event ID"><input className="input mono" value={draft.eventId ?? ""} onChange={(e) => setDraft({ ...draft, eventId: e.target.value })} /></Field>
        <Field label="Data JSON"><textarea className="textarea mono" value={draft.dataJson ?? ""} onChange={(e) => setDraft({ ...draft, dataJson: e.target.value })} /></Field>
        <label><input type="checkbox" checked={Boolean(draft.dataReviewed)} onChange={(e) => setDraft({ ...draft, dataReviewed: e.target.checked })} /> Data reviewed</label>
      </>
    );
  }
  if (draft.kind === "document") {
    return (
      <>
        <Field label="Title"><input className="input" value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
        <div className="grid two"><OptionSelect label="Status" setName="generatedDocumentStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} /><OptionSelect label="Document tag" setName="documentTags" value={draft.documentTag ?? ""} emptyLabel="No tag" onChange={(value) => setDraft({ ...draft, documentTag: value })} /></div>
        <Field label="Draft URL"><input className="input" value={draft.draftFileUrl ?? ""} onChange={(e) => setDraft({ ...draft, draftFileUrl: e.target.value })} /></Field>
        <Field label="Source template name"><input className="input" value={draft.sourceTemplateName ?? ""} onChange={(e) => setDraft({ ...draft, sourceTemplateName: e.target.value })} /></Field>
        <Field label="Effective date"><DatePicker value={draft.effectiveDate ?? ""} onChange={(value) => setDraft({ ...draft, effectiveDate: value })} /></Field>
        <Field label="Syngrafii package ID (our e-signature provider's reference ID for this signing package)"><input className="input mono" value={draft.syngrafiiPackageId ?? ""} onChange={(e) => setDraft({ ...draft, syngrafiiPackageId: e.target.value })} /></Field>
        <Field label="Required signer tags"><input className="input" value={draft.signerTagsRequiredText ?? ""} onChange={(e) => setDraft({ ...draft, signerTagsRequiredText: e.target.value })} /></Field>
        <Field label="Signed signer tags"><input className="input" value={draft.signerTagsSignedText ?? ""} onChange={(e) => setDraft({ ...draft, signerTagsSignedText: e.target.value })} /></Field>
      </>
    );
  }
  return (
    <>
      <Field label="Full name"><input className="input" value={draft.fullName ?? ""} onChange={(e) => setDraft({ ...draft, fullName: e.target.value })} /></Field>
      <OptionSelect label="Status" setName="signerStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} />
      <div className="grid two"><Field label="Email"><input className="input" value={draft.email ?? ""} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></Field><Field label="Phone"><input className="input" value={draft.phone ?? ""} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} /></Field></div>
      <div className="grid two"><Field label="Signer ID"><input className="input mono" value={draft.signerId ?? ""} onChange={(e) => setDraft({ ...draft, signerId: e.target.value })} /></Field><Field label="Signer tag"><input className="input" value={draft.signerTag ?? ""} onChange={(e) => setDraft({ ...draft, signerTag: e.target.value })} /></Field></div>
    </>
  );
}

function FormationDraftForm({ draft, setDraft, jurisdictionByCode, corporate = false, societyId }: { draft: any; setDraft: (draft: any) => void; jurisdictionByCode: Map<any, any>; corporate?: boolean; societyId: Id<"societies"> }) {
  if (draft.kind === "formation") {
    return (
      <>
        <OptionSelect label="Status" setName="formationStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} />
        <OptionSelect label="Jurisdiction" setName="entityJurisdictions" value={draft.jurisdiction ?? ""} emptyLabel="No jurisdiction" onChange={(value) => setDraft({ ...draft, jurisdiction: value })} />
        {draft.jurisdiction && jurisdictionByCode.get(draft.jurisdiction) && <div className="muted">Act: {optionLabel("actsFormedUnder", jurisdictionByCode.get(draft.jurisdiction)?.actFormedUnder)}</div>}
        <div className="grid two"><Field label="NUANS number"><input className="input" value={draft.nuansNumber ?? ""} onChange={(e) => setDraft({ ...draft, nuansNumber: e.target.value })} /></Field><Field label="NUANS date"><DatePicker value={draft.nuansDate ?? ""} onChange={(value) => setDraft({ ...draft, nuansDate: value })} /></Field></div>
        <Field label="Purpose statement"><MarkdownEditor rows={4} value={draft.purposeStatement ?? ""} onChange={(markdown) => setDraft({ ...draft, purposeStatement: markdown })} /></Field>
        {/* Membership classes and distribution of property are society constitution items. */}
        {!corporate && <Field label="Classes of membership"><MarkdownEditor rows={4} value={draft.classesOfMembership ?? ""} onChange={(markdown) => setDraft({ ...draft, classesOfMembership: markdown })} /></Field>}
        {!corporate && <Field label="Distribution of property"><MarkdownEditor rows={4} value={draft.distributionOfProperty ?? ""} onChange={(markdown) => setDraft({ ...draft, distributionOfProperty: markdown })} /></Field>}
        <Field label="Assigned staff IDs"><input className="input" value={draft.assignedStaffIdsText ?? ""} onChange={(e) => setDraft({ ...draft, assignedStaffIdsText: e.target.value })} /></Field>
        <Field label="Signing package IDs"><input className="input mono" value={draft.signingPackageIdsText ?? ""} onChange={(e) => setDraft({ ...draft, signingPackageIdsText: e.target.value })} /></Field>
      </>
    );
  }
  if (draft.kind === "nameSearch") return <NameRequestForm draft={draft} setDraft={setDraft} societyId={societyId} />;
  if (draft.kind === "amendment") {
    return (
      <>
        <div className="grid two"><OptionSelect label="Status" setName="amendmentStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} /><Field label="Effective date"><DatePicker value={draft.effectiveDate ?? ""} onChange={(value) => setDraft({ ...draft, effectiveDate: value })} /></Field></div>
        <Field label="New entity name"><input className="input" value={draft.entityNameNew ?? ""} onChange={(e) => setDraft({ ...draft, entityNameNew: e.target.value })} /></Field>
        <div className="grid two"><Field label="Minimum directors"><input className="input" value={draft.directorsMinimum ?? ""} onChange={(e) => setDraft({ ...draft, directorsMinimum: e.target.value })} /></Field><Field label="Maximum directors"><input className="input" value={draft.directorsMaximum ?? ""} onChange={(e) => setDraft({ ...draft, directorsMaximum: e.target.value })} /></Field></div>
        <OptionSelect label="New jurisdiction" setName="entityJurisdictions" value={draft.jurisdictionNew ?? ""} emptyLabel="No jurisdiction" onChange={(value) => setDraft({ ...draft, jurisdictionNew: value })} />
        <Field label="Rights class amendment"><MarkdownEditor rows={4} value={draft.shareClassAmendmentText ?? ""} onChange={(markdown) => setDraft({ ...draft, shareClassAmendmentText: markdown })} /></Field>
      </>
    );
  }
  if (draft.kind === "annual") {
    return (
      <>
        <div className="grid two"><OptionSelect label="Status" setName="annualMaintenanceStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} /><Field label="Filing year"><input className="input" value={draft.yearFilingFor ?? ""} onChange={(e) => setDraft({ ...draft, yearFilingFor: e.target.value })} /></Field></div>
        <div className="grid two"><Field label={corporate ? "Last annual meeting date" : "Last AGM date"}><DatePicker value={draft.lastAgmDate ?? ""} onChange={(value) => setDraft({ ...draft, lastAgmDate: value })} /></Field><Field label="Filing date"><DatePicker value={draft.filingDate ?? ""} onChange={(value) => setDraft({ ...draft, filingDate: value })} /></Field></div>
        <OptionSelect label="Financial statement option" setName="annualFinancialStatementOptions" value={draft.annualFinancialStatementOption ?? ""} emptyLabel="No option" onChange={(value) => setDraft({ ...draft, annualFinancialStatementOption: value })} />
        <div className="grid two"><Field label="Fiscal year end"><DatePicker value={draft.fiscalYearEndDate ?? ""} onChange={(value) => setDraft({ ...draft, fiscalYearEndDate: value })} /></Field><Field label="Income tax return date"><DatePicker value={draft.incomeTaxReturnDate ?? ""} onChange={(value) => setDraft({ ...draft, incomeTaxReturnDate: value })} /></Field></div>
        <Field label="Authorizing phone"><input className="input" value={draft.authorizingPhone ?? ""} onChange={(e) => setDraft({ ...draft, authorizingPhone: e.target.value })} /></Field>
        <div className="row" style={{ gap: 16 }}><label><input type="checkbox" checked={Boolean(draft.auditedFinancialStatements)} onChange={(e) => setDraft({ ...draft, auditedFinancialStatements: e.target.checked })} /> Audited this year</label><label><input type="checkbox" checked={Boolean(draft.auditedFinancialStatementsNextYear)} onChange={(e) => setDraft({ ...draft, auditedFinancialStatementsNextYear: e.target.checked })} /> Audit next year</label></div>
      </>
    );
  }
  if (draft.kind === "jurisdiction") {
    return (
      <>
        <OptionSelect label="Jurisdiction" setName="entityJurisdictions" value={draft.jurisdiction ?? ""} onChange={(value) => setDraft({ ...draft, jurisdiction: value })} />
        <Field label="Label"><input className="input" value={draft.label ?? ""} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></Field>
        <OptionSelect label="Act formed under" setName="actsFormedUnder" value={draft.actFormedUnder ?? ""} emptyLabel="No act" onChange={(value) => setDraft({ ...draft, actFormedUnder: value })} />
        <div className="grid two"><Field label="NUANS jurisdiction number"><input className="input" value={draft.nuansJurisdictionNumber ?? ""} onChange={(e) => setDraft({ ...draft, nuansJurisdictionNumber: e.target.value })} /></Field><Field label="Reservation report type ID"><input className="input" value={draft.nuansReservationReportTypeId ?? ""} onChange={(e) => setDraft({ ...draft, nuansReservationReportTypeId: e.target.value })} /></Field></div>
        <label><input type="checkbox" checked={Boolean(draft.incorporationServiceEligible)} onChange={(e) => setDraft({ ...draft, incorporationServiceEligible: e.target.checked })} /> Incorporation-service eligible</label>
      </>
    );
  }
  return (
    <>
      <div className="grid two"><OptionSelect label="Log type" setName="logTypes" value={draft.logType ?? ""} onChange={(value) => setDraft({ ...draft, logType: value })} /><OptionSelect label="Severity" setName="logSeverities" value={draft.severity ?? ""} onChange={(value) => setDraft({ ...draft, severity: value })} /></div>
      <Field label="Page"><input className="input" value={draft.page ?? ""} onChange={(e) => setDraft({ ...draft, page: e.target.value })} /></Field>
      <Field label="URL"><input className="input" value={draft.pageLocationUrl ?? ""} onChange={(e) => setDraft({ ...draft, pageLocationUrl: e.target.value })} /></Field>
      <Field label="Error code"><input className="input" value={draft.errorCode ?? ""} onChange={(e) => setDraft({ ...draft, errorCode: e.target.value })} /></Field>
      <Field label="Error message"><MarkdownEditor rows={4} value={draft.errorMessage ?? ""} onChange={(markdown) => setDraft({ ...draft, errorMessage: markdown })} /></Field>
    </>
  );
}

/**
 * A name request: where it stands, what was sent, the name and its search,
 * what was paid, the decision, and the files that came back.
 */
function NameRequestForm({ draft, setDraft, societyId }: { draft: any; setDraft: (draft: any) => void; societyId: Id<"societies"> }) {
  const status: NameRequestStatus = nameRequestStatus(draft);
  const decided = status === "approved" || status === "rejected";
  const suggestedExpiry = status === "approved" ? suggestedNameApprovalExpiry(draft.decidedOn) : undefined;
  // Approving (or dating the approval) suggests an expiry, unless one was typed in.
  const withSuggestedExpiry = (next: any) => {
    if (next.status !== "approved") return next;
    if (next.expiresOn && next.expiresOn !== suggestedNameApprovalExpiry(draft.decidedOn)) return next;
    const expiresOn = suggestedNameApprovalExpiry(next.decidedOn);
    return expiresOn ? { ...next, expiresOn } : next;
  };
  const set = (patch: Record<string, unknown>) => setDraft({ ...draft, ...patch });
  // The decision time on the viewer's clock when it was given in another zone ("That's 5:00 p.m. your time").
  const decisionFields = { date: draft.decisionExpectedDate, time: draft.decisionExpectedTime, timeZone: draft.decisionExpectedTimeZone };
  // Dates the zone's short name (PST or PDT); noon when only the day is set.
  const decisionInstant = decisionExpectedFromFields({ ...decisionFields, time: draft.decisionExpectedTime || "12:00" });
  const decisionAt = decisionInstant && decisionInstant.length > 10 ? Date.parse(decisionInstant) : undefined;
  const decisionTimeHint = decisionTimeViewerHint(decisionFields, viewerTimeZone() ?? "UTC");
  return (
    <>
      <Field label="Status">
        <Select value={status} onChange={(value) => setDraft(withSuggestedExpiry({ ...draft, status: value, decidedOn: (value === "approved" || value === "rejected") && !draft.decidedOn ? todayDateOnly() : draft.decidedOn }))} options={NAME_REQUEST_STATUSES.map((value) => ({ value, label: NAME_REQUEST_STATUS_LABELS[value] }))} />
      </Field>

      <fieldset className="name-request-section">
        <legend>Request</legend>
        <div className="grid two"><Field label="Registry"><input className="input" placeholder="Corporations Canada" value={draft.registry ?? ""} onChange={(e) => set({ registry: e.target.value })} /></Field><Field label="Request ID"><input className="input mono" value={draft.requestId ?? ""} onChange={(e) => set({ requestId: e.target.value })} /></Field></div>
        <div className="grid two"><Field label="Submitted on"><DatePicker value={draft.submittedOn ?? ""} onChange={(value) => set({ submittedOn: value })} /></Field><Field label="Confirmation sent to" hint="The email the registry writes to."><input className="input" type="email" value={draft.contactEmail ?? ""} onChange={(e) => set({ contactEmail: e.target.value })} /></Field></div>
        <div className="grid two">
          <Field label="Decision expected"><DatePicker value={draft.decisionExpectedDate ?? ""} onChange={(value) => set({ decisionExpectedDate: value })} /></Field>
          <Field label="Time" hint={decisionTimeHint ?? "Optional. In the time zone the registry gave."}>
            <div className="name-request-time">
              <input className="input" type="time" value={draft.decisionExpectedTime ?? ""} disabled={!draft.decisionExpectedDate} onChange={(e) => set({ decisionExpectedTime: e.target.value })} />
              <TimeZoneSelect value={draft.decisionExpectedTimeZone ?? ""} at={decisionAt} disabled={!draft.decisionExpectedDate} onChange={(decisionExpectedTimeZone) => set({ decisionExpectedTimeZone })} />
            </div>
          </Field>
        </div>
      </fieldset>

      <fieldset className="name-request-section">
        <legend>Name</legend>
        <div className="grid two"><Field label="Name"><input className="input" value={draft.name ?? ""} onChange={(e) => set({ name: e.target.value })} /></Field><OptionSelect label="Suffix" setName="suffixCompanyNames" value={draft.suffix ?? ""} emptyLabel="No suffix" onChange={(value) => set({ suffix: value })} /></div>
        <div className="grid two"><Field label="Distinctive part" hint="E.g. DDC North"><input className="input" value={draft.distinctiveElement ?? ""} onChange={(e) => set({ distinctiveElement: e.target.value })} /></Field><Field label="Descriptive part" hint="E.g. Consulting"><input className="input" value={draft.descriptiveElement ?? ""} onChange={(e) => set({ descriptiveElement: e.target.value })} /></Field></div>
        <Field label="Why this name" hint="What the distinctive words mean, for the registry or your records."><textarea className="textarea" rows={2} value={draft.distinctiveRationale ?? ""} onChange={(e) => set({ distinctiveRationale: e.target.value })} /></Field>
        <Field label="Choice" hint="1 for your first choice."><input className="input" inputMode="numeric" value={draft.rank ?? ""} onChange={(e) => set({ rank: e.target.value })} /></Field>
        <fieldset className="name-request-section name-request-section--nested">
          <legend>Name search (NUANS)</legend>
          <div className="grid two"><Field label="NUANS report number"><input className="input mono" value={draft.nuansReportNumber ?? ""} onChange={(e) => set({ nuansReportNumber: e.target.value })} /></Field><Field label="Report link"><input className="input" value={draft.reportUrl ?? ""} onChange={(e) => set({ reportUrl: e.target.value })} /></Field></div>
          <div className="grid two"><Field label="Similar names found"><input className="input" inputMode="numeric" value={draft.similarNamesReviewed ?? ""} onChange={(e) => set({ similarNamesReviewed: e.target.value })} /></Field><Field label="Exact matches"><input className="input" inputMode="numeric" value={draft.exactMatchesFound ?? ""} onChange={(e) => set({ exactMatchesFound: e.target.value })} /></Field></div>
          <Field label="Names to watch" hint="Close names or trademarks the search turned up."><textarea className="textarea" rows={2} value={draft.similarNamesNotes ?? ""} onChange={(e) => set({ similarNamesNotes: e.target.value })} /></Field>
          <Checkbox checked={Boolean(draft.expressService)} onChange={(checked) => set({ expressService: checked })} label="Express service" />
        </fieldset>
      </fieldset>

      <fieldset className="name-request-section">
        <legend>Payment</legend>
        <div className="grid two"><Field label="Receipt or order number"><input className="input mono" value={draft.receiptOrderNumber ?? ""} onChange={(e) => set({ receiptOrderNumber: e.target.value })} /></Field><Field label="Amount paid (CAD)" hint="Including tax."><input className="input" inputMode="decimal" placeholder="0.00" value={draft.amountPaid ?? ""} onChange={(e) => set({ amountPaid: e.target.value })} /></Field></div>
      </fieldset>

      {decided && (
        <fieldset className="name-request-section">
          <legend>Decision</legend>
          <div className="grid two">
            <Field label={status === "approved" ? "Approved on" : "Rejected on"}><DatePicker value={draft.decidedOn ?? ""} onChange={(value) => setDraft(withSuggestedExpiry({ ...draft, decidedOn: value }))} /></Field>
            {status === "approved" && (
              <Field label="Expires on" hint={draft.expiresOn && draft.expiresOn === suggestedExpiry ? `Set to ${NAME_APPROVAL_VALID_DAYS} days after approval. Check the decision letter for the exact date.` : "Check the decision letter for the exact date."}>
                <DatePicker value={draft.expiresOn ?? ""} onChange={(value) => set({ expiresOn: value })} />
              </Field>
            )}
          </div>
        </fieldset>
      )}

      <fieldset className="name-request-section">
        <legend>Files</legend>
        <NameRequestFiles societyId={societyId} documentIds={draft.supportingDocumentIds ?? []} onChange={(supportingDocumentIds) => set({ supportingDocumentIds })} />
      </fieldset>

      <Field label="Notes"><textarea className="textarea" rows={3} value={draft.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} /></Field>
    </>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div className="card">
      <div className="card__head"><h2 className="card__title">{title} <Badge>{count}</Badge></h2></div>
      {children}
    </div>
  );
}

function EmptyRow({ cols, label }: { cols: number; label: string }) {
  return <tr><td colSpan={cols} className="muted" style={{ textAlign: "center", padding: 24 }}>{label}</td></tr>;
}

/** A list's name cell: the name (a link when it has its own page), with a muted line under it. */
function RecordTitle({ title, subtitle, href }: { title: string; subtitle?: string; href?: string }) {
  return <TwoLines primary={href ? <Link to={href}><strong>{title}</strong></Link> : <strong>{title}</strong>} secondary={subtitle || "-"} />;
}

/** A cell with a muted second line, kept to the row's height. */
function TwoLines({ primary, secondary }: { primary: React.ReactNode; secondary?: React.ReactNode }) {
  return (
    <span className="record-table__identifier-lines">
      <span className="record-table__identifier-primary">{primary}</span>
      {secondary ? <span className="record-table__identifier-secondary">{secondary}</span> : null}
    </span>
  );
}

/** A class named in a ledger row: opens that class's editor, as its row in Share classes does. */
function ClassLink({ rightsClass, label, onOpen }: { rightsClass?: LedgerClass; label: string; onOpen?: (rightsClass: LedgerClass) => void }) {
  if (!rightsClass || !onOpen) return <span>{label}</span>;
  return <button type="button" className="btn-link" onClick={() => onOpen(rightsClass)} style={{ font: "inherit" }}>{label}</button>;
}

function roleHolderForHolding<T extends { _id: string }>(roleHolders: T[], holderKey: string): T | undefined {
  const roleHolderId = holderKey.startsWith("roleHolder:") ? holderKey.slice("roleHolder:".length) : holderKey;
  return roleHolders.find((row) => row._id === roleHolderId);
}

function RowActions({ onEdit, onDelete, label }: { onEdit: () => void; onDelete: () => void; label: string }) {
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  return (
    <div className="row" style={{ justifyContent: "flex-end" }}>
      <button className="btn btn--ghost btn--sm" disabled={!canWrite} onClick={onEdit}>Edit</button>
      <button className="btn btn--ghost btn--sm btn--icon" aria-label={`Delete ${label}`} disabled={!canWrite} onClick={onDelete}><Trash2 size={12} /></button>
    </div>
  );
}

function DeleteCell({ onDelete, label }: { onDelete: () => void; label: string }) {
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  return (
    <div className="row" style={{ justifyContent: "flex-end" }}>
      <button className="btn btn--ghost btn--sm btn--icon" aria-label={`Delete ${label}`} disabled={!canWrite} onClick={onDelete}><Trash2 size={12} /></button>
    </div>
  );
}

function draftTitle(draft?: any) {
  if (!draft) return "";
  return {
    field: "Template data field",
    template: "Legal template",
    precedent: "Legal precedent (a reusable document-bundle blueprint)",
    run: "Legal package run (a precedent filled in with real data for one filing)",
    document: "Generated document",
    signer: "Legal signer",
  }[draft.kind] ?? "Template engine record";
}

function formationDraftTitle(draft?: any) {
  if (!draft) return "";
  return {
    formation: "Formation record",
    nameSearch: "Name request",
    amendment: "Entity amendment",
    annual: "Annual maintenance",
    jurisdiction: "Jurisdiction metadata",
    log: "Operational log",
  }[draft.kind] ?? "Formation record";
}

function defaultRoleHolderDraft(roleType: string, corporationWorkspace: boolean, preparingIncorporation = false) {
  // Before the certificate, directors, officers and shareholders are proposed.
  const base = { roleType, status: preparingIncorporation ? "proposed" : "current", fullName: "" };
  if (!corporationWorkspace) return base;
  if (roleType === "director") return { ...base, ageOver18: true, directorTerm: "none_specified" };
  if (roleType === "officer") return { ...base, officerTitle: "president" };
  // The share class comes from the share register (filled in when exactly one exists).
  if (roleType === "shareholder") return base;
  if (roleType === "controller") return { ...base, natureOfControl: "Review and document significant-control basis." };
  if (roleType === "authorized_filer") return { ...base, authorizedRepresentative: true };
  return base;
}

function sentenceCase(value: string) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function summarizeCorporationRoles(rows: RoleHolderDraft[]) {
  return {
    directors: countCurrentRoles(rows, ["director"]),
    officers: countCurrentRoles(rows, ["officer", "chief_officer___manager"]),
    shareholders: countCurrentRoles(rows, ["shareholder", "shareholder_representative"]),
    controllers: countCurrentRoles(rows, ["controller"]),
    authorizedFilers: countCurrentRoles(rows, ["authorized_filer", "authorized_contact_person", "authorized_representative"]),
  };
}

function countCurrentRoles(rows: RoleHolderDraft[], roleTypes: string[]) {
  return rows.filter((row) =>
    Boolean(row.roleType && roleTypes.includes(row.roleType)) &&
    row.status !== "former" &&
    row.status !== "inactive",
  ).length;
}

function formatChangeValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

function editRoleHolder(row: RoleHolderDraft) {
  return {
    ...row,
    citizenshipCountriesText: (row.citizenshipCountries ?? []).join(", "),
    taxResidenceCountriesText: (row.taxResidenceCountries ?? []).join(", "),
    relatedShareholderIdsText: (row.relatedShareholderIds ?? []).join(", "),
    controllingIndividualIdsText: (row.controllingIndividualIds ?? []).join(", "),
    sourceExternalIdsText: (row.sourceExternalIds ?? []).join(", "),
  };
}

function editRightsClass(row: any) {
  return { ...row, ...structuredRightsDraft(row), sourceExternalIdsText: (row.sourceExternalIds ?? []).join(", ") };
}

const DIVIDEND_ENTITLEMENT_OPTIONS = [
  { value: "", label: "Not recorded" },
  { value: "discretionary_by_class", label: "Discretionary, declared class by class" },
  { value: "fixed_rate", label: "Fixed rate (non-cumulative)" },
  { value: "cumulative_fixed", label: "Cumulative at a fixed rate" },
  { value: "participating", label: "Participating" },
];

const REDEMPTION_OPTIONS = [
  { value: "", label: "Not recorded" },
  { value: "none", label: "Not redeemable" },
  { value: "company", label: "Redeemable by the company" },
  { value: "holder", label: "Retractable by the holder" },
  { value: "both", label: "Redeemable by the company or the holder" },
];

function money(valueCents?: number) {
  return typeof valueCents === "number" ? `$${(valueCents / 100).toFixed(2)}` : "";
}

/** Draft (form) values for a class's structured rights. */
function structuredRightsDraft(row: any) {
  const redemption = row.redemption;
  return {
    parValue: row.parValueCents != null ? String(row.parValueCents / 100) : "",
    maxAuthorized: row.maxAuthorized != null ? String(row.maxAuthorized) : "",
    dividendEntitlement: row.dividendEntitlement ?? "",
    dividendRatePercent: row.dividendRateBps != null ? String(row.dividendRateBps / 100) : "",
    redemptionMode: !redemption ? "" : redemption.byCompany && redemption.byHolder ? "both" : redemption.byCompany ? "company" : redemption.byHolder ? "holder" : "none",
    redemptionPrice: redemption?.priceCents != null ? String(redemption.priceCents / 100) : "",
    redemptionIncludesDeclaredUnpaid: redemption?.includesDeclaredUnpaid === true,
    redemptionMinNoticeDays: redemption?.minNoticeDays != null ? String(redemption.minNoticeDays) : "",
    redemptionNonProRata: redemption?.nonProRataPermitted === true,
    liquidationRank: row.liquidationRank != null ? String(row.liquidationRank) : "",
    preEmptive: row.preEmptiveRights === undefined ? "" : row.preEmptiveRights ? "yes" : "no",
  };
}

/** Mutation args for a class's structured rights, from the draft. */
function structuredRightsArgs(draft: any) {
  const mode = String(draft.redemptionMode ?? "");
  const redeemable = mode === "company" || mode === "holder" || mode === "both";
  const rate = numberOrUndefined(draft.dividendRatePercent);
  return {
    parValueCents: cents(draft.parValue),
    maxAuthorized: numberOrUndefined(draft.maxAuthorized),
    dividendEntitlement: (empty(draft.dividendEntitlement) as any) || undefined,
    dividendRateBps: rate == null ? undefined : Math.round(rate * 100),
    redemption: !mode ? undefined : {
      byCompany: mode === "company" || mode === "both",
      byHolder: mode === "holder" || mode === "both",
      ...(redeemable ? {
        priceCents: cents(draft.redemptionPrice),
        includesDeclaredUnpaid: draft.redemptionIncludesDeclaredUnpaid ? true : undefined,
        minNoticeDays: numberOrUndefined(draft.redemptionMinNoticeDays),
        nonProRataPermitted: draft.redemptionNonProRata ? true : undefined,
      } : {}),
    },
    liquidationRank: numberOrUndefined(draft.liquidationRank),
    preEmptiveRights: draft.preEmptive === "yes" ? true : draft.preEmptive === "no" ? false : undefined,
    articlesPart: empty(draft.articlesPart),
    singularDescription: empty(draft.singularDescription),
    pluralDescription: empty(draft.pluralDescription),
  };
}

/** One-line summary of the structured rights for the class table. */
function structuredRightsSummary(row: any): string {
  const parts: string[] = [];
  if (row.parValueCents != null) parts.push(`Par value ${money(row.parValueCents)}`);
  if (row.maxAuthorized != null) parts.push(`Maximum ${Number(row.maxAuthorized).toLocaleString()}`);
  const redemption = row.redemption;
  if (redemption) {
    if (redemption.byCompany || redemption.byHolder) {
      const who = redemption.byCompany && redemption.byHolder ? "company or holder" : redemption.byCompany ? "company" : "holder";
      parts.push(`Redeemable by ${who}${redemption.priceCents != null ? ` at ${money(redemption.priceCents)}${redemption.includesDeclaredUnpaid ? " plus declared unpaid dividends" : ""}` : ""}${redemption.minNoticeDays ? `, ${redemption.minNoticeDays} days' notice` : ""}`);
    } else parts.push("Not redeemable");
  }
  if (row.liquidationRank != null) parts.push(`Liquidation rank ${row.liquidationRank}`);
  if (row.articlesPart) parts.push(row.articlesPart);
  return parts.join(" · ");
}

/**
 * Where a corporation's share terms are written, and whether its Act allows
 * par value shares: a BC company's authorized share structure is in its notice
 * of articles and may carry a par value; federal (CBCA s. 24(1)) and Ontario
 * (OBCA s. 22(1)) shares are without nominal or par value.
 */
function shareArticlesWording(organization?: any) {
  const profileId = legalGovernanceProfile(organization)?.id;
  if (profileId === "bc_company") {
    return { authorizedSource: "From the notice of articles.", confirmAgainst: "the articles and notice of articles", parValueAllowed: true };
  }
  if (profileId === "federal_cbca" || profileId === "ontario_obca") {
    return { authorizedSource: "From the articles of incorporation.", confirmAgainst: "the articles of incorporation", parValueAllowed: false };
  }
  // Records-only Acts: Societyer has no reviewed rule, so it neither asks for nor forbids a par value.
  return { authorizedSource: "From the articles.", confirmAgainst: "the articles", parValueAllowed: undefined as boolean | undefined };
}

function StructuredRightsFields({ draft, setDraft, articles }: { draft: any; setDraft: (draft: any) => void; articles: ReturnType<typeof shareArticlesWording> }) {
  // A recorded par value always stays visible, so it can be corrected.
  const showParValue = articles.parValueAllowed === true || (draft.parValue !== undefined && draft.parValue !== "");
  const set = (patch: Record<string, unknown>) => setDraft({ ...draft, ...patch });
  const mode = String(draft.redemptionMode ?? "");
  const redeemable = mode === "company" || mode === "holder" || mode === "both";
  const rateNeeded = draft.dividendEntitlement === "fixed_rate" || draft.dividendEntitlement === "cumulative_fixed";
  return (
    <fieldset style={{ display: "grid", gap: 8, border: "1px solid var(--border)", padding: 12 }}>
      <legend>Summary of the articles</legend>
      <p className="muted" style={{ margin: 0 }}>These fields summarize the class's special rights and restrictions so the register can check issues, transfers and redemptions. The articles' text above stays authoritative; leave a field blank if the articles do not say.</p>
      <div className="grid two">
        <Field label="Articles part" hint="For example Part 22."><input className="input" value={draft.articlesPart ?? ""} onChange={(e) => set({ articlesPart: e.target.value })} /></Field>
        {showParValue && <Field label="Par value ($)" hint="Blank = shares without par value."><input className="input" type="number" min="0" step="0.0001" value={draft.parValue ?? ""} onChange={(e) => set({ parValue: e.target.value })} /></Field>}
        <Field label="Maximum number authorized" hint={`${articles.authorizedSource} Blank = no maximum.`}><input className="input" type="number" min="1" step="1" value={draft.maxAuthorized ?? ""} onChange={(e) => set({ maxAuthorized: e.target.value })} /></Field>
        <Field label="Liquidation rank" hint="1 = paid first; equal numbers rank equally."><input className="input" type="number" min="1" step="1" value={draft.liquidationRank ?? ""} onChange={(e) => set({ liquidationRank: e.target.value })} /></Field>
        <Field label="Singular description" hint="For example Class B Non-Voting Preferred Share."><input className="input" value={draft.singularDescription ?? ""} onChange={(e) => set({ singularDescription: e.target.value })} /></Field>
        <Field label="Plural description"><input className="input" value={draft.pluralDescription ?? ""} onChange={(e) => set({ pluralDescription: e.target.value })} /></Field>
      </div>
      <div className="grid two">
        <Field label="Dividend entitlement"><Select value={draft.dividendEntitlement ?? ""} onChange={(value) => set({ dividendEntitlement: value })} options={DIVIDEND_ENTITLEMENT_OPTIONS} /></Field>
        <Field label="Dividend rate (% a year)" hint={rateNeeded ? "Required for a fixed or cumulative entitlement." : "Only for a fixed, cumulative or participating entitlement."}><input className="input" type="number" min="0" step="0.01" value={draft.dividendRatePercent ?? ""} onChange={(e) => set({ dividendRatePercent: e.target.value })} /></Field>
        <Field label="Pre-emptive rights"><Select value={draft.preEmptive ?? ""} onChange={(value) => set({ preEmptive: value })} options={[{ value: "", label: "Not recorded" }, { value: "yes", label: "Yes" }, { value: "no", label: "No" }]} /></Field>
        <Field label="Redemption"><Select value={mode} onChange={(value) => set({ redemptionMode: value })} options={REDEMPTION_OPTIONS} /></Field>
      </div>
      {redeemable && (
        <div className="grid two">
          <Field label="Redemption price per share ($)"><input className="input" type="number" min="0" step="0.01" value={draft.redemptionPrice ?? ""} onChange={(e) => set({ redemptionPrice: e.target.value })} /></Field>
          <Field label="Minimum notice (days)"><input className="input" type="number" min="0" step="1" value={draft.redemptionMinNoticeDays ?? ""} onChange={(e) => set({ redemptionMinNoticeDays: e.target.value })} /></Field>
          <label className="checkbox"><input type="checkbox" checked={draft.redemptionIncludesDeclaredUnpaid === true} onChange={(e) => set({ redemptionIncludesDeclaredUnpaid: e.target.checked })} /> Price includes dividends declared but unpaid</label>
          <label className="checkbox"><input type="checkbox" checked={draft.redemptionNonProRata === true} onChange={(e) => set({ redemptionNonProRata: e.target.checked })} /> May be redeemed other than pro rata</label>
        </div>
      )}
    </fieldset>
  );
}

/** Evidence the share register needs before an entry can be posted. */
function TransferEvidenceFields({ draft, setDraft, rightsClass, documents, resolutions }: { draft: any; setDraft: (draft: any) => void; rightsClass?: any; documents: any[]; resolutions: any[] }) {
  const set = (patch: Record<string, unknown>) => setDraft({ ...draft, ...patch });
  const type = String(draft.transferType ?? "");
  if (type === "issuance") {
    return (
      <div className="grid two">
        <Field label="Consideration received ($)"><input className="input" type="number" min="0" step="0.01" value={draft.priceToOrganization ?? ""} onChange={(e) => set({ priceToOrganization: e.target.value })} /></Field>
        <Field label="Fully paid on" hint="Date the directors confirmed the consideration was received in full. Required to post an issuance; not needed for shares issued as a dividend or on a conversion."><DatePicker value={draft.fullyPaidConfirmedAt ?? ""} onChange={(value) => set({ fullyPaidConfirmedAt: value })} /></Field>
      </div>
    );
  }
  if (type === "transfer") {
    return (
      <div className="grid two">
        <Field label="Directors' consent (resolution)" hint="Required to post a transfer when the articles require the directors' consent.">
          <Select value={draft.directorConsentResolutionId ?? ""} onChange={(value) => set({ directorConsentResolutionId: value || undefined })} options={[{ value: "", label: "None linked" }, ...resolutions.map((row: any) => ({ value: row._id, label: row.title ?? row._id }))]} />
        </Field>
        <Field label="Directors' consent (document)">
          <Select value={draft.directorConsentDocumentId ?? ""} onChange={(value) => set({ directorConsentDocumentId: value || undefined })} options={[{ value: "", label: "None linked" }, ...documents.map((row: any) => ({ value: row._id, label: row.title ?? row._id }))]} />
        </Field>
      </div>
    );
  }
  if (type === "redemption") {
    const terms = rightsClass?.redemption;
    return (
      <>
        <p className="muted" style={{ margin: "8px 0" }}>
          A posted redemption returns the shares to authorized but unissued capital. Save it as a draft with the notice date first: while the notice is outstanding, those shares cannot be transferred.
          {terms ? ` Articles summary: ${structuredRightsSummary({ redemption: terms })}.` : " Record the class's redemption terms before posting."}
        </p>
        <div className="grid two">
          <Field label="Notice of redemption given on"><DatePicker value={draft.redemptionNoticeDate ?? ""} onChange={(value) => set({ redemptionNoticeDate: value })} /></Field>
          <Field label="Notice waived on" hint="If the holder waived notice, the date of the waiver."><DatePicker value={draft.redemptionNoticeWaivedOn ?? ""} onChange={(value) => set({ redemptionNoticeWaivedOn: value })} /></Field>
          <Field label="Solvency confirmed on" hint="Date the directors confirmed the company is not insolvent and the payment will not make it insolvent."><DatePicker value={draft.solvencyConfirmedAt ?? ""} onChange={(value) => set({ solvencyConfirmedAt: value })} /></Field>
          <Field label="Amount paid to the holder ($)"><input className="input" type="number" min="0" step="0.01" value={draft.priceToVendor ?? ""} onChange={(e) => set({ priceToVendor: e.target.value })} /></Field>
        </div>
        <Field label="Solvency basis"><input className="input" value={draft.solvencyBasis ?? ""} placeholder="Financial statements or other evidence the directors relied on" onChange={(e) => set({ solvencyBasis: e.target.value })} /></Field>
      </>
    );
  }
  return null;
}

function editTransfer(row: any) {
  return {
    ...row,
    priceToOrganization: row.priceToOrganizationCents != null ? String(row.priceToOrganizationCents / 100) : "",
    priceToVendor: row.priceToVendorCents != null ? String(row.priceToVendorCents / 100) : "",
    sourceExternalIdsText: (row.sourceExternalIds ?? []).join(", "),
  };
}

function csv(value: any) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  return String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function empty(value: unknown) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function numberOrUndefined(value: unknown) {
  if (value === "" || value == null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function cents(value: unknown) {
  const number = numberOrUndefined(value);
  return number == null ? undefined : Math.round(number * 100);
}

function dateLabel(value?: string) {
  return value ? formatDate(value) : "-";
}

function toneForStatus(status?: string) {
  const value = String(status ?? "").toLowerCase();
  if (/(active|current|complete|final|signed|processed|posted|filed|ready|approved)/.test(value)) return "success" as const;
  if (/(draft|review|proposed|generating|signing|name_search|filing|organizing)/.test(value)) return "warn" as const;
  if (/(void|cancel|inactive|former|error|critical)/.test(value)) return "danger" as const;
  return "neutral" as const;
}

/** Share and unit counts with thousands separators (100,000, not 100000). */
function formatQuantity(quantity: unknown, empty = "") {
  if (quantity === null || quantity === undefined || quantity === "") return empty;
  const value = typeof quantity === "number" ? quantity : Number(quantity);
  return Number.isFinite(value) ? value.toLocaleString() : String(quantity);
}
