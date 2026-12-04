import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation, internalMutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { dashboardPortable, ledgerEntriesPortable, revisionPortable } from "../shared/functions/financeSnapshots";
import { continuePortable, runSteps, startBuildPortable, startVerifyPortable, statusPortable, type RollupStepResult } from "../shared/functions/ledgerRollup";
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

/** One scheduled step of a build or check; a step a resume has overtaken does nothing. */
export const runRollupStep = internalMutation({
  args: { stateId: v.id("ledgerRollupStates"), step: v.number() },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { stateId: string; step: number }) => {
    await continueRollup(ctx, await runSteps(await toPortableMutationCtx(ctx), args.stateId, args.step));
    return null;
  },
});
