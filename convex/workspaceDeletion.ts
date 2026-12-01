/**
 * Deleting a workspace (Settings → Workspace → Danger zone).
 *
 * 1. `request`: an Owner, signed in as themselves (never an API token, AI
 *    connector or gateway service), types the workspace name. The workspace is
 *    locked at once: `deletionRequestedAtISO` on its `societies` row makes every
 *    membership check refuse it (shared/functions/access.ts), so it leaves every
 *    list and every read and write fails; public pages, feeds, tokens,
 *    webhooks and scheduled jobs check the same flag. Owners and Admins are
 *    emailed when mail is set up, and see it under "Deleted workspaces".
 * 2. `restore`: any Owner, within the 30 days, clears the lock.
 * 3. `purgeNow` (Owner, the name typed again) or the daily `purgeDue` cron
 *    after the window starts the purge: `purgeStep` deletes the workspace's rows
 *    table by table in small batches (shared/workspaceDeletion.ts lists how each
 *    table's rows belong to a workspace), each batch scheduling the next, then
 *    its files, then the objects Societyer stored for it in RustFS or R2
 *    (convex/workspaceDeletionActions.ts). Everything the purge needs is on the
 *    tombstone, so an interrupted purge carries on where it stopped.
 *
 * Nothing outside Societyer is touched: SharePoint, Paperless, Wave and other
 * providers keep their data. Sign-in accounts stay (people may belong to other
 * workspaces); their memberships in this workspace go. The `workspaceDeletions`
 * tombstone stays as proof of deletion, with counts and no workspace records.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { convexPortableDb, toPortableQueryCtx } from "./lib/portable";
import { TRANSFER_VALIDATORS } from "./lib/workspaceTransferValidators";
import schema from "./schema";
import { assertMembershipStatus, isActiveMembership, resolvePrincipalMembership } from "../shared/functions/access";
import { hasPermission } from "../shared/functions/permissions";
import { linkedIdentityKeys, membershipsForIdentities } from "../shared/functions/identity";
import {
  confirmationMatches, DELETION_REMINDER_DAYS, deletionPlan, filesOfRow, isDeletionPending, purgeAfterFrom, type DeletionPlan, type FileRef,
} from "../shared/workspaceDeletion";
import { visitIds } from "../shared/workspaceTransfer/validators";
import { primaryWorkspaceOrigin } from "../shared/workspaceDomains";
import type { PortableDoc } from "../shared/portable/ctx";

type Ctx = QueryCtx | MutationCtx;
type Tombstone = Doc<"workspaceDeletions">;

/** Computed once per module load; throws if a table isn't classified for deletion. */
const DELETION_PLAN: DeletionPlan = deletionPlan(schema);

/** Rows, bytes and index reads one purge batch may use (well inside Convex's transaction limits). */
export const PURGE_LIMITS = { rows: 200, bytes: 3_000_000, reads: 1_500 };
/** Rows read per query: small, so a page of large documents stays inside the read limit. */
const PAGE = 16;
/** A purge that has made no progress for this long is restarted by the cron. */
const STALE_PURGE_MS = 30 * 60 * 1000;

function fail(message: string): never {
  throw new ConvexError(message);
}

/**
 * The signed-in Owner of this workspace, also while it is locked. A person in
 * a live session only, as for exporting passwords (convex/secrets.ts).
 */
async function requireOwner(ctx: Ctx, societyId: Id<"societies">) {
  const portable = await toPortableQueryCtx(ctx);
  const principal = portable.principal;
  if (principal.kind !== "user" || principal.assurance !== "verified-jwt" || principal.gatewayService || principal.sessionChecksDeferred) {
    fail("Sign in as a workspace Owner to delete or restore a workspace.");
  }
  const user = await resolvePrincipalMembership(portable, societyId);
  if (!user) fail("Workspace not found.");
  assertMembershipStatus(user);
  if (user.role !== "Owner" || !hasPermission(user.role, "settings:manage")) fail("Only an Owner can delete or restore this workspace.");
  const society = await ctx.db.get(societyId);
  if (!society) fail("Workspace not found.");
  return { user, society };
}

