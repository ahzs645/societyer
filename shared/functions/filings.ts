import { recycle } from "./recycleBin";
/**
 * PORTABLE FUNCTIONS: the filings domain
 * (get / list / guidance / create / markFiled / update /
 *  importBcRegistryHistory / remove).
 *
 * Reads/writes the `filings` table (plus an `activity` audit row) over
 * `ctx.db`. Each handler runs unchanged on hosted Convex, the local Dexie
 * runtime, and the convex-test oracle.
 *
 * NOTE: `markFiled` lives in the static PENDING ledger but is pure-ctx.db, so it
 * is ported here alongside the rest of the domain.
 */

import { parseComplianceDate } from "../corporationSettings";
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requireDocumentAccess } from "./documents";
import { requirePermissionPortable } from "./permissions";
import { filingKindDefinition } from "../jurisdictionWorkspace";
import { getOwned, requireOwnedRow, principalUserId, requireSocietyMembership } from "./access";

/** These are user-recorded filing facts, never registry verification. */
export function validateFiledFacts(record: Record<string, any>) {
  if (record.reportingYear !== undefined && (!Number.isInteger(record.reportingYear) || record.reportingYear < 1 || record.reportingYear > 9999)) throw new Error("Reporting year must be a four-digit calendar year.");
  if (record.reportingPeriodEnd !== undefined && !parseComplianceDate(record.reportingPeriodEnd)) throw new Error("Reporting period end must be a valid date.");
  if (record.reportingYear !== undefined && record.reportingPeriodEnd && record.reportingYear !== Number(record.reportingPeriodEnd.slice(0, 4))) throw new Error("Reporting year and period-end year must agree.");
  if (record.status !== "Filed") return;
  // An Ontario return reports one actual taxation year; a calendar year alone
  // cannot identify it when the taxation year does not end on December 31.
  if (record.kind === "OntarioAnnualReturn" && !record.reportingPeriodEnd) {
    throw new Error("An Ontario annual return must identify the taxation-year end it reports before it is marked filed.");
  }
  const date = record.filedAt;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date
    || date > new Date().toISOString().slice(0, 10) || !record.submissionMethod?.trim()) {
    throw new Error("A valid filed date and submission method are required.");
  }
  if (!record.confirmationNumber?.trim() && !record.receiptDocumentId
    && !record.stagedPacketDocumentId && !record.evidenceNotes?.trim()) {
    throw new Error("Add a confirmation number, evidence document, packet, or evidence note before marking filed.");
  }
  if (record.feePaidCents !== undefined && (!Number.isSafeInteger(record.feePaidCents) || record.feePaidCents < 0)) {
    throw new Error("The filing fee must be a nonnegative whole number of cents.");
  }
}

async function readableEvidence(ctx: PortableQueryCtx, documentId: string, societyId: string) {
  await requirePermissionPortable(ctx, societyId, "documents:read");
  await getOwned(ctx, "documents", documentId, societyId);
  await requireDocumentAccess(ctx, documentId);
}

function filingDefaults(kind: string, jurisdictionCode?: string | null) {
  const definition = filingKindDefinition(kind, jurisdictionCode);
  return { registryUrl: definition.registryUrl, checklist: definition.checklist };
}

async function jurisdictionCodeForSociety(ctx: PortableQueryCtx | PortableMutationCtx, societyId: any) {
  const society = await ctx.db.get(societyId);
  return society?.jurisdictionCode ?? null;
}

export async function getPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  return requireOwnedRow(ctx, "filings", id);
}

export async function listPortable(ctx: PortableQueryCtx, { societyId, dueThrough }: { societyId: string; dueThrough?: string }) {
  await requireSocietyMembership(ctx, societyId);
  return ctx.db
    .query("filings")
    .withIndex("by_society_due", (q) => {
      const range = q.eq("societyId", societyId);
      return dueThrough ? range.lte("dueDate", dueThrough + "\uffff") : range;
    })
    .order("asc")
    .collect();
}

export async function guidancePortable(
  _ctx: PortableQueryCtx,
  { kind, jurisdictionCode }: { kind: string; jurisdictionCode?: string },
) {
  return filingDefaults(kind, jurisdictionCode);
}

export async function createPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    kind: string;
    jurisdictionCode?: string;
    contextKind?: string;
    sourceRegistrationId?: string;
    periodLabel?: string;
    reportingYear?: number;
    reportingPeriodEnd?: string;
    dueDate: string;
    status: string;
    submissionMethod?: string;
    submittedByUserId?: string;
    submissionChecklist?: string[];
    registryUrl?: string;
    notes?: string;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const submittedByUserId = args.submittedByUserId
    ? await principalUserId(ctx, args.societyId)
    : undefined;
  if (args.submittedByUserId && args.submittedByUserId !== submittedByUserId) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  validateFiledFacts(args);
  const defaults = filingDefaults(
    args.kind,
    args.jurisdictionCode ?? await jurisdictionCodeForSociety(ctx, args.societyId),
  );
  return await ctx.db.insert("filings", {
    ...args,
    submittedByUserId,
    registryUrl: args.registryUrl ?? defaults.registryUrl,
    submissionChecklist: args.submissionChecklist ?? defaults.checklist,
  });
}

