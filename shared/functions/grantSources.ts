/**
 * PORTABLE FUNCTIONS: the grant-sources domain (library + workspace reads, and
 * the manual candidate queue mutations).
 *
 * Reads/writes the `grantSources`, `grantSourceProfiles`, and
 * `grantOpportunityCandidates` tables via `ctx.db`, joined against the
 * dependency-free built-in source library. Each handler runs unchanged on hosted
 * Convex, the local Dexie runtime, and the convex-test oracle.
 *
 * The internal discovery recorder and network discovery action stay on Convex;
 * portable handlers use the shared permission and ownership checks.
 */

import { BUILT_IN_GRANT_SOURCE_PROFILES, BUILT_IN_GRANT_SOURCES } from "../grantSourceLibrary";
import { grantFundingAmount } from "../grantFundingAmount";
import { cleanText } from "./text";
import {
  getOwned,
  principalUserId,
  requireOwnedRow,
  requireRolePortable,
  requireSocietyMembership,
} from "./access";
import { requirePermissionPortable } from "./permissions";
import { assertValid, isIsoDate, validateGrantInput } from "../recordValidation";
import { normalizeModuleSettings } from "../../src/lib/modules";
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";

const BUILT_IN_SOURCES = BUILT_IN_GRANT_SOURCES;
const BUILT_IN_PROFILES = BUILT_IN_GRANT_SOURCE_PROFILES;

export async function libraryPortable(_ctx: PortableQueryCtx, _args: Record<string, never>) {
  return BUILT_IN_SOURCES.map((source) => ({
    ...source,
    builtIn: true,
    profile: BUILT_IN_PROFILES.find((profile) => profile.libraryKey === source.libraryKey),
  }));
}

export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [sources, profiles, candidates] = await Promise.all([
    ctx.db
      .query("grantSources")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("grantSourceProfiles")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("grantOpportunityCandidates")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
  ]);
  const profileBySource = new Map(profiles.map((profile: Record<string, any>) => [String(profile.sourceId), profile]));
  const candidateCountBySource = new Map<string, number>();
  for (const candidate of candidates) {
    if (!candidate.sourceId) continue;
    const key = String(candidate.sourceId);
    candidateCountBySource.set(key, (candidateCountBySource.get(key) ?? 0) + 1);
  }
  return sources
    .map((source: Record<string, any>) => ({
      ...source,
      builtIn: false,
      profile: profileBySource.get(String(source._id)),
      candidateCount: candidateCountBySource.get(String(source._id)) ?? 0,
    }))
    .sort((a: any, b: any) => `${a.status}:${a.name}`.localeCompare(`${b.status}:${b.name}`));
}

export async function listWithLibraryPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const installed = await ctx.db
    .query("grantSources")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const installedKeys = new Set(installed.map((source: Record<string, any>) => source.libraryKey).filter(Boolean));
  const installedByKey = new Map<string, any>(installed.map((source: Record<string, any>) => [source.libraryKey, source]));
  const libraryRows = BUILT_IN_SOURCES.map((source) => ({
    ...source,
    _id: installedByKey.get(source.libraryKey)?._id,
    builtIn: true,
    installed: installedKeys.has(source.libraryKey),
    profile: BUILT_IN_PROFILES.find((profile) => profile.libraryKey === source.libraryKey),
  }));
  return { library: libraryRows, workspace: installed };
}

export async function getSourcePortable(ctx: PortableQueryCtx, { sourceId }: { sourceId: string }) {
  const candidate = await ctx.db.get(sourceId, "grantSources");
  if (!candidate) return null;
  await requireSocietyMembership(ctx, String(candidate.societyId));
  const source = await getOwned(ctx, "grantSources", sourceId, String(candidate.societyId));
  if (!source) return null;
  const profile = (
    await ctx.db
      .query("grantSourceProfiles")
      .withIndex("by_source", (q: any) => q.eq("sourceId", sourceId))
      .collect()
  )[0];
  return { ...source, profile };
}