async function openTombstone(ctx: Ctx, workspaceId: string): Promise<Tombstone | null> {
  const rows = await ctx.db.query("workspaceDeletions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
  return rows.find((row) => row.status === "scheduled" || row.status === "purging") ?? null;
}

const personName = (user: object) => {
  const { displayName, email } = user as { displayName?: unknown; email?: unknown };
  return String(displayName ?? email ?? "An Owner");
};

export const request = authorizedMutation("workspaceDeletion:request", mutation)({
  args: { societyId: v.id("societies"), confirmName: v.string() },
  returns: v.object({ purgeAfterISO: v.string() }),
  handler: async (ctx, { societyId, confirmName }) => {
    const { user, society } = await requireOwner(ctx, societyId);
    if (isDeletionPending(society)) fail("This workspace is already scheduled for deletion.");
    if (society.transferQuarantinedAtISO) fail("This workspace is still being transferred in; cancel the import instead.");
    if (!confirmationMatches(society.name, confirmName)) fail("Type the workspace name exactly as shown to confirm.");
    const now = new Date();
    const requestedAtISO = now.toISOString();
    const purgeAfterISO = purgeAfterFrom(now);
    await ctx.db.patch(societyId, {
      deletionRequestedAtISO: requestedAtISO,
      deletionRequestedByUserId: user._id as Id<"users">,
      purgeAfterISO,
    });
    const deletionId = await ctx.db.insert("workspaceDeletions", {
      workspaceId: societyId, workspaceName: society.name, requestedByUserId: user._id, requestedByName: personName(user),
      requestedAtISO, purgeAfterISO, status: "scheduled", counts: {},
      filesDeleted: 0, filesKeptShared: 0, externalObjectsDeleted: 0, externalObjectsFailed: 0, foreignRowsSkipped: 0,
    });
    await ctx.db.insert("activity", {
      societyId, actor: personName(user), entityType: "workspace", entityId: societyId, action: "deletion-requested",
      summary: `Asked to delete the workspace. It will be deleted for good after ${purgeAfterISO.slice(0, 10)} unless an Owner restores it.`,
      createdAtISO: requestedAtISO,
    });
    await ctx.scheduler.runAfter(0, internal.workspaceDeletionActions.notify, { deletionId, kind: "requested" });
    const reminderAt = Date.parse(purgeAfterISO) - DELETION_REMINDER_DAYS * 24 * 60 * 60 * 1000;
    if (reminderAt > now.getTime()) await ctx.scheduler.runAt(reminderAt, internal.workspaceDeletionActions.notify, { deletionId, kind: "reminder" });
    return { purgeAfterISO };
  },
});

export const restore = authorizedMutation("workspaceDeletion:restore", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.null(),
  handler: async (ctx, { societyId }) => {
    const { user, society } = await requireOwner(ctx, societyId);
    if (!isDeletionPending(society)) fail("This workspace isn't scheduled for deletion.");
    const tombstone = await openTombstone(ctx, societyId);
    if (tombstone?.status === "purging") fail("This workspace is already being deleted and can't be restored.");
    const now = new Date().toISOString();
    await ctx.db.patch(societyId, { deletionRequestedAtISO: undefined, deletionRequestedByUserId: undefined, purgeAfterISO: undefined });
    if (tombstone) await ctx.db.patch(tombstone._id, { status: "restored", restoredAtISO: now, restoredByName: personName(user) });
    await ctx.db.insert("activity", {
      societyId, actor: personName(user), entityType: "workspace", entityId: societyId, action: "deletion-cancelled",
      summary: "Restored the workspace; it is no longer scheduled for deletion.", createdAtISO: now,
    });
    return null;
  },
});

export const purgeNow = authorizedMutation("workspaceDeletion:purgeNow", mutation)({
  args: { societyId: v.id("societies"), confirmName: v.string() },
  returns: v.null(),
  handler: async (ctx, { societyId, confirmName }) => {
    const { society } = await requireOwner(ctx, societyId);
    if (!isDeletionPending(society)) fail("Schedule the workspace for deletion first.");
    if (!confirmationMatches(society.name, confirmName)) fail("Type the workspace name exactly as shown to confirm.");
    const tombstone = await openTombstone(ctx, societyId);
    if (!tombstone) fail("This workspace's deletion record is missing; ask the operator.");
    if (tombstone.status === "purging") return null;
    await startPurge(ctx, tombstone, "owner", true);
    return null;
  },
});

