import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Plus, Upload } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DatePicker } from "../../../components/DatePicker";
import { MarkdownEditor } from "../../../components/MarkdownEditor";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu";
import { useConfirm } from "../../../components/Modal";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { Select } from "../../../components/Select";
import { StudentLevyIntakeDrawer } from "../../../components/StudentLevyIntakeDrawer";
import { useToast } from "../../../components/Toast";
import { Drawer, Field } from "../../../components/ui";
import { centsToDollarInput, dollarInputToCents, formatDate } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { useIsMobile } from "../../../lib/useIsMobile";
import { BoardReportSection } from "./BoardReportSection";
import { FundingEventsTable, FundingSourcesTable, type FundingEvent, type FundingSource } from "./FundingRegisterTables";

const SOURCE_TYPES = ["Member dues", "Donor", "Grant funder", "Sponsor", "Government", "Program revenue", "Other"].map((value) => ({ value, label: value }));
const SOURCE_STATUSES = ["Active", "Prospect", "Paused", "Ended"].map((value) => ({ value, label: value }));
const COLLECTION_MODELS = [
  { value: "direct", label: "Direct" },
  { value: "third_party", label: "Third-party collector" },
  { value: "unknown", label: "Unknown" },
];
const COLLECTION_FREQUENCIES = [
  { value: "semester", label: "Semester / term" },
  { value: "annual", label: "Annual" },
  { value: "monthly", label: "Monthly" },
  { value: "one_time", label: "One-time" },
  { value: "irregular", label: "Irregular" },
  { value: "unknown", label: "Unknown" },
];
const MEMBER_DISCLOSURE_LEVELS = [
  { value: "named_members", label: "Named members" },
  { value: "aggregate_count", label: "Aggregate count" },
  { value: "aggregate_amount", label: "Aggregate amount only" },
  { value: "unknown", label: "Unknown" },
];
const ATTRIBUTION_STATUSES = [
  { value: "named", label: "Named" },
  { value: "aggregate", label: "Aggregate" },
  { value: "unknown", label: "Unknown" },
];
const FUNDING_EVENT_KINDS = ["Received", "Pledged", "Agreement", "Report", "Renewal", "Contact", "Other"].map((value) => ({ value, label: value }));

/** A row of `fundingSources.rollup`: one source's money in the period, from every register that records it. */
type FundingMixRow = {
  key: string;
  name: string;
  sourceType?: string;
  observedFrom?: string[];
  collectionAgents?: string[];
  collectionFrequencies?: string[];
  nextExpectedCollectionDate?: string;
  estimatedMemberCount?: number;
  receivedCents: number;
  plannedCents: number;
};
type FundingRollup = { rows: FundingMixRow[]; totalReceivedCents: number; totalPlannedCents: number };

type SourceDraft = {
  id?: Id<"fundingSources">;
  name: string;
  sourceType: string;
  status: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  collectionAgentName: string;
  collectionModel: string;
  memberDisclosureLevel: string;
  estimatedMemberCount: string;
  collectionFrequency: string;
  collectionScheduleNotes: string;
  nextExpectedCollectionDate: string;
  reconciliationCadence: string;
  expectedAnnualDollars: string;
  committedDollars: string;
  receivedToDateDollars: string;
  currency: string;
  startDate: string;
  endDate: string;
  restrictedPurpose: string;
  notes: string;
};

type EventDraft = {
  id?: Id<"fundingSourceEvents">;
  sourceId: string;
  eventDate: string;
  kind: string;
  label: string;
  amountDollars: string;
  memberCount: string;
  periodStart: string;
  periodEnd: string;
  attributionStatus: string;
  notes: string;
};