export async function markFiledPortable(
  ctx: PortableMutationCtx,
  { id, ...rest }: {
    id: string;
    filedAt: string;
    reportingYear?: number;
    reportingPeriodEnd?: string;
    submissionMethod?: string;
    submittedByUserId?: string;
    confirmationNumber?: string;
    feePaidCents?: number;
    receiptDocumentId?: string;
    stagedPacketDocumentId?: string;
    evidenceNotes?: string;
    attestedByUserId?: string;
    submissionChecklist?: string[];
  },
) {
  const existing = await requireOwnedRow(ctx, "filings", id);
  const societyId = String(existing.societyId);
  if (rest.receiptDocumentId) {
    await readableEvidence(ctx, rest.receiptDocumentId, societyId);
  }
  if (rest.stagedPacketDocumentId) {
    await readableEvidence(ctx, rest.stagedPacketDocumentId, societyId);
  }
  const submittedByUserId = rest.submittedByUserId
    ? await principalUserId(ctx, societyId)
    : undefined;
  const attestedByUserId = rest.attestedByUserId
    ? await principalUserId(ctx, societyId)
    : undefined;
  if (
    (rest.submittedByUserId && rest.submittedByUserId !== submittedByUserId) ||
    (rest.attestedByUserId && rest.attestedByUserId !== attestedByUserId)
  ) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  const {
    submittedByUserId: clientSubmittedByUserId,
    attestedByUserId: clientAttestedByUserId,
    ...safeRest
  } = rest;
  void clientSubmittedByUserId;
  void clientAttestedByUserId;
  const jurisdictionCode = await jurisdictionCodeForSociety(ctx, societyId);
  const filedFacts = { ...existing, ...rest, status: "Filed" };
  validateFiledFacts(filedFacts);
  for (const documentId of [filedFacts.receiptDocumentId, filedFacts.stagedPacketDocumentId]) {
    if (documentId) await readableEvidence(ctx, documentId, societyId);
  }
  await ctx.db.patch(id, {
    ...safeRest,
    ...(submittedByUserId ? { submittedByUserId } : {}),
    ...(attestedByUserId ? { attestedByUserId } : {}),
    registryUrl: existing.registryUrl ?? filingDefaults(existing.kind, jurisdictionCode).registryUrl,
    submissionChecklist:
      safeRest.submissionChecklist ??
      existing.submissionChecklist ??
      filingDefaults(existing.kind, jurisdictionCode).checklist,
    attestedAtISO: attestedByUserId ? new Date().toISOString() : existing.attestedAtISO,
    status: "Filed",
  });
}

export async function updatePortable(
  ctx: PortableMutationCtx,
  { id, patch }: {
    id: string;
    patch: {
      kind?: string;
      jurisdictionCode?: string;
      contextKind?: string;
      sourceRegistrationId?: string;
      periodLabel?: string;
      reportingYear?: number;
      reportingPeriodEnd?: string;
      dueDate?: string;
      status?: string;
      filedAt?: string;
      confirmationNumber?: string;
      feePaidCents?: number;
      submissionMethod?: string;
      submittedByUserId?: string;
      receiptDocumentId?: string;
      stagedPacketDocumentId?: string;
      sourceDocumentIds?: string[];
      submissionChecklist?: string[];
      registryUrl?: string;
      evidenceNotes?: string;
      attestedByUserId?: string;
      attestedAtISO?: string;
      sourceExternalIds?: string[];
      sourcePayloadJson?: string;
      notes?: string;
    };
  },
) {
  const existing = await requireOwnedRow(ctx, "filings", id);
  const societyId = String(existing.societyId);
  if (patch.receiptDocumentId) {
    await readableEvidence(ctx, patch.receiptDocumentId, societyId);
  }
  if (patch.stagedPacketDocumentId) {
    await readableEvidence(ctx, patch.stagedPacketDocumentId, societyId);
  }
  for (const documentId of patch.sourceDocumentIds ?? []) {
    await readableEvidence(ctx, documentId, societyId);
  }
  const submittedByUserId = patch.submittedByUserId
    ? await principalUserId(ctx, societyId)
    : undefined;
  const attestedByUserId = patch.attestedByUserId
    ? await principalUserId(ctx, societyId)
    : undefined;
  if (
    (patch.submittedByUserId && patch.submittedByUserId !== submittedByUserId) ||
    (patch.attestedByUserId && patch.attestedByUserId !== attestedByUserId)
  ) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  const {
    submittedByUserId: clientSubmittedByUserId,
    attestedByUserId: clientAttestedByUserId,
    ...safePatch
  } = patch;
  void clientSubmittedByUserId;
  void clientAttestedByUserId;
  const nextFacts = { ...existing, ...safePatch };
  validateFiledFacts(nextFacts);
  if (nextFacts.status === "Filed") {
    for (const documentId of [nextFacts.receiptDocumentId, nextFacts.stagedPacketDocumentId]) {
      if (documentId) await readableEvidence(ctx, documentId, societyId);
    }
  }
  const defaults = filingDefaults(
    safePatch.kind ?? existing.kind,
    safePatch.jurisdictionCode ?? existing.jurisdictionCode ?? await jurisdictionCodeForSociety(ctx, societyId),
  );
  await ctx.db.patch(id, {
    ...safePatch, recoveryReviewPending:undefined,
    ...(submittedByUserId ? { submittedByUserId } : {}),
    ...(attestedByUserId ? { attestedByUserId } : {}),
    registryUrl: safePatch.registryUrl ?? existing.registryUrl ?? defaults.registryUrl,
    submissionChecklist:
      safePatch.submissionChecklist ??
      existing.submissionChecklist ??
      defaults.checklist,
  });
}

