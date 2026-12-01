/**
 * The network half of workspace deletion (convex/workspaceDeletion.ts):
 * removing the objects Societyer stored for the workspace in its own RustFS or
 * R2 bucket, and the best-effort emails to Owners and Admins. Nothing here
 * calls SharePoint, Paperless, Wave or any other provider.
 */
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { presignUrl } from "../shared/storage/signedUrl";
import { resolveConvexAuthSiteUrls } from "../shared/authConfiguration";
import { chooseLinkOrigin } from "../shared/workspaceDomains";
import { DELETION_REMINDER_DAYS } from "../shared/workspaceDeletion";
import { providers } from "./providers/env";
import { sendEmail } from "./providers/email";

type ExternalItem = { id: string; kind: "rustfs" | "r2"; key: string; shared: boolean };
type Outcome = "deleted" | "shared" | "failed";

async function deleteObject(item: ExternalItem): Promise<Outcome> {
  if (item.shared) return "shared";
  try {
    const url = await presignUrl({ provider: item.kind, method: "DELETE", key: item.key, expiresSeconds: 60 });
    const response = await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(20_000) });
    // S3 answers 204 for a delete and for a key that's already gone.
    return response.ok || response.status === 404 ? "deleted" : "failed";
  } catch {
    return "failed";
  }
}

export const deleteExternal = internalAction({
  args: { deletionId: v.id("workspaceDeletions") },
  returns: v.null(),
  handler: async (ctx, { deletionId }) => {
    const batch = await ctx.runQuery(internal.workspaceDeletion.externalBatch, { deletionId }) as ExternalItem[];
    const results: Array<{ id: string; outcome: Outcome }> = [];
    for (const item of batch) results.push({ id: item.id, outcome: await deleteObject(item) });
    const next = await ctx.runMutation(internal.workspaceDeletion.recordExternal, { deletionId, results }) as "more" | "done";
    // A batch where every object failed waits a minute before its next attempt.
    if (next === "more") await ctx.scheduler.runAfter(results.some((result) => result.outcome !== "failed") ? 0 : 60_000, internal.workspaceDeletionActions.deleteExternal, { deletionId });
    return null;
  },
});

type EmailContext = {
  recipients: string[]; workspaceName: string; purgeAfterISO: string; requestedByName?: string; canonicalOrigin?: string; demo: boolean;
};

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** Best effort: the "Deleted workspaces" list in the app is the durable notice. */
export const notify = internalAction({
  args: { deletionId: v.id("workspaceDeletions"), kind: v.union(v.literal("requested"), v.literal("reminder")) },
  returns: v.null(),
  handler: async (ctx, { deletionId, kind }) => {
    const context = await ctx.runQuery(internal.workspaceDeletion.emailContext, { deletionId }) as EmailContext | null;
    if (!context?.recipients.length) return null;
    if (!context.demo && !providers.email().live) return null;
    let siteUrls: string[] = [];
    try { siteUrls = resolveConvexAuthSiteUrls(process.env); } catch { siteUrls = []; }
    const link = siteUrls.length ? `\n\n${chooseLinkOrigin(context.canonicalOrigin, siteUrls)}/app` : "";
    const when = day(context.purgeAfterISO);
    const subject = kind === "reminder"
      ? `${context.workspaceName} will be deleted in ${DELETION_REMINDER_DAYS} days`
      : `${context.workspaceName} will be deleted on ${when}`;
    const opening = kind === "reminder"
      ? `${context.workspaceName} is still scheduled for deletion. On ${when} everything in it is deleted for good.`
      : `${context.requestedByName ?? "An Owner"} asked to delete the ${context.workspaceName} workspace on Societyer. Nobody can open it now, and on ${when} everything in it is deleted for good: its records, files and memberships.`;
    const text = `${opening}\n\nAn Owner can restore it before then: open Societyer, open the workspace menu and choose Restore under "Deleted workspaces".${link}\n\nYou get this email because you're an Owner or Admin of ${context.workspaceName}.`;
    for (const to of context.recipients) {
      try {
        await sendEmail({ to, subject, text, tag: `workspace-deletion-${kind}`, demo: context.demo });
      } catch {
        // One failed recipient doesn't stop the others.
      }
    }
    return null;
  },
});
