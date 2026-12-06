import { createRuleFinding } from "@ahzs645/legalkit/rules";
import type { CitationReference } from "@ahzs645/legalkit/citations";
import { JURISDICTION_GUIDE_PACKS } from "../jurisdictionGuideTracks";
import type { ComplianceObligation } from "./engine";

/** An obligation points to a rule and its sources. Its nominal timing is evaluated separately. */
export function obligationRuleFinding(obligation: ComplianceObligation, packVersion: string, assessmentDate: string) {
  const guide = JURISDICTION_GUIDE_PACKS.find((pack) => pack.metadata?.packId === obligation.authority.guidePackId);
  const guideCitations: CitationReference[] = (guide?.rules ?? [])
    .filter((rule) => obligation.authority.guideRuleIds.includes(rule.id))
    .map((rule) => ({
      sourceId: rule.id,
      jurisdiction: rule.jurisdictionCode,
      instrument: rule.instrument,
      provision: rule.sectionLabel,
      publisherUrl: rule.sourceUrl,
      pointInTimeUrl: rule.pointInTimeUrl,
      fullCitation: rule.citationLabel,
      quote: rule.summary,
      quoteKind: "summary",
      caveat: rule.caveatText,
      sourceCurrentToISO: rule.sourceCurrentToISO,
      reviewedOnISO: rule.reviewedAtISO,
    }));
  const citedDocuments = new Set(guideCitations.map((citation) => citation.publisherUrl?.split("#", 1)[0]));
  const otherCitations = obligation.sources
    .filter((source) => !citedDocuments.has(source.url.split("#", 1)[0]))
    .map((source) => ({
      sourceId: source.sourceId,
      jurisdiction: obligation.jurisdictionCode,
      instrument: source.title,
      publisherUrl: source.url,
      fullCitation: source.citation,
    }));

  return createRuleFinding({
    ruleId: obligation.ruleId,
    packId: obligation.packId,
    packVersion,
    jurisdiction: obligation.jurisdictionCode,
    assessmentDate,
    title: obligation.title,
    summary: obligation.caveat,
    status: "reference",
    citations: [...guideCitations, ...otherCitations],
    evidence: obligation.sourceRegistrationId ? [{
      factId: "sourceRegistrationId",
      label: "Organization registration",
      value: obligation.sourceRegistrationId,
    }] : [],
  });
}
