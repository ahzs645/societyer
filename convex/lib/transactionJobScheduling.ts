import { internal } from "../_generated/api";

/** What a job step returns (shared/functions/transactionJobs.ts). */
export type StepOutcome = { more: boolean; job: { _id: string; step: number } };
export type SchedulerCtx = { scheduler: { runAfter: (delayMs: number, fn: unknown, args: Record<string, unknown>) => Promise<unknown> } };

/**
 * A bank-line job that has more to do continues in a scheduled step
 * (`transactionRules:runJobStep`), carrying the step it expects so a resumed
 * job's old chain stops.
 */
export async function continueOnServer<T extends StepOutcome>(ctx: SchedulerCtx, result: T): Promise<T> {
  if (result.more) await ctx.scheduler.runAfter(0, internal.transactionRules.runJobStep, { jobId: result.job._id, step: result.job.step });
  return result;
}
