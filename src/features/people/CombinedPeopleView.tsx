import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { entityHref } from "../../components/HoverCard/entityRefs";
import { formatDate } from "../../lib/format";
import { optionLabel } from "../../lib/orgHubOptions";
import type { DirectoryPersonOption } from "../../components/PersonPicker";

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
  key: string;
  name: string;
  personId?: string;
  directors: BoardRecord[];
  roles: T[];
};

const ROLE_FILTERS = [
  { value: "all", label: "All roles" },
  { value: "director", label: "Directors" },
  { value: "officer", label: "Officers" },
  { value: "shareholder", label: "Shareholders" },
  { value: "controller", label: "Controllers" },
  { value: "authorized_filer", label: "Authorized filers" },
];

function combinePeople<T extends RoleRecord>(directors: readonly BoardRecord[], roles: readonly T[], directory: readonly DirectoryPersonOption[]) {
  const people = new Map<string, PersonRow<T>>();
  const names = new Map(directory.map((person) => [person._id, person.fullName]));
  function rowFor(recordKey: string, name: string, personId?: string) {
    // Identical names are only suggestions in the editor. The saved profile link
    // is the identity key, so this view never combines two people by name.
    const key = personId ? `person:${personId}` : recordKey;
    const existing = people.get(key);
    if (existing) return existing;
    const row: PersonRow<T> = { key, name: (personId && names.get(personId)) || name || "Unnamed", personId, directors: [], roles: [] };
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
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function termDetails(status?: string, start?: string, end?: string) {
  const dates = [start && formatDate(start), end && formatDate(end)].filter(Boolean).join(" – ");
  return [status, dates].filter(Boolean).join(" · ");
}

function roleLabel(role: RoleRecord) {
  if (role.roleType === "officer") {
    const titles = [role.officerTitle, ...(role.additionalOfficerTitles ?? [])]
      .map((title) => optionLabel("officerTitles", title)).filter(Boolean);
    return [...new Set(titles)].join(" · ") || "Officer";
  }
  return optionLabel("representativeTypes", role.roleType) || "Role holder";
}

export function CombinedPeopleView<T extends RoleRecord>({
  directors, roles, directory, canReadDirectory, canReadControllers, canWrite, loading, onEditRole, onAddOfficer,
}: {
  directors: readonly BoardRecord[];
  roles: readonly T[];
  directory: readonly DirectoryPersonOption[];
  canReadDirectory: boolean;
  canReadControllers: boolean;
  canWrite: boolean;
  loading: boolean;
  onEditRole: (role: T) => void;
  onAddOfficer: (personId: string, name: string) => void;
}) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const people = useMemo(() => combinePeople(directors, roles, directory), [directors, roles, directory]);
  const term = search.trim().toLowerCase();
  const visible = people.filter((person) =>
    person.name.toLowerCase().includes(term) && (filter === "all" ||
      (filter === "director" && person.directors.length > 0) || person.roles.some((role) => role.roleType === filter)));

  const renderRole = (role: T) => {
    const label = roleLabel(role);
    return (
      <div key={role._id}>
        {canWrite ? <button type="button" className="btn-link" onClick={() => onEditRole(role)}>{label}</button> : label}
        <div className="muted">{termDetails(optionLabel("roleHolderStatuses", role.status), role.startDate, role.endDate)}</div>
      </div>
    );
  };

  return (
    <section className="card" aria-label="Combined people">
      <div className="card__body row" style={{ gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Search people"><input className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
        <Field label="Filter by role"><Select value={filter} onChange={setFilter} options={ROLE_FILTERS.filter(({ value }) => canReadControllers || value !== "controller")} /></Field>
      </div>
      <div className="table-wrap">
        <table className="table table--report" aria-label="People by person">
          <thead><tr><th>Person</th><th>Board terms</th><th>Officer appointments</th><th>Other roles</th></tr></thead>
          <tbody>
            {visible.map((person) => {
              const boardRoles = person.roles.filter((role) => role.roleType === "director" && !person.directors.some((director) =>
                director.termStart === role.startDate && (director.termEnd || director.resignedAt || "") === (role.endDate || "")));
              const officers = person.roles.filter((role) => role.roleType === "officer");
              const otherRoles = person.roles.filter((role) => role.roleType !== "officer" && role.roleType !== "director");
              const profile = person.personId && canReadDirectory ? entityHref({ kind: "person", id: person.personId }) : null;
              return (
                <tr key={person.key}>
                  <th scope="row">
                    {profile ? <Link to={profile}>{person.name}</Link> : person.name}
                    {!person.personId && <div className="muted">No profile linked</div>}
                  </th>
                  <td>
                    {person.directors.map((director) => (
                      <div key={director._id}>
                        <Link to={entityHref({ kind: "director", id: director._id })!}>{director.position || "Director"}</Link>
                        <div className="muted">{termDetails(director.status, director.termStart, director.termEnd || director.resignedAt)}</div>
                      </div>
                    ))}
                    {boardRoles.map(renderRole)}
                    {!person.directors.length && !boardRoles.length && <span className="muted">—</span>}
                  </td>
                  <td>
                    {officers.map(renderRole)}
                    {canWrite && canReadDirectory && person.personId ? (
                      <button className="btn-link" type="button" onClick={() => onAddOfficer(person.personId!, person.name)}>Add officer appointment</button>
                    ) : !officers.length && <span className="muted">—</span>}
                  </td>
                  <td>{otherRoles.length ? otherRoles.map(renderRole) : <span className="muted">—</span>}</td>
                </tr>
              );
            })}
            {!visible.length && <tr><td colSpan={4} className="muted">{loading ? "Loading people…" : "No people match this view."}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
