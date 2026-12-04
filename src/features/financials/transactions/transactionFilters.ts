import { isUncategorized } from "../../../../shared/transactionRules";
import { isSplitTransaction, transactionHasTag, type TransactionLine } from "../../../../shared/transactionLines";
import { needsStatementReview } from "../../../../shared/transactionAttention";
import type { ViewFilter } from "../../../platform/record-engine/types/View";

/**
 * The transactions tab's quick filters: the All / To review / Reviewed
 * queue, how a line was categorised, and a tag. They are record-table
 * filters on three derived fields (`reviewState`, `categorisationMethods`,
 * `tagIds`), so they show as chips, clear with the table's "Clear filters"
 * and save with a view. A link carries them in the URL (`review`, `method`,
 * `tag`); the page turns those into table filters on arrival. A workspace
 * whose table setup predates the fields filters the rows before the table
 * instead (the same predicates). Pure, so the gate script runs it too.
 */

export type ReviewSegment = "to_review" | "reviewed";
/** The toolbar's review choice: both queues, or one. */
export type ReviewChoice = "all" | ReviewSegment;

export type CategorisationMethod = "rule" | "auto" | "manual" | "matched" | "uncategorised" | "flagged";

export const CATEGORISATION_METHOD_OPTIONS: ReadonlyArray<{ value: CategorisationMethod; label: string; hint: string }> = [
  { value: "rule", label: "Rule", hint: "Categorised by one of your rules" },
  { value: "auto", label: "Suggestion / auto", hint: "Suggested, or categorised by the bank feed or sync" },
  { value: "manual", label: "Manual", hint: "Categorised or split by hand" },
  { value: "matched", label: "Matched", hint: "Matched to a receipt, invoice, claim, payroll run or filing" },
  { value: "uncategorised", label: "Uncategorised", hint: "No category yet" },
  { value: "flagged", label: "Flagged for review", hint: "A statement import flagged it for review (its reconciliation note says why)" },
];

export type FilterableTransaction = {
  amountCents: number;
  category?: string | null;
  categorizedBy?: string | null;
  matchedKind?: string | null;
  reconciliationNote?: string | null;
  reviewedAtISO?: string | null;
  tagIds?: readonly string[] | null;
  lines?: readonly TransactionLine[] | null;
  /** The statement import that added the line. */
  importId?: string | null;
};

export type TransactionFilterState = {
  review: ReviewChoice;
  method?: CategorisationMethod;
  tagId?: string;
  /** Only the lines one statement import added (`?import=`, from the import's result). */
  importId?: string;
};

export function reviewSegmentOf(txn: Pick<FilterableTransaction, "reviewedAtISO">): ReviewSegment {
  return txn.reviewedAtISO ? "reviewed" : "to_review";
}

/** Every method that describes the line (a rule-categorised line can also be matched). */
export function categorisationMethods(txn: FilterableTransaction): CategorisationMethod[] {
  const methods: CategorisationMethod[] = [];
  const uncategorised = isUncategorized(txn) && !isSplitTransaction(txn);
  if (uncategorised) methods.push("uncategorised");
  if (txn.categorizedBy === "rule") methods.push("rule");
  else if (txn.categorizedBy === "manual") methods.push("manual");
  else if (txn.categorizedBy === "suggestion" || (!uncategorised && (!txn.categorizedBy || txn.categorizedBy === "imported"))) methods.push("auto");
  // "manual" matches are lines cleared against the bank statement, not a record.
  if (txn.matchedKind && txn.matchedKind !== "manual") methods.push("matched");
  if (needsStatementReview(txn)) methods.push("flagged");
  return methods;
}

export function matchesTransactionFilters(txn: FilterableTransaction, state: TransactionFilterState, options: { ignoreReview?: boolean } = {}): boolean {
  if (!options.ignoreReview && state.review !== "all" && reviewSegmentOf(txn) !== state.review) return false;
  if (state.method && !categorisationMethods(txn).includes(state.method)) return false;
  if (state.tagId && !transactionHasTag(txn, state.tagId)) return false;
  if (state.importId && String(txn.importId ?? "") !== state.importId) return false;
  return true;
}

