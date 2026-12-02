import assert from "node:assert/strict";
import { PERMISSIONS } from "../shared/functions/permissions";
import { ROLES } from "../shared/functions/access";
import { MODULE_KEYS, MODULES_BY_KEY, moduleAppliesToEntityKind } from "../src/lib/modules";
import { ACCESS_ACTIONS, getModuleAccess, MODULE_ACCESS_DEFINITIONS } from "../src/lib/moduleAccess";

const find = (role: string, key: string, source?: Parameters<typeof getModuleAccess>[1]) => {
  const row = getModuleAccess(role, source).find((entry) => entry.key === key);
  assert.ok(row, `Missing access area ${key}`);
  return row;
};

// Every permission must appear in the admin projection, and only real ones.
const mapped = MODULE_ACCESS_DEFINITIONS.flatMap((row) =>
  ACCESS_ACTIONS.flatMap((action) => row.permissions[action] ?? []));
assert.deepEqual([...new Set(mapped)].sort(), [...PERMISSIONS].sort());
// A grant may cover several areas only when the action policy gates them with
// it: bills, payroll, corporate cards and investments are in the financials
// resource group; procurement review and external documents read under
// documents:read and configure their sources under settings:write. Linking or
// unlinking an external document also requires documents:write. Any other repeat
// is likely a copy-paste mistake in the projection.
const SHARED_GRANTS: Record<string, readonly string[]> = {
  "financials:read": ["financials", "bills", "payroll", "cards", "investments"],
  "financials:write": ["financials", "bills", "payroll", "cards", "investments"],
  "financials:approve": ["financials", "bills"],
  "documents:read": ["documents", "procurementReview", "externalDocuments"],
  "documents:write": ["documents", "externalDocuments"],
  "settings:write": ["settings", "procurementReview", "externalDocuments"],
};
const areasByGrant = new Map<string, string[]>();
for (const row of MODULE_ACCESS_DEFINITIONS) {
  for (const permission of new Set(ACCESS_ACTIONS.flatMap((action) => row.permissions[action] ?? []))) {
    areasByGrant.set(permission, [...(areasByGrant.get(permission) ?? []), row.key]);
  }
}
const shared = Object.fromEntries([...areasByGrant].filter(([, areas]) => areas.length > 1).map(([grant, areas]) => [grant, [...areas].sort()]));
assert.deepEqual(shared, Object.fromEntries(Object.entries(SHARED_GRANTS).map(([grant, areas]) => [grant, [...areas].sort()])),
  "A permission is mapped to more than one access area; list it in SHARED_GRANTS only if the action policy gates those areas with it.");
assert.equal(new Set(MODULE_ACCESS_DEFINITIONS.map((row) => row.key)).size, MODULE_ACCESS_DEFINITIONS.length);
assert.deepEqual(MODULE_ACCESS_DEFINITIONS.flatMap((row) => row.moduleKey ?? []).sort(), [...MODULE_KEYS].sort());

assert.equal(find("Owner", "settings").actionCoverage.manage, "full");
assert.equal(find("Admin", "settings").actionCoverage.manage, "none");
assert.equal(find("Admin", "users").actions.manage, true);
assert.equal(find("Director", "documents").actions.write, true);
assert.equal(find("Director", "minutes").actions.approve, false);
assert.equal(find("Viewer", "financials").actions.write, false);
assert.equal(find("Viewer", "booksExports").actions.view, false);
assert.equal(find("Accountant", "booksExports").actions.view, true);
assert.equal(find("Accountant", "exports").actions.view, false);
assert.equal(find("Member", "people").actionCoverage.view, "partial");
assert.equal(find("Member", "voting").actionCoverage.view, "partial");
assert.equal(find("Viewer", "exports").actionCoverage.view, "partial");
assert.equal(find("Director", "exports").actionCoverage.view, "full");

// Opting in enables the feature, never a new role grant. Readers retain their
// record restrictions; Directors can link, while only Admin/Owner manage sources.
for (const role of ROLES) {
  const disabled = find(role, "externalDocuments");
  const enabled = find(role, "externalDocuments", { disabledModules: ["+externalDocuments"] });
  assert.equal(disabled.enabled, false, `${role}: external documents start disabled`);
  assert.equal(enabled.enabled, true, `${role}: the workspace opt-in enables the feature`);
  assert.equal(enabled.actions.view, !["Bookkeeper", "Accountant"].includes(role), `${role}: document readers have the view grant`);
  assert.equal(enabled.actions.write, ["Owner", "Admin", "Director", "Treasurer"].includes(role), `${role}: linking requires document write permission`);
  assert.equal(enabled.actions.manage, ["Owner", "Admin"].includes(role), `${role}: source administration requires Admin/Owner`);
  assert.deepEqual(disabled.actions, enabled.actions, "disabling a feature does not rewrite assigned role grants");
  assert.ok(disabled.notes.some(note => note.includes("feature switch")));
}

// A missing module policy is not a permission denial or an inferred grant.
for (const role of ROLES) {
  const insurance = find(role, "insurance");
  assert.ok(ACCESS_ACTIONS.every((action) => insurance.actions[action] === null));
  assert.ok(ACCESS_ACTIONS.every((action) => insurance.actionCoverage[action] === "unmapped"));
}

const grantsOn = find("Owner", "grants");
const grantsOff = find("Owner", "grants", { disabledModules: ["grants"] });
const legacyOff = find("Owner", "grants", { modules: { grants: false } });
assert.equal(grantsOn.enabled, true);
assert.equal(grantsOff.enabled, false);
assert.equal(legacyOff.enabled, false);
assert.deepEqual(grantsOff.actions, grantsOn.actions);
assert.equal(find("Owner", "documents", ["grants"]).enabled, true);
assert.ok(grantsOff.notes.some((note) => note.includes("feature switch")));

const active = getModuleAccess("Admin", undefined, "Active");
for (const status of ["Invited", "Disabled"]) {
  const inactive = getModuleAccess("Admin", undefined, status);
  assert.deepEqual(inactive.map((row) => row.actions), active.map((row) => row.actions));
  assert.ok(inactive.every((row) => row.notes.some((note) => note.includes("membership is not active"))));
}
assert.ok(getModuleAccess("unknown").every((row) => ACCESS_ACTIONS.every((action) => row.actions[action] !== true)));
assert.ok(find("Director", "grants").notes.some((note) => note.includes("grants:write")));
assert.ok(find("Viewer", "financials").notes.some((note) => note.includes("corresponding role permission")));

for (const kind of ["society", "corporation", "organization"]) {
  assert.equal(moduleAppliesToEntityKind(MODULES_BY_KEY.donationReceipts, kind), true, "contribution acknowledgements remain configurable for every organization form");
}
assert.equal(moduleAppliesToEntityKind(MODULES_BY_KEY.membershipBilling, "corporation"), false, "acknowledgements do not widen the membership billing module scope");

console.log("Module access projection checks passed: all role grants, optional modules, partial access, disabled features, inactive memberships, and enforcement caveats.");
