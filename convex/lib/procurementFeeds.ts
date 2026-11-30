import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { isSocietyModuleEnabled } from "./moduleSettings";
import { validateWorkspaceProcurementReviewFolder } from "../../shared/procurementReview/paths";
import { procurementReaderChoices } from "../../shared/procurementReview/storage";

export const preferences = (ctx: QueryCtx, societyId: Id<"societies">) =>
  ctx.db.query("procurementReaderPreferences").withIndex("by_society", q => q.eq("societyId", societyId)).unique();

export const feedShare = (ctx: QueryCtx, owner: Id<"societies">, recipient: Id<"societies">) =>
  ctx.db.query("procurementFeedShares").withIndex("by_pair", q => q.eq("societyId", owner).eq("recipient", recipient)).unique();

/** Pin consent to the exact published folder and reader selected by its owner. */
export async function sharedFeed(ctx: QueryCtx, societyId: Id<"societies">, owner: Id<"societies">) {
  const share = await feedShare(ctx, owner, societyId);
  if (!share) return null;
  const society = await ctx.db.get(owner);
  if (!society || !isSocietyModuleEnabled(society, "procurementReview") ||
      society.integrationSettings?.procurementCatalogSource !== "service" ||
      society.integrationSettings.procurementReviewFolder !== share.folder) return null;
  const reader = (await preferences(ctx, owner))?.reader ?? "default";
  if (share.reader !== reader || !procurementReaderChoices(process.env, owner).some(option => option.id === reader)) return null;
  return { owner, name: society.name, folder: validateWorkspaceProcurementReviewFolder(owner, share.folder), reader };
}
