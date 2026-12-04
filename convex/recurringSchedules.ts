/**
 * Recurring entries and depreciation on the hosted server: the page's
 * functions (shared/functions/recurringSchedules.ts, depreciation.ts) and the
 * daily run.
 *
 * The daily run lists active schedules that are due and makes each one's
 * entries in its own mutation, as a member of the workspace (who made the
 * schedule, else an Owner). One schedule failing (a closed period, an account
 * removed) leaves the others alone; its error is kept on the schedule.
 */
import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./lib/untypedServer";
import { internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { financeServiceContext, serviceActorFor } from "./lib/financeService";
import {
  listPortable,
  noteFailure,
  removePortable,
  runDueForSchedule,
  runNowPortable,
  savePortable,
  setStatusPortable,
  skipNextPortable,
  type SaveScheduleArgs,
} from "../shared/functions/recurringSchedules";
import * as depreciation from "../shared/functions/depreciation";
import { reimbursementScheduleTemplate } from "./validators/reimbursements";

const templateLine = v.object({ accountId: v.id("financialAccounts"), side: v.union(v.literal("debit"), v.literal("credit")), amountCents: v.number(), description: v.optional(v.string()) });

export const list = authorizedQuery("recurringSchedules:list", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { societyId: string }) => listPortable(await toPortableQueryCtx(ctx), args),
});

export const save = authorizedMutation("recurringSchedules:save", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.optional(v.id("recurringSchedules")),
    name: v.string(),
    kind: v.string(),
    mode: v.string(),
    frequency: v.optional(v.string()),
    startDate: v.optional(v.string()),
    endKind: v.optional(v.string()),
    businessDay: v.optional(v.string()),
    endAfterCount: v.optional(v.number()),
    endDate: v.optional(v.string()),
    memo: v.optional(v.string()),
    lines: v.optional(v.array(templateLine)),
    bill: v.optional(v.object({
      vendorId: v.optional(v.id("accountingCounterparties")),
      terms: v.string(),
      currency: v.string(),
      lines: v.array(v.object({ accountId: v.id("financialAccounts"), amountCents: v.number(), memo: v.optional(v.string()) })),
    })),
    reimbursement: v.optional(reimbursementScheduleTemplate),
    invoiceSeriesId: v.optional(v.id("invoiceSeries")),
    spread: v.optional(v.object({ totalCents: v.number(), fromAccountId: v.id("financialAccounts"), toAccountId: v.id("financialAccounts") })),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: SaveScheduleArgs) => savePortable(await toPortableMutationCtx(ctx), args),
});

export const setStatus = authorizedMutation("recurringSchedules:setStatus", mutation)({
  args: { id: v.id("recurringSchedules"), status: v.string() },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string; status: string }) => setStatusPortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("recurringSchedules:remove", mutation)({
  args: { id: v.id("recurringSchedules") },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string }) => removePortable(await toPortableMutationCtx(ctx), args),
});

export const skipNext = authorizedMutation("recurringSchedules:skipNext", mutation)({
  args: { id: v.id("recurringSchedules") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: string }) => skipNextPortable(await toPortableMutationCtx(ctx), args),
});

export const runNow = authorizedMutation("recurringSchedules:runNow", mutation)({
  args: { id: v.id("recurringSchedules") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: string }) => runNowPortable(await toPortableMutationCtx(ctx), args),
});

/* ------------------------------------------------------------ daily run */

type DueWork = { recurring: string[]; depreciation: string[] };

/** Ids of active schedules due by today (UTC, plus a day for time zones ahead) and depreciation set to post itself. */
export const _dueWork = internalQuery({
  args: {},
  returns: v.any(),
  handler: async (ctx: QueryCtx): Promise<DueWork> => {
    const horizon = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const recurring = await ctx.db.query("recurringSchedules").withIndex("by_status_next", (q) => q.eq("status", "active").lte("nextDate", horizon)).take(500);
    const autoPost = await ctx.db.query("assetDepreciationSchedules").withIndex("by_auto_post", (q) => q.eq("autoPost", true).eq("status", "active")).take(500);
    return {
      recurring: recurring.filter((row) => row.nextDate !== undefined || row.kind === "invoice").map((row) => String(row._id)),
      depreciation: autoPost.map((row) => String(row._id)),
    };
  },
});

async function serviceCtx(ctx: MutationCtx, societyId: Id<"societies">, createdByUserId: Id<"users"> | undefined, subject: string) {
  const actorUserId = await serviceActorFor(ctx.db, String(societyId), createdByUserId ? String(createdByUserId) : undefined);
  return actorUserId ? financeServiceContext(ctx.db, { societyId: String(societyId), actorUserId, subject }) : null;
}

export const _runSchedule = internalMutation({
  args: { id: v.id("recurringSchedules") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, { id }: { id: Id<"recurringSchedules"> }) => {
    const row = await ctx.db.get(id);
    if (!row || row.status !== "active") return null;
    const portable = await serviceCtx(ctx, row.societyId, row.createdByUserId, "recurring-schedules");
    if (!portable) return null;
    return runDueForSchedule(portable, String(id));
  },
});

export const _noteScheduleFailure = internalMutation({
  args: { id: v.id("recurringSchedules"), message: v.string() },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: Id<"recurringSchedules">; message: string }) => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    const portable = await serviceCtx(ctx, row.societyId, row.createdByUserId, "recurring-schedules");
    if (portable) await noteFailure(portable, String(args.id), args.message);
    return null;
  },
});

export const _runDepreciation = internalMutation({
  args: { id: v.id("assetDepreciationSchedules") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, { id }: { id: Id<"assetDepreciationSchedules"> }) => {
    const row = await ctx.db.get(id);
    if (!row || !row.autoPost || row.status !== "active") return null;
    const portable = await serviceCtx(ctx, row.societyId, row.createdByUserId, "depreciation");
    if (!portable) return null;
    return depreciation.runDueForSchedule(portable, String(id));
  },
});

function failureMessage(error: unknown): string {
  const data = error && typeof error === "object" && "data" in error ? (error as { data: unknown }).data : undefined;
  if (typeof data === "string") return data;
  return error instanceof Error ? error.message : "The entries couldn't be made.";
}

/** Daily: make what is due, one schedule at a time. */
export const runDaily = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx: ActionCtx) => {
    const work: DueWork = await ctx.runQuery(internal.recurringSchedules._dueWork, {});
    for (const id of work.recurring) {
      try {
        await ctx.runMutation(internal.recurringSchedules._runSchedule, { id });
      } catch (error) {
        await ctx.runMutation(internal.recurringSchedules._noteScheduleFailure, { id, message: failureMessage(error) });
      }
    }
    for (const id of work.depreciation) {
      try {
        await ctx.runMutation(internal.recurringSchedules._runDepreciation, { id });
      } catch {
        // The page shows what is still due; nothing to keep here.
      }
    }
    return null;
  },
});
