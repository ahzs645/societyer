/**
 * The workspace deletion lock, shared by the server gate
 * (shared/functions/access.ts), public endpoints, scheduled jobs and the app.
 * The purge plan is in shared/workspaceDeletion.ts.
 */
import { ConvexError } from "convex/values";

export const DELETION_GRACE_DAYS = 30;
/** The reminder email goes this many days before the purge. */
export const DELETION_REMINDER_DAYS = 3;
/** Fields on `societies` that the request sets and a restore clears. */
export const DELETION_FIELDS = ["deletionRequestedAtISO", "deletionRequestedByUserId", "purgeAfterISO"] as const;

/** True while a workspace waits for its purge: nobody may open or use it. */
export function isDeletionPending(society: object | null | undefined): boolean {
  const requested = (society as { deletionRequestedAtISO?: unknown } | null | undefined)?.deletionRequestedAtISO;
  return typeof requested === "string" && requested.length > 0;
}

export function purgeAfterFrom(requestedAt: Date): string {
  return new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** The name a person types to confirm: case and surrounding or repeated spaces don't matter. */
export function confirmationMatches(workspaceName: string, typed: string): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  return normalize(workspaceName).length > 0 && normalize(workspaceName) === normalize(typed);
}

/** A ConvexError, so a deployed backend shows people this message instead of "Server Error". */
export class WorkspaceDeletionPendingError extends ConvexError<string> {
  constructor() {
    super("This workspace is scheduled for deletion. An Owner can restore it from the workspace menu.");
  }
}
