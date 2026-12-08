import { opportunityKey, stableStringify, type GrantOpportunity } from "./protocol";

const FACT_FIELDS = ["title", "funder", "program", "opportunityUrl", "applicationDueDate", "registrationDueDate", "amountText", "amountMinCents", "amountMaxCents", "eligibilityText", "description", "fundingType", "opportunityStatus", "currency"] as const;
/** Only source-owned fields change. Workflow status, linked grant and personal work are never patched. */
export function sourceCandidatePatch(record: GrantOpportunity, revision: string, publicationId: string, now: string, existing?: Record<string, any> | null) {
  if (existing?.sourceObservedAtISO && Date.parse(existing.sourceObservedAtISO) > Date.parse(record.observedAtISO)) return null;
  const key = opportunityKey(record);
  const changed = existing && existing.sourceRevision !== revision;
  const sourceChangeFields: string[] = changed ? FACT_FIELDS.filter(field => existing[field] !== record[field]) : [];
  if (changed) {
    for (const field of ["applicationDeadlineText", "registrationDeadlineText"] as const) {
      if (existing.rawSnapshot?.[field] !== record[field]) sourceChangeFields.push(field);
    }
    if (stableStringify(existing.sourceEvidence ?? []) !== stableStringify(record.evidence)) sourceChangeFields.push("sourceEvidence");
  }
  const patch: Record<string, any> = { sourceKey: key, sourceRevision: revision, sourceObservedAtISO: record.observedAtISO, sourcePublicationId: publicationId, sourceLibraryKey: record.sourceId, sourceEvidence: record.evidence, rawSnapshot: record };
  for (const field of FACT_FIELDS) patch[field] = record[field];
  if (!existing) {
    patch.sourceExternalIds = [`zoer-grants:${key}`];
    patch.confidence = "medium";
    patch.status = "New";
    patch.createdAtISO = now;
    patch.updatedAtISO = now;
  } else if (changed) {
    patch.sourceChangedAtISO = now;
    patch.sourceChangeFields = sourceChangeFields;
    patch.updatedAtISO = now;
  }
  return patch;
}