/** Workspaces scheduled for deletion that the signed-in person is an Owner or Admin of. */
export const pending = authorizedQuery("workspaceDeletion:pending", query)({
  args: {},
  returns: v.array(v.object({
    societyId: v.id("societies"), name: v.string(), requestedAtISO: v.string(), purgeAfterISO: v.string(),
    requestedByName: v.optional(v.string()), canRestore: v.boolean(), purging: v.boolean(),
  })),
  handler: async (ctx) => {
    const portable = await toPortableQueryCtx(ctx);
    const principal = portable.principal;
    if (principal.kind !== "user" || principal.assurance !== "verified-jwt" || principal.gatewayService) return [];
    const rows = await membershipsForIdentities<PortableDoc>(portable.db, await linkedIdentityKeys(portable));
    const out: Array<{ societyId: Id<"societies">; name: string; requestedAtISO: string; purgeAfterISO: string; requestedByName?: string; canRestore: boolean; purging: boolean }> = [];
    for (const societyId of new Set(rows.filter((row) => isActiveMembership(row)).map((row) => String(row.societyId)))) {
      const id = ctx.db.normalizeId("societies", societyId);
      const society = id ? await ctx.db.get(id) : null;
      if (!society || !isDeletionPending(society)) continue;
      let user;
      try { user = await resolvePrincipalMembership(portable, societyId); } catch { continue; }
      if (!user || (user.role !== "Owner" && user.role !== "Admin")) continue;
      const tombstone = await openTombstone(ctx, societyId);
      out.push({
        societyId: society._id, name: society.name, requestedAtISO: String(society.deletionRequestedAtISO),
        purgeAfterISO: String(society.purgeAfterISO ?? tombstone?.purgeAfterISO ?? ""),
        ...(tombstone?.requestedByName ? { requestedByName: tombstone.requestedByName } : {}),
        canRestore: user.role === "Owner" && tombstone?.status !== "purging", purging: tombstone?.status === "purging",
      });
    }
    return out.sort((a, b) => a.purgeAfterISO.localeCompare(b.purgeAfterISO));
  },
});

/** The operator's record of deletions: `npx convex run workspaceDeletion:tombstones`. */
export const tombstones = internalQuery({
  args: { limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, { limit }) => (await ctx.db.query("workspaceDeletions").order("desc").take(Math.min(Math.max(1, limit ?? 50), 200)))
    .map(({ _id, _creationTime: _created, ...row }) => ({ id: _id, ...row })),
});

async function startPurge(ctx: MutationCtx, tombstone: Tombstone, by: "schedule" | "owner", chain: boolean) {
  const nowMs = Date.now();
  await ctx.db.patch(tombstone._id, {
    status: "purging", phase: "rows", stepIndex: 0, purgeStartedBy: by, purgeStartedAtISO: new Date(nowMs).toISOString(), lastProgressAtMs: nowMs,
  });
  if (chain) await ctx.scheduler.runAfter(0, internal.workspaceDeletion.purgeStep, { deletionId: tombstone._id });
}

/**
 * Daily cron: start every purge whose 30 days are over, and restart a purge
 * that stopped making progress (a failed batch rolls back and leaves the
 * tombstone where the last good batch left it).
 */
export const purgeDue = internalMutation({
  args: {},
  returns: v.object({ started: v.number(), resumed: v.number() }),
  handler: async (ctx) => {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const due = await ctx.db.query("workspaceDeletions").withIndex("by_status_purge", (q) => q.eq("status", "scheduled").lte("purgeAfterISO", now)).take(20);
    let started = 0;
    for (const tombstone of due) {
      const id = ctx.db.normalizeId("societies", tombstone.workspaceId);
      const society = id ? await ctx.db.get(id) : null;
      // A restored workspace or a newer request keeps its own schedule.
      if (society && (!isDeletionPending(society) || String(society.purgeAfterISO ?? "") > now)) {
        if (!isDeletionPending(society)) await ctx.db.patch(tombstone._id, { status: "restored", restoredAtISO: now });
        continue;
      }
      await startPurge(ctx, tombstone, "schedule", true);
      started += 1;
    }
    const purging = await ctx.db.query("workspaceDeletions").withIndex("by_status_purge", (q) => q.eq("status", "purging")).take(50);
    let resumed = 0;
    for (const tombstone of purging) {
      if ((tombstone.lastProgressAtMs ?? 0) > nowMs - STALE_PURGE_MS) continue;
      await ctx.db.patch(tombstone._id, { lastProgressAtMs: nowMs });
      await ctx.scheduler.runAfter(0, tombstone.phase === "external" ? internal.workspaceDeletionActions.deleteExternal : internal.workspaceDeletion.purgeStep, { deletionId: tombstone._id });
      resumed += 1;
    }
    if (due.length === 20) await ctx.scheduler.runAfter(60_000, internal.workspaceDeletion.purgeDue, {});
    return { started, resumed };
  },
});

