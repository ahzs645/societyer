/**
 * PORTABLE FUNCTIONS: the org-chart-assignments domain
 * (list / listAsOf / upsert / remove).
 *
 * Reads/writes the `orgChartAssignments` table plus its append-only bitemporal
 * history in `orgChartAssignmentRevisions`, over `ctx.db`. Each handler runs
 * unchanged on hosted Convex, the local Dexie runtime, and the convex-test
 * oracle. `closeOpenRevision` is a pure (`ctx.db`-only) helper shared by the
 * two mutations.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";

const SUBJECT_TABLES: Record<string, string> = {
  director: "directors",
  employee: "employees",
  volunteer: "volunteers",
};

async function requireOwnedSubject(
  ctx: PortableQueryCtx | PortableMutationCtx,
  societyId: string,
  subjectType: string,
  subjectId: string,
) {
  const table = SUBJECT_TABLES[subjectType];
  if (!table) throw new Error("Unsupported org-chart subject type.");
  await getOwned(ctx, table, subjectId, societyId);
}

export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("orgChartAssignments")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

/**
 * Org chart as it stood on `asOf` (YYYY-MM-DD), reconstructed from the
 * append-only revision history: for each subject, the revision that was open at
 * end-of-day on that date. History begins at the first edit after the revisions
 * table existed, so dates before that return nothing for the affected subjects.
 */
export async function listAsOfPortable(
  ctx: PortableQueryCtx,
  { societyId, asOf }: { societyId: string; asOf: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const asOfEnd = `${asOf}T23:59:59.999Z`;
  const revisions = await ctx.db
    .query("orgChartAssignmentRevisions")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const bySubject = new Map<string, any>();
  for (const rev of revisions) {
    if (rev.enteredAtISO > asOfEnd) continue;
    if (rev.supersededAtISO && rev.supersededAtISO <= asOfEnd) continue;
    bySubject.set(`${rev.subjectType}:${rev.subjectId}`, rev);
  }
  return Array.from(bySubject.values()).map((rev) => ({
    _id: rev._id,
    societyId: rev.societyId,
    subjectType: rev.subjectType,
    subjectId: rev.subjectId,
    subjectName: rev.subjectName,
    managerType: rev.managerType,
    managerId: rev.managerId,
    managerName: rev.managerName,
    internalTitle: rev.internalTitle,
    notes: rev.notes,
    updatedAtISO: rev.enteredAtISO,
  }));
}

/** Close any open revision for a subject (stamp supersededAtISO). */
async function closeOpenRevision(
  ctx: PortableMutationCtx,
  societyId: any,
  subjectType: string,
  subjectId: string,
  nowISO: string,
) {
  const open = await ctx.db
    .query("orgChartAssignmentRevisions")
    .withIndex("by_subject", (q: any) =>
      q.eq("societyId", societyId).eq("subjectType", subjectType).eq("subjectId", subjectId),
    )
    .collect();
  for (const rev of open) {
    if (!rev.supersededAtISO) await ctx.db.patch(rev._id, { supersededAtISO: nowISO });
  }
}

type Subject = { societyId: string; subjectType: string; subjectId: string };
type Assignment = {
  subjectName: string;
  managerType?: string;
  managerId?: string;
  managerName?: string;
  internalTitle?: string;
  notes?: string;
};

function findAssignment(ctx: PortableMutationCtx, { societyId, subjectType, subjectId }: Subject) {
  return ctx.db
    .query("orgChartAssignments")
    .withIndex("by_subject", (q) =>
      q.eq("societyId", societyId).eq("subjectType", subjectType).eq("subjectId", subjectId),
    )
    .first();
}

async function saveAssignment(
  ctx: PortableMutationCtx,
  { societyId, subjectType, subjectId }: Subject,
  existingId: string | undefined,
  assignment: Assignment | null,
) {
  const nowISO = new Date().toISOString();
  await closeOpenRevision(ctx, societyId, subjectType, subjectId, nowISO);
  if (!assignment) {
    if (existingId) await ctx.db.delete(existingId);
    return null;
  }
  const subject = { societyId, subjectType, subjectId };
  await ctx.db.insert("orgChartAssignmentRevisions", {
    ...subject,
    ...assignment,
    enteredAtISO: nowISO,
  });
  const current = { ...assignment, updatedAtISO: nowISO };
  if (existingId) {
    await ctx.db.patch(existingId, current);
    return existingId;
  }
  return ctx.db.insert("orgChartAssignments", { ...subject, ...current });
}

export async function upsertPortable(ctx: PortableMutationCtx, args: Subject & Omit<Assignment, "internalTitle">) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireOwnedSubject(ctx, args.societyId, args.subjectType, args.subjectId);
  if (args.managerType && args.managerId) {
    await requireOwnedSubject(ctx, args.societyId, args.managerType, args.managerId);
  }
  const existing = await findAssignment(ctx, args);
  return saveAssignment(ctx, args, existing?._id, {
    subjectName: args.subjectName,
    managerType: args.managerType || undefined,
    managerId: args.managerId || undefined,
    managerName: args.managerName || undefined,
    internalTitle: existing?.internalTitle,
    notes: args.notes || undefined,
  });
}

export async function setInternalTitlePortable(
  ctx: PortableMutationCtx,
  args: Subject & { subjectName: string; internalTitle: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireOwnedSubject(ctx, args.societyId, args.subjectType, args.subjectId);
  const internalTitle = args.internalTitle.trim() || undefined;
  if (internalTitle && internalTitle.length > 120) throw new Error("Use an internal title of 120 characters or fewer.");
  const existing = await findAssignment(ctx, args);
  if (internalTitle === existing?.internalTitle) return existing?._id ?? null;
  return saveAssignment(ctx, args, existing?._id, internalTitle || existing?.managerId || existing?.notes ? {
    subjectName: args.subjectName,
    managerType: existing?.managerType,
    managerId: existing?.managerId,
    managerName: existing?.managerName,
    notes: existing?.notes,
    internalTitle,
  } : null);
}

export async function removePortable(ctx: PortableMutationCtx, args: Subject) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireOwnedSubject(ctx, args.societyId, args.subjectType, args.subjectId);
  const existing = await findAssignment(ctx, args);
  await saveAssignment(ctx, args, existing?._id, existing?.internalTitle ? {
    subjectName: existing.subjectName,
    managerType: undefined,
    managerId: undefined,
    managerName: undefined,
    notes: existing.notes,
    internalTitle: existing.internalTitle,
  } : null);
}
