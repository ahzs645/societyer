import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation, internalMutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { continueOnServer, type SchedulerCtx } from "./lib/transactionJobScheduling";
import {
  workspacePortable,
  upsertPortable,
  removePortable,
  reorderPortable,
  setEnabledPortable,
  applyToUncategorizedPortable,
  undoBatchPortable,
  removeApplicationPortable,
} from "../shared/functions/transactionRules";
import { continueJobPortable, jobPortable, recentJobsPortable, runJobSteps, startCitationBackfillPortable, startJournalNumberBackfillPortable, startSuggestPortable } from "../shared/functions/transactionJobs";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { transactionRuleActionsValidator, transactionRuleConditionValidator } from "./tables/financeWorkflows";

export const workspace = authorizedQuery("transactionRules:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const upsert = authorizedMutation("transactionRules:upsert", mutation)({
  args: {
    id: v.optional(v.id("transactionRules")),
    societyId: v.id("societies"),
    // Optional: a blank name is generated from the rule's conditions and actions.
    name: v.optional(v.string()),
    enabled: v.optional(v.boolean()),
    conditions: v.array(transactionRuleConditionValidator),
    actions: transactionRuleActionsValidator,
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => upsertPortable(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("transactionRules:remove", mutation)({
  args: { id: v.id("transactionRules") },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});

export const reorder = authorizedMutation("transactionRules:reorder", mutation)({
  args: { societyId: v.id("societies"), orderedIds: v.array(v.id("transactionRules")) },
  returns: v.any(),
  handler: async (ctx, args) => reorderPortable(await toPortableMutationCtx(ctx), args),
});

export const setEnabled = authorizedMutation("transactionRules:setEnabled", mutation)({
  args: { id: v.id("transactionRules"), enabled: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setEnabledPortable(await toPortableMutationCtx(ctx), args),
});

// Apply rules to every uncategorised transaction, or only the matches of one
// rule, in batches: the first step runs now and the rest are scheduled.
export const applyToUncategorized = authorizedMutation("transactionRules:applyToUncategorized", mutation)({
  args: { societyId: v.id("societies"), ruleId: v.optional(v.id("transactionRules")) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const result = await applyToUncategorizedPortable(await toPortableMutationCtx(ctx), args);
    await continueOnServer(ctx, { more: !result.done, job: result.job });
    return result;
  },
});

// Undo a whole rule run (by its job, or an older run's batch key), in batches.
export const undoBatch = authorizedMutation("transactionRules:undoBatch", mutation)({
  args: { societyId: v.id("societies"), batch: v.optional(v.string()), jobId: v.optional(v.id("transactionBatchJobs")) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const result = await undoBatchPortable(await toPortableMutationCtx(ctx), args);
    await continueOnServer(ctx, { more: !result.done, job: result.job });
    return result;
  },
});

export const removeApplication = authorizedMutation("transactionRules:removeApplication", mutation)({
  args: { txnId: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => removeApplicationPortable(await toPortableMutationCtx(ctx), args),
});

// Suggest categories for existing uncategorised lines, in batches.
export const startSuggestions = authorizedMutation("transactionRules:startSuggestions", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueOnServer(ctx, await startSuggestPortable(await toPortableMutationCtx(ctx), args)),
});

// Record the documents existing journal entries, journal lines and claim items cite
// (the finance document grant reads them by index), in batches.
export const startCitationBackfill = authorizedMutation("transactionRules:startCitationBackfill", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueOnServer(ctx, await startCitationBackfillPortable(await toPortableMutationCtx(ctx), args)),
});

// Number the journal entries that have none (in date order, after the highest number given), in batches.
export const startJournalNumberBackfill = authorizedMutation("transactionRules:startJournalNumberBackfill", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => continueOnServer(ctx, await startJournalNumberBackfillPortable(await toPortableMutationCtx(ctx), args)),
});

// Resume a job that stopped (or, on the local runtimes, take its next steps).
export const continueJob = authorizedMutation("transactionRules:continueJob", mutation)({
  args: { jobId: v.id("transactionBatchJobs") },
  returns: v.any(),
  handler: async (ctx, args) => continueOnServer(ctx, await continueJobPortable(await toPortableMutationCtx(ctx), args)),
});

export const job = authorizedQuery("transactionRules:job", query)({
  args: { jobId: v.id("transactionBatchJobs") },
  returns: v.any(),
  handler: async (ctx, args) => jobPortable(await toPortableQueryCtx(ctx), args),
});

export const recentJobs = authorizedQuery("transactionRules:recentJobs", query)({
  args: { societyId: v.id("societies"), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => recentJobsPortable(await toPortableQueryCtx(ctx), args),
});

/** One scheduled step of a job; a step a resume has overtaken does nothing. */
export const runJobStep = internalMutation({
  args: { jobId: v.id("transactionBatchJobs"), step: v.number() },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { jobId: string; step: number }) => {
    await continueOnServer(ctx, await runJobSteps(await toPortableMutationCtx(ctx), args.jobId, args.step));
    return null;
  },
});