function newSourceDraft(today: string): SourceDraft {
  return {
    name: "", sourceType: "Donor", status: "Active", contactName: "", email: "", phone: "", website: "", collectionAgentName: "",
    collectionModel: "direct", memberDisclosureLevel: "named_members", estimatedMemberCount: "", collectionFrequency: "unknown",
    collectionScheduleNotes: "", nextExpectedCollectionDate: "", reconciliationCadence: "", expectedAnnualDollars: "", committedDollars: "",
    receivedToDateDollars: "", currency: "CAD", startDate: today, endDate: "", restrictedPurpose: "", notes: "",
  };
}

function sourceDraftFromRow(row: FundingSource): SourceDraft {
  return {
    id: row._id,
    name: row.name ?? "",
    sourceType: row.sourceType ?? "Donor",
    status: row.status ?? "Active",
    contactName: row.contactName ?? "",
    email: row.email ?? "",
    phone: row.phone ?? "",
    website: row.website ?? "",
    collectionAgentName: row.collectionAgentName ?? "",
    collectionModel: row.collectionModel ?? "direct",
    memberDisclosureLevel: row.memberDisclosureLevel ?? "named_members",
    estimatedMemberCount: row.estimatedMemberCount != null ? String(row.estimatedMemberCount) : "",
    collectionFrequency: row.collectionFrequency ?? "unknown",
    collectionScheduleNotes: row.collectionScheduleNotes ?? "",
    nextExpectedCollectionDate: row.nextExpectedCollectionDate ?? "",
    reconciliationCadence: row.reconciliationCadence ?? "",
    expectedAnnualDollars: centsToDollarInput(row.expectedAnnualCents),
    committedDollars: centsToDollarInput(row.committedCents),
    receivedToDateDollars: centsToDollarInput(row.receivedToDateCents),
    currency: row.currency ?? "CAD",
    startDate: row.startDate ?? "",
    endDate: row.endDate ?? "",
    restrictedPurpose: row.restrictedPurpose ?? "",
    notes: row.notes ?? "",
  };
}

function newEventDraft(source: FundingSource | null, today: string): EventDraft {
  return { sourceId: source?._id ?? "", eventDate: today, kind: "Received", label: "", amountDollars: "", memberCount: "", periodStart: "", periodEnd: "", attributionStatus: "aggregate", notes: "" };
}

function eventDraftFromRow(event: FundingEvent, source: FundingSource): EventDraft {
  return {
    id: event._id,
    sourceId: source._id,
    eventDate: event.eventDate,
    kind: event.kind ?? "Received",
    label: event.label ?? "",
    amountDollars: centsToDollarInput(event.amountCents ?? undefined),
    memberCount: event.memberCount != null ? String(event.memberCount) : "",
    periodStart: event.periodStart ?? "",
    periodEnd: event.periodEnd ?? "",
    attributionStatus: event.attributionStatus ?? "aggregate",
    notes: event.notes ?? "",
  };
}

const text = (value: string) => value.trim() || undefined;
const count = (value: string) => (value.trim() === "" ? undefined : Number(value));
const errorText = (error: unknown) => (error instanceof Error ? error.message : undefined);