export function filterTransactions<T extends FilterableTransaction>(rows: readonly T[], state: TransactionFilterState): T[] {
  return rows.filter((row) => matchesTransactionFilters(row, state));
}

/** How many rows each queue holds under the other filters (for the segment labels). */
export function reviewCounts(rows: readonly FilterableTransaction[], state: TransactionFilterState): Record<ReviewChoice, number> {
  const counts: Record<ReviewChoice, number> = { all: 0, to_review: 0, reviewed: 0 };
  for (const row of rows) {
    if (!matchesTransactionFilters(row, state, { ignoreReview: true })) continue;
    counts[reviewSegmentOf(row)] += 1;
    counts.all += 1;
  }
  return counts;
}

const METHOD_VALUES = new Set<string>(CATEGORISATION_METHOD_OPTIONS.map((option) => option.value));

function readReviewChoice(value: string | null): ReviewChoice | undefined {
  return value === "all" || value === "reviewed" || value === "to_review" ? value : undefined;
}

export function readTransactionFilters(params: URLSearchParams): TransactionFilterState {
  const method = params.get("method");
  const tagId = params.get("tag");
  const importId = params.get("import");
  return {
    review: readReviewChoice(params.get("review")) ?? "to_review",
    ...(method && METHOD_VALUES.has(method) ? { method: method as CategorisationMethod } : {}),
    ...(tagId ? { tagId } : {}),
    ...(importId ? { importId } : {}),
  };
}

/** The search params with `state` written in (defaults are left out of the URL). */
export function withTransactionFilters(params: URLSearchParams, state: TransactionFilterState): URLSearchParams {
  const next = new URLSearchParams(params);
  if (state.review === "to_review") next.delete("review");
  else next.set("review", state.review);
  if (state.method) next.set("method", state.method);
  else next.delete("method");
  if (state.tagId) next.set("tag", state.tagId);
  else next.delete("tag");
  if (state.importId) next.set("import", state.importId);
  else next.delete("import");
  return next;
}

/* ------------------------------------------------- record-table filters */

/** The derived record fields the quick filters filter on. */
export const QUICK_FILTER_FIELDS = { review: "reviewState", method: "categorisationMethods", tag: "tagIds" } as const;

export type QuickFilterKind = keyof typeof QUICK_FILTER_FIELDS;

/** Field metadata ids of the three quick-filter fields. */
export type QuickFilterFieldIds = Record<QuickFilterKind, string>;

/** The quick-filter fields' ids, or null when the table setup lacks one (it predates them). */
export function quickFilterFieldIds(fields: ReadonlyArray<{ _id: unknown; name: string }>): QuickFilterFieldIds | null {
  const byName = new Map(fields.map((field) => [field.name, String(field._id)]));
  const review = byName.get(QUICK_FILTER_FIELDS.review);
  const method = byName.get(QUICK_FILTER_FIELDS.method);
  const tag = byName.get(QUICK_FILTER_FIELDS.tag);
  return review && method && tag ? { review, method, tag } : null;
}

/** The values a row carries for the quick-filter fields. */
export function quickFilterValues(txn: FilterableTransaction, tagIds: readonly string[]) {
  return { reviewState: reviewSegmentOf(txn), categorisationMethods: categorisationMethods(txn), tagIds: [...tagIds] };
}

function singleValue(filter: ViewFilter | undefined): string | undefined {
  if (!filter) return undefined;
  if (filter.operator !== "eq" && filter.operator !== "in") return undefined;
  const value = Array.isArray(filter.value) ? (filter.value.length === 1 ? filter.value[0] : undefined) : filter.value;
  return typeof value === "string" && value ? value : undefined;
}

/**
 * The quick-filter state the table's filters amount to. A filter the quick
 * controls can't show (several methods, "is not") leaves that control blank;
 * it still shows and clears as a chip.
 */