class Budget {
  rows = 0;
  bytes = 0;
  reads = 0;
  constructor(private readonly limits: { rows: number; bytes: number; reads: number }) {}
  full() { return this.rows >= this.limits.rows || this.bytes >= this.limits.bytes || this.reads >= this.limits.reads; }
  room() { return Math.max(1, Math.min(PAGE, this.limits.rows - this.rows)); }
}

/**
 * One purge batch. Returns whether the purge needs another batch. Exported
 * so the check can drive it in small steps.
 */
export async function purgeBatch(ctx: MutationCtx, deletionId: Id<"workspaceDeletions">, limits = PURGE_LIMITS): Promise<"more" | "external" | "done"> {
  const tombstone = await ctx.db.get(deletionId);
  if (!tombstone || tombstone.status !== "purging") return "done";
  const workspaceId = tombstone.workspaceId;
  const db = convexPortableDb(ctx.db);
  const budget = new Budget(limits);
  const counts: Record<string, number> = { ...tombstone.counts };
  let foreign = 0;
  let filesDeleted = 0;
  let filesKeptShared = 0;
  let phase = tombstone.phase ?? "rows";
  let step = tombstone.stepIndex ?? 0;
  const plan = DELETION_PLAN;

  const isStorageId = (value: string) => ctx.db.system.normalizeId("_storage", value) !== null;
  const enqueue = async (file: FileRef) => {
    budget.reads += 1;
    const queued = await ctx.db.query("workspaceDeletionFiles").withIndex("by_deletion_key", (q) => q.eq("deletionId", deletionId).eq("key", file.key)).first();
    if (!queued) await ctx.db.insert("workspaceDeletionFiles", { deletionId, kind: file.kind, key: file.key, attempts: 0 });
  };
  const deleteRow = async (table: string, row: PortableDoc) => {
    const validator = TRANSFER_VALIDATORS.get(table);
    if (validator) {
      const files = filesOfRow(table, validator, row, workspaceId, isStorageId, (shape, doc, onId) => visitIds(shape, doc, onId));
      for (const file of files) await enqueue(file);
    }
    await db.delete(String(row._id));
    counts[table] = (counts[table] ?? 0) + 1;
    budget.rows += 1;
    budget.bytes += JSON.stringify(row).length;
  };
  /** This workspace's row as a child: no workspace field, or this workspace's. */
  const ownChild = (table: string) => (doc: PortableDoc) => !plan.guarded.has(table) || doc.societyId === undefined || doc.societyId === workspaceId;
  /** Deletes the row's children (recursively), then the row. False when the batch ran out first. */
  const deleteTree = async (table: string, row: PortableDoc): Promise<boolean> => {
    const relations = plan.children.get(table) ?? [];
    for (const child of relations) {
      for (;;) {
        if (budget.full()) return false;
        budget.reads += 1;
        // The guard: a child naming another workspace is never selected (it is rare; the index narrows the scan).
        // eslint-disable-next-line @convex-dev/no-filter-in-query
        const kids = await db.query(child.table).withIndex(child.index, (q) => q.eq(child.field, row._id)).filter(ownChild(child.table)).take(budget.room());
        if (!kids.length) break;
        for (const kid of kids) if (!await deleteTree(child.table, kid)) return false;
      }
    }
    // Rows of another workspace under this one's record are left alone, and
    // counted once: in the same batch that deletes the parent.
    for (const child of relations) {
      budget.reads += 1;
      // eslint-disable-next-line @convex-dev/no-filter-in-query
      foreign += (await db.query(child.table).withIndex(child.index, (q) => q.eq(child.field, row._id)).filter((doc) => !ownChild(child.table)(doc)).take(100)).length;
    }
    await deleteRow(table, row);
    return true;
  };

  if (phase === "rows") {
    while (step < plan.roots.length && !budget.full()) {
      const root = plan.roots[step];
      budget.reads += 1;
      const rows = await db.query(root.table).withIndex(root.index, (q) => q.eq(root.field, workspaceId)).take(budget.room());
      if (!rows.length) { step += 1; continue; }
      let stopped = false;
      for (const row of rows) {
        if (budget.full()) { stopped = true; break; }
        // The index already selects this workspace; never delete anything else.
        if (row[root.field] !== workspaceId) throw new Error(`Purge guard: a ${root.table} row of another workspace was selected.`);
        if (!await deleteTree(root.table, row)) { stopped = true; break; }
      }
      if (stopped) break;
    }
    if (step >= plan.roots.length && !budget.full()) {
      // The workspace itself goes last: until now its lock kept everyone out.
      const id = ctx.db.normalizeId("societies", workspaceId);
      const society = id ? await ctx.db.get(id) : null;
      if (society) {
        if (!isDeletionPending(society)) throw new Error("Purge guard: the workspace is no longer scheduled for deletion.");
        await deleteRow("societies", society);
      }
      phase = "files";
    }
  }

  if (phase === "files") {
    for (;;) {
      if (budget.full()) break;
      budget.reads += 1;
      const batch = await ctx.db.query("workspaceDeletionFiles").withIndex("by_deletion_kind", (q) => q.eq("deletionId", deletionId).eq("kind", "convex")).take(budget.room());
      if (!batch.length) {
        budget.reads += 1;
        const external = await ctx.db.query("workspaceDeletionFiles").withIndex("by_deletion_key", (q) => q.eq("deletionId", deletionId)).first();
        phase = external ? "external" : "done";
        break;
      }
      for (const file of batch) {
        const storageId = ctx.db.system.normalizeId("_storage", file.key);
        if (storageId) {
          budget.reads += 2;
          // This workspace's claims and versions are gone by now: anything left belongs to another workspace.
          const claims = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).take(10);
          const versions = await ctx.db.query("documentVersions").withIndex("by_storage_key", (q) => q.eq("storageKey", file.key)).take(1);
          if (claims.some((claim) => claim.societyId !== workspaceId) || versions.length) filesKeptShared += 1;
          else if (await ctx.db.system.get(storageId)) {
            await ctx.storage.delete(storageId);
            filesDeleted += 1;
          }
        }
        await ctx.db.delete(file._id);
        budget.rows += 1;
      }
    }
  }

  const finished = phase === "done";
  await ctx.db.patch(deletionId, {
    phase, stepIndex: step, counts, lastProgressAtMs: Date.now(),
    foreignRowsSkipped: tombstone.foreignRowsSkipped + foreign,
    filesDeleted: tombstone.filesDeleted + filesDeleted,
    filesKeptShared: tombstone.filesKeptShared + filesKeptShared,
    ...(finished ? { status: "purged" as const, purgedAtISO: new Date().toISOString() } : {}),
  });
  return finished ? "done" : phase === "external" ? "external" : "more";
}

