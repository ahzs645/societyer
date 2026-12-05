import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation, internalMutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { dashboardPortable, ledgerEntriesPortable, revisionPortable } from "../shared/functions/financeSnapshots";
import { autoBuildWanted, continuePortable, ensureBuiltPortable, runSteps, startBuildFor, startBuildPortable, startVerifyPortable, statusPortable, type RollupStepResult } from "../shared/functions/ledgerRollup";
import { rollupStateRow, unwrappedLedgerDb } from "../shared/functions/ledgerWriter";
import { assertMaintenanceToken, serviceTokenValidator } from "./lib/serviceAuth";
import type { SchedulerCtx } from "./lib/transactionJobScheduling";

// The finance change counters an open screen follows to refresh what changed.
export const revision = authorizedQuery("financeSnapshots:revision", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => revisionPortable(await toPortableQueryCtx(ctx), args),
});

// Entries by id with their lines, for that refresh.
export const ledgerEntries = authorizedQuery("financeSnapshots:ledgerEntries", query)({
  args: { societyId: v.id("societies"), ids: v.array(v.id("journalEntries")) },
  returns: v.any(),
  handler: async (ctx, args) => ledgerEntriesPortable(await toPortableQueryCtx(ctx), args),
});

// The dashboard finance card from the stored balances and twelve months of bank lines.
export const dashboard = authorizedQuery("financeSnapshots:dashboard", query)({
  args: { societyId: v.id("societies"), today: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => dashboardPortable(await toPortableQueryCtx(ctx), args),
});

// Stored monthly balances: status, build, check, resume.
export const rollupStatus = authorizedQuery("financeSnapshots:rollupStatus", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => statusPortable(await toPortableQueryCtx(ctx), args),
});

/** A build or check with more to do continues in a scheduled step that expects the step it was given. */
async function continueRollup(ctx: SchedulerCtx, result: RollupStepResult) {
  if (result.more && result.id) await ctx.scheduler.runAfter(0, internal.financeSnapshots.runRollupStep, { stateId: result.id, step: result.step });
  return result;
}

export const startRollupBuild = authorizedMutation("financeSnapshots:startRollupBuild", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueRollup(ctx, await startBuildPortable(await toPortableMutationCtx(ctx), args)),
});

export const startRollupVerify = authorizedMutation("financeSnapshots:startRollupVerify", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueRollup(ctx, await startVerifyPortable(await toPortableMutationCtx(ctx), args)),
});

export const continueRollupBuild = authorizedMutation("financeSnapshots:continueRollupBuild", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueRollup(ctx, await continuePortable(await toPortableMutationCtx(ctx), args)),
});

// Start the build in the background the first time someone who may write to the books opens a finance page.
export const ensureRollupBuilt = authorizedMutation("financeSnapshots:ensureRollupBuilt", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueRollup(ctx, await ensureBuiltPortable(await toPortableMutationCtx(ctx), args)),
});

/** Workspaces looked at per call of the owner's command; it continues itself with the scheduler. */
const WORKSPACES_PER_CALL = 50;

type MaintenanceCtx = SchedulerCtx & {
  db: { query: (table: "societies") => { paginate: (options: { numItems: number; cursor: string | null }) => Promise<{ page: Array<{ _id: string }>; isDone: boolean; continueCursor: string }> } };
};

async function startRollupPage(ctx: MaintenanceCtx, cursor: string | null) {
  const page = await ctx.db.query("societies").paginate({ numItems: WORKSPACES_PER_CALL, cursor });
  const portable = await toPortableMutationCtx(ctx);
  let started = 0;
  const skipped: string[] = [];
  for (const society of page.page) {
    const societyId = String(society._id);
    const state = await rollupStateRow(unwrappedLedgerDb(portable.db), societyId);
    if (!autoBuildWanted(state as Parameters<typeof autoBuildWanted>[0])) continue;
    try {
      // Each workspace's first step is scheduled, so this call stays small.
      await continueRollup(ctx, await startBuildFor(portable, societyId, { auto: true, defer: true }));
      started += 1;
    } catch (error) {
      skipped.push(`${societyId}: ${error instanceof Error ? error.message : "not started"}`);
    }
  }
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.financeSnapshots.startRollupEverywhereStep, { cursor: page.continueCursor });
  return { started, skipped, continuing: !page.isDone };
}

/**
 * The owner's command after deploying: build (or rebuild with cash movements)
 * the stored totals in every workspace that wants it, as the first visit
 * would. Workspaces with a build running, or built with this version, are
 * left alone. Run once:
 *   node scripts/convex-maintenance.mjs financeSnapshots:startRollupEverywhere
 */
export const startRollupEverywhere = authorizedMutation("financeSnapshots:startRollupEverywhere", mutation)({
  args: { serviceToken: serviceTokenValidator },
  returns: v.any(),
  handler: async (ctx, { serviceToken }) => {
    await assertMaintenanceToken(serviceToken);
    return startRollupPage(ctx as MaintenanceCtx, null);
  },
});

export const startRollupEverywhereStep = internalMutation({
  args: { cursor: v.string() },
  returns: v.any(),
  handler: async (ctx: MaintenanceCtx, args: { cursor: string }) => startRollupPage(ctx, args.cursor),
});

/** One scheduled step of a build or check; a step a resume has overtaken does nothing. */
export const runRollupStep = internalMutation({
  args: { stateId: v.id("ledgerRollupStates"), step: v.number() },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { stateId: string; step: number }) => {
    await continueRollup(ctx, await runSteps(await toPortableMutationCtx(ctx), args.stateId, args.step));
    return null;
  },
});
