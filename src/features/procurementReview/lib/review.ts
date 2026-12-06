/**
 * Turns the review rows Zoer published for one record (its `procurement_*`
 * tables and AI `reviews`, exported as raw rows with JSON in text columns)
 * into what a reader needs: the decision people made, the AI suggestion and
 * why, the requirements and whether the workspace meets them, extracted
 * facts, open tasks and recent changes. Nothing here is a decision; the page
 * labels AI output as a suggestion.
 *
 * Newer Zoer catalogs also publish `procurement_field_view`: each resolved
 * field already worded by Zoer (value, note, source, and what still needs a
 * person). When it is present it replaces the raw fact list. Requirements and
 * facts are read from the current extraction only; earlier runs are history.
 */
import { formatSourceDate, type Tone } from "./notice";

export type ReviewRow = { source: string; dataJson: string };

export type FieldSource = { kind: "notice" | "document"; title: string | null; page: number | null; documentId: string | null; quote: string | null };
/** A statement behind a field: the one shown (`chosen`), one a later document replaced, or one of several that disagree. */
export type FieldStatement = FieldSource & { text: string; chosen: boolean; replaced: boolean; rank: number | null };
/** Why a value still needs a person in Zoer: the documents disagree, they disagree with the listing, or the wording is not one of the field's options. */
export type FieldProblem = "conflict" | "listing" | "option";
export type ReviewField = {
  key: string; label: string; group: string; registered: boolean; lot: string; qualifier: string | null; state: string;
  text: string; note: string | null; muted: boolean; variants: { qualifier: string | null; text: string }[]; alsoFiledAs: string[];
  problem: FieldProblem | null; review: string | null; discrepancy: string | null; listing: string | null; replaced: number;
  source: FieldSource | null; statements: FieldStatement[];
};
export type RequirementCounts = { mandatory: number; preferred: number; informational: number; other: number };

export type ReviewModel = {
  decision?: { label: string; tone: Tone; note: string; actor: string; at: string; stale: boolean };
  suggestion?: { label: string; tone: Tone; stale: boolean; dimensions: { label: string; value: string; tone: Tone }[]; reasons: string[]; unknowns: string[]; at: string };
  summary?: { text: string; labels: string[]; model: string; at: string };
  requirements: { text: string; strength: string; category: string; strengthKey: string; categoryKey: string; match?: { label: string; tone: Tone; note: string } }[];
  requirementCounts: RequirementCounts;
  facts: { label: string; value: string }[];
  /** Resolved fields from Zoer's field registry, in category order; empty for catalogs that do not publish them. */
  fields: ReviewField[];
  tasks: { title: string; owner: string; due: string; done: boolean }[];
  changes: { text: string; at: string; acknowledged: boolean }[];
  empty: boolean;
};

const LABELS: Record<string, string> = {
  strong: "Strong", possible: "Possible", weak: "Weak", unknown: "Unknown", not_assessed: "Not assessed",
  supported_for_reviewed_requirements: "Supported for reviewed requirements", unresolved: "Unresolved", blocker: "Blocker",
  feasible: "Feasible", conditional: "Conditional", not_feasible: "Not feasible", sufficient: "Sufficient", tight: "Tight", insufficient: "Insufficient",
  assessable: "Assessable", information_needed: "Information needed", outside_policy: "Outside policy",
  investigate: "Investigate", needs_information: "Needs information", consider_partner: "Consider a partner",
  ready_for_human_decision: "Ready for a decision", decline: "Decline", archive_or_monitor: "Archive or monitor",
  pursue: "Pursue", no_bid: "No bid", monitor: "Monitor", defer: "Defer",
  mandatory: "Mandatory", preferred: "Preferred", informational: "Informational",
  supported: "Met", remediable_gap: "Gap we can close", unmet: "Not met", not_applicable: "Not applicable",
  document_added: "Document added", document_removed: "Document removed", document_changed: "Document changed",
  closing_changed: "Closing date changed", status_changed: "Status changed", amendment_added: "Amendment added",
};
export const reviewLabel = (value: unknown): string => {
  const key = typeof value === "string" ? value : "";
  return LABELS[key] ?? (key ? key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()) : "Unknown");
};