export const purgeStep = internalMutation({
  args: { deletionId: v.id("workspaceDeletions") },
  returns: v.null(),
  handler: async (ctx, { deletionId }) => {
    const next = await purgeBatch(ctx, deletionId);
    if (next === "more") await ctx.scheduler.runAfter(0, internal.workspaceDeletion.purgeStep, { deletionId });
    if (next === "external") await ctx.scheduler.runAfter(0, internal.workspaceDeletionActions.deleteExternal, { deletionId });
    return null;
  },
});

/**
 * Up to 20 queued objects for the action to delete. `shared` when a document
 * version of another workspace names the same key (it stays).
 */
export const externalBatch = internalQuery({
  args: { deletionId: v.id("workspaceDeletions") },
  returns: v.array(v.object({ id: v.id("workspaceDeletionFiles"), kind: v.union(v.literal("rustfs"), v.literal("r2")), key: v.string(), shared: v.boolean() })),
  handler: async (ctx, { deletionId }) => {
    const tombstone = await ctx.db.get(deletionId);
    if (!tombstone || tombstone.status !== "purging" || tombstone.phase !== "external") return [];
    const out: Array<{ id: Id<"workspaceDeletionFiles">; kind: "rustfs" | "r2"; key: string; shared: boolean }> = [];
    for (const kind of ["rustfs", "r2"] as const) {
      const rows = await ctx.db.query("workspaceDeletionFiles").withIndex("by_deletion_kind", (q) => q.eq("deletionId", deletionId).eq("kind", kind)).take(20 - out.length);
      for (const row of rows) {
        const users = await ctx.db.query("documentVersions").withIndex("by_storage_key", (q) => q.eq("storageKey", row.key)).take(1);
        out.push({ id: row._id, kind, key: row.key, shared: users.length > 0 });
      }
      if (out.length >= 20) break;
    }
    return out;
  },
});

