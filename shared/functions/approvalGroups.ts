/**
 * PORTABLE HELPERS: who counts toward an approval rule's "at least one
 * approval must come from" group.
 *
 * A group can name workspace roles, named people, or officer positions as the
 * governance registers record them (the director register's position, and
 * current officer assignments in the board-role register). A person holds an
 * officer position through their workspace membership's director link only;
 * a name match never counts, as names are review hints, not authority.
 */

import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { hasRequiredFrom, payeeKey, type ApprovalRule } from "../expenseApprovals";

/** Positions that are not officer positions on their own. */
const PLAIN_POSITIONS = new Set(["director", "board member", "member", "member at large", "trustee", "directors"]);
const ASSIGNMENT_SCAN_LIMIT = 1000;

export type OfficerDirectory = {
  /** Officer positions held by each workspace user, by user id. */
  byUser: Map<string, string[]>;
  /** Every officer position the registers know, for the rule editor. */
  titles: string[];
};

function addTitle(list: string[], title: unknown) {
  const text = String(title ?? "").trim();
  if (!text || PLAIN_POSITIONS.has(payeeKey(text))) return;
  if (!list.some((existing) => payeeKey(existing) === payeeKey(text))) list.push(text);
}

export async function officerDirectory(ctx: PortableQueryCtx, societyId: string, users: readonly PortableDoc[], asOf: string): Promise<OfficerDirectory> {
  const [directors, assignments, authorities] = await Promise.all([
    ctx.db.query("directors").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("boardRoleAssignments").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(ASSIGNMENT_SCAN_LIMIT),
    ctx.db.query("signingAuthorities").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const titlesByDirector = new Map<string, string[]>();
  const titles: string[] = [];
  for (const director of directors) {
    if (director.status && !/^(active|current)$/i.test(String(director.status))) continue;
    if (director.termEnd && String(director.termEnd) < asOf) continue;
    const list = titlesByDirector.get(String(director._id)) ?? [];
    addTitle(list, director.position);
    titlesByDirector.set(String(director._id), list);
    addTitle(titles, director.position);
  }
  for (const row of assignments) {
    if (String(row.roleType ?? "") !== "officer") continue;
    if (/^(superseded|rejected)$/i.test(String(row.status ?? ""))) continue;
    if (row.endDate && String(row.endDate) < asOf) continue;
    if (row.startDate && String(row.startDate) > asOf) continue;
    addTitle(titles, row.roleTitle);
    if (!row.directorId) continue;
    const list = titlesByDirector.get(String(row.directorId)) ?? [];
    addTitle(list, row.roleTitle);
    titlesByDirector.set(String(row.directorId), list);
  }
  for (const authority of authorities) {
    if (authority.status && !/^(active|current|verified)$/i.test(String(authority.status))) continue;
    addTitle(titles, authority.roleTitle);
  }
  const byUser = new Map<string, string[]>();
  for (const user of users) {
    if (!user.directorId) continue;
    const held = titlesByDirector.get(String(user.directorId));
    if (held?.length) byUser.set(String(user._id), held);
  }
  titles.sort((a, b) => a.localeCompare(b));
  return { byUser, titles };
}

/** Active users who satisfy the rule's group: by role, by name on the rule, or by an officer position they hold. */
export function resolveRequiredFromUserIds(rule: ApprovalRule, users: readonly PortableDoc[], directory: OfficerDirectory): string[] | undefined {
  if (!hasRequiredFrom(rule)) return undefined;
  const group = rule.requiredFrom!;
  const wanted = new Set(group.officerTitles.map(payeeKey).filter(Boolean));
  return users
    .filter((user) => !user.status || user.status === "Active")
    .filter((user) =>
      group.roles.includes(String(user.role ?? ""))
      || group.userIds.map(String).includes(String(user._id))
      || (directory.byUser.get(String(user._id)) ?? []).some((title) => wanted.has(payeeKey(title))))
    .map((user) => String(user._id));
}
