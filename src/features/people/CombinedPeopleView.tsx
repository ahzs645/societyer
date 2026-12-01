import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Plus, UsersRound } from "lucide-react";
import { Badge } from "../../components/ui";
import { entityHref } from "../../components/HoverCard/entityRefs";
import { formatDate } from "../../lib/format";
import { normalizeOptionChoice, optionChoices, optionLabel } from "../../lib/orgHubOptions";
import type { DirectoryPersonOption } from "../../components/PersonPicker";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import {
  RecordPanelActionBar,
  RecordPanelDock,
  RecordPanelShell,
  useRecordPanelStack,
} from "@/platform/record-engine/record-table/components/RecordTableSidePanelStack";

export type BoardRecord = {
  _id: string;
  directoryPersonId?: string;
  firstName?: string;
  lastName?: string;
  position?: string;
  termStart?: string;
  termEnd?: string;
  resignedAt?: string;
  status?: string;
};

type RoleRecord = {
  _id?: string;
  directoryPersonId?: string;
  fullName?: string;
  roleType?: string;
  officerTitle?: string;
  additionalOfficerTitles?: string[];
  status?: string;
  startDate?: string;
  endDate?: string;
};

type PersonRow<T> = {
  _id: string;
  name: string;
  personId?: string;
  directors: BoardRecord[];
  roles: T[];
};

type PersonTableRow<T> = PersonRow<T> & { roleTypes: string[]; officerTitles: string };

const ROLE_COLORS: Record<string, string> = { director: "purple", officer: "blue", shareholder: "green", controller: "amber", authorized_filer: "green" };
const PEOPLE_TABLE = staticRecordTable({
  id: "corporation-people",
  nameSingular: "person",
  namePlural: "people",
  labelSingular: "Person",
  labelPlural: "People",
  labelIdentifierFieldName: "name",
  sorts: [{ field: "name", direction: "asc" }],
  fields: [
    { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, size: 255, config: { groupable: false } },
    {
      name: "roleTypes", label: "Recorded roles", fieldType: FIELD_TYPES.MULTI_SELECT, size: 380,
      config: { options: optionChoices("representativeTypes").map((role) => ({ ...role, color: ROLE_COLORS[role.value] ?? "gray" })) },
    },
    { name: "officerTitles", label: "Officer titles", fieldType: FIELD_TYPES.TEXT, size: 235, config: { groupable: false } },
  ],
});

function combinePeople<T extends RoleRecord>(directors: readonly BoardRecord[], roles: readonly T[], directory: readonly DirectoryPersonOption[]) {
  const people = new Map<string, PersonRow<T>>();
  const names = new Map(directory.map((person) => [person._id, person.fullName]));
  function rowFor(recordKey: string, name: string, personId?: string) {
    // Identical names are only suggestions in the editor. The saved profile link
    // is the identity key, so this view never combines two people by name.
    const key = personId ? `person:${personId}` : recordKey;
    const existing = people.get(key);
    if (existing) return existing;
    const row: PersonRow<T> = { _id: key, name: (personId && names.get(personId)) || name || "Unnamed", personId, directors: [], roles: [] };
    people.set(key, row);
    return row;
  }
  for (const director of directors) {
    const name = [director.firstName, director.lastName].filter(Boolean).join(" ");
    rowFor(`director:${director._id}`, name, director.directoryPersonId).directors.push(director);
  }
  for (const role of roles) {
    rowFor(`role:${role._id}`, role.fullName ?? "", role.directoryPersonId).roles.push(role);
  }
  return [...people.values()].map((person): PersonTableRow<T> => ({
    ...person,
    roleTypes: [...new Set([
      ...(person.directors.length ? ["director"] : []),
      ...person.roles.map((role) => normalizeOptionChoice("representativeTypes", role.roleType)).filter(Boolean),
    ])],
    officerTitles: [...new Set(person.roles.filter((role) => role.roleType === "officer").flatMap(officerTitles))].join(", "),
  }));
}

function officerTitles(role: RoleRecord) {
  return [role.officerTitle, ...(role.additionalOfficerTitles ?? [])]
    .map((title) => optionLabel("officerTitles", normalizeOptionChoice("officerTitles", title))).filter(Boolean);
}

