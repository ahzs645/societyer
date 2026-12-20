import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { DatePicker } from "../components/DatePicker";
import { Select } from "../components/Select";
import { FileText, History, Pencil, Trash2, Type } from "lucide-react";
import { CreateMenu } from "../components/CreateMenu";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { formatDate } from "../lib/format";
import { todayDateOnly } from "../../shared/dateOnly";
import {
  FIELD_TYPES,
  RecordListTable,
  RecordTableEmpty,
  RecordTablePhoneCard,
  staticRecordTable,
  type FieldMetadata,
  type RecordTableCardHelpers,
} from "@/platform/record-engine";

const CONSTATING_ACTION_LABELS: Record<string, string> = {
  incorporated: "Incorporated",
  transitioned: "Transitioned",
  continued: "Continued",
  amalgamated: "Amalgamated",
  restated: "Restated",
  other: "Other",
};
const constatingActionLabel = (action: string) => CONSTATING_ACTION_LABELS[action] ?? action;

type NameRow = {
  _id?: string;
  name: string;
  shortName?: string;
  startISO: string;
  endISO?: string;
  sourceDocumentIds?: string[];
  regPosn?: number;
};
type ConstatingRow = {
  _id?: string;
  action: string;
  jurisdiction: string;
  legislation: string;
  regNumber?: string;
  startISO: string;
  endISO?: string;
  sourceDocumentIds?: string[];
};
type NameForm = {
  id?: string;
  name: string;
  shortName: string;
  startISO: string;
  endISO: string;
  regPosn: string;
  sourceDocumentId: string;
  previousDocumentIds?: string[];
};
type EventForm = {
  id?: string;
  action: string;
  jurisdiction: string;
  legislation: string;
  regNumber: string;
  startISO: string;
  endISO: string;
  sourceDocumentId: string;
  previousDocumentIds?: string[];
};

/** Rows keyed for the table; a row saved before ids existed keys on its name and date. */
type NameRecord = {
  _id: string;
  name: string;
  shortName: string | null;
  startISO: string;
  endISO: string | null;
  linkedDocuments: number;
  regPosn: number | null;
  row: NameRow;
};
type ConstatingRecord = {
  _id: string;
  action: string;
  legislation: string;
  jurisdiction: string;
  regNumber: string | null;
  startISO: string;
  endISO: string | null;
  linkedDocuments: number;
  row: ConstatingRow;
};

