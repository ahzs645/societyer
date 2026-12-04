import { authorizedMutation } from "./lib/authorizedServer";
/**
 * Start the document-citation backfill in every workspace
 * (shared/functions/financeCitations.ts): existing journal entry attachments,
 * journal line documents and claim item receipts are recorded in the
 * citation link table, one bounded job per workspace continued by the
 * scheduler (`transactionRules:runJobStep`). Until a workspace's job has run,
 * those documents stay closed to finance seats, as before.
 *
 * Run once after deploying the table:
 *   node scripts/convex-maintenance.mjs financeCitationBackfill:startAll
 *
 * Idempotent: a workspace whose backfill is running keeps it; one with a
 * rule run in progress is skipped and reported (run it again later).
 */
import { mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { assertMaintenanceToken, serviceTokenValidator } from "./lib/serviceAuth";
import { toPortableMutationCtx } from "./lib/portable";
import { continueOnServer } from "./lib/transactionJobScheduling";
import { startCitationBackfillFor } from "../shared/functions/transactionJobs";

/** Workspaces started per call; run it again with the returned cursor for more. */
const WORKSPACES_PER_CALL = 50;

export const startAll = authorizedMutation("financeCitationBackfill:startAll", mutation)({
  args: { serviceToken: serviceTokenValidator, cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ started: v.number(), skipped: v.array(v.string()), continueCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, { serviceToken, cursor }) => {
    await assertMaintenanceToken(serviceToken);
    const page = await ctx.db.query("societies").paginate({ numItems: WORKSPACES_PER_CALL, cursor: cursor ?? null });
    const portable = await toPortableMutationCtx(ctx);
    let started = 0;
    const skipped: string[] = [];
    for (const society of page.page) {
      try {
        await continueOnServer(ctx, await startCitationBackfillFor(portable, String(society._id), { displayName: "Maintenance" }));
        started += 1;
      } catch (error) {
        skipped.push(`${String(society._id)}: ${error instanceof Error ? error.message : "not started"}`);
      }
    }
    return { started, skipped, continueCursor: page.isDone ? null : page.continueCursor };
  },
});
