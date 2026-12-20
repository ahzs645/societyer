import { requirePermissionPortable } from "./permissions";
import { meetingRecordKind } from "../meetingRecordKind";
import { publicDocumentAccessPredicate } from "./documents";
/**
 * PORTABLE FUNCTIONS: the transparency domain
 * (listPublications / upsertPublication / removePublication).
 *
 * Reads and writes the `publications` table over `ctx.db`; role gating goes
 * through `requireRolePortable`. Each handler runs unchanged on hosted Convex,
 * the local Dexie runtime, and the convex-test oracle.
 *
 * `publicCenter` resolves published-document download URLs: a `rustfs`/`demo`
 * provider key through the portable signer, a Convex `_storage` id through the
 * injected `ctx.capabilities.storage`.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import {
  getOwned,
  requireOwnedRow,
  principalUserId,
  requireRolePortable,
  requireSocietyMembership,
} from "./access";
import { createDownloadUrl } from "../storage/signedUrl";
import { normalizeModuleSettings, type ModuleKey } from "../../src/lib/modules";
import { isDeletionPending } from "../workspaceDeletionLock";

function isSocietyModuleEnabled(society: any, key: ModuleKey) {
  return normalizeModuleSettings(society)[key];
}

export async function listPublicationsPortable(
  ctx: PortableQueryCtx,
  { societyId }: { societyId: string },
): Promise<any[]> {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("publications")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
}

export async function upsertPublicationPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    title: string;
    summary?: string;
    category: string;
    minutesCopy?: { minutesId: string; revision: number; approvedAt: string; layout: string; text: string };
    documentId?: string;
    url?: string;
    publishedAtISO?: string;
    status: string;
    reviewStatus?: string;
    approvedByUserId?: string;
    approvedAtISO?: string;
    featured?: boolean;
    actingUserId?: string;
  },
): Promise<any> {
  await requireSocietyMembership(ctx, args.societyId);
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  if (!String(args.title ?? "").trim()) throw new Error("A publication needs a title.");
  const previous = args.id ? await getOwned(ctx, "publications", args.id, args.societyId) : undefined;
  const copy = previous?.minutesCopy ?? args.minutesCopy;
  if (args.minutesCopy && (args.id || args.status !== "Draft" || args.reviewStatus !== "Draft")) {
    throw new Error("Create a separate draft for each public copy.");
  }
  if (copy) {
    await requirePermissionPortable(ctx, args.societyId, "settings:write");
    if (args.documentId || args.url || args.category !== "Minutes") throw new Error("A reviewed minutes copy cannot be combined with another source.");
    if (!copy.text.trim() || new TextEncoder().encode(copy.text).length > 400000) throw new Error("Use the downloadable copy for this record.");
    if (!previous || args.status === "Published") {
      await requirePermissionPortable(ctx, args.societyId, "minutes:read");
      await requirePermissionPortable(ctx, args.societyId, "exports:download");
      const source = await getOwned(ctx, "minutes", copy.minutesId, args.societyId);
      const meeting = await getOwned(ctx, "meetings", source.meetingId, args.societyId);
      if (!source.approvedAt || !source.adoptedSnapshot || source.approvedAt !== copy.approvedAt ||
        (source.adoptedRevision ?? 1) !== copy.revision || meetingRecordKind({ recordKind: meeting.recordKind }) !== "minutes") {
        throw new Error("The approved minutes changed. Prepare a new copy from the meeting.");
      }
    }
    if (args.status === "Published") {
      args.approvedByUserId = await principalUserId(ctx, args.societyId);
      args.approvedAtISO = new Date().toISOString();
    }
  }
  if (args.documentId) {
    await getOwned(ctx, "documents", args.documentId, args.societyId);
  }
  const approvedByUserId = args.approvedByUserId
    ? await principalUserId(ctx, args.societyId)
    : undefined;
  if (args.approvedByUserId && args.approvedByUserId !== approvedByUserId) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  const { id, actingUserId, approvedByUserId: clientApprovedByUserId, ...rest } = args;
  void clientApprovedByUserId;
  const approvalFields = approvedByUserId ? { approvedByUserId } : {};
  if (rest.status === "Published" && rest.reviewStatus !== "Approved") {
    throw new Error("Publication must be reviewed and approved before it goes live.");
  }
  if (id) {
    await ctx.db.patch(id, { ...rest, ...approvalFields });
    return id;
  }
  const payload: any = {
    ...rest,
    ...approvalFields,
    createdAtISO: new Date().toISOString(),
  };
  return await ctx.db.insert("publications", {
    ...payload,
  });
}

export async function removePublicationPortable(
  ctx: PortableMutationCtx,
  { id, actingUserId }: { id: string; actingUserId?: string },
): Promise<void> {
  const authorizedRow = await requireOwnedRow(ctx, "publications", id);
  const societyId = String(authorizedRow.societyId);
  await requireRolePortable(ctx, {
    actingUserId,
    societyId,
    required: "Director",
  });
  await ctx.db.delete(id);
}

export async function publicCenterPortable(
  ctx: PortableQueryCtx,
  { slug }: { slug?: string },
): Promise<any> {
  if (!slug) return null;
  const society =
    (await ctx.db
      .query("societies")
      .withIndex("by_public_slug", (q) => q.eq("publicSlug", slug))
      .first()) ?? null;
  if (
    !society ||
    isDeletionPending(society) ||
    !society.publicTransparencyEnabled ||
    !isSocietyModuleEnabled(society, "transparency")
  ) {
    return null;
  }

  const [directors, publications, documents, grants] = await Promise.all([
    society.publicShowBoard
      ? ctx.db
          .query("directors")
          .withIndex("by_society", (q) => q.eq("societyId", society._id))
          .collect()
      : [],
    ctx.db
      .query("publications")
      .withIndex("by_society", (q) => q.eq("societyId", society._id))
      .collect(),
    ctx.db
      .query("documents")
      .withIndex("by_society", (q) => q.eq("societyId", society._id))
      .collect(),
    ctx.db
      .query("grants")
      .withIndex("by_society", (q) => q.eq("societyId", society._id))
      .collect(),
  ]);

  const documentById = new Map(
    documents.map((document: any) => [String(document._id), document]),
  );
  const allowsDocument = await publicDocumentAccessPredicate(ctx, String(society._id));
  const publishedRows = await Promise.all(
    publications
      .filter((publication: any) => {
        if (publication.status !== "Published" || publication.reviewStatus !== "Approved") return false;
        if (publication.documentId && !allowsDocument(documentById.get(String(publication.documentId)))) return false;
        if (!society.publicShowBylaws && publication.category === "Bylaws") {
          return false;
        }
        if (
          !society.publicShowFinancials &&
          ["AnnualReport", "FinancialSummary"].includes(publication.category)
        ) {
          return false;
        }
        return true;
      })
      .map(async (publication: any) => {
        const document = publication.documentId
          ? documentById.get(String(publication.documentId))
          : null;
        const downloadUrl = document
          ? await publicDocumentDownloadUrl(ctx, document)
          : undefined;
        // The public reader gets only the reviewed text, never workspace links or reviewer IDs.
        const { minutesCopy, approvedByUserId, ...publicFields } = publication;
        return {
          ...publicFields,
          ...(minutesCopy ? { minutesText: minutesCopy.text, minutesRevision: minutesCopy.revision } : {}),
          documentTitle: document?.title,
          fileName: document?.fileName,
          downloadUrl,
        };
      }),
  );

  return {
    society: {
      _id: society._id,
      name: society.name,
      publicSlug: society.publicSlug,
      publicSummary: society.publicSummary,
      publicContactEmail: society.publicContactEmail ?? society.privacyOfficerEmail,
      publicTransparencyEnabled: society.publicTransparencyEnabled ?? false,
      publicShowBoard: society.publicShowBoard ?? true,
      publicShowBylaws: society.publicShowBylaws ?? true,
      publicShowFinancials: society.publicShowFinancials ?? true,
      publicVolunteerIntakeEnabled: society.publicVolunteerIntakeEnabled ?? false,
      publicGrantIntakeEnabled: society.publicGrantIntakeEnabled ?? false,
      purposes: society.purposes,
      incorporationNumber: society.incorporationNumber,
      volunteerApplyPath: society.publicSlug
        && society.publicVolunteerIntakeEnabled
        && isSocietyModuleEnabled(society, "volunteers")
        ? `/public/${society.publicSlug}/volunteer-apply`
        : undefined,
      grantApplyPath:
        society.publicSlug &&
        society.publicGrantIntakeEnabled &&
        isSocietyModuleEnabled(society, "grants") &&
        grants.some((grant) => grant.allowPublicApplications)
          ? `/public/${society.publicSlug}/grant-apply`
          : undefined,
    },
    directors: (directors ?? [])
      .filter((director: any) => director.status === "Active")
      .map((director: any) => ({
        _id: director._id,
        name: `${director.firstName} ${director.lastName}`,
        position: director.position,
      })),
    publications: publishedRows.sort((a, b) => {
      if (Number(b.featured ?? false) !== Number(a.featured ?? false)) {
        return Number(b.featured ?? false) - Number(a.featured ?? false);
      }
      return (b.publishedAtISO ?? b.createdAtISO).localeCompare(
        a.publishedAtISO ?? a.createdAtISO,
      );
    }),
  };
}

async function publicDocumentDownloadUrl(ctx: PortableQueryCtx, document: any) {
  const versions = await ctx.db
    .query("documentVersions")
    .withIndex("by_document", (q: any) => q.eq("documentId", document._id))
    .collect();
  const current = versions
    .filter((version: any) => version.isCurrent)
    .sort((a: any, b: any) => b.version - a.version)[0] ?? null;
  if (current) {
    if (current.storageProvider !== "demo" && current.storageProvider !== "rustfs" && current.storageProvider !== "r2") {
      return undefined;
    }
    return await createDownloadUrl({
      provider: current.storageProvider,
      key: current.storageKey,
    });
  }
  return document.storageId
    ? (await ctx.capabilities.storage.getDownloadUrl({ storageKey: String(document.storageId) })).url
    : undefined;
}