export async function importBcRegistryHistoryPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    records: Array<{
      kind: string;
      jurisdictionCode?: string;
      contextKind?: string;
      sourceRegistrationId?: string;
      periodLabel?: string;
      reportingYear?: number;
      reportingPeriodEnd?: string;
      dueDate: string;
      filedAt?: string;
      submissionMethod?: string;
      confirmationNumber?: string;
      feePaidCents?: number;
      receiptDocumentId?: string;
      stagedPacketDocumentId?: string;
      sourceDocumentIds?: string[];
      submissionChecklist?: string[];
      registryUrl?: string;
      evidenceNotes?: string;
      sourceExternalIds: string[];
      sourcePayloadJson?: string;
      status: string;
      notes?: string;
    }>;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  for (const record of args.records) {
    validateFiledFacts(record);
    for (const documentId of [record.receiptDocumentId, record.stagedPacketDocumentId, ...(record.sourceDocumentIds ?? [])]) {
      if (documentId) await readableEvidence(ctx, documentId, args.societyId);
    }
  }
  const existing = await ctx.db
    .query("filings")
    .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
    .collect();
  let inserted = 0;
  let updated = 0;
  const ids: any[] = [];
  const nowISO = new Date().toISOString();
  const claimed = new Set<string>();

  for (const record of args.records) {
    if (record.receiptDocumentId) {
      await getOwned(ctx, "documents", record.receiptDocumentId, args.societyId);
    }
    if (record.stagedPacketDocumentId) {
      await getOwned(ctx, "documents", record.stagedPacketDocumentId, args.societyId);
    }
    for (const documentId of record.sourceDocumentIds ?? []) {
      await getOwned(ctx, "documents", documentId, args.societyId);
    }
    const defaults = filingDefaults(
      record.kind,
      record.jurisdictionCode ?? await jurisdictionCodeForSociety(ctx, args.societyId),
    );
    const uniqueSourceIds = record.sourceExternalIds.filter(
      (sourceId) => !sourceId.startsWith("bc-registry:corp:"),
    );
    const match = existing.find((row) => {
      if (claimed.has(String(row._id))) return false;
      const rowSourceIds = row.sourceExternalIds ?? [];
      return uniqueSourceIds.some((sourceId) => rowSourceIds.includes(sourceId));
    }) ?? existing.find((row) => {
      if (claimed.has(String(row._id))) return false;
      if (row.sourceExternalIds?.length) return false;
      return row.filedAt === record.filedAt && row.periodLabel === record.periodLabel;
    });
    const payload = {
      societyId: args.societyId,
      ...record,
      registryUrl: record.registryUrl ?? defaults.registryUrl,
      submissionChecklist: record.submissionChecklist ?? defaults.checklist,
    };

    if (match) {
      claimed.add(String(match._id));
      await ctx.db.patch(match._id, {
        ...payload,
        confirmationNumber: record.confirmationNumber ?? match.confirmationNumber,
        feePaidCents: record.feePaidCents ?? match.feePaidCents,
        receiptDocumentId: record.receiptDocumentId ?? match.receiptDocumentId,
        stagedPacketDocumentId: record.stagedPacketDocumentId ?? match.stagedPacketDocumentId,
        attestedByUserId: match.attestedByUserId,
        attestedAtISO: match.attestedAtISO,
      });
      updated += 1;
      ids.push(match._id);
    } else {
      const id = await ctx.db.insert("filings", payload);
      existing.push({ _id: id, ...payload } as any);
      claimed.add(String(id));
      inserted += 1;
      ids.push(id);
    }
  }

  if (inserted || updated) {
    await ctx.db.insert("activity", {
      societyId: args.societyId,
      actor: "BC Registry connector",
      entityType: "filing",
      subjectId: args.societyId,
      // TODO(H0-flip): drop the legacy semantic mirror once all readers use subjectId indexes.
      entityId: args.societyId,
      action: "filings-imported",
      summary: `Imported BC Registry filing history: ${inserted} created, ${updated} updated.`,
      createdAtISO: nowISO,
    });
  }

  return { inserted, updated, total: args.records.length, ids };
}

export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row=await requireOwnedRow(ctx, "filings", id);
  return recycle(ctx,"filings",row);
}