export async function candidatesPortable(
  ctx: PortableQueryCtx,
  { societyId, sourceId }: { societyId: string; sourceId?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  if (sourceId) await getOwned(ctx, "grantSources", sourceId, societyId);
  const rows = sourceId
    ? await ctx.db
        .query("grantOpportunityCandidates")
        .withIndex("by_source", (q) => q.eq("sourceId", sourceId))
        .collect()
    : await ctx.db
        .query("grantOpportunityCandidates")
        .withIndex("by_society", (q) => q.eq("societyId", societyId))
        .collect();
  const ownedRows = rows.filter((row: any) => row.societyId === societyId);
  const linkedIds = [...new Set(ownedRows.map((row) => cleanText(row.linkedGrantId)).filter((id): id is string => Boolean(id)))];
  const existingLinks = new Map(await Promise.all(linkedIds.map(async (id) => {
    const grant = await ctx.db.get(id, "grants");
    return [id, grant?.societyId === societyId] as const;
  })));
  return ownedRows
    // A removed grant can be added again explicitly. Never expose a foreign
    // link, even if an imported candidate carries an invalid association.
    .map((row) => row.linkedGrantId && !existingLinks.get(String(row.linkedGrantId)) ? { ...row, linkedGrantId: undefined } : row)
    .sort((a: any, b: any) => (a.applicationDueDate ?? "").localeCompare(b.applicationDueDate ?? ""));
}

// Manually add a grant opportunity to the review queue. The automated scraping
// engine (grantSourceProfiles) is a separate, larger effort; this lets a user
// populate and triage candidates by hand so the queue is functional today.
export async function createCandidatePortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    sourceId?: string;
    title: string;
    funder?: string;
    program?: string;
    opportunityUrl?: string;
    applicationDueDate?: string;
    amountText?: string;
    eligibilityText?: string;
    description?: string;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  if (args.sourceId) await getOwned(ctx, "grantSources", args.sourceId, args.societyId);
  const now = new Date().toISOString();
  return await ctx.db.insert("grantOpportunityCandidates", {
    societyId: args.societyId,
    sourceId: args.sourceId,
    title: args.title.trim(),
    funder: cleanText(args.funder),
    program: cleanText(args.program),
    opportunityUrl: cleanText(args.opportunityUrl),
    applicationDueDate: cleanText(args.applicationDueDate),
    amountText: cleanText(args.amountText),
    eligibilityText: cleanText(args.eligibilityText),
    description: cleanText(args.description),
    confidence: "high", // manual entry
    status: "New",
    sourceExternalIds: [],
    createdAtISO: now,
    updatedAtISO: now,
  });
}

export async function setCandidateStatusPortable(
  ctx: PortableMutationCtx,
  { candidateId, status }: { candidateId: string; status: string },
) {
  const candidate = await ctx.db.get(candidateId, "grantOpportunityCandidates");
  if (!candidate) throw new Error("grantOpportunityCandidates not found.");
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(
    ctx,
    "grantOpportunityCandidates",
    candidateId,
    String(candidate.societyId),
  );
  await ctx.db.patch(candidateId, { status, updatedAtISO: new Date().toISOString() });
  return candidateId;
}

/** A published maximum is not the amount this workspace intends to request.
 * Preserve the source wording in the dossier and leave budget decisions empty. */
