/**
 * PORTABLE FUNCTIONS: the document catalog (findings D-04, D-12–D-16, D-21, A8).
 *
 *  - `documents:browse` — the Documents list. Every non-internal document the
 *    actor may open, whatever its category, as a light projection: no
 *    `content`/`sourcePayloadJson`, with provenance (source system, source
 *    date, SHA-256), review status, latest saved version, linked-record counts
 *    and duplicate/version markers computed once for the whole list (no
 *    per-row queries).
 *  - `documents:versionsFor` — the versions/duplicates panel for one document.
 *  - `documents:markDuplicate` / `clearDuplicate` / `mergeDuplicates` /
 *    `setVersionInfo` — a person's decisions about duplicates and versions.
 *
 * Runs unchanged on hosted Convex, the local runtime and the test oracle.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { documentReadPolicy, requireDocumentAccess } from "./documents";
import { canReadPayrollRecords, sourceEvidenceForReader } from "./payrollRecordAccess";
import { withheldInCameraDocument } from "../minutesPrivacy";
import {
  documentCategoryGroupKey,
  documentCategoryLabel,
  isInternalDocumentRecord,
  normalizeDocumentCategory,
} from "../documentCategories";
import { attachDocumentProvenance, documentProvenance, documentProvenanceCached, sourceSystemLabel } from "../documentProvenance";
import { readWorkspaceDocuments, workspaceDocumentQueries } from "./workspaceDocuments";
import { normalizeDocumentReviewStatus } from "../documentReviewStatus";
import {
  buildDocumentGroups,
  compareVersions,
  normalizeSourceVersionStatus,
  type DocumentGroupInfo,
  type VersionableDocument,
} from "../documentVersioning";

type Row = Record<string, any>;

/**
 * Visible, non-internal documents WITHOUT their `content`. Provenance (which is
 * parsed out of `content`) is attached per row from a memoized projection, so a
 * reactive re-run neither reloads nor re-parses unchanged documents' content.
 * In-camera material the reader may not see is a placeholder
 * (`inCameraWithheld`) with no provenance.
 */
async function visibleSocietyDocuments(ctx: PortableQueryCtx, societyId: string, withProvenance = true) {
  const [policy, docs, provenance] = await Promise.all([
    documentReadPolicy(ctx, societyId),
    readWorkspaceDocuments(ctx, societyId, ["content"]),
    withProvenance
      ? Promise.all(workspaceDocumentQueries(ctx, societyId).map((query) =>
        query.collectProjected("documentCatalog.provenance/v1", (doc: Row) => ({ id: String(doc._id), value: documentProvenance(doc) })))).then((pages) => pages.flat())
      : Promise.resolve([]),
  ]);
  const byId = new Map(provenance.map((entry) => [entry.id, entry.value]));
  return docs
    .filter((doc: Row) => policy.opens(doc))
    .map((doc: Row) => {
      if (policy.inCamera(doc)) return withheldInCameraDocument(doc);
      attachDocumentProvenance(doc, byId.get(String(doc._id)));
      return doc;
    });
}

/** Placeholders take no part in duplicate and version grouping, and carry no file or evidence details. */
const isWithheld = (doc: Row) => Boolean(doc.inCameraWithheld);