export function CombinedPeopleView<T extends RoleRecord>({
  directors, roles, directory, canReadDirectory, canWrite, loading, onEditRole, onAddOfficer,
}: {
  directors: readonly BoardRecord[];
  roles: readonly T[];
  directory: readonly DirectoryPersonOption[];
  canReadDirectory: boolean;
  canWrite: boolean;
  loading: boolean;
  onEditRole: (role: T) => void;
  onAddOfficer: (personId: string, name: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const people = useMemo(() => combinePeople(directors, roles, directory), [directors, roles, directory]);
  const selected = people.find((person) => person._id === selectedId);
  const panel = useRecordPanelStack(selectedId);
  const { reset, setMinimised, setFullscreen } = panel;
  const close = useCallback(() => { reset(); setSelectedId(null); }, [reset]);
  const personId = selected?.personId;
  const profile = personId && canReadDirectory ? entityHref({ kind: "person", id: personId }) : null;
  const canAddOfficer = Boolean(personId && canReadDirectory && canWrite);
  const initial = selected?.name.charAt(0).toUpperCase() || "?";

  return (
    <>
      <RecordListTable
        table={PEOPLE_TABLE}
        tableId="corporation-people"
        label="People"
        icon={<UsersRound size={14} />}
        records={people}
        loading={loading}
        savedViews={false}
        highlightedRecordId={selectedId}
        onOpen={(person) => {
          if (person._id === selectedId) setMinimised(false);
          else setSelectedId(person._id);
        }}
        renderPhoneCard={(person, { open, selecting }) => (
          <RecordTablePhoneCard
            title={person.name}
            meta={[person.roleTypes.map((role) => optionLabel("representativeTypes", role)).join(", "), person.officerTitles]}
            onOpen={open}
            selecting={selecting}
          />
        )}
        emptyState={<RecordTableEmpty title="No people in this register" />}
      />
      {selected && (panel.minimised ? (
        <RecordPanelDock title={selected.name} initial={initial} depth={1} onRestore={() => setMinimised(false)} onClose={close} />
      ) : (
        <RecordPanelShell
          className="corporation-person-panel"
          cardKey={selected._id}
          peekCount={0}
          fullscreen={panel.fullscreen}
          onEscape={close}
          header={
            <div className="record-side-panel__identity">
              <span className="record-side-panel__avatar" aria-hidden="true">{initial}</span>
              <span className="record-side-panel__identity-copy"><strong>{selected.name}</strong></span>
            </div>
          }
          actions={
            <RecordPanelActionBar
              fullscreen={panel.fullscreen}
              onMinimise={() => setMinimised(true)}
              onToggleFullscreen={() => setFullscreen(!panel.fullscreen)}
              onClose={close}
              closeLabel="Close"
            />
          }
          footer={(profile || canAddOfficer) && <>
            {personId && canAddOfficer && (
              <button className="btn" type="button" onClick={() => { close(); onAddOfficer(personId, selected.name); }}>
                <Plus size={14} aria-hidden="true" /> Add officer appointment
              </button>
            )}
            {profile && <Link className="btn btn--accent record-side-panel__open" to={profile}>Open profile <ArrowUpRight size={14} aria-hidden="true" /></Link>}
          </>}
        >
          <PersonRoles person={selected} canAddOfficer={canAddOfficer} canWrite={canWrite} onEditRole={(role) => { close(); onEditRole(role); }} />
        </RecordPanelShell>
      ))}
    </>
  );
}

function PersonRoles<T extends RoleRecord>({ person, canAddOfficer, canWrite, onEditRole }: {
  person: PersonRow<T>;
  canAddOfficer: boolean;
  canWrite: boolean;
  onEditRole: (role: T) => void;
}) {
  const officers = person.roles.filter((role) => role.roleType === "officer");
  const otherRoles = person.roles.filter((role) => role.roleType !== "officer");
  const renderRole = (role: T) => {
    const label = role.roleType === "officer" ? officerTitles(role).join(" · ") || "Officer" : optionLabel("representativeTypes", role.roleType) || "Role holder";
    return (
      <PersonRoleEntry key={role._id} status={optionLabel("roleHolderStatuses", role.status)} start={role.startDate} end={role.endDate}>
        {canWrite ? <button type="button" className="btn-link" onClick={() => onEditRole(role)}>{label}</button> : label}
      </PersonRoleEntry>
    );
  };
  return (
    <>
      {!person.personId && <div className="record-side-panel__widget">
        <p className="record-side-panel__notes">Link this record to a People directory profile to show it alongside the person’s other roles.</p>
      </div>}
      {person.directors.length > 0 && <section className="record-side-panel__widget">
        <h3>Board terms <span className="muted">· Directors register</span></h3>
        <ul className="record-side-panel__linked corporation-person-panel__entries">
          {person.directors.map((director) => (
            <PersonRoleEntry key={director._id} status={director.status} start={director.termStart} end={director.termEnd || director.resignedAt}>
              <Link to={entityHref({ kind: "director", id: director._id })!}>{director.position || "Director"}</Link>
            </PersonRoleEntry>
          ))}
        </ul>
      </section>}
      {(officers.length > 0 || canAddOfficer) && <section className="record-side-panel__widget">
        <h3>Officer appointments</h3>
        {officers.length ? <ul className="record-side-panel__linked corporation-person-panel__entries">{officers.map(renderRole)}</ul>
          : <p className="record-side-panel__notes">No officer appointments recorded.</p>}
      </section>}
      {otherRoles.length > 0 && <section className="record-side-panel__widget">
        <h3>Role holder records</h3>
        <ul className="record-side-panel__linked corporation-person-panel__entries">{otherRoles.map(renderRole)}</ul>
      </section>}
    </>
  );
}

function PersonRoleEntry({ status, start, end, children }: { status?: string; start?: string; end?: string; children: ReactNode }) {
  const dates = start ? [formatDate(start), end && formatDate(end)].filter(Boolean).join(" – ")
    : end ? `Ends ${formatDate(end)}` : "";
  const tone = /^(active|current)$/i.test(status ?? "") ? "success" : /needs\s*review/i.test(status ?? "") ? "warn" : "neutral";
  return (
    <li>
      <div>
        {children}
        {dates && <div className="muted">{dates}</div>}
      </div>
      {status && <Badge tone={tone}>{status === "NeedsReview" ? "Needs review" : status}</Badge>}
    </li>
  );
}