export async function promoteCandidatePortable(
  ctx: PortableMutationCtx,
  { candidateId }: { candidateId: string },
): Promise<{ grantId: string; created: boolean }> {
  const candidate = await requireOwnedRow(ctx, "grantOpportunityCandidates", candidateId);
  const societyId = String(candidate.societyId);
  await requirePermissionPortable(ctx, societyId, "grants:write");
  const society = await ctx.db.get(societyId, "societies");
  if (!society || !normalizeModuleSettings({ modules: society.modules, disabledModules: society.disabledModules }).grants) throw new Error("Grants is disabled for this workspace.");

  // The candidate link is written in the same transaction as the grant. A
  // network retry returns the same grant without replacing later human edits.
  if (candidate.linkedGrantId) {
    const linked = await ctx.db.get(String(candidate.linkedGrantId), "grants");
    if (linked) {
      await getOwned(ctx, "grants", String(candidate.linkedGrantId), societyId);
      return { grantId: String(candidate.linkedGrantId), created: false };
    }
  }
  if (["Rejected", "Duplicate"].includes(String(candidate.status))) {
    throw new Error("Accept this opportunity before adding it to the pipeline.");
  }
  const source = candidate.sourceId
    ? await getOwned(ctx, "grantSources", String(candidate.sourceId), societyId)
    : undefined;
  const sourceLibraryKey = cleanText(candidate.sourceLibraryKey) ?? cleanText(source?.libraryKey);
  const now = new Date().toISOString();
  const textList = (values: unknown[]) => [...new Set(values.map(cleanText).filter((value): value is string => Boolean(value)))];
  const sourceExternalIds = textList([
    ...(Array.isArray(candidate.sourceExternalIds) ? candidate.sourceExternalIds : []),
    `grantCandidate:${candidateId}`,
    candidate.sourceKey ? `grantOpportunity:${candidate.sourceKey}` : undefined,
    sourceLibraryKey ? `grantSource:${sourceLibraryKey}` : undefined,
  ]);
  const dateOnly = (value: unknown) => {
    const date = cleanText(value);
    if (!date) return undefined;
    if (isIsoDate(date)) return date;
    // Keep the source's calendar date instead of converting its time zone.
    return /^\d{4}-\d{2}-\d{2}T/.test(date) && isIsoDate(date.slice(0, 10)) ? date.slice(0, 10) : undefined;
  };
  const registrationDueDate = dateOnly(candidate.registrationDueDate);
  const publishedFunding = grantFundingAmount({
    amountText: candidate.amountText, amountMinCents: candidate.amountMinCents,
    amountMaxCents: candidate.amountMaxCents, currency: candidate.currency,
  });
  const evidence = Array.isArray(candidate.sourceEvidence) ? candidate.sourceEvidence : [];
  const sourceNotes = textList([
    `Opportunity candidate: ${candidateId}. The candidate retains its source snapshot and evidence.`,
    source?.name ? `Source: ${source.name}` : undefined,
    sourceLibraryKey ? `Source library: ${sourceLibraryKey}` : undefined,
    candidate.sourcePublicationId ? `Publication: ${candidate.sourcePublicationId}` : undefined,
    candidate.sourceRevision ? `Source revision: ${candidate.sourceRevision}` : undefined,
    candidate.sourceObservedAtISO ? `Observed: ${candidate.sourceObservedAtISO}` : undefined,
    ...evidence.map((item: Record<string, unknown>) => item && typeof item === "object"
      ? textList([item.title, item.url, item.sha256 ? `SHA-256: ${item.sha256}` : undefined, item.quote]).join(" — ")
      : undefined),
  ]).join("\n");
  const payload = {
    societyId,
    title: cleanText(candidate.title) ?? "",
    funder: cleanText(candidate.funder) ?? "Funder not specified",
    program: cleanText(candidate.program),
    status: "Prospecting",
    opportunityType: cleanText(candidate.fundingType),
    opportunityUrl: cleanText(candidate.opportunityUrl),
    applicationDueDate: dateOnly(candidate.applicationDueDate),
    publicDescription: cleanText(candidate.description),
    confidence: cleanText(candidate.confidence),
    riskFlags: textList(Array.isArray(candidate.riskFlags) ? candidate.riskFlags : []),
    sourceExternalIds,
    sourceImportedAtISO: now,
    sourceNotes,
    keyFacts: textList([
      candidate.opportunityStatus ? `Opportunity status (source): ${candidate.opportunityStatus}` : undefined,
      publishedFunding ? `Published funding: ${publishedFunding}` : undefined,
      cleanText(candidate.currency) ? `Published funding currency: ${cleanText(candidate.currency)}` : undefined,
      candidate.eligibilityText ? `Eligibility: ${candidate.eligibilityText}` : undefined,
      candidate.applicationDueDate ? `Application deadline (source): ${candidate.applicationDueDate}` : undefined,
      candidate.registrationDueDate ? `Registration deadline (source): ${candidate.registrationDueDate}` : undefined,
      cleanText(candidate.rawSnapshot?.applicationDeadlineText) ? `Application deadline wording (source): ${cleanText(candidate.rawSnapshot.applicationDeadlineText)}` : undefined,
      cleanText(candidate.rawSnapshot?.registrationDeadlineText) ? `Registration deadline wording (source): ${cleanText(candidate.rawSnapshot.registrationDeadlineText)}` : undefined,
    ]),
    timelineEvents: registrationDueDate ? [{ label: "Registration deadline", date: registrationDueDate }] : undefined,
    createdAtISO: now,
    updatedAtISO: now,
  };
  assertValid(validateGrantInput(payload));
  const grantId = await ctx.db.insert("grants", payload);
  await ctx.db.patch(candidateId, { linkedGrantId: grantId, status: "Accepted", updatedAtISO: now });
  return { grantId, created: true };
}