/** The funding mix for the period: what each source brought in and was expected to, from every register that records it. */
function FundingMixTable({ rollup }: { rollup: FundingRollup | undefined }) {
  const isMobile = useIsMobile();
  const columns: ReportColumn[] = isMobile
    ? [{ id: "received", label: "Received", emphasis: true }]
    : [{ id: "received", label: "Received", emphasis: true }, { id: "expected", label: "Expected" }];
  const rows = useMemo<ReportRow[]>(() => {
    if (!rollup || rollup.rows.length === 0) return [];
    const shown = rollup.rows.slice(0, 8);
    const rest = rollup.rows.slice(8);
    const detail = (row: FundingMixRow) => [
      row.observedFrom?.join(", ") || "register",
      row.collectionAgents?.length ? `via ${row.collectionAgents.join(", ")}` : "",
      row.collectionFrequencies?.length ? row.collectionFrequencies.join(", ") : "",
      row.nextExpectedCollectionDate ? `next ${formatDate(row.nextExpectedCollectionDate)}` : "",
    ].filter(Boolean).join(" · ");
    return [
      ...shown.map((row): ReportRow => ({ id: row.key, kind: "row", label: row.name, note: [row.sourceType, detail(row)].filter(Boolean).join(" · "), values: { received: row.receivedCents, expected: row.plannedCents || null } })),
      ...(rest.length ? [{ id: "others", kind: "row" as const, label: `${rest.length} other sources`, values: { received: rest.reduce((sum, row) => sum + row.receivedCents, 0), expected: rest.reduce((sum, row) => sum + row.plannedCents, 0) || null } }] : []),
      { id: "total", kind: "total", label: "Total", values: { received: rollup.totalReceivedCents, expected: rollup.totalPlannedCents || null } },
    ];
  }, [rollup]);
  return (
    <ReportTable
      ariaLabel="Funding mix"
      labelHeader="Source"
      columns={columns}
      rows={rows}
      loading={rollup === undefined}
      maxHeight="none"
      zeroAsDash
      empty="No money from a recorded funding source in this period. Add a source to track donors, funders and collectors."
    />
  );
}

/**
 * Funding sources (moved here from the Treasurer's report): the funding mix
 * for the report's period, the source register and every source's funding
 * events, with adding, editing and deleting sources and events and the
 * student levy import.
 */