const GOOD = new Set(["strong", "supported_for_reviewed_requirements", "feasible", "sufficient", "assessable", "ready_for_human_decision", "supported", "pursue"]);
const CAUTION = new Set(["possible", "unresolved", "conditional", "tight", "information_needed", "needs_information", "investigate", "consider_partner", "remediable_gap", "monitor", "defer"]);
const BAD = new Set(["blocker", "not_feasible", "insufficient", "outside_policy", "decline", "unmet", "no_bid"]);
/** Unknown values stay neutral: never green by default. */
export const reviewTone = (value: unknown): Tone => {
  const key = String(value);
  return GOOD.has(key) ? "success" : CAUTION.has(key) ? "warn" : BAD.has(key) ? "danger" : "neutral";
};

type Row = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}
const list = (value: unknown): string[] => {
  const parsed = parseJson(value);
  return Array.isArray(parsed) ? parsed.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean) : [];
};
const newest = (rows: Row[], key: string) => [...rows].sort((a, b) => str(b[key]).localeCompare(str(a[key])) || str(b.id).localeCompare(str(a.id)));
const isTrue = (value: unknown) => value === 1 || value === true || value === "1";

const DIMENSIONS: [string, string][] = [["relevance", "Work fit"], ["eligibility", "Eligibility"], ["delivery", "Delivery"], ["response", "Response time"], ["commercial", "Commercial"]];

function factValue(value: unknown): string {
  const parsed = parseJson(value);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const row = parsed as Row;
    if (Array.isArray(row.items)) return row.items.map((item) => str((item as Row | null)?.text)).filter(Boolean).join("; ");
    if (typeof row.n === "number") return [String(row.n), str(row.unit)].filter(Boolean).join(" ");
    if ("email" in row || "phone" in row || "name" in row) return [str(row.name), str(row.email), str(row.phone)].filter(Boolean).join(" · ");
    return str(row.raw) || str(row.text) || str(row.value) || str(row.iso);
  }
  return str(parsed);
}

/** Categories in the order Zoer shows them, with their headings. */
export const FIELD_GROUPS: [string, string][] = [
  ["schedule", "Schedule"], ["submission", "Submission"], ["commercial", "Price and payment"], ["insurance", "Insurance"], ["security", "Bonds and security"],
  ["term", "Contract term"], ["eligibility", "Eligibility"], ["evaluation", "Evaluation"], ["scope", "Scope"], ["delivery", "Delivery and warranty"],
  ["technical", "Technical and data"], ["legal", "Legal"], ["parties", "Buyer and contacts"], ["other", "Other details"],
];
const GROUP_RANK = new Map(FIELD_GROUPS.map(([key], index) => [key, index]));
export const fieldGroupLabel = (key: string) => FIELD_GROUPS.find(([group]) => group === key)?.[1] ?? reviewLabel(key);
const PROBLEMS = new Set(["conflict", "listing", "option"]);
function fieldSource(value: unknown): FieldSource | null {
  const row = parseJson(value);
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const source = row as Row, page = Number(source.page);
  return { kind: source.kind === "notice" ? "notice" : "document", title: str(source.title) || null, page: source.page != null && Number.isFinite(page) ? page : null, documentId: str(source.documentId) || null, quote: str(source.quote) || null };
}
/** A date Zoer published as an instant or a day, in this reader's date style ("Oct 27, 2026 · 3:00 PM"); null otherwise. */
const dateText = (value: unknown) => {
  const when = str(value);
  return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(when) ? formatSourceDate(when) : null;
};
function describeField(row: Row): ReviewField | null {
  const key = str(row.field), text = str(row.text);
  if (!key || !text) return null;
  const variants = parseJson(row.variants), statements = parseJson(row.statements), also = parseJson(row.alsoFiledAs);
  return {
    key, label: str(row.label) || reviewLabel(key), group: str(row.group) || "other", registered: !(row.registered === false || row.registered === 0 || row.registered === "0"), lot: str(row.lot), qualifier: str(row.qualifier) || null,
    state: str(row.state), text: dateText(row.when) ?? text, note: str(row.note) || null, muted: row.muted === true || isTrue(row.muted),
    variants: Array.isArray(variants) ? variants.map((v) => ({ qualifier: str((v as Row)?.qualifier) || null, text: str((v as Row)?.text) })).filter((v) => v.text) : [],
    alsoFiledAs: Array.isArray(also) ? also.map(str).filter(Boolean) : [],
    problem: PROBLEMS.has(str(row.problem)) ? str(row.problem) as FieldProblem : null, review: str(row.review) || null, discrepancy: str(row.discrepancy) || null,
    listing: dateText(row.listingWhen) ?? (str(row.listing) || null), replaced: Number(row.replaced) || 0, source: fieldSource(row.source),
    statements: Array.isArray(statements) ? statements.flatMap((item) => {
      const s = item as Row, source = fieldSource(s), text = str(s?.text);
      return source && text ? [{ ...source, text: dateText(s.when) ?? text, chosen: s.chosen === true, replaced: s.replaced === true, rank: typeof s.rank === "number" ? s.rank : null }] : [];
    }) : [],
  };
}

