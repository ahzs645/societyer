import { activeRecordDb } from "./activeRecords";
import { needsRecoveryRows } from "../../shared/recordRecovery";
/** Public function wrappers apply the shared action policy before handler work. */
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { requireFunctionAction } from "../../shared/functions/actionPolicy";
import { toPortableQueryCtx } from "./portable";
import { withMeetingDownloadInvalidation } from "./offlineMeetingInvalidation";

function wrap(builder: any, name: string, kind: "query" | "mutation" | "action", authorizationArgs?: (args: any) => Record<string, unknown>) {
  return (definition: any) => {
    const handler = definition.handler;
    return builder({ ...definition, handler: async (ctx: any, args: any) => {
      try {
        return await run(ctx, args);
      } catch (error) {
        throw userFacing(error);
      }
    } });
    async function run(ctx: any, args: any) {
      if (kind === "action") {
        // Credential-bearing actions authorize only their resource identifiers.
        // Their short-lived credentials never enter the authorization query.
        await ctx.runQuery(makeFunctionReference<"query">("authorization:checkAction"), {
          name, kind, args: authorizationArgs ? authorizationArgs(args) : args,
        });
      } else {
        if (!needsRecoveryRows(name) && !name.startsWith("workspaceImport:") && !name.startsWith("workspaceDeletion:")) {
          ctx = { ...ctx, db: activeRecordDb(ctx.db) };
        }
        await requireFunctionAction(await toPortableQueryCtx(ctx), name, kind, args);
      }
      // These two domain handlers atomically maintain their own aggregate revision and projection.
      const ownsProjection = name === "offlineMeetings:applyCommand" || name === "offlineMeetings:commitFile";
      return kind === "mutation" && !ownsProjection ? withMeetingDownloadInvalidation(ctx, next => handler(next, args)) : handler(ctx, args);
    }
  };
}

/**
 * A deployed Convex backend replaces every plain `Error` message with "Server
 * Error", so a person saw that instead of what to fix ("Record the effective
 * day and source evidence for a position change."). The handlers' own
 * `throw new Error("…")` messages are written for people: pass those through
 * as ConvexErrors. Anything else (a TypeError, a bug) stays redacted.
 */
function userFacing(error: unknown): unknown {
  if (error instanceof ConvexError) return error;
  if (error instanceof Error && error.constructor === Error && error.message) return new ConvexError(error.message);
  return error;
}

export const authorizedQuery = <T>(name: string, builder: T): T => wrap(builder, name, "query") as T;
export const authorizedMutation = <T>(name: string, builder: T): T => wrap(builder, name, "mutation") as T;
export const authorizedAction = <T>(name: string, builder: T, authorizationArgs?: (args: any) => Record<string, unknown>): T => wrap(builder, name, "action", authorizationArgs) as T;