export function quickStateFromFilters(filters: readonly ViewFilter[], ids: QuickFilterFieldIds): TransactionFilterState {
  const review = singleValue(filters.find((filter) => filter.fieldMetadataId === ids.review));
  const method = singleValue(filters.find((filter) => filter.fieldMetadataId === ids.method));
  const tagId = singleValue(filters.find((filter) => filter.fieldMetadataId === ids.tag));
  return {
    review: review === "to_review" || review === "reviewed" ? review : "all",
    ...(method && METHOD_VALUES.has(method) ? { method: method as CategorisationMethod } : {}),
    ...(tagId ? { tagId } : {}),
  };
}

/** `filters` with one quick filter replaced (or removed when `value` is empty or "all"); other fields' filters are kept. */
export function withQuickFilter(filters: readonly ViewFilter[], ids: QuickFilterFieldIds, kind: QuickFilterKind, value: string | undefined): ViewFilter[] {
  const fieldMetadataId = ids[kind];
  const rest = filters.filter((filter) => filter.fieldMetadataId !== fieldMetadataId);
  if (!value || (kind === "review" && value === "all")) return rest;
  const filter: ViewFilter = kind === "review"
    ? { id: `quick-${kind}`, fieldMetadataId, operator: "eq", value }
    : { id: `quick-${kind}`, fieldMetadataId, operator: "in", value: [value] };
  return [...rest, filter];
}

/** `filters` with the whole quick state written in. */
export function withQuickState(filters: readonly ViewFilter[], ids: QuickFilterFieldIds, state: TransactionFilterState): ViewFilter[] {
  let next = withQuickFilter(filters, ids, "review", state.review);
  next = withQuickFilter(next, ids, "method", state.method);
  return withQuickFilter(next, ids, "tag", state.tagId);
}

/** Whether a link names any quick filter (`review`, `method`, `tag`). */
export function hasQuickFilterParams(params: URLSearchParams): boolean {
  return params.has("review") || params.has("method") || params.has("tag");
}

/** The link's quick filters; a parameter it leaves out keeps what the table has. */
export function quickStateFromParams(params: URLSearchParams, current: TransactionFilterState): TransactionFilterState {
  const method = params.get("method");
  const tagId = params.get("tag");
  const nextMethod = params.has("method") ? (method && METHOD_VALUES.has(method) ? (method as CategorisationMethod) : undefined) : current.method;
  const nextTag = params.has("tag") ? tagId || undefined : current.tagId;
  return {
    review: readReviewChoice(params.get("review")) ?? current.review,
    ...(nextMethod ? { method: nextMethod } : {}),
    ...(nextTag ? { tagId: nextTag } : {}),
  };
}

/** The link without its quick-filter parameters (once they are table filters). */
export function withoutQuickFilterParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("review");
  next.delete("method");
  next.delete("tag");
  return next;
}

export type TransactionsEmptyKind = "caught_up" | "categorised" | "no_match";

/**
 * Which empty state the table shows when its filters leave no rows: the
 * review queue (or the uncategorised filter) emptied on its own is good news;
 * any other combination offers to clear the filters.
 */
export function transactionsEmptyKind(filters: readonly ViewFilter[], ids: QuickFilterFieldIds | null, searchTerm: string): TransactionsEmptyKind {
  if (searchTerm.trim() || !ids) return "no_match";
  const state = quickStateFromFilters(filters, ids);
  const others = filters.filter((filter) => filter.fieldMetadataId !== ids.review && filter.fieldMetadataId !== ids.method);
  if (others.length || state.tagId) return "no_match";
  if (state.review === "to_review" && !state.method) return "caught_up";
  if (state.method === "uncategorised" && state.review !== "reviewed") return "categorised";
  return "no_match";
}

/**
 * The transactions table filtered to one import's lines. "Review the 42 new
 * lines" opens them in the To review queue; "Categorise the 17 left" opens
 * every one of them still uncategorised, whichever queue it sits in. The
 * review and method parameters become table filters on arrival; `import`
 * stays in the URL and narrows the rows (its chip clears it).
 */
export function importLinesHref(importId: string, options: { uncategorisedOnly?: boolean } = {}): string {
  const params = new URLSearchParams({ tab: "transactions", import: importId });
  if (options.uncategorisedOnly) {
    params.set("review", "all");
    params.set("method", "uncategorised");
  } else {
    params.set("review", "to_review");
  }
  return `/app/financials?${params.toString()}`;
}