export function FundingRegisters({ societyId, societyName, from, to, today, canWrite, isSociety, basis }: {
  societyId: Id<"societies">;
  societyName: string;
  from: string;
  to: string;
  today: string;
  canWrite: boolean;
  isSociety: boolean;
  basis: string;
}) {
  const rollup = useQuery(api.fundingSources.rollup, { societyId, from, to }) as FundingRollup | undefined;
  const sources = useQuery(api.fundingSources.list, { societyId }) as FundingSource[] | undefined;
  const upsertSource = useMutation(api.fundingSources.upsertSource);
  const removeSource = useMutation(api.fundingSources.removeSource);
  const upsertEvent = useMutation(api.fundingSources.upsertEvent);
  const removeEvent = useMutation(api.fundingSources.removeEvent);
  const toast = useToast();
  const confirm = useConfirm();
  const [sourceDraft, setSourceDraft] = useState<SourceDraft | null>(null);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [levyOpen, setLevyOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const saveSource = async () => {
    if (!sourceDraft) return;
    setSaving(true);
    try {
      await upsertSource({
        id: sourceDraft.id,
        societyId,
        name: sourceDraft.name.trim(),
        sourceType: sourceDraft.sourceType,
        status: sourceDraft.status,
        contactName: text(sourceDraft.contactName),
        email: text(sourceDraft.email),
        phone: text(sourceDraft.phone),
        website: text(sourceDraft.website),
        collectionAgentName: text(sourceDraft.collectionAgentName),
        collectionModel: text(sourceDraft.collectionModel),
        memberDisclosureLevel: text(sourceDraft.memberDisclosureLevel),
        estimatedMemberCount: count(sourceDraft.estimatedMemberCount),
        collectionFrequency: text(sourceDraft.collectionFrequency),
        collectionScheduleNotes: text(sourceDraft.collectionScheduleNotes),
        nextExpectedCollectionDate: text(sourceDraft.nextExpectedCollectionDate),
        reconciliationCadence: text(sourceDraft.reconciliationCadence),
        expectedAnnualCents: dollarInputToCents(sourceDraft.expectedAnnualDollars),
        committedCents: dollarInputToCents(sourceDraft.committedDollars),
        receivedToDateCents: dollarInputToCents(sourceDraft.receivedToDateDollars),
        currency: sourceDraft.currency || "CAD",
        startDate: text(sourceDraft.startDate),
        endDate: text(sourceDraft.endDate),
        restrictedPurpose: text(sourceDraft.restrictedPurpose),
        notes: text(sourceDraft.notes),
      });
      toast.success("Funding source saved");
      setSourceDraft(null);
    } catch (error: unknown) {
      toast.error("Could not save the funding source", errorText(error));
    } finally {
      setSaving(false);
    }
  };

  const saveEvent = async () => {
    if (!eventDraft || !eventDraft.sourceId) return;
    setSaving(true);
    try {
      await upsertEvent({
        id: eventDraft.id,
        societyId,
        sourceId: eventDraft.sourceId as Id<"fundingSources">,
        eventDate: eventDraft.eventDate,
        kind: eventDraft.kind,
        label: eventDraft.label.trim(),
        amountCents: dollarInputToCents(eventDraft.amountDollars),
        memberCount: count(eventDraft.memberCount),
        periodStart: text(eventDraft.periodStart),
        periodEnd: text(eventDraft.periodEnd),
        attributionStatus: text(eventDraft.attributionStatus),
        notes: text(eventDraft.notes),
      });
      toast.success("Funding event saved");
      setEventDraft(null);
    } catch (error: unknown) {
      toast.error("Could not save the funding event", errorText(error));
    } finally {
      setSaving(false);
    }
  };

  const deleteSource = async (source: FundingSource) => {
    const eventCount = (source.events ?? []).length;
    const approved = await confirm({
      title: "Delete funding source?",
      message: `"${source.name}" will be permanently removed${eventCount ? `, together with its ${eventCount} funding event${eventCount === 1 ? "" : "s"}` : ""}. To keep the history, set its status to Ended instead.`,
      confirmLabel: "Delete funding source",
      tone: "danger",
    });
    if (!approved) return;
    try {
      await removeSource({ id: source._id });
      toast.success("Funding source removed");
    } catch (error: unknown) {
      toast.error("Could not delete funding source", errorText(error));
    }
  };

  const deleteEvent = async (event: FundingEvent) => {
    const approved = await confirm({
      title: "Delete funding event?",
      message: `"${event.label ?? "This event"}"${event.amountCents != null ? ` (${formatMoney(event.amountCents)})` : ""} will be permanently removed from this funding source's history.`,
      confirmLabel: "Delete event",
      tone: "danger",
    });
    if (!approved) return;
    try {
      await removeEvent({ id: event._id });
      toast.success("Funding event removed");
    } catch (error: unknown) {
      toast.error("Could not delete funding event", errorText(error));
    }
  };

  const setSource = (patch: Partial<SourceDraft>) => sourceDraft && setSourceDraft({ ...sourceDraft, ...patch });
  const setEvent = (patch: Partial<EventDraft>) => eventDraft && setEventDraft({ ...eventDraft, ...patch });
  const received = rollup?.totalReceivedCents;

  return (
    <>
      <BoardReportSection
        id="board-funding"
        title="Funding sources"
        basis={<>{basis} · from the funding registers, grants, billing and receipts</>}
        summary={received === undefined ? undefined : `${formatMoney(received, { trimWholeCents: true })} received from ${rollup?.rows.length ?? 0} sources`}
        actions={canWrite ? (
          <>
            <button type="button" className="btn btn--sm" onClick={() => setSourceDraft(newSourceDraft(today))}><Plus size={12} aria-hidden="true" /> Funding source</button>
            <MoreActionsMenu items={[{ id: "import-levy", label: "Import levy", icon: <Upload size={14} />, onSelect: () => setLevyOpen(true) }]} />
          </>
        ) : undefined}
      >
        <h3 className="board-section__subhead">Funding mix</h3>
        <FundingMixTable rollup={rollup} />
        <h3 className="board-section__subhead">Source register</h3>
        <FundingSourcesTable
          sources={sources}
          canWrite={canWrite}
          emptyDescription={isSociety ? "Add donors, funders and dues collectors with + Funding source." : "Add funders and other income sources with + Funding source."}
          onAddEvent={(source) => setEventDraft(newEventDraft(source, today))}
          onEdit={(source) => setSourceDraft(sourceDraftFromRow(source))}
          onDelete={(source) => void deleteSource(source)}
        />
        <h3 className="board-section__subhead">Funding events</h3>
        <FundingEventsTable
          sources={sources}
          canWrite={canWrite}
          onEdit={(event, source) => setEventDraft(eventDraftFromRow(event, source))}
          onDelete={(event) => void deleteEvent(event)}
        />
      </BoardReportSection>

      <Drawer
        open={Boolean(sourceDraft)}
        onClose={() => setSourceDraft(null)}
        title={sourceDraft?.id ? "Edit funding source" : "New funding source"}
        footer={
          <>
            <button className="btn" type="button" onClick={() => setSourceDraft(null)}>Cancel</button>
            <button className="btn btn--accent" type="button" disabled={!sourceDraft?.name.trim() || saving || !canWrite} onClick={() => void saveSource()}>Save</button>
          </>
        }
      >
        {sourceDraft && (
          <div className="form-stack">
            <Field label="Name" required>
              <input className="input" value={sourceDraft.name} onChange={(event) => setSource({ name: event.target.value })} />
            </Field>
            <div className="funding-form__pair">
              <Field label="Type"><Select value={sourceDraft.sourceType} onChange={(value) => setSource({ sourceType: value })} options={SOURCE_TYPES} /></Field>
              <Field label="Status"><Select value={sourceDraft.status} onChange={(value) => setSource({ status: value })} options={SOURCE_STATUSES} /></Field>
            </div>
            <Field label="Contact name"><input className="input" value={sourceDraft.contactName} onChange={(event) => setSource({ contactName: event.target.value })} /></Field>
            <div className="funding-form__pair">
              <Field label="Email"><input className="input" type="email" value={sourceDraft.email} onChange={(event) => setSource({ email: event.target.value })} /></Field>
              <Field label="Phone"><input className="input" type="tel" value={sourceDraft.phone} onChange={(event) => setSource({ phone: event.target.value })} /></Field>
            </div>
            <Field label="Website"><input className="input" value={sourceDraft.website} onChange={(event) => setSource({ website: event.target.value })} /></Field>
            <Field label="Collection agent"><input className="input" placeholder="e.g. university finance office" value={sourceDraft.collectionAgentName} onChange={(event) => setSource({ collectionAgentName: event.target.value })} /></Field>
            <div className="funding-form__pair">
              <Field label="Collection model"><Select value={sourceDraft.collectionModel} onChange={(value) => setSource({ collectionModel: value })} options={COLLECTION_MODELS} /></Field>
              <Field label="Member disclosure"><Select value={sourceDraft.memberDisclosureLevel} onChange={(value) => setSource({ memberDisclosureLevel: value })} options={MEMBER_DISCLOSURE_LEVELS} /></Field>
            </div>
            <div className="funding-form__pair">
              <Field label="Collection frequency"><Select value={sourceDraft.collectionFrequency} onChange={(value) => setSource({ collectionFrequency: value })} options={COLLECTION_FREQUENCIES} /></Field>
              <Field label="Next expected collection"><DatePicker value={sourceDraft.nextExpectedCollectionDate} onChange={(value) => setSource({ nextExpectedCollectionDate: value })} /></Field>
            </div>
            <Field label="Collection schedule" hint="Example: Fall and Winter semesters only; Summer excluded.">
              <MarkdownEditor rows={4} value={sourceDraft.collectionScheduleNotes} onChange={(markdown) => setSource({ collectionScheduleNotes: markdown })} />
            </Field>
            <div className="funding-form__pair">
              <Field label="Estimated member count"><input className="input" type="number" inputMode="numeric" min="0" value={sourceDraft.estimatedMemberCount} onChange={(event) => setSource({ estimatedMemberCount: event.target.value })} /></Field>
              <Field label="Reconciliation cadence"><input className="input" value={sourceDraft.reconciliationCadence} onChange={(event) => setSource({ reconciliationCadence: event.target.value })} /></Field>
            </div>
            <div className="funding-form__triple">
              <Field label="Expected a year"><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={sourceDraft.expectedAnnualDollars} onChange={(event) => setSource({ expectedAnnualDollars: event.target.value })} /></Field>
              <Field label="Committed"><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={sourceDraft.committedDollars} onChange={(event) => setSource({ committedDollars: event.target.value })} /></Field>
              <Field label="Received to date"><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={sourceDraft.receivedToDateDollars} onChange={(event) => setSource({ receivedToDateDollars: event.target.value })} /></Field>
            </div>
            <div className="funding-form__pair">
              <Field label="Start date"><DatePicker value={sourceDraft.startDate} onChange={(value) => setSource({ startDate: value })} /></Field>
              <Field label="End date"><DatePicker value={sourceDraft.endDate} onChange={(value) => setSource({ endDate: value })} /></Field>
            </div>
            <Field label="Restricted purpose"><input className="input" value={sourceDraft.restrictedPurpose} onChange={(event) => setSource({ restrictedPurpose: event.target.value })} /></Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={sourceDraft.notes} onChange={(markdown) => setSource({ notes: markdown })} /></Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={Boolean(eventDraft)}
        onClose={() => setEventDraft(null)}
        title={eventDraft?.id ? "Edit funding event" : "New funding event"}
        footer={
          <>
            <button className="btn" type="button" onClick={() => setEventDraft(null)}>Cancel</button>
            <button className="btn btn--accent" type="button" disabled={!eventDraft?.sourceId || !eventDraft?.label.trim() || !eventDraft?.eventDate || saving || !canWrite} onClick={() => void saveEvent()}>Save</button>
          </>
        }
      >
        {eventDraft && (
          <div className="form-stack">
            <Field label="Funding source" required>
              <Select value={eventDraft.sourceId} onChange={(value) => setEvent({ sourceId: value })} options={[{ value: "", label: "Select source" }, ...(sources ?? []).map((source) => ({ value: source._id, label: source.name }))]} />
            </Field>
            <div className="funding-form__pair">
              <Field label="Date" required><DatePicker value={eventDraft.eventDate} onChange={(value) => setEvent({ eventDate: value })} /></Field>
              <Field label="Kind"><Select value={eventDraft.kind} onChange={(value) => setEvent({ kind: value })} options={FUNDING_EVENT_KINDS} /></Field>
            </div>
            <Field label="Label" required><input className="input" value={eventDraft.label} onChange={(event) => setEvent({ label: event.target.value })} /></Field>
            <div className="funding-form__pair">
              <Field label="Amount"><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={eventDraft.amountDollars} onChange={(event) => setEvent({ amountDollars: event.target.value })} /></Field>
              <Field label="Member count"><input className="input" type="number" inputMode="numeric" min="0" value={eventDraft.memberCount} onChange={(event) => setEvent({ memberCount: event.target.value })} /></Field>
            </div>
            <div className="funding-form__pair">
              <Field label="Period start"><DatePicker value={eventDraft.periodStart} onChange={(value) => setEvent({ periodStart: value })} /></Field>
              <Field label="Period end"><DatePicker value={eventDraft.periodEnd} onChange={(value) => setEvent({ periodEnd: value })} /></Field>
            </div>
            <Field label="Attribution"><Select value={eventDraft.attributionStatus} onChange={(value) => setEvent({ attributionStatus: value })} options={ATTRIBUTION_STATUSES} /></Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={eventDraft.notes} onChange={(markdown) => setEvent({ notes: markdown })} /></Field>
          </div>
        )}
      </Drawer>

      <StudentLevyIntakeDrawer open={levyOpen} onClose={() => setLevyOpen(false)} societyId={societyId} societyName={societyName} />
    </>
  );
}
