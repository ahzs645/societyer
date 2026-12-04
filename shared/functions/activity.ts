/**
 * PORTABLE FUNCTIONS: the activity domain (list / listForRecord / log).
 *
 * Reads/writes the `activity` table over `ctx.db`. Each handler runs unchanged
 * on hosted Convex, the local Dexie runtime, and the convex-test oracle.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { optionalSubjectId, requireSubjectId, type SubjectIdArgs } from "./subjectId";
import { ACTIVITY_CSV_HEADER, AUDIT_EXPORT_PAGE_SIZE, activityCsvRow, assertDateFilter, auditCsvLines, rangeEndISO, rangeStartISO } from "../auditExport";

/**
 * One page of the whole audit log as CSV, for an export produced on the
 * server: every matching entry, not only the rows a screen loaded. Filters
 * by the day it happened (inclusive) and by kind of record. The first page
 * carries the header; call again with `nextCursor` until it is null. Older
 * entries have no user id or channel and export with those columns empty.
 */
export async function exportPagePortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; from?: string; to?: string; entityType?: string; cursor?: string | null },
) {
  await requirePermissionPortable(ctx, args.societyId, "audit:read");
  assertDateFilter(args.from, "From");
  assertDateFilter(args.to, "To");
  const start = rangeStartISO(args.from);
  const end = rangeEndISO(args.to);
  const entityType = args.entityType?.trim();
  const ranged = ctx.db.query<PortableDoc>("activity").withIndex("by_society_created", (q) => {
    const scoped = q.eq("societyId", args.societyId);
    if (start && end) return scoped.gte("createdAtISO", start).lte("createdAtISO", end);
    if (start) return scoped.gte("createdAtISO", start);
    if (end) return scoped.lte("createdAtISO", end);
    return scoped;
  });
  const filtered = entityType ? ranged.filter((row) => String(row.entityType) === entityType) : ranged;
  const page = await filtered.order("desc").paginate({ cursor: args.cursor ?? null, numItems: AUDIT_EXPORT_PAGE_SIZE });
  const rows = page.page.map((row) => activityCsvRow({
    createdAtISO: String(row.createdAtISO ?? ""),
    actor: String(row.actor ?? ""),
    actorUserId: row.actorUserId ? String(row.actorUserId) : null,
    realActorName: row.realActorName ? String(row.realActorName) : null,
    via: row.via ? String(row.via) : null,
    entityType: String(row.entityType ?? ""),
    subjectId: row.subjectId ? String(row.subjectId) : null,
    entityId: row.entityId ? String(row.entityId) : null,
    action: String(row.action ?? ""),
    summary: String(row.summary ?? ""),
    previousRole: row.previousRole ? String(row.previousRole) : null,
    newRole: row.newRole ? String(row.newRole) : null,
  }));
  return {
    csv: (args.cursor ? "" : auditCsvLines([[...ACTIVITY_CSV_HEADER]])) + auditCsvLines(rows),
    rowCount: rows.length,
    nextCursor: page.isDone ? null : page.continueCursor,
  };
}

export async function listPortable(
  ctx: PortableQueryCtx,
  { societyId, limit }: { societyId: string; limit?: number },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("activity")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .order("desc")
    .take(limit ?? 30);
  return rows;
}

export async function listForRecordPortable(
  ctx: PortableQueryCtx,
  {
    societyId,
    entityType,
    subjectId,
    entityId,
    limit,
  }: { societyId: string; entityType: string; limit?: number } & SubjectIdArgs,
) {
  await requireSocietyMembership(ctx, societyId);
  const resolvedSubjectId = requireSubjectId({ subjectId, entityId });
  // TODO(H0-flip): query by_subject after the hosted backfill is complete.
  const rows = await ctx.db
    .query("activity")
    .withIndex("by_entity", (q) =>
      q.eq("societyId", societyId).eq("entityType", entityType).eq("entityId", resolvedSubjectId),
    )
    .order("desc")
    .take(limit ?? 100);
  return rows.filter((row) => optionalSubjectId(row) === resolvedSubjectId);
}

/**
 * Write one audit-log entry. The name shown is the signed-in person's, read
 * on the server; an `actor` argument (older callers) is ignored, so nobody can
 * write an entry in someone else's name. Who and how are stamped on the row
 * (functions/activityStamp.ts).
 */
export async function logPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    actor?: string;
    entityType: string;
    action: string;
    summary: string;
  } & SubjectIdArgs,
) {
  const user = await requireSocietyMembership(ctx, args.societyId);
  const { subjectId: preferredSubjectId, entityId: legacyEntityId } = args;
  const activity = { societyId: args.societyId, entityType: args.entityType, action: args.action, summary: args.summary };
  const subjectId = optionalSubjectId({ subjectId: preferredSubjectId, entityId: legacyEntityId });
  return ctx.db.insert("activity", {
    ...activity,
    actor: String(user.displayName ?? user.email ?? "Workspace owner"),
    subjectId,
    // TODO(H0-flip): drop the legacy semantic mirror once all readers use subjectId indexes.
    entityId: subjectId,
    createdAtISO: new Date().toISOString(),
  });
}
