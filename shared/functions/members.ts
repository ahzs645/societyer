/**
 * PORTABLE FUNCTIONS: the members domain
 * (list / get / create / update / remove / merge).
 *
 * Straight CRUD over `ctx.db` — the common-case shape most of the remaining ~145
 * modules follow. One handler runs on hosted Convex, the local Dexie runtime, and
 * the convex-test oracle. `merge` rewires foreign keys across ~20 tables and
 * gates on a Director role through `requireRolePortable`; its FK scans use the
 * engine-agnostic `filter(predicate)` form of the portable contract.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireRolePortable, requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { isMemberHistoryDate } from "../memberHistory";
import { assertValid, memberProblems } from "../registerValidation";

// FK columns that point at a member. `merge` rewires each onto the surviving
// member before deleting the dropped rows.
const MEMBER_FK_REFS: Array<[string, string]> = [
  ["directors", "memberId"],
  ["memberHistoryEvents", "memberId"],
  ["meetingAttendanceRecords", "memberId"],
  ["boardRoleAssignments", "memberId"],
  ["boardRoleChanges", "memberId"],
  ["boardRoleChanges", "previousMemberId"],
  ["committeeMembers", "memberId"],
  ["memberCommunicationPrefs", "memberId"],
  ["communicationDeliveries", "memberId"],
  ["grantApplications", "memberId"],
  ["signatures", "memberId"],
  ["signatureProfiles", "memberId"],
  ["noticeDeliveries", "memberId"],
  ["memberSubscriptions", "memberId"],
  ["fundingSources", "linkedMemberId"],
  ["users", "memberId"],
  ["volunteers", "memberId"],
  ["volunteerApplications", "memberId"],
  ["pipaTrainings", "participantMemberId"],
  ["proxies", "grantorMemberId"],
  ["proxies", "proxyHolderMemberId"],
  ["electionEligibleVoters", "memberId"],
  ["electionNominations", "memberId"],
];

export interface MemberCreateArgs {
  societyId: string;
  firstName: string;
  lastName: string;
  email?: string;
  aliases?: string[];
  phone?: string;
  address?: string;
  membershipClass: string;
  status: string;
  joinedAt: string;
  leftAt?: string;
  votingRights: boolean;
  notes?: string;
  /** A2: "organization" for a member organization (absent = individual). */
  memberKind?: string;
  organizationName?: string;
}

export interface MemberPatch {
  firstName?: string;
  lastName?: string;
  email?: string;
  aliases?: string[];
  phone?: string;
  address?: string;
  membershipClass?: string;
  status?: string;
  joinedAt?: string;
  leftAt?: string;
  votingRights?: boolean;
  notes?: string;
  memberKind?: string;
  organizationName?: string;
}