function latestVersionsByDocument(versions: Row[], societyId: string) {
  const latest = new Map<string, Row>();
  const counts = new Map<string, number>();
  for (const version of versions) {
    if (String(version.societyId) !== societyId) continue;
    const key = String(version.documentId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const current = latest.get(key);
    if (!current || Number(version.isCurrent) - Number(current.isCurrent) > 0 || (Number(version.isCurrent) === Number(current.isCurrent) && Number(version.version) > Number(current.version))) {
      latest.set(key, version);
    }
  }
  return { latest, counts };
}

function versionable(doc: Row, latestVersion?: Row): VersionableDocument {
  const provenance = documentProvenanceCached(doc);
  return {
    _id: String(doc._id),
    title: doc.title,
    fileName: doc.fileName ?? latestVersion?.fileName,
    createdAtISO: doc.createdAtISO,
    archivedAtISO: doc.archivedAtISO,
    sha256: provenance.sha256 ?? latestVersion?.sha256,
    externalIds: provenance.externalIds,
    versionGroupKey: doc.versionGroupKey,
    duplicateOfDocumentId: doc.duplicateOfDocumentId ? String(doc.duplicateOfDocumentId) : undefined,
    supersedesDocumentId: doc.supersedesDocumentId ? String(doc.supersedesDocumentId) : undefined,
    sourceVersionStatus: doc.sourceVersionStatus,
    sourceDate: provenance.sourceDate,
  };
}

function projectRow(doc: Row, extras: {
  group?: DocumentGroupInfo;
  latestVersion?: Row;
  versionFileCount?: number;
  evidence?: { total: number; linked: number; targets: Set<string> };
  materials?: number;
}) {
  const provenance = documentProvenanceCached(doc);
  const linkedRecordCount = (extras.evidence?.linked ?? 0) + (extras.materials ?? 0) + (doc.meetingId ? 1 : 0) + (doc.committeeId ? 1 : 0);
  return {
    _id: doc._id,
    _creationTime: doc._creationTime,
    societyId: doc.societyId,
    title: doc.title,
    category: doc.category,
    categoryKey: documentCategoryGroupKey(doc.category),
    categoryValue: normalizeDocumentCategory(doc.category),
    categoryLabel: documentCategoryLabel(doc.category),
    fileName: doc.fileName,
    mimeType: doc.mimeType,
    url: doc.url,
    externalReference: doc.externalReference,
    storageId: doc.storageId,
    fileSizeBytes: doc.fileSizeBytes ?? extras.latestVersion?.fileSizeBytes,
    retentionYears: doc.retentionYears,
    createdAtISO: doc.createdAtISO,
    lastOpenedAtISO: doc.lastOpenedAtISO,
    reviewStatus: normalizeDocumentReviewStatus(doc.reviewStatus),
    storedReviewStatus: doc.reviewStatus,
    librarySection: doc.librarySection,
    flaggedForDeletion: doc.flaggedForDeletion,
    archivedAtISO: doc.archivedAtISO,
    archivedReason: doc.archivedReason,
    committeeId: doc.committeeId,
    meetingId: doc.meetingId,
    importSessionId: doc.importSessionId ?? provenance.importSessionId,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    sourceExternalIds: provenance.externalIds,
    sourceSystem: provenance.sourceSystem,
    sourceSystemLabel: sourceSystemLabel(provenance.sourceSystem),
    sourceDate: provenance.sourceDate,
    sourcePath: provenance.sourcePath,
    sha256: provenance.sha256 ?? extras.latestVersion?.sha256,
    hasContent: provenance.contentKind !== "none",
    latestVersionId: extras.latestVersion?._id,
    latestVersionFileName: extras.latestVersion?.fileName,
    versionFileCount: extras.versionFileCount ?? 0,
    evidenceCount: extras.evidence?.total ?? 0,
    linkedRecordCount,
    linkedTargets: extras.evidence ? [...extras.evidence.targets].sort() : [],
    materialCount: extras.materials ?? 0,
    versionGroupKey: doc.versionGroupKey,
    supersedesDocumentId: doc.supersedesDocumentId,
    duplicateOfDocumentId: doc.duplicateOfDocumentId,
    sourceVersionStatus: extras.group?.sourceVersionStatus,
    sourceVersionStatusDetected: extras.group?.sourceVersionStatusDetected ?? false,
    duplicateCount: extras.group?.duplicateCount ?? 1,
    duplicateCanonicalId: extras.group?.canonicalId,
    isDuplicate: extras.group?.isDuplicate ?? false,
    duplicateReason: extras.group?.duplicateReason,
    versionKey: extras.group?.versionKey,
    versionCount: extras.group?.versionCount ?? 1,
    supersededById: extras.group?.supersededById,
    ...(doc.inCameraWithheld ? { inCameraWithheld: doc.inCameraWithheld } : {}),
  };
}

export async function browsePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [docs, versions, evidence, materials] = await Promise.all([
    visibleSocietyDocuments(ctx, societyId),
    ctx.db.query("documentVersions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("sourceEvidence").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("meetingMaterials").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const { latest, counts } = latestVersionsByDocument(versions, societyId);
  const evidenceByDoc = new Map<string, { total: number; linked: number; targets: Set<string> }>();
  for (const row of evidence) {
    if (!row.sourceDocumentId) continue;
    const key = String(row.sourceDocumentId);
    const entry = evidenceByDoc.get(key) ?? { total: 0, linked: 0, targets: new Set<string>() };
    entry.total += 1;
    if (row.targetId) {
      entry.linked += 1;
      if (row.targetTable) entry.targets.add(String(row.targetTable));
    }
    evidenceByDoc.set(key, entry);
  }
  const materialsByDoc = new Map<string, number>();
  for (const row of materials) materialsByDoc.set(String(row.documentId), (materialsByDoc.get(String(row.documentId)) ?? 0) + 1);
  const groups = buildDocumentGroups(docs.filter((doc: Row) => !isWithheld(doc)).map((doc: Row) => versionable(doc, latest.get(String(doc._id)))));
  const rows = docs
    .map((doc: Row) => projectRow(doc, isWithheld(doc) ? {} : {
      group: groups.get(String(doc._id)),
      latestVersion: latest.get(String(doc._id)),
      versionFileCount: counts.get(String(doc._id)),
      evidence: evidenceByDoc.get(String(doc._id)),
      materials: materialsByDoc.get(String(doc._id)),
    }))
    .sort((a, b) => String(b.createdAtISO ?? "").localeCompare(String(a.createdAtISO ?? "")) || String(a._id).localeCompare(String(b._id)));
  const duplicateSets = new Set(rows.filter((row) => row.duplicateCount > 1).map((row) => row.duplicateCanonicalId));
  const versionSets = new Set(rows.filter((row) => row.versionKey && row.versionCount > 1).map((row) => row.versionKey));
  return {
    rows,
    summary: {
      total: rows.length,
      needsReview: rows.filter((row) => row.reviewStatus === "needs_review" || row.reviewStatus === "in_review").length,
      duplicateCopies: rows.filter((row) => row.isDuplicate).length,
      duplicateSets: duplicateSets.size,
      versionGroups: versionSets.size,
    },
  };
}

/** Visible documents per canonical category, for "N documents" links on register pages. */
export async function categoryCountsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const counts: Record<string, number> = {};
  for (const doc of await visibleSocietyDocuments(ctx, societyId, false)) {
    if (doc.archivedAtISO) continue;
    const key = normalizeDocumentCategory(doc.category);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export async function versionsForPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const document = await requireDocumentAccess(ctx, id);
  const societyId = String(document.societyId);
  const [listed, versions] = await Promise.all([
    visibleSocietyDocuments(ctx, societyId),
    ctx.db.query("documentVersions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const docs = listed.filter((doc: Row) => !isWithheld(doc));
  const { latest } = latestVersionsByDocument(versions, societyId);
  const groups = buildDocumentGroups(docs.map((doc: Row) => versionable(doc, latest.get(String(doc._id)))));
  const self = groups.get(String(id));
  const byId = new Map(docs.map((doc: Row) => [String(doc._id), doc]));
  const item = (doc: Row) => {
    const group = groups.get(String(doc._id));
    const provenance = documentProvenanceCached(doc);
    return {
      _id: doc._id,
      title: doc.title,
      fileName: doc.fileName ?? latest.get(String(doc._id))?.fileName,
      category: doc.category,
      createdAtISO: doc.createdAtISO,
      archivedAtISO: doc.archivedAtISO,
      reviewStatus: normalizeDocumentReviewStatus(doc.reviewStatus),
      sourceDate: provenance.sourceDate,
      sha256: provenance.sha256 ?? latest.get(String(doc._id))?.sha256,
      sourceSystemLabel: sourceSystemLabel(provenance.sourceSystem),
      sourceVersionStatus: group?.sourceVersionStatus,
      sourceVersionStatusDetected: group?.sourceVersionStatusDetected ?? false,
      duplicateOfDocumentId: doc.duplicateOfDocumentId,
      supersedesDocumentId: doc.supersedesDocumentId,
      supersededById: group?.supersededById,
      isCanonical: group?.canonicalId === String(doc._id),
      isDuplicate: group?.isDuplicate ?? false,
      duplicateReason: group?.duplicateReason,
      current: String(doc._id) === String(id),
    };
  };
  const duplicates = self?.duplicateKey
    ? docs.filter((doc: Row) => groups.get(String(doc._id))?.duplicateKey === self.duplicateKey).map(item)
    : [];
  // One row per exact-duplicate set in the version list: its canonical copy.
  const versionMembers = self?.versionKey
    ? docs.filter((doc: Row) => {
      const group = groups.get(String(doc._id));
      if (group?.versionKey !== self.versionKey) return false;
      return !group?.isDuplicate || String(doc._id) === String(id);
    })
    : [];
  // The current document stands in for its own duplicate set.
  const selfCanonical = self?.canonicalId;
  if (self?.isDuplicate && selfCanonical) {
    const index = versionMembers.findIndex((doc: Row) => String(doc._id) === selfCanonical);
    if (index >= 0) versionMembers.splice(index, 1);
  }
  const linked = [document.supersedesDocumentId, self?.supersededById]
    .filter(Boolean)
    .map((linkedId) => byId.get(String(linkedId)))
    .filter((doc): doc is Row => Boolean(doc) && !versionMembers.some((member: Row) => String(member._id) === String(doc!._id)));
  const versionsList = [...versionMembers, ...linked].map(item).sort(compareVersions);
  return {
    document: item(document),
    duplicates: duplicates.sort((a, b) => Number(b.isCanonical) - Number(a.isCanonical) || String(a.createdAtISO ?? "").localeCompare(String(b.createdAtISO ?? ""))),
    versions: versionsList.length > 1 ? versionsList : [],
    versionKey: self?.versionKey,
    versionKeySource: self?.versionKeySource,
  };
}

/**
 * Source evidence that cites this document, with the target each row links
 * to (finding D-13): the detail page shows what the document feeds.
 */
export async function evidenceForPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const document = await requireDocumentAccess(ctx, id);
  const rows = await ctx.db.query("sourceEvidence").withIndex("by_source", (q) => q.eq("sourceDocumentId", id)).collect();
  const payrollRecords = await canReadPayrollRecords(ctx, String(document.societyId));
  const own = rows
    .filter((row: Row) => String(row.societyId) === String(document.societyId))
    .map((row: Row) => sourceEvidenceForReader(row, payrollRecords));
  const materials = (await ctx.db.query("meetingMaterials").withIndex("by_document", (q) => q.eq("documentId", id)).collect())
    .filter((row: Row) => String(row.societyId) === String(document.societyId));
  const meetingIds = [...new Set([document.meetingId, ...materials.map((row: Row) => row.meetingId)].filter(Boolean).map(String))];
  const meetings = ((await Promise.all(meetingIds.map((meetingId) => ctx.db.get(meetingId, "meetings")))) as Array<Row | null>)
    .filter((meeting): meeting is Row => Boolean(meeting) && String(meeting!.societyId) === String(document.societyId));
  return {
    evidence: own
      .sort((a: Row, b: Row) => String(b.createdAtISO ?? "").localeCompare(String(a.createdAtISO ?? "")))
      .slice(0, 100)
      .map((row: Row) => ({
        _id: row._id,
        evidenceKind: row.evidenceKind,
        targetTable: row.targetTable,
        targetId: row.targetId,
        status: row.status,
        summary: row.summary,
        sourceDate: row.sourceDate,
        accessLevel: row.accessLevel,
        excerpt: row.excerpt,
      })),
    evidenceTotal: own.length,
    meetings: meetings.map((meeting) => ({ _id: meeting._id, title: meeting.title, scheduledAt: meeting.scheduledAt, type: meeting.type })),
  };
}

async function ownedDocumentPair(ctx: PortableMutationCtx, id: string, otherId: string) {
  if (String(id) === String(otherId)) throw new Error("Choose a different document.");
  const candidate = await ctx.db.get(id, "documents");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("documents not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  const document: Row = await getOwned(ctx, "documents", id, candidate.societyId);
  const other: Row = await getOwned(ctx, "documents", otherId, candidate.societyId);
  await requireDocumentAccess(ctx, id);
  await requireDocumentAccess(ctx, otherId);
  if (isInternalDocumentRecord(document) || isInternalDocumentRecord(other)) throw new Error("documents not found.");
  return { document, other, societyId: candidate.societyId };
}

async function logDocumentActivity(ctx: PortableMutationCtx, societyId: string, documentId: string, action: string, summary: string) {
  const actor = await requireSocietyMembership(ctx, societyId);
  await ctx.db.insert("activity", {
    societyId,
    actor: actor.displayName ?? "You",
    entityType: "document",
    subjectId: documentId,
    entityId: documentId,
    action,
    summary,
    createdAtISO: new Date().toISOString(),
  });
}

export async function markDuplicatePortable(
  ctx: PortableMutationCtx,
  { id, duplicateOfDocumentId }: { id: string; duplicateOfDocumentId: string },
) {
  const { document, other, societyId } = await ownedDocumentPair(ctx, id, duplicateOfDocumentId);
  // Follow the target's chain: marking A as a copy of B when B is (eventually)
  // a copy of A would leave no canonical document.
  const seen = new Set<string>([String(id)]);
  let cursor: Row | null = other;
  while (cursor?.duplicateOfDocumentId) {
    const next: string = String(cursor.duplicateOfDocumentId);
    if (seen.has(next)) throw new Error(`"${other.title}" is already marked as a copy of this document.`);
    seen.add(next);
    cursor = await ctx.db.get(next, "documents");
  }
  await ctx.db.patch(id, { duplicateOfDocumentId: duplicateOfDocumentId });
  await logDocumentActivity(ctx, societyId, id, "document-duplicate", `Marked ${document.title} as a duplicate of ${other.title}`);
  return id;
}

export async function clearDuplicatePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const candidate = await ctx.db.get(id, "documents");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("documents not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  const document = await getOwned(ctx, "documents", id, candidate.societyId);
  await requireDocumentAccess(ctx, id);
  if (!document.duplicateOfDocumentId) return id;
  await ctx.db.patch(id, { duplicateOfDocumentId: undefined });
  await logDocumentActivity(ctx, candidate.societyId, id, "document-duplicate", `Cleared the duplicate mark on ${document.title}`);
  return id;
}

export async function setVersionInfoPortable(
  ctx: PortableMutationCtx,
  args: { id: string; versionGroupKey?: string | null; supersedesDocumentId?: string | null; sourceVersionStatus?: string | null },
) {
  const candidate = await ctx.db.get(args.id, "documents");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("documents not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  const document = await getOwned(ctx, "documents", args.id, candidate.societyId);
  await requireDocumentAccess(ctx, args.id);
  const patch: Row = {};
  if (args.versionGroupKey !== undefined) {
    const key = String(args.versionGroupKey ?? "").replace(/\s+/g, " ").trim();
    if (key.length > 160) throw new Error("Keep the version group name under 160 characters.");
    patch.versionGroupKey = key || undefined;
  }
  if (args.supersedesDocumentId !== undefined) {
    if (args.supersedesDocumentId) {
      if (String(args.supersedesDocumentId) === String(args.id)) throw new Error("A document cannot supersede itself.");
      await getOwned(ctx, "documents", args.supersedesDocumentId, candidate.societyId);
      await requireDocumentAccess(ctx, args.supersedesDocumentId);
    }
    patch.supersedesDocumentId = args.supersedesDocumentId || undefined;
  }
  if (args.sourceVersionStatus !== undefined) {
    if (args.sourceVersionStatus) {
      const status = normalizeSourceVersionStatus(args.sourceVersionStatus);
      if (!status) throw new Error("Choose draft, final, approved, signed or revised.");
      patch.sourceVersionStatus = status;
    } else {
      patch.sourceVersionStatus = undefined;
    }
  }
  if (!Object.keys(patch).length) return args.id;
  await ctx.db.patch(args.id, patch);
  await logDocumentActivity(ctx, candidate.societyId, args.id, "document-version", `Updated version details for ${document.title}`);
  return args.id;
}

/**
 * Merge exact duplicates into one kept document: tags and source ids are
 * combined, missing file details are filled in, meeting materials and source
 * evidence are re-pointed, and each copy is archived with a duplicate link (so
 * nothing is deleted and the merge can be reviewed).
 */
export async function mergeDuplicatesPortable(
  ctx: PortableMutationCtx,
  { keepId, duplicateIds }: { keepId: string; duplicateIds: string[] },
) {
  const ids = [...new Set(duplicateIds.map(String))].filter((id) => id !== String(keepId));
  if (!ids.length) throw new Error("Choose at least one copy to merge.");
  if (ids.length > 50) throw new Error("Merge at most 50 copies at a time.");
  const pairs: Array<{ document: Row; other: Row; societyId: string }> = [];
  for (const id of ids) pairs.push(await ownedDocumentPair(ctx, keepId, id));
  const keep = pairs[0].document;
  if (keep.externalReference || pairs.some(({ other }) => other.externalReference)) {
    throw new Error("Unlink external originals before merging document records.");
  }
  const societyId = pairs[0].societyId;
  const tags = new Set<string>((keep.tags ?? []).map(String));
  const tagKeys = new Set([...tags].map((tag) => tag.toLowerCase()));
  const patch: Row = {};
  let repointed = 0;
  const [materials, evidence] = await Promise.all([
    ctx.db.query("meetingMaterials").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("sourceEvidence").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const keepMaterialMeetings = new Set(materials.filter((row: Row) => String(row.documentId) === String(keepId)).map((row: Row) => String(row.meetingId)));
  for (const { other } of pairs) {
    for (const tag of other.tags ?? []) {
      const key = String(tag).toLowerCase();
      if (!tagKeys.has(key)) { tagKeys.add(key); tags.add(String(tag)); }
    }
    for (const field of ["fileName", "mimeType", "fileSizeBytes", "url", "meetingId", "committeeId", "agendaItemId"]) {
      if (keep[field] == null && patch[field] == null && other[field] != null) patch[field] = other[field];
    }
    for (const row of materials) {
      if (String(row.documentId) !== String(other._id)) continue;
      if (keepMaterialMeetings.has(String(row.meetingId))) continue;
      await ctx.db.patch(row._id, { documentId: keepId });
      keepMaterialMeetings.add(String(row.meetingId));
      repointed += 1;
    }
    for (const row of evidence) {
      if (String(row.sourceDocumentId ?? "") !== String(other._id)) continue;
      await ctx.db.patch(row._id, { sourceDocumentId: keepId });
      repointed += 1;
    }
    await ctx.db.patch(other._id, {
      duplicateOfDocumentId: keepId,
      archivedAtISO: other.archivedAtISO ?? new Date().toISOString(),
      archivedReason: `Merged into "${keep.title}" as a duplicate copy.`,
      flaggedForDeletion: false,
    });
  }
  const sourceIds = new Set<string>([...(keep.sourceExternalIds ?? []), ...pairs.flatMap(({ other }) => other.sourceExternalIds ?? [])].map(String));
  if (sourceIds.size) patch.sourceExternalIds = [...sourceIds];
  patch.tags = [...tags];
  await ctx.db.patch(keepId, patch);
  await logDocumentActivity(ctx, societyId, keepId, "document-merge", `Merged ${ids.length} duplicate cop${ids.length === 1 ? "y" : "ies"} into ${keep.title}`);
  return { merged: ids.length, repointed };
}