export async function addFromLibraryPortable(
  ctx: PortableMutationCtx,
  { societyId, libraryKey, actingUserId }: { societyId: string; libraryKey: string; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId, societyId, required: "Director" });
  const createdByUserId = await principalUserId(ctx, societyId);
  const source = BUILT_IN_SOURCES.find((item) => item.libraryKey === libraryKey);
  if (!source) throw new Error("Grant source is not in the built-in library.");
  const profile = BUILT_IN_PROFILES.find((item) => item.libraryKey === libraryKey);
  const existing = await ctx.db
    .query("grantSources")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect()
    .then((rows: any[]) => rows.find((row) => row.libraryKey === libraryKey));
  const now = new Date().toISOString();
  const sourcePayload = {
    societyId,
    libraryKey: source.libraryKey,
    name: source.name,
    url: source.url,
    sourceType: source.sourceType,
    jurisdiction: source.jurisdiction,
    funderType: source.funderType,
    eligibilityTags: [...source.eligibilityTags],
    topicTags: [...source.topicTags],
    scrapeCadence: source.scrapeCadence,
    trustLevel: source.trustLevel,
    status: source.status,
    notes: source.notes,
    createdByUserId,
    updatedAtISO: now,
  };
  const sourceId = existing
    ? (await ctx.db.patch(existing._id, sourcePayload), existing._id)
    : await ctx.db.insert("grantSources", { ...sourcePayload, createdAtISO: now });

  if (profile) {
    const existingProfiles = await ctx.db
      .query("grantSourceProfiles")
      .withIndex("by_source", (q) => q.eq("sourceId", sourceId))
      .collect();
    const profilePayload = {
      societyId,
      sourceId,
      libraryKey,
      profileKind: profile.profileKind,
      listSelector: profile.listSelector,
      itemSelector: profile.itemSelector,
      detailUrlPattern: profile.detailUrlPattern,
      fieldMappings: profile.fieldMappings,
      detailFieldMappings: profile.detailFieldMappings,
      dateFormat: profile.dateFormat,
      currency: profile.currency,
      pagination: profile.pagination,
      requiresAuth: profile.requiresAuth,
      connectorId: profile.connectorId,
      notes: profile.notes,
      updatedAtISO: now,
    };
    if (existingProfiles[0]) {
      await ctx.db.patch(existingProfiles[0]._id, profilePayload);
    } else {
      await ctx.db.insert("grantSourceProfiles", { ...profilePayload, createdAtISO: now });
    }
  }
  return { sourceId, installed: !existing };
}
