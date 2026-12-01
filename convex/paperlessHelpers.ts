// Paperless helpers that read the database. The pure import-bundle builders
// live in shared/paperless/importBundles.ts so browser-mode connections can
// stage the same import sessions; they are re-exported here for server code.

import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { unique, tagValue } from "../shared/paperless/importBundles";

export * from "../shared/paperless/importBundles";

export async function latestVersion(ctx: QueryCtx, documentId: Id<"documents">) {
  const rows = await ctx.db
    .query("documentVersions")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  return rows.sort((a, b) => b.version - a.version)[0] ?? null;
}

export async function fetchBlob(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not read stored file (${response.status}).`);
  }
  return await response.blob();
}

type UsageTagRow = Record<string, unknown>;

export async function inferUsageTags(ctx: QueryCtx, document: { _id: string; societyId: string }) {
  const societyId = document.societyId as Id<"societies">;
  const documentId = document._id;
  const tags: string[] = [];
  const society = await ctx.db.get(societyId);
  if (society?.constitutionDocId === documentId) tags.push("constitution");
  if (society?.bylawsDocId === documentId) tags.push("bylaws");
  if (society?.privacyPolicyDocId === documentId) tags.push("privacy-policy");

  await addTagsFromTable(ctx, "filings", societyId, (row) => {
    if (row.receiptDocumentId === documentId) return ["filing", `filing:${tagValue(String(row.kind ?? ""))}`, "filing-receipt"];
    if (row.stagedPacketDocumentId === documentId) return ["filing", `filing:${tagValue(String(row.kind ?? ""))}`, "filing-packet"];
    return [];
  }, tags);
  await addTagsFromTable(ctx, "financials", societyId, (row) =>
    row.statementsDocId === documentId ? ["financial-statement"] : [], tags);
  await addTagsFromTable(ctx, "grantReports", societyId, (row) =>
    row.documentId === documentId ? ["grant-report"] : [], tags);
  await addTagsFromTable(ctx, "grantTransactions", societyId, (row) =>
    row.documentId === documentId ? ["grant-transaction"] : [], tags);
  await addTagsFromTable(ctx, "pipaTrainings", societyId, (row) =>
    row.documentId === documentId ? ["pipa-training"] : [], tags);
  await addTagsFromTable(ctx, "auditorAppointments", societyId, (row) =>
    row.engagementLetterDocId === documentId ? ["auditor", "engagement-letter"] : [], tags);
  await addTagsFromTable(ctx, "courtOrders", societyId, (row) =>
    row.documentId === documentId ? ["court-order"] : [], tags);
  await addTagsFromTable(ctx, "inspections", societyId, (row) =>
    row.documentId === documentId ? ["records-inspection"] : [], tags);
  await addTagsFromTable(ctx, "elections", societyId, (row) =>
    row.evidenceDocumentId === documentId ? ["election", "election-evidence"] : [], tags);
  await addTagsFromTable(ctx, "volunteerScreenings", societyId, (row) => {
    if (row.consentDocumentId === documentId) return ["volunteer-screening", "screening-consent"];
    if (row.resultDocumentId === documentId) return ["volunteer-screening", "screening-result"];
    return [];
  }, tags);

  return unique(tags);
}

type UsageTagTable =
  | "filings" | "financials" | "grantReports" | "grantTransactions" | "pipaTrainings"
  | "auditorAppointments" | "courtOrders" | "inspections" | "elections" | "volunteerScreenings";

export async function addTagsFromTable(
  ctx: QueryCtx,
  table: UsageTagTable,
  societyId: Id<"societies">,
  mapTags: (row: UsageTagRow) => string[],
  output: string[],
) {
  const rows: UsageTagRow[] = await ctx.db
    .query(table)
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  for (const row of rows) output.push(...mapTags(row));
}