/** Attempts before an object that keeps failing is counted as failed and dropped from the queue. */
const EXTERNAL_ATTEMPTS = 3;

export const recordExternal = internalMutation({
  args: {
    deletionId: v.id("workspaceDeletions"),
    results: v.array(v.object({ id: v.id("workspaceDeletionFiles"), outcome: v.union(v.literal("deleted"), v.literal("shared"), v.literal("failed")) })),
  },
  returns: v.union(v.literal("more"), v.literal("done")),
  handler: async (ctx, { deletionId, results }) => {
    const tombstone = await ctx.db.get(deletionId);
    if (!tombstone || tombstone.status !== "purging") return "done";
    let deleted = 0;
    let failed = 0;
    let shared = 0;
    for (const result of results) {
      const row = await ctx.db.get(result.id);
      if (!row || row.deletionId !== deletionId) continue;
      if (result.outcome === "failed" && row.attempts + 1 < EXTERNAL_ATTEMPTS) {
        await ctx.db.patch(row._id, { attempts: row.attempts + 1 });
        continue;
      }
      if (result.outcome === "deleted") deleted += 1;
      else if (result.outcome === "shared") shared += 1;
      else failed += 1;
      await ctx.db.delete(row._id);
    }
    const remaining = await ctx.db.query("workspaceDeletionFiles").withIndex("by_deletion_key", (q) => q.eq("deletionId", deletionId)).first();
    const done = !remaining;
    await ctx.db.patch(deletionId, {
      externalObjectsDeleted: tombstone.externalObjectsDeleted + deleted,
      externalObjectsFailed: tombstone.externalObjectsFailed + failed,
      filesKeptShared: tombstone.filesKeptShared + shared,
      lastProgressAtMs: Date.now(),
      ...(done ? { phase: "done" as const, status: "purged" as const, purgedAtISO: new Date().toISOString() } : {}),
    });
    return done ? "done" : "more";
  },
});

/** Who to tell about a scheduled deletion, while it is still scheduled. */
export const emailContext = internalQuery({
  args: { deletionId: v.id("workspaceDeletions") },
  returns: v.any(),
  handler: async (ctx, { deletionId }) => {
    const tombstone = await ctx.db.get(deletionId);
    if (!tombstone || tombstone.status !== "scheduled") return null;
    const societyId = ctx.db.normalizeId("societies", tombstone.workspaceId);
    const society = societyId ? await ctx.db.get(societyId) : null;
    if (!societyId || !society || !isDeletionPending(society) || society.purgeAfterISO !== tombstone.purgeAfterISO) return null;
    const members = await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500);
    const recipients = [...new Set(members
      .filter((user) => (user.role === "Owner" || user.role === "Admin") && isActiveMembership(user))
      .map((user) => String(user.email ?? "").trim().toLowerCase())
      .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))].slice(0, 50);
    return {
      recipients, workspaceName: society.name, purgeAfterISO: tombstone.purgeAfterISO, requestedByName: tombstone.requestedByName,
      canonicalOrigin: await primaryWorkspaceOrigin(convexPortableDb(ctx.db), societyId),
      demo: (society as { isDemo?: unknown }).isDemo === true,
    };
  },
});