const NAME_TABLE = staticRecordTable({
  id: "corporate-history-names",
  nameSingular: "corporateName",
  namePlural: "corporateNames",
  labelSingular: "Name",
  labelPlural: "Names",
  labelIdentifierFieldName: "name",
  sorts: [{ field: "startISO", direction: "asc" }],
  fields: [
    { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
    { name: "shortName", label: "Short name", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "startISO", label: "Effective from", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "endISO", label: "Ended", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "linkedDocuments", label: "Documents", fieldType: FIELD_TYPES.NUMBER, size: 110, config: { groupable: false, hideZero: true } },
    { name: "regPosn", label: "Register position", fieldType: FIELD_TYPES.NUMBER, size: 140, isVisible: false, config: { groupable: false } },
  ],
});

const CONSTATING_TABLE = staticRecordTable({
  id: "corporate-history-constating",
  nameSingular: "constatingEvent",
  namePlural: "constatingEvents",
  labelSingular: "Constating event",
  labelPlural: "Constating events",
  labelIdentifierFieldName: "action",
  sorts: [{ field: "startISO", direction: "asc" }],
  fields: [
    {
      name: "action",
      label: "Event",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      config: { options: Object.entries(CONSTATING_ACTION_LABELS).map(([value, label]) => ({ value, label, color: "blue" })) },
    },
    { name: "legislation", label: "Legislation", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "jurisdiction", label: "Jurisdiction", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "startISO", label: "Effective from", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "endISO", label: "Ended", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "regNumber", label: "Registration no.", fieldType: FIELD_TYPES.TEXT, size: 150, config: { groupable: false } },
    { name: "linkedDocuments", label: "Documents", fieldType: FIELD_TYPES.NUMBER, size: 110, config: { groupable: false, hideZero: true } },
  ],
});

const linkedDocumentsText = (count: number) => (count ? `${count} linked ${count === 1 ? "document" : "documents"}` : "");
const nameSpanText = (row: { startISO: string; endISO?: string }) =>
  row.endISO ? `${formatDate(row.startISO)} to ${formatDate(row.endISO)}` : `since ${formatDate(row.startISO)}`;

/**
 * Corporate history — effective-dated corporate NAME history plus the
 * CONSTATING-document timeline (incorporation, transitions, continuances,
 * amalgamations, restatements). Each section renders a server-built
 * narrative string above an editable, date-ordered table. The two
 * "add" drawers (name vs constating event) keep separate open state.
 */
export function CorporateHistoryPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canReadNames = loaded && can("settings:read");
  const canWriteNames = loaded && can("settings:write");
  const canReadEvents = loaded && can("documents:read");
  const canWriteEvents = loaded && can("documents:write");

  const names = useQuery(
    api.nameHistory.list,
    society && canReadNames ? { societyId: society._id } : "skip",
  ) as NameRow[] | undefined;
  const nameNarrative = useQuery(
    api.nameHistory.narrative,
    society && canReadNames ? { societyId: society._id } : "skip",
  ) as string | undefined;

  const constating = useQuery(
    api.constating.list,
    society && canReadEvents ? { societyId: society._id } : "skip",
  ) as ConstatingRow[] | undefined;
  const constatingNarrative = useQuery(
    api.constating.narrative,
    society && canReadEvents ? { societyId: society._id } : "skip",
  ) as string | undefined;

  // Constating documents and name-change certificates link to the documents register.
  const documents = useQuery(api.documents.list, society && canReadEvents ? { societyId: society._id } : "skip") as
    Array<{ _id: string; title?: string; fileName?: string }> | undefined;
  const documentOptions = [{ value: "", label: "Not linked" }, ...(documents ?? []).map((doc) => ({ value: String(doc._id), label: doc.title || doc.fileName || "Untitled document" }))];
  // Keep any further linked ids when the first one is unchanged.
  const linkedIds = (selected: string, previous?: string[]) =>
    !selected ? [] : previous?.[0] === selected ? previous : [selected, ...(previous ?? []).filter((id) => id !== selected)];
  const nameUpsert = usePermissionedMutation(api.nameHistory.upsert, canWriteNames);
  const nameRemove = usePermissionedMutation(api.nameHistory.remove, canWriteNames);
  const constatingCreate = usePermissionedMutation(api.constating.create, canWriteEvents);
  const constatingRemove = usePermissionedMutation(api.constating.remove, canWriteEvents);
  const constatingUpdate = usePermissionedMutation(api.constating.update, canWriteEvents);
  const toast = useToast();
  const confirm = useConfirm();

  const [nameOpen, setNameOpen] = useState(false);
  const [nameForm, setNameForm] = useState<NameForm | null>(null);
  const [eventOpen, setEventOpen] = useState(false);
  const [eventForm, setEventForm] = useState<EventForm | null>(null);

  const nameRecords = useMemo<NameRecord[]>(
    () => (names ?? []).map((row) => ({
      _id: row._id ?? `${row.name}-${row.startISO}`,
      name: row.name,
      shortName: row.shortName ?? null,
      startISO: row.startISO,
      endISO: row.endISO ?? null,
      linkedDocuments: row.sourceDocumentIds?.length ?? 0,
      regPosn: row.regPosn ?? null,
      row,
    })),
    [names],
  );
  const constatingRecords = useMemo<ConstatingRecord[]>(
    () => (constating ?? []).map((row) => ({
      _id: row._id ?? `${row.action}-${row.startISO}`,
      action: row.action,
      legislation: row.legislation,
      jurisdiction: row.jurisdiction,
      regNumber: row.regNumber ?? null,
      startISO: row.startISO,
      endISO: row.endISO ?? null,
      linkedDocuments: row.sourceDocumentIds?.length ?? 0,
      row,
    })),
    [constating],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const nameProblems = nameForm
    ? [
        ...(!String(nameForm.name ?? "").trim() ? ["Enter the corporate name."] : []),
        ...(!/^\d{4}-\d{2}-\d{2}$/.test(String(nameForm.startISO ?? "")) ? ["Choose the date the name took effect."] : []),
        ...(nameForm.endISO && nameForm.endISO < nameForm.startISO ? ["A name cannot end before it took effect."] : []),
      ]
    : [];
  const eventProblems = eventForm
    ? [
        ...(!String(eventForm.jurisdiction ?? "").trim() ? ["Enter the jurisdiction."] : []),
        ...(!String(eventForm.legislation ?? "").trim() ? ["Enter the legislation (the Act)."] : []),
        ...(!/^\d{4}-\d{2}-\d{2}$/.test(String(eventForm.startISO ?? "")) ? ["Choose the effective date."] : []),
        ...(eventForm.endISO && eventForm.endISO < eventForm.startISO ? ["An event cannot end before it took effect."] : []),
      ]
    : [];

  const editName = (row: NameRow) => {
    if (!canWriteNames || !row._id) return;
    setNameForm({ id: row._id, name: row.name, shortName: row.shortName ?? "", startISO: row.startISO, endISO: row.endISO ?? "", regPosn: row.regPosn === undefined ? "" : String(row.regPosn), sourceDocumentId: row.sourceDocumentIds?.[0] ?? "", previousDocumentIds: row.sourceDocumentIds });
    setNameOpen(true);
  };
  const removeName = async (row: NameRow) => {
    if (!canWriteNames || !row._id) return;
    const ok = await confirm({
      title: `Remove "${row.name}"?`,
      message: `The name record effective ${formatDate(row.startISO)} will be removed from the name history and the as-of name lookups used in documents.`,
      confirmLabel: "Remove name",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await nameRemove({ id: row._id });
      toast.success("Name removed");
    } catch (error) {
      toast.error("Could not remove the name", error instanceof Error ? error.message : String(error));
    }
  };
  const editEvent = (row: ConstatingRow) => {
    if (!canWriteEvents || !row._id) return;
    setEventForm({ id: row._id, action: row.action, jurisdiction: row.jurisdiction, legislation: row.legislation, regNumber: row.regNumber ?? "", startISO: row.startISO, endISO: row.endISO ?? "", sourceDocumentId: row.sourceDocumentIds?.[0] ?? "", previousDocumentIds: row.sourceDocumentIds });
    setEventOpen(true);
  };
  const removeEvent = async (row: ConstatingRow) => {
    if (!canWriteEvents || !row._id) return;
    const ok = await confirm({
      title: `Remove the ${constatingActionLabel(row.action).toLowerCase()} event?`,
      message: `${constatingActionLabel(row.action)} under ${row.legislation} (${row.jurisdiction}) on ${formatDate(row.startISO)} will be removed from the constating timeline and the governing-Act lookup.`,
      confirmLabel: "Remove event",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await constatingRemove({ id: row._id });
      toast.success("Event removed");
    } catch (error) {
      toast.error("Could not remove the event", error instanceof Error ? error.message : String(error));
    }
  };

  const openName = () => {
    if (!canWriteNames) return;
    setNameForm({
      name: "",
      shortName: "",
      startISO: todayDateOnly(),
      endISO: "",
      regPosn: "",
      sourceDocumentId: "",
    });
    setNameOpen(true);
  };

  const saveName = async () => {
    if (!canWriteNames || !nameForm) return;
    if (nameProblems.length) {
      toast.error("Name not saved", nameProblems[0]);
      return;
    }
    try {
      await nameUpsert({
        id: nameForm.id || undefined,
        societyId: society._id,
        name: nameForm.name.trim(),
        shortName: nameForm.shortName?.trim() || undefined,
        startISO: nameForm.startISO,
        regPosn: nameForm.regPosn === "" ? undefined : Number(nameForm.regPosn),
        endISO: nameForm.endISO || (nameForm.id ? null : undefined),
        ...(canReadEvents ? { sourceDocumentIds: linkedIds(nameForm.sourceDocumentId, nameForm.previousDocumentIds) } : {}),
        nowISO: new Date().toISOString(),
      });
      setNameOpen(false);
      toast.success(nameForm.id ? "Name updated" : "Name added");
    } catch (error) {
      toast.error("Name not saved", error instanceof Error ? error.message : String(error));
    }
  };

  const openEvent = () => {
    if (!canWriteEvents) return;
    setEventForm({
      action: "incorporated",
      jurisdiction: "",
      legislation: "",
      regNumber: "",
      startISO: todayDateOnly(),
      endISO: "",
      sourceDocumentId: "",
    });
    setEventOpen(true);
  };

  const saveEvent = async () => {
    if (!canWriteEvents || !eventForm) return;
    if (eventProblems.length) {
      toast.error("Event not saved", eventProblems[0]);
      return;
    }
    try {
      const values = {
        action: eventForm.action,
        jurisdiction: eventForm.jurisdiction.trim(),
        legislation: eventForm.legislation.trim(),
        regNumber: eventForm.regNumber?.trim() || undefined,
        startISO: eventForm.startISO,
        endISO: eventForm.endISO || (eventForm.id ? null : undefined),
        sourceDocumentIds: linkedIds(eventForm.sourceDocumentId, eventForm.previousDocumentIds),
      };
      if (eventForm.id) await constatingUpdate({ id: eventForm.id, ...values });
      else await constatingCreate({ societyId: society._id, ...values, nowISO: new Date().toISOString() });
      setEventOpen(false);
      toast.success(eventForm.id ? "Event updated" : "Event added");
    } catch (error) {
      toast.error("Event not saved", error instanceof Error ? error.message : String(error));
    }
  };

  const renderNameCell = ({ record, field }: { record: NameRecord; field: FieldMetadata }) => {
    if (field.name === "name") return <strong>{record.name}</strong>;
    return undefined;
  };
  const renderNameActions = (record: NameRecord) => (
    <>
      <button
        className="btn btn--ghost btn--sm btn--icon"
        aria-label={`Edit name ${record.name}`}
        disabled={!canWriteNames || !record.row._id}
        onClick={() => editName(record.row)}
      >
        <Pencil size={12} />
      </button>
      <button
        className="btn btn--ghost btn--sm btn--icon"
        aria-label={`Remove name ${record.name}`}
        disabled={!canWriteNames || !record.row._id}
        onClick={() => removeName(record.row)}
      >
        <Trash2 size={12} />
      </button>
    </>
  );
  const renderNameCard = (record: NameRecord, { selecting }: RecordTableCardHelpers) => (
    <RecordTablePhoneCard
      title={record.name}
      meta={[record.shortName ?? "", nameSpanText(record.row)]}
      detail={[linkedDocumentsText(record.linkedDocuments)]}
      selecting={selecting}
    />
  );

  const renderEventCell = ({ record, field }: { record: ConstatingRecord; field: FieldMetadata }) => {
    if (field.name === "action") return <strong>{constatingActionLabel(record.action)}</strong>;
    return undefined;
  };
  const renderEventActions = (record: ConstatingRecord) => (
    <>
      <button
        className="btn btn--ghost btn--sm btn--icon"
        aria-label={`Edit ${record.action} event`}
        disabled={!canWriteEvents || !record.row._id}
        onClick={() => editEvent(record.row)}
      >
        <Pencil size={12} />
      </button>
      <button
        className="btn btn--ghost btn--sm btn--icon"
        aria-label={`Remove ${record.action} event`}
        disabled={!canWriteEvents || !record.row._id}
        onClick={() => removeEvent(record.row)}
      >
        <Trash2 size={12} />
      </button>
    </>
  );
  const renderEventCard = (record: ConstatingRecord, { selecting }: RecordTableCardHelpers) => (
    <RecordTablePhoneCard
      title={constatingActionLabel(record.action)}
      meta={[`${record.legislation} (${record.jurisdiction})`, formatDate(record.startISO)]}
      detail={[
        record.regNumber ? `No. ${record.regNumber}` : "",
        record.endISO ? `Ended ${formatDate(record.endISO)}` : "",
        linkedDocumentsText(record.linkedDocuments),
      ]}
      selecting={selecting}
    />
  );

  return (
    <div className="page">
      <PageHeader
        title="Corporate history"
        icon={<History size={16} />}
        iconColor="blue"
        description="Name history and the constating-document timeline."
        info={
          <p>
            Effective-dated corporate name history and the constating-document timeline — incorporation, transitions,
            continuances, amalgamations and restatements.
          </p>
        }
        actions={
          <CreateMenu
            label="Add"
            items={[
              { id: "name", label: "Name change", icon: <Type size={14} />, disabled: !canWriteNames, onSelect: openName },
              { id: "event", label: "Constating event", icon: <FileText size={14} />, disabled: !canWriteEvents, onSelect: openEvent },
            ]}
          />
        }
      />

      <section className="card" aria-labelledby="corporate-history-names">
        <div className="card__head">
          <h2 className="card__title" id="corporate-history-names">Name history</h2>
          {names && <Badge>{names.length}</Badge>}
        </div>
        {nameNarrative && <div className="card__body corporate-history__narrative">{nameNarrative}</div>}
        <RecordListTable<NameRecord>
          variant="card"
          table={NAME_TABLE}
          tableId="corporate-history-names"
          label="Names"
          icon={<Type size={14} />}
          records={nameRecords}
          loading={canReadNames && names === undefined}
          renderCell={renderNameCell}
          renderRowActions={renderNameActions}
          renderPhoneCard={renderNameCard}
          emptyState={
            loaded && !canReadNames
              ? <RecordTableEmpty title="Name history requires settings access" />
              : <RecordTableEmpty title="No name history yet" />
          }
        />
      </section>

      <section className="card" aria-labelledby="corporate-history-constating">
        <div className="card__head">
          <h2 className="card__title" id="corporate-history-constating">Constating documents</h2>
          {constating && <Badge>{constating.length}</Badge>}
        </div>
        {constatingNarrative && <div className="card__body corporate-history__narrative">{constatingNarrative}</div>}
        <RecordListTable<ConstatingRecord>
          variant="card"
          table={CONSTATING_TABLE}
          tableId="corporate-history-constating"
          label="Constating events"
          icon={<FileText size={14} />}
          records={constatingRecords}
          loading={canReadEvents && constating === undefined}
          renderCell={renderEventCell}
          renderRowActions={renderEventActions}
          renderPhoneCard={renderEventCard}
          emptyState={
            loaded && !canReadEvents
              ? <RecordTableEmpty title="Constating documents require document access" />
              : <RecordTableEmpty title="No constating events yet" />
          }
        />
      </section>

      <Drawer
        open={nameOpen && canWriteNames}
        onClose={() => setNameOpen(false)}
        title={nameForm?.id ? "Edit corporate name" : "Add corporate name"}
        footer={
          <>
            <button className="btn" onClick={() => setNameOpen(false)}>
              Cancel
            </button>
            <button className="btn btn--accent" disabled={!canWriteNames || nameProblems.length > 0} onClick={saveName}>
              Save
            </button>
          </>
        }
      >
        {nameForm && (
          <div>
            <Field label="Name" error={nameProblems.find((p) => /name/.test(p))}>
              <input
                className="input"
                value={nameForm.name}
                onChange={(e) => setNameForm({ ...nameForm, name: e.target.value })}
              />
            </Field>
            <Field label="Short name">
              <input
                className="input"
                value={nameForm.shortName}
                onChange={(e) => setNameForm({ ...nameForm, shortName: e.target.value })}
              />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Effective from">
                <DatePicker
                  value={nameForm.startISO}
                  onChange={(value) => setNameForm({ ...nameForm, startISO: value })}
                />
              </Field>
              <Field label="Register position">
                <input
                  className="input"
                  type="number"
                  value={nameForm.regPosn}
                  onChange={(e) => setNameForm({ ...nameForm, regPosn: e.target.value })}
                />
              </Field>
            </div>
            <Field label="Ended on" hint="For a former name, the day before the next name took effect.">
              <DatePicker value={nameForm.endISO} onChange={(value) => setNameForm({ ...nameForm, endISO: value })} />
            </Field>
            {canReadEvents && (
              <Field label="Supporting document" hint="For example, the certificate of change of name.">
                <Select value={nameForm.sourceDocumentId} onChange={(value) => setNameForm({ ...nameForm, sourceDocumentId: value })} searchable options={documentOptions} />
              </Field>
            )}
          </div>
        )}
      </Drawer>

      <Drawer
        open={eventOpen && canWriteEvents}
        onClose={() => setEventOpen(false)}
        title={eventForm?.id ? "Edit constating event" : "Add constating event"}
        footer={
          <>
            <button className="btn" onClick={() => setEventOpen(false)}>
              Cancel
            </button>
            <button className="btn btn--accent" disabled={!canWriteEvents || eventProblems.length > 0} onClick={saveEvent}>
              Save
            </button>
          </>
        }
      >
        {eventForm && (
          <div>
            <Field label="Action">
              <Select
                value={eventForm.action}
                onChange={(value) => setEventForm({ ...eventForm, action: value })}
                options={Object.entries(CONSTATING_ACTION_LABELS).map(([value, label]) => ({ value, label }))}
              />
            </Field>
            <Field label="Jurisdiction" error={eventProblems.find((p) => /jurisdiction/.test(p))}>
              <input
                className="input"
                placeholder="e.g. British Columbia"
                value={eventForm.jurisdiction}
                onChange={(e) => setEventForm({ ...eventForm, jurisdiction: e.target.value })}
              />
            </Field>
            <Field label="Legislation" error={eventProblems.find((p) => /legislation/.test(p))}>
              <input
                className="input"
                placeholder={organizationVocabulary(society).isCorporation ? "e.g. Business Corporations Act" : "e.g. Societies Act"}
                value={eventForm.legislation}
                onChange={(e) => setEventForm({ ...eventForm, legislation: e.target.value })}
              />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Registration number">
                <input
                  className="input"
                  value={eventForm.regNumber}
                  onChange={(e) => setEventForm({ ...eventForm, regNumber: e.target.value })}
                />
              </Field>
              <Field label="Effective from">
                <DatePicker
                  value={eventForm.startISO}
                  onChange={(value) => setEventForm({ ...eventForm, startISO: value })}
                />
              </Field>
            </div>
            <Field label="Ended on" hint="For example, when a later continuance or amalgamation replaced this regime.">
              <DatePicker value={eventForm.endISO} onChange={(value) => setEventForm({ ...eventForm, endISO: value })} />
            </Field>
            <Field label="Constating document" hint="The certificate, articles or order for this event.">
              <Select value={eventForm.sourceDocumentId} onChange={(value) => setEventForm({ ...eventForm, sourceDocumentId: value })} searchable options={documentOptions} />
            </Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}

export default CorporateHistoryPage;