/** A registry key in words, as Zoer spells an unlabelled one: `evaluation.minimum_score` → "Evaluation — minimum score". */
const fieldKeyLabel = (key: string) => key.includes(".") ? key.split(".").map((part) => part.replaceAll("_", " ")).join(" — ").replace(/^./, (c) => c.toUpperCase()) : reviewLabel(key);

/** The current extraction's run ids, or null when the rows name none (older catalogs keep every row). */
function currentExtraction(runs: Row[]): Set<string> | null {
  const extracts = runs.filter((row) => str(row.stage) === "extract");
  const current = extracts.filter((row) => isTrue(row.is_current)).map((row) => str(row.id));
  return current.length ? new Set(current) : null;
}
const STRENGTH_ORDER: Record<string, number> = { mandatory: 0, preferred: 1, informational: 2 };

export function describeReview(rows: ReviewRow[]): ReviewModel {
  const by = new Map<string, Row[]>();
  for (const row of rows) {
    const parsed = parseJson(row.dataJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    by.set(row.source, [...(by.get(row.source) ?? []), parsed as Row]);
  }
  const rowsOf = (source: string) => by.get(source) ?? [];

  const decisionRow = newest(rowsOf("procurement_decisions"), "created_at")[0];
  const decision = decisionRow && {
    label: reviewLabel(decisionRow.decision), tone: reviewTone(decisionRow.decision), note: str(decisionRow.note),
    actor: str(decisionRow.actor), at: str(decisionRow.created_at), stale: isTrue(decisionRow.needs_reconfirmation),
  };

  const assessments = rowsOf("procurement_assessments");
  const assessment = newest(assessments.filter((row) => isTrue(row.is_current)), "as_of")[0] ?? newest(assessments, "as_of")[0];
  const suggestion = assessment && {
    label: reviewLabel(assessment.suggested_action), tone: reviewTone(assessment.suggested_action), stale: str(assessment.freshness) === "stale",
    dimensions: DIMENSIONS.filter(([key]) => str(assessment[key]) && str(assessment[key]) !== "not_assessed").map(([key, label]) => ({ label, value: reviewLabel(assessment[key]), tone: reviewTone(assessment[key]) })),
    reasons: list(assessment.reasons), unknowns: list(assessment.critical_unknowns), at: str(assessment.as_of),
  };

  const review = newest(rowsOf("reviews").filter((row) => str(row.status) === "succeeded"), "created_at")[0];
  const result = review ? parseJson(review.result) : null;
  const resultRow = result && typeof result === "object" && !Array.isArray(result) ? result as Row : null;
  const triage = newest(rowsOf("procurement_stage_runs").filter((row) => str(row.stage) === "triage" && isTrue(row.is_current) && str(row.summary)), "finished_at")[0];
  const summary = resultRow && str(resultRow.summary)
    ? { text: str(resultRow.summary), labels: list(resultRow.labels), model: str(review?.model), at: str(review?.created_at) }
    : triage ? { text: str(triage.summary), labels: [], model: str(triage.model), at: str(triage.finished_at) } : undefined;

  const current = currentExtraction(rowsOf("procurement_stage_runs"));
  const fromCurrent = (row: Row) => !current || !str(row.stage_run_id) || current.has(str(row.stage_run_id));
  const matches = new Map(newest(rowsOf("procurement_matches"), "updated_at").map((row) => [str(row.requirement_id), row] as const).reverse());
  // Mandatory first, then in the documents' order.
  const requirements = rowsOf("procurement_requirements").filter(fromCurrent)
    .sort((a, b) => (STRENGTH_ORDER[str(a.strength)] ?? 3) - (STRENGTH_ORDER[str(b.strength)] ?? 3) || Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0)).map((row) => {
      const match = matches.get(str(row.id));
      return {
        text: str(row.text), strength: reviewLabel(row.strength), category: reviewLabel(row.category), strengthKey: str(row.strength), categoryKey: str(row.category) || "other",
        ...(match ? { match: { label: reviewLabel(match.status), tone: reviewTone(match.status), note: str(match.rationale) } } : {}),
      };
    }).filter((row) => row.text);
  const requirementCounts: RequirementCounts = { mandatory: 0, preferred: 0, informational: 0, other: 0 };
  for (const item of requirements) requirementCounts[item.strengthKey in STRENGTH_ORDER ? item.strengthKey as keyof RequirementCounts : "other"]++;

  const fields = rowsOf("procurement_field_view").map(describeField).filter((row): row is ReviewField => row !== null)
    .sort((a, b) => (GROUP_RANK.get(a.group) ?? GROUP_RANK.size) - (GROUP_RANK.get(b.group) ?? GROUP_RANK.size) || a.label.localeCompare(b.label) || a.lot.localeCompare(b.lot));
  // Zoer's resolved fields say each value once; the raw facts are only for catalogs without them.
  const seenFacts = new Set<string>();
  const facts = fields.length ? [] : rowsOf("procurement_facts").filter(fromCurrent).filter((row) => str(row.status) !== "explicitly_absent")
    .map((row) => ({ label: str(row.proposed_label) || fieldKeyLabel(str(row.field_def) || str(row.field_key)), value: factValue(row.value) }))
    .filter((row) => {
      const key = `${row.label}\u0000${row.value}`;
      if (!row.value || seenFacts.has(key)) return false;
      seenFacts.add(key);
      return true;
    });

  const tasks = newest(rowsOf("procurement_tasks"), "created_at").map((row) => ({ title: str(row.title), owner: str(row.owner), due: str(row.due_at), done: str(row.status) !== "open" })).filter((row) => row.title);

  const changes = newest(rowsOf("procurement_changes"), "detected_at").map((row) => {
    const detail = parseJson(row.detail);
    const name = detail && typeof detail === "object" && !Array.isArray(detail) ? str((detail as Row).name) : "";
    return { text: name ? `${reviewLabel(row.kind)}: ${name}` : reviewLabel(row.kind), at: str(row.detected_at), acknowledged: Boolean(str(row.acknowledged_at)) };
  });

  return {
    decision, suggestion, summary, requirements, requirementCounts, facts, fields, tasks, changes,
    empty: !decision && !suggestion && !summary && !requirements.length && !facts.length && !fields.length && !tasks.length && !changes.length,
  };
}
