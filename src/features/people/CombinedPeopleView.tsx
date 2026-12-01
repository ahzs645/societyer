import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { UsersRound } from "lucide-react";
import { Drawer } from "../../components/ui";
import { entityHref } from "../../components/HoverCard/entityRefs";
import { formatDate } from "../../lib/format";
import { normalizeOptionChoice, optionChoices, optionLabel } from "../../lib/orgHubOptions";
import type { DirectoryPersonOption } from "../../components/PersonPicker";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";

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

function termDetails(status?: string, start?: string, end?: string) {
  const dates = [start && formatDate(start), end && formatDate(end)].filter(Boolean).join(" – ");
  return [status, dates].filter(Boolean).join(" · ");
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
  const close = useCallback(() => setSelectedId(null), []);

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
        onOpen={(person) => setSelectedId(person._id)}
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
      <Drawer open={Boolean(selected)} title={selected?.name ?? "Person"} onClose={close}>
        {selected && <PersonRoles
          person={selected}
          canReadDirectory={canReadDirectory}
          canWrite={canWrite}
          onEditRole={(role) => { close(); onEditRole(role); }}
          onAddOfficer={(personId) => { close(); onAddOfficer(personId, selected.name); }}
        />}
      </Drawer>
    </>
  );
}

function PersonRoles<T extends RoleRecord>({ person, canReadDirectory, canWrite, onEditRole, onAddOfficer }: {
  person: PersonRow<T>;
  canReadDirectory: boolean;
  canWrite: boolean;
  onEditRole: (role: T) => void;
  onAddOfficer: (personId: string) => void;
}) {
  const { personId } = person;
  const profile = personId && canReadDirectory ? entityHref({ kind: "person", id: personId }) : null;
  const directorRoles = person.roles.filter((role) => role.roleType === "director");
  const officers = person.roles.filter((role) => role.roleType === "officer");
  const otherRoles = person.roles.filter((role) => role.roleType !== "director" && role.roleType !== "officer");
  const showAddOfficer = canWrite && canReadDirectory && personId;
  const renderRole = (role: T) => {
    const label = role.roleType === "officer" ? officerTitles(role).join(" · ") || "Officer" : optionLabel("representativeTypes", role.roleType) || "Role holder";
    const details = termDetails(optionLabel("roleHolderStatuses", role.status), role.startDate, role.endDate);
    return (
      <li key={role._id}>
        {canWrite ? <button type="button" className="btn-link" onClick={() => onEditRole(role)}>{label}</button> : label}
        {details && <div className="muted">{details}</div>}
      </li>
    );
  };
  return (
    <>
      {profile && <Link className="btn-action" to={profile}>Person profile</Link>}
      {!personId && <p className="muted">Link this record to a People directory profile to show it alongside the person’s other roles.</p>}
      {person.directors.length + directorRoles.length > 0 && <section>
        <h3>Board terms</h3>
        <ul>
          {person.directors.map((director) => (
            <li key={director._id}>
              <Link to={entityHref({ kind: "director", id: director._id })!}>{director.position || "Director"}</Link>
              <div className="muted">{termDetails(director.status, director.termStart, director.termEnd || director.resignedAt)}</div>
            </li>
          ))}
          {directorRoles.map(renderRole)}
        </ul>
      </section>}
      {(officers.length > 0 || showAddOfficer) && <section>
        <h3>Officer appointments</h3>
        {officers.length > 0 && <ul>{officers.map(renderRole)}</ul>}
        {showAddOfficer && <button className="btn-action" type="button" onClick={() => onAddOfficer(personId)}>Add officer appointment</button>}
      </section>}
      {otherRoles.length > 0 && <section>
        <h3>Other roles</h3>
        <ul>{otherRoles.map(renderRole)}</ul>
      </section>}
    </>
  );
}
