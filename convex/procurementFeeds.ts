import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { requireEnabledModule } from "./lib/moduleSettings";
import { feedShare, preferences, sharedFeed } from "./lib/procurementFeeds";
import { procurementReaderChoices } from "../shared/procurementReview/storage";
import { catalogServiceConfiguration } from "./procurementCatalog";
import { validateWorkspaceProcurementReviewFolder } from "../shared/procurementReview/paths";

const option = v.object({ id: v.string(), label: v.string() });
export const settings = authorizedQuery("procurementFeeds:settings", query)({
  args: { societyId: v.id("societies") },
  returns: v.object({ reader: v.string(), feedOwner: v.union(v.id("societies"), v.null()), readers: v.array(option), feeds: v.array(option), recipients: v.array(option), canShare: v.boolean() }),
  handler: async (ctx, { societyId }) => {
    const society = await requireEnabledModule(ctx, societyId, "procurementReview");
    const saved = await preferences(ctx, societyId);
    const incoming = await ctx.db.query("procurementFeedShares").withIndex("by_recipient", q => q.eq("recipient", societyId)).collect();
    const outgoing = await ctx.db.query("procurementFeedShares").withIndex("by_pair", q => q.eq("societyId", societyId)).collect();
    const feeds: { id: string; label: string }[] = [];
    for (const share of incoming) {
      const feed = await sharedFeed(ctx, societyId, share.societyId);
      if (feed) feeds.push({ id: feed.owner, label: feed.name });
    }
    const recipients = await Promise.all(outgoing.map(async share => ({ id: share.recipient, label: (await ctx.db.get(share.recipient))?.name ?? share.recipient })));
    return { reader: saved?.reader ?? "default", feedOwner: saved?.feedOwner ?? null, readers: procurementReaderChoices(process.env, societyId), feeds, recipients, canShare: society.integrationSettings?.procurementCatalogSource === "service" };
  },
});

export const select = authorizedMutation("procurementFeeds:select", mutation)({
  args: { societyId: v.id("societies"), reader: v.optional(v.string()), feedOwner: v.union(v.id("societies"), v.null()) }, returns: v.null(),
  handler: async (ctx, { societyId, reader, feedOwner }) => {
    await requireEnabledModule(ctx, societyId, "procurementReview");
    const saved = await preferences(ctx, societyId);
    if (reader !== undefined && !procurementReaderChoices(process.env, societyId).some(choice => choice.id === reader)) throw new Error("Choose an available SharePoint connection.");
    if (feedOwner) {
      if (!await sharedFeed(ctx, societyId, feedOwner)) throw new Error("This feed is unavailable.");
      catalogServiceConfiguration(feedOwner);
    }
    const values = { reader: reader ?? saved?.reader ?? "default", feedOwner: feedOwner ?? undefined };
    if (saved) await ctx.db.patch(saved._id, values);
    else await ctx.db.insert("procurementReaderPreferences", { societyId, ...values });
    return null;
  },
});

export const share = authorizedMutation("procurementFeeds:share", mutation)({
  args: { societyId: v.id("societies"), recipient: v.id("societies"), enabled: v.boolean() }, returns: v.null(),
  handler: async (ctx, { societyId, recipient, enabled }) => {
    const society = await requireEnabledModule(ctx, societyId, "procurementReview");
    const prior = await feedShare(ctx, societyId, recipient);
    if (!enabled) {
      if (prior) await ctx.db.delete(prior._id);
      return null;
    }
    if (recipient === societyId || !await ctx.db.get(recipient)) throw new Error("Choose another workspace.");
    catalogServiceConfiguration(societyId);
    if (society.integrationSettings?.procurementCatalogSource !== "service") throw new Error("Activate your catalog service before sharing its feed.");
    const folder = validateWorkspaceProcurementReviewFolder(societyId, society.integrationSettings.procurementReviewFolder);
    const reader = (await preferences(ctx, societyId))?.reader ?? "default";
    if (prior) await ctx.db.patch(prior._id, { folder, reader });
    else await ctx.db.insert("procurementFeedShares", { societyId, recipient, folder, reader });
    return null;
  },
});