export async function membersList(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db.query("members").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

export async function memberGet(ctx: PortableQueryCtx, { id }: { id: string }) {
  const candidate = await ctx.db.get(id, "members");
  if (!candidate) return null;
  await requireSocietyMembership(ctx, String(candidate.societyId));
  return getOwned(ctx, "members", id, String(candidate.societyId));
}

export async function memberCreate(ctx: PortableMutationCtx, args: MemberCreateArgs): Promise<string> {
  await requireSocietyMembership(ctx, args.societyId);
  assertValid(memberProblems(args), "Member");
  return ctx.db.insert("members", { ...args, firstName: args.firstName.trim(), lastName: args.lastName.trim(), email: args.email?.trim() || undefined });
}

/** CSV intake requires explicit historical dates and voting rights; never invent them. */
export async function memberImport(ctx: PortableMutationCtx, args: MemberCreateArgs) {
  await requirePermissionPortable(ctx, args.societyId, "members:write");
  const row = { ...args, firstName: args.firstName.trim(), lastName: args.lastName.trim(), email: args.email?.trim() || undefined };
  if (!row.firstName || !row.lastName || !row.membershipClass.trim() || !row.status.trim()) throw new Error("Name, membership class, and status are required.");
  if (!isMemberHistoryDate(row.joinedAt)) throw new Error("Joined date must be a real YYYY-MM-DD date; unknown dates require review.");
  if (row.leftAt && (!isMemberHistoryDate(row.leftAt) || row.leftAt < row.joinedAt)) throw new Error("Left date must be on or after the joined date.");
  if (typeof row.votingRights !== "boolean") throw new Error("Voting rights must explicitly be true or false.");
  if (row.email && !/.+@.+\..+/.test(row.email)) throw new Error("Invalid email.");
  const members = await membersList(ctx, { societyId: row.societyId });
  const norm = (value: unknown) => String(value ?? "").trim().toLocaleLowerCase();
  const candidates = members.filter(member => (row.email && norm(member.email) === norm(row.email)) || (norm(member.firstName) === norm(row.firstName) && norm(member.lastName) === norm(row.lastName)));
  if (candidates.length === 1 && Object.entries(row).every(([key, value]) => JSON.stringify(candidates[0][key] ?? "") === JSON.stringify(value ?? ""))) return { id: candidates[0]._id, duplicate: true };
  if (candidates.length) throw new Error("A member with this email or name already exists; review the register before importing. No record was overwritten.");
  return { id: await ctx.db.insert("members", row), duplicate: false };
}

export async function memberUpdate(ctx: PortableMutationCtx, { id, patch }: { id: string; patch: MemberPatch }): Promise<void> {
  const candidate = await ctx.db.get(id, "members");
  if (!candidate) throw new Error("members not found.");
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(ctx, "members", id, String(candidate.societyId));
  assertValid(memberProblems({ ...candidate, ...patch }), "Member");
  await ctx.db.patch(id, patch);
}

export async function memberRemove(ctx: PortableMutationCtx, { id }: { id: string }): Promise<void> {
  const candidate = await ctx.db.get(id, "members");
  if (!candidate) return;
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(ctx, "members", id, String(candidate.societyId));
  // The register preserves departures, including calls from older clients.
  await ctx.db.patch(id, {status: "Inactive", votingRights: false, leftAt: candidate.leftAt || new Date().toISOString().slice(0, 10)});
}

export async function memberMerge(
  ctx: PortableMutationCtx,
  { keepId, dropIds, patch, actingUserId }: {
    keepId: string;
    dropIds: string[];
    patch: MemberPatch;
    actingUserId?: string;
  },
) {
  const keep = await ctx.db.get(keepId, "members");
  if (!keep) throw new Error("Member to keep not found.");
  await requireSocietyMembership(ctx, String(keep.societyId));

  // Merge permanently deletes records and rewires foreign keys — gate it on
  // Director. (Authorization is still client-asserted until server-side
  // identity lands; this brings members in line with volunteers/grants.)
  await requireRolePortable(ctx, { actingUserId, societyId: String(keep.societyId), required: "Director" });
  await getOwned(ctx, "members", keepId, String(keep.societyId));

  // Scope guard: never merge members across societies.
  const drops: any[] = [];
  for (const id of dropIds) {
    if (id === keepId) continue;
    const drop = await getOwned(ctx, "members", id, String(keep.societyId));
    drops.push(drop);
  }

  await ctx.db.patch(keepId, patch);

  // Rewire dependent foreign keys onto the surviving member, then delete.
  let rewired = 0;
  for (const drop of drops) {
    for (const [table, field] of MEMBER_FK_REFS) {
      // Rare admin-triggered merge; a scan over the FK column is acceptable
      // and there is no shared index across these heterogeneous tables. The
      // portable `filter` takes a JS predicate (collect-then-filter).
      const rows = await ctx.db
        .query(table)
        .filter((row: Record<string, any>) => row[field] === drop._id)
        .collect();
      for (const row of rows) {
        // Don't drag rows across societies (some tables, e.g. users, may be
        // shared); only rewire rows in the same society as the kept member.
        if (row.societyId !== undefined && String(row.societyId) !== String(keep.societyId)) {
          continue;
        }
        await ctx.db.patch(row._id, { [field]: keepId });
        rewired += 1;
      }
    }
    await ctx.db.delete(drop._id);
  }

  return { keepId, merged: drops.length, rewired };
}
