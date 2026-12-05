// Finance home: the "Needs you" counts and who sees which line, the
// transactions tab's quick filters as table filters, the snapshot sync after
// an edit, the overview's fiscal-year ledger figures, and the account
// panel's monthly history. Pure helpers first, then the portable queries on
// the in-memory engine with a Treasurer, a Bookkeeper and a Member.
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableQueryCtx } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import {
  accountsBehindOnReconciliation,
  addCalendarDays,
  cappedCount,
  endOfPreviousMonth,
  formatNeedsYouCount,
  NEEDS_YOU_CAP,
  NEEDS_YOU_KEYS,
  NEEDS_YOU_LINES,
  visibleNeedsYouLines,
  type NeedsYouCounts,
} from "../shared/financeNeedsYou";
import * as home from "../shared/functions/financeHome";
import { pickerOptionsPortable } from "../shared/functions/documentPicker";
import { ROUTE_IDENTITY } from "../src/lib/routeIdentity";
import {
  importLinesHref,
  matchesTransactionFilters,
  quickFilterFieldIds,
  quickStateFromFilters,
  quickStateFromParams,
  readTransactionFilters,
  reviewCounts,
  transactionsEmptyKind,
  withQuickFilter,
  withQuickState,
  withTransactionFilters,
} from "../src/features/financials/transactions/transactionFilters";
import {
  goneAfterReread,
  mergeTransactionSnapshot,
  optimisticBulkPatch,
  PartialTransactionWriteError,
  subscribeTransactionWrites,
  trackChunkedTransactionWrite,
  type TransactionWriteEvent,
} from "../src/features/financials/transactions/transactionSnapshotSync";
import { chunked, mergeChunkResults } from "../src/features/financials/transactions/bulkChunks";
import { fiscalYearChoices, ledgerTotalsForWindow } from "../src/features/financials/insights/ledgerYear";
import { flowChanges, formatFlowChange } from "../src/features/financials/insights/topFlows";

/* ------------------------------------------------ counts and access */

assert.deepEqual(cappedCount(0), { count: 0, capped: false });
assert.deepEqual(cappedCount(NEEDS_YOU_CAP), { count: 99, capped: false });
assert.deepEqual(cappedCount(NEEDS_YOU_CAP + 1), { count: 100, capped: true }, "a take(cap + 1) that fills means more than the cap");
assert.equal(formatNeedsYouCount(cappedCount(250)), "99+");
assert.equal(formatNeedsYouCount(cappedCount(7)), "7");

// Every line links to a real route whose module and permission gate it repeats.
assert.equal(new Set(NEEDS_YOU_LINES.map((line) => line.key)).size, NEEDS_YOU_LINES.length);
assert.deepEqual([...NEEDS_YOU_LINES.map((line) => line.key)].sort(), [...NEEDS_YOU_KEYS].sort(), "each source has exactly one line");
for (const line of NEEDS_YOU_LINES) {
  const identity = ROUTE_IDENTITY[line.route];
  assert.ok(identity, `${line.key}: ${line.route} is a route`);
  // A line may add a gate (bill approvals sit on Approvals, but need the bills module); it never drops the route's.
  if (identity.module) assert.equal(line.module, identity.module, `${line.key}: the module gate matches the route's`);
  if (identity.permission) assert.ok(line.permissions.includes(identity.permission), `${line.key}: the route's permission is required`);
  assert.ok(line.href.startsWith(line.route), `${line.key}: the link opens its route`);
  assert.ok(line.permissions.includes("financials:read"));
}

const everyone = { can: () => true, moduleEnabled: () => true };
const counts: NeedsYouCounts = {
  claimsToApprove: cappedCount(2),
  billsToApprove: cappedCount(0),
  transactionsToReview: cappedCount(140),
  invoicesOverdue: { ...cappedCount(1), amounts: [{ currency: "CAD", cents: 45_000 }] },
  billsOverdue: cappedCount(3),
  payrollDrafts: cappedCount(1),
};
const all = visibleNeedsYouLines(counts, everyone);
assert.deepEqual(all.map((row) => row.line.key), ["claimsToApprove", "transactionsToReview", "invoicesOverdue", "billsOverdue", "payrollDrafts"], "zero counts are left out, in card order");
assert.equal(all.find((row) => row.line.key === "transactionsToReview")?.text, "99+ bank transactions to review");
assert.equal(all.find((row) => row.line.key === "invoicesOverdue")?.text, "1 invoice overdue", "singular wording");
assert.equal(all.find((row) => row.line.key === "claimsToApprove")?.text, "2 expense claims are waiting for your approval");
const noPayrollModule = visibleNeedsYouLines(counts, { can: () => true, moduleEnabled: (key) => key !== "payroll" });
assert.ok(!noPayrollModule.some((row) => row.line.group === "payroll"), "payroll lines need the payroll module");
const noBillsModule = visibleNeedsYouLines(counts, { can: () => true, moduleEnabled: (key) => key !== "bills" });
assert.ok(!noBillsModule.some((row) => row.line.key === "billsOverdue"), "bill lines need the bills module");
const noEmployees = visibleNeedsYouLines(counts, { can: (permission) => permission !== "employees:read", moduleEnabled: () => true });
assert.ok(!noEmployees.some((row) => row.line.group === "payroll"), "payroll lines need employees:read");
assert.deepEqual(visibleNeedsYouLines(counts, { can: () => false, moduleEnabled: () => true }), [], "no finance access: nothing");
assert.deepEqual(visibleNeedsYouLines({}, everyone), [], "all clear: no lines (the card says so in one line)");
assert.deepEqual(visibleNeedsYouLines(undefined, everyone), []);

assert.equal(addCalendarDays("2026-12-28", 7), "2027-01-04");
assert.equal(endOfPreviousMonth("2026-03-15"), "2026-02-28");
assert.equal(endOfPreviousMonth("2026-01-01"), "2025-12-31");
assert.deepEqual(
  accountsBehindOnReconciliation([
    { accountId: "current", reconciledThrough: "2026-11-30", hasActivityToReconcile: true },
    { accountId: "behind", reconciledThrough: "2026-09-30", hasActivityToReconcile: true },
    { accountId: "never", reconciledThrough: null, hasActivityToReconcile: true },
    { accountId: "dormant", reconciledThrough: "2025-06-30", hasActivityToReconcile: false },
  ], "2026-12-04"),
  ["behind", "never"],
  "this month never counts; a dormant account is not behind",
);
console.log("PASS needs-you counts, caps, wording and access filtering");

/* ------------------------------------------------ quick filters as table filters */

const ids = quickFilterFieldIds([{ _id: "f-review", name: "reviewState" }, { _id: "f-method", name: "categorisationMethods" }, { _id: "f-tag", name: "tagIds" }, { _id: "f-date", name: "date" }]);
assert.ok(ids);
assert.equal(quickFilterFieldIds([{ _id: "f-review", name: "reviewState" }]), null, "an older table setup falls back");
const dateFilter = { id: "d", fieldMetadataId: "f-date", operator: "between" as const, value: { preset: "custom", start: "2026-01-01", end: "2026-12-31" } };
let filters = withQuickFilter([dateFilter], ids, "review", "to_review");
assert.deepEqual(quickStateFromFilters(filters, ids), { review: "to_review" });
filters = withQuickState(filters, ids, { review: "reviewed", method: "uncategorised", tagId: "tag-1" });
assert.deepEqual(quickStateFromFilters(filters, ids), { review: "reviewed", method: "uncategorised", tagId: "tag-1" });
assert.equal(filters.filter((filter) => filter.fieldMetadataId === "f-date").length, 1, "the table's other filters stay");
assert.deepEqual(quickStateFromFilters(withQuickFilter(filters, ids, "review", "all"), ids).review, "all", "All removes the review filter");
assert.equal(withQuickFilter(filters, ids, "review", "all").some((filter) => filter.fieldMetadataId === "f-review"), false);
const link = new URLSearchParams("tab=transactions&review=all&method=uncategorised");
assert.deepEqual(quickStateFromParams(link, { review: "to_review", tagId: "kept" }), { review: "all", method: "uncategorised", tagId: "kept" }, "a link sets what it names and keeps the rest");
assert.equal(readTransactionFilters(new URLSearchParams("review=all")).review, "all");
assert.equal(withTransactionFilters(new URLSearchParams(), { review: "all" }).get("review"), "all");
assert.equal(withTransactionFilters(new URLSearchParams("review=all"), { review: "to_review" }).has("review"), false);
assert.equal(transactionsEmptyKind(withQuickFilter([], ids, "review", "to_review"), ids, ""), "caught_up");
assert.equal(transactionsEmptyKind(withQuickState([], ids, { review: "all", method: "uncategorised" }), ids, ""), "categorised");
assert.equal(transactionsEmptyKind(withQuickFilter([], ids, "review", "to_review"), ids, "hydro"), "no_match", "a search that finds nothing offers to clear it");
assert.equal(transactionsEmptyKind([dateFilter, ...withQuickFilter([], ids, "review", "to_review")], ids, ""), "no_match");
const queue = [
  { amountCents: -100, category: "Rent", categorizedBy: "manual", reviewedAtISO: "2026-01-02" },
  { amountCents: -200, category: "", reviewedAtISO: null },
  { amountCents: 300, category: "Donations", categorizedBy: "rule", reviewedAtISO: null },
];
assert.deepEqual(reviewCounts(queue, { review: "to_review" }), { all: 3, to_review: 2, reviewed: 1 });
assert.deepEqual(reviewCounts(queue, { review: "all", method: "rule" }), { all: 1, to_review: 1, reviewed: 0 });
console.log("PASS quick filters read and write table filters; links, counts and empty states");

/* ------------------------------------------------ snapshot sync */

assert.deepEqual(optimisticBulkPatch({ reviewed: true }, "2026-12-04T10:00:00.000Z"), { reviewedAtISO: "2026-12-04T10:00:00.000Z" });
assert.ok("reviewedAtISO" in optimisticBulkPatch({ reviewed: false }, "x") && optimisticBulkPatch({ reviewed: false }, "x").reviewedAtISO === undefined, "moving back to To review clears the stamp");
const snapshot = [{ _id: "a", reviewedAtISO: undefined, category: "" }, { _id: "b", reviewedAtISO: undefined, category: "" }];
const pending = new Map([["a", { reviewedAtISO: "now" }]]);
assert.equal(mergeTransactionSnapshot(snapshot, new Map(), pending)[0].reviewedAtISO, "now", "a bulk Mark reviewed shows at once");
const fresh = new Map([["b", { _id: "b", reviewedAtISO: "server", category: "Rent" }], ["c", { _id: "c", reviewedAtISO: undefined, category: "" }]]);
const merged = mergeTransactionSnapshot(snapshot, fresh, new Map());
assert.equal(merged.find((row) => row._id === "b")?.category, "Rent", "the server's copy replaces the stale row");
assert.equal(merged[0]._id, "c", "a line just added comes in at the top");
assert.equal(mergeTransactionSnapshot(snapshot, new Map(), new Map()), snapshot, "nothing pending: the same array");
const gone = new Set(goneAfterReread(["a", "b"], [{ _id: "b" }]));
assert.deepEqual([...gone], ["a"], "a line re-read and not found is gone (deleted, or its import undone)");
assert.deepEqual(mergeTransactionSnapshot(snapshot, fresh, new Map(), gone).map((row) => row._id), ["c", "b"], "a gone line leaves the table");
console.log("PASS the transactions snapshot shows edits at once, takes the server's copy and drops deleted lines");

/* ------------------------------------------------ chunked bulk writes and the snapshot */

{
  const ids400 = Array.from({ length: 400 }, (_, index) => `t${index}`);
  const chunks = chunked(ids400);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [150, 150, 100], "400 lines go as 150, 150 and 100");
  const events: TransactionWriteEvent[] = [];
  const stop = subscribeTransactionWrites((event) => events.push(event));
  const results = await trackChunkedTransactionWrite("s1", chunks, { reviewedAtISO: "now" }, async (chunk) => ({ updated: chunk.length, skipped: 0, previous: chunk.map((id) => ({ id, values: {} })) }));
  assert.equal(events[0].phase, "pending");
  assert.equal(events[0].ids.length, 400, "all 400 show the change at once");
  assert.deepEqual(events.slice(1).map((event) => [event.phase, event.ids.length]), [["settled", 150], ["settled", 150], ["settled", 100]], "each chunk is re-read as it lands");
  const total = mergeChunkResults(results);
  assert.equal(total.updated, 400);
  assert.equal(total.previous?.length, 400, "Undo covers every chunk");

  events.length = 0;
  let calls = 0;
  await assert.rejects(
    trackChunkedTransactionWrite("s1", chunks, { reviewedAtISO: "now" }, async (chunk) => {
      calls += 1;
      if (calls === 2) throw new Error("server said no");
      return { updated: chunk.length, skipped: 0, previous: chunk.map((id) => ({ id, values: {} })) };
    }),
    (error: unknown) => {
      assert.ok(error instanceof PartialTransactionWriteError);
      assert.equal(error.message, "server said no");
      assert.equal(mergeChunkResults(error.completed as Array<{ updated: number; previous: Array<{ id: string; values: Record<string, unknown> }> }>).updated, 150, "the first chunk landed");
      return true;
    },
  );
  const settled = events.filter((event) => event.phase === "settled").flatMap((event) => event.ids);
  assert.equal(new Set(settled).size, 400, "a failure part-way re-reads every line, so the screen matches the server");
  assert.equal(events.some((event) => event.phase === "failed"), false, "nothing is dropped blind: the lines are re-read instead");
  stop();
}
console.log("PASS a 400-line bulk edit shows at once, lands in chunks and re-reads every line if a chunk fails");

/* ------------------------------------------------ an import's lines */

{
  const review = new URL(importLinesHref("imp1"), "https://x").searchParams;
  assert.equal(review.get("import"), "imp1");
  assert.deepEqual(quickStateFromParams(review, { review: "reviewed" }), { review: "all" }, "Review the new lines opens every one of them, so the list holds the number the link names");
  const left = new URL(importLinesHref("imp1", { uncategorisedOnly: true }), "https://x").searchParams;
  assert.deepEqual(quickStateFromParams(left, { review: "to_review" }), { review: "all", method: "uncategorised" }, "Categorise the rest opens every uncategorised line of the import");
  assert.equal(readTransactionFilters(left).importId, "imp1", "the import stays a filter after review and method become table filters");
  assert.equal(matchesTransactionFilters({ amountCents: -1, category: "", importId: "imp2" }, { review: "all", importId: "imp1" }), false);
  assert.equal(matchesTransactionFilters({ amountCents: -1, category: "", importId: "imp1" }, { review: "all", importId: "imp1" }), true);
}
console.log("PASS import links agree with the review and method filters");

/* ------------------------------------------------ fiscal-year ledger figures */

const years = fiscalYearChoices("2026-12-04", "03-31", 3);
assert.deepEqual(years.map((year) => [year.label, year.start, year.end]), [["2027", "2026-04-01", "2027-03-31"], ["2026", "2025-04-01", "2026-03-31"], ["2025", "2024-04-01", "2025-03-31"]]);
const ledger = {
  accounts: [
    { _id: "inc", name: "Grants", accountType: "Income", currency: "CAD" },
    { _id: "exp", name: "Rent", accountType: "Expense", currency: "CAD" },
    { _id: "bank", name: "Bank", accountType: "Bank", currency: "CAD" },
  ],
  entries: [
    { _id: "e1", date: "2026-05-01", status: "posted" },
    { _id: "e2", date: "2026-06-01", status: "posted" },
    { _id: "e3", date: "2025-05-01", status: "posted" },
    { _id: "e4", date: "2026-07-01", status: "draft" },
    { _id: "e5", date: "2026-08-01", status: "posted", source: "invoice_cash_basis" },
  ],
  lines: [
    { _id: "l1", journalEntryId: "e1", accountId: "bank", amountCents: 10_000, side: "debit" },
    { _id: "l2", journalEntryId: "e1", accountId: "inc", amountCents: 10_000, side: "credit" },
    { _id: "l3", journalEntryId: "e2", accountId: "exp", amountCents: 4_000, side: "debit" },
    { _id: "l4", journalEntryId: "e2", accountId: "bank", amountCents: 4_000, side: "credit" },
    { _id: "l5", journalEntryId: "e3", accountId: "inc", amountCents: 99_000, side: "credit" },
    { _id: "l6", journalEntryId: "e3", accountId: "bank", amountCents: 99_000, side: "debit" },
    { _id: "l7", journalEntryId: "e4", accountId: "inc", amountCents: 5_000, side: "credit" },
    { _id: "l8", journalEntryId: "e5", accountId: "inc", amountCents: 7_000, side: "credit" },
  ],
  basis: "accrual" as const,
};
const fy2027 = ledgerTotalsForWindow(ledger, years[0]);
assert.deepEqual([fy2027.revenueCents, fy2027.expenseCents, fy2027.netCents], [10_000, 4_000, 6_000], "one fiscal year, posted entries on the books' basis only (no lifetime totals)");
assert.equal(ledgerTotalsForWindow({ ...ledger, basis: "cash" }, years[0]).revenueCents, 17_000, "cash basis counts the cash-only entry");
assert.equal(ledgerTotalsForWindow(ledger, years[1]).revenueCents, 99_000);
console.log("PASS ledger tiles cover one fiscal year on the books' basis");

/* ------------------------------------------------ the portable queries */

// Dates relative to today, so the fixture means the same thing whenever it runs
// (a day either side of the organization's time zone changes nothing here).
const today = new Date().toISOString().slice(0, 10);
const day = (offset: number) => addCalendarDays(today, offset);
const lastMonthEnd = endOfPreviousMonth(today);
const cardLineDate = addCalendarDays(lastMonthEnd, -40);
const cardReconciledThrough = addCalendarDays(lastMonthEnd, -100);
const currentFiscalYear = Number(fiscalYearChoices(today, "03-31", 1)[0].label);
const S = "society_main";
const OTHER = "society_other";
const issuer = "https://issuer.test";
const users = [
  { _id: "u_treasurer", societyId: S, role: "Treasurer", status: "Active", displayName: "Tess", authIssuer: issuer, authSubject: "sub-u_treasurer" },
  { _id: "u_book", societyId: S, role: "Bookkeeper", status: "Active", displayName: "Bo", authIssuer: issuer, authSubject: "sub-u_book" },
  { _id: "u_member", societyId: S, role: "Member", status: "Active", displayName: "Mo", authIssuer: issuer, authSubject: "sub-u_member" },
  { _id: "u_claimant", societyId: S, role: "Treasurer", status: "Active", displayName: "Cal", authIssuer: issuer, authSubject: "sub-u_claimant" },
  { _id: "u_owner", societyId: S, role: "Owner", status: "Active", displayName: "Oz", authIssuer: issuer, authSubject: "sub-u_owner" },
];
const txn = (id: string, patch: Record<string, unknown>) => ({ _id: id, societyId: S, connectionId: "conn", accountId: "acc_bank", externalId: id, date: "2026-11-10", description: id, amountCents: -1_000, ...patch });
const manyUnreviewed = Array.from({ length: 105 }, (_, index) => txn(`bulk_${index}`, { category: "Rent", reviewedAtISO: undefined }));
const seed: Record<string, Array<Record<string, unknown> & { _id: string }>> = {
  societies: [{ _id: S, name: "Synthetic Society", fiscalYearEnd: "03-31" }, { _id: OTHER, name: "Other" }],
  users,
  financialAccounts: [
    { _id: "acc_bank", societyId: S, name: "Chequing", accountType: "Bank", currency: "CAD", balanceCents: 50_000 },
    { _id: "acc_card", societyId: S, name: "Visa", accountType: "Credit", currency: "CAD", balanceCents: -2_000 },
    { _id: "acc_rent", societyId: S, name: "Rent", accountType: "Expense", currency: "CAD", code: "5300" },
  ],
  fundRestrictions: [{ _id: "fund_1", societyId: S, name: "Youth fund", status: "active" }, { _id: "fund_old", societyId: S, name: "Old fund", status: "archived" }],
  financialTransactions: [
    ...manyUnreviewed,
    txn("t_uncat", { category: undefined, suggestion: { accountingAccountId: "acc_rent", category: "Rent", uses: 3, of: 4, computedAtISO: "2026-11-30T00:00:00.000Z" } }),
    txn("t_uncat_word", { category: "Uncategorized", reviewedAtISO: "2026-11-11T00:00:00.000Z" }),
    txn("t_split", { category: undefined, lines: [{ id: "1", amountCents: -500, category: "Rent" }, { id: "2", amountCents: -500, category: "Food" }], reviewedAtISO: "2026-11-11T00:00:00.000Z" }),
    txn("t_reviewed", { category: "Rent", reviewedAtISO: "2026-11-11T00:00:00.000Z" }),
    txn("t_card_old", { accountId: "acc_card", date: cardLineDate, category: "Rent", reviewedAtISO: "2026-11-11T00:00:00.000Z", amountCents: 2_500 }),
    { ...txn("t_other", { category: undefined }), societyId: OTHER },
  ],
  reconciliationPeriods: [
    { _id: "rp_bank", societyId: S, accountId: "acc_bank", startDate: addCalendarDays(lastMonthEnd, -60), endDate: lastMonthEnd, endingBalanceCents: 1, status: "completed" },
    { _id: "rp_card", societyId: S, accountId: "acc_card", startDate: addCalendarDays(cardReconciledThrough, -29), endDate: cardReconciledThrough, endingBalanceCents: 1, status: "completed" },
  ],
  expenseReports: [
    { _id: "claim_open", societyId: S, claimantName: "Cal", claimantUserId: "u_claimant", title: "Supplies", category: "Supplies", amountCents: 4_000, currency: "CAD", incurredAtISO: "2026-11-01", status: "Submitted", approvals: [] },
    { _id: "claim_mine", societyId: S, claimantName: "Tess", claimantUserId: "u_treasurer", title: "Mileage", category: "Travel", amountCents: 3_000, currency: "CAD", incurredAtISO: "2026-11-01", status: "Submitted", approvals: [] },
    { _id: "claim_paid", societyId: S, claimantName: "Cal", claimantUserId: "u_claimant", title: "Old", category: "Supplies", amountCents: 1_000, currency: "CAD", incurredAtISO: "2026-10-01", status: "Paid", approvals: [] },
  ],
  invoices: [
    { _id: "inv_overdue", societyId: S, status: "sent", dueDate: day(-30), totalCents: 30_000, currency: "CAD", payments: [{ amountCents: 10_000 }] },
    { _id: "inv_paid", societyId: S, status: "sent", dueDate: day(-60), totalCents: 5_000, currency: "CAD", payments: [{ amountCents: 5_000 }] },
    { _id: "inv_future", societyId: S, status: "issued", dueDate: day(60), totalCents: 8_000, currency: "CAD", payments: [] },
    { _id: "inv_draft", societyId: S, status: "draft", dueDate: "2026-01-01", totalCents: 8_000, currency: "CAD", payments: [] },
  ],
  bills: [
    { _id: "bill_late", societyId: S, status: "approved", dueDate: day(-14), totalCents: 12_000, paidCents: 0, currency: "CAD", payments: [], approvals: [] },
    { _id: "bill_soon", societyId: S, status: "scheduled", dueDate: day(3), totalCents: 7_000, paidCents: 0, currency: "CAD", payments: [], approvals: [] },
    { _id: "bill_later", societyId: S, status: "approved", dueDate: day(40), totalCents: 7_000, paidCents: 0, currency: "CAD", payments: [], approvals: [] },
    // Waiting for approval: one anyone may approve, one the Treasurer edited (an editor never approves it).
    { _id: "bill_waiting", societyId: S, status: "awaiting_approval", dueDate: day(20), totalCents: 5_000, currency: "CAD", payments: [], approvals: [], vendorName: "Hydro", submittedByUserId: "u_claimant" },
    { _id: "bill_edited", societyId: S, status: "awaiting_approval", dueDate: day(20), totalCents: 6_000, currency: "CAD", payments: [], approvals: [], vendorName: "Gas", submittedByUserId: "u_claimant", editedByUserIds: ["u_treasurer"] },
  ],
  // A payment run the Treasurer made waits for someone else; Cal's waits for the Treasurer.
  paymentBatches: [
    { _id: "batch_mine", societyId: S, status: "awaiting_approval", totalCents: 5_000, makerKey: "u_treasurer", approvals: [], items: [] },
    { _id: "batch_theirs", societyId: S, status: "awaiting_approval", totalCents: 5_000, makerKey: "u_claimant", approvals: [], items: [] },
  ],
  // Finished pay runs: posted (calculated and imported), not posted (entered by hand); a future, a reversed and another workspace's run don't count.
  payRuns: [
    { _id: "run_calc_posted", societyId: S, payDate: day(-10), periodStart: day(-24), periodEnd: day(-10), calculationId: "pc_done", source: "native", netCents: 1_000, paidNetCents: 1_000 },
    { _id: "run_entered", societyId: S, payDate: day(-20), periodStart: day(-34), periodEnd: day(-20), source: "manual" },
    { _id: "run_imported_posted", societyId: S, payDate: day(-30), periodStart: day(-44), periodEnd: day(-30), source: "import", transactionId: "t_reviewed" },
    { _id: "run_future", societyId: S, payDate: day(10), periodStart: day(-4), periodEnd: day(10), source: "manual" },
    { _id: "run_reversed", societyId: S, payDate: day(-40), periodStart: day(-54), periodEnd: day(-40), source: "manual", reversedDate: day(-35) },
    { _id: "run_other", societyId: OTHER, payDate: day(-20), periodStart: day(-34), periodEnd: day(-20), source: "manual" },
  ],
  journalEntries: [
    { _id: "je_calc", societyId: S, status: "posted", source: "payroll_accrual", sourceExternalId: "payroll:pc_done:accrual", entryDate: day(-10) },
    { _id: "je_import", societyId: S, status: "posted", source: "payroll_register_run", sourceExternalId: "payroll-run:run_imported_posted", entryDate: day(-30) },
    { _id: "je_draft_entered", societyId: S, status: "draft", source: "payroll_register_run", sourceExternalId: "payroll-run:run_entered", entryDate: day(-20) },
  ],
  payrollEmployeeRequests: [
    { _id: "req_pending", societyId: S, employeeId: "emp_1", kind: "address", status: "pending", submittedAtISO: "2026-12-01T00:00:00.000Z", receivedOn: "2026-12-01" },
    { _id: "req_done", societyId: S, employeeId: "emp_1", kind: "td1", status: "approved", submittedAtISO: "2026-11-01T00:00:00.000Z", receivedOn: "2026-11-01" },
  ],
  receiptInboxItems: [
    { _id: "r1", societyId: S, status: "unmatched" },
    { _id: "r2", societyId: S, status: "matched" },
  ],
  stripeInvoicePayments: [{ _id: "sp1", societyId: S, status: "needs_review" }, { _id: "sp2", societyId: S, status: "recorded" }],
  payrollCalculations: [
    { _id: "pc_draft", societyId: S, payDate: "2026-12-15", status: "draft" },
    { _id: "pc_approved", societyId: S, payDate: "2026-11-30", status: "approved" },
    { _id: "pc_done", societyId: S, payDate: "2026-11-15", status: "finalized" },
  ],
  payrollRemittances: [
    { _id: "rem_due", societyId: S, periodStart: day(-35), periodEnd: day(-5), dueDate: day(4), amountDueCents: 9_000 },
    { _id: "rem_paid", societyId: S, periodStart: day(-65), periodEnd: day(-35), dueDate: day(-20), amountDueCents: 9_000, paidOn: day(-21), paidCents: 9_000 },
  ],
  budgets: [
    { _id: "b1", societyId: S, fiscalYear: String(currentFiscalYear - 1), category: "Rent", plannedCents: 1 },
    { _id: "b2", societyId: S, fiscalYear: String(currentFiscalYear), category: "Rent", plannedCents: 1 },
    { _id: "b3", societyId: S, fiscalYear: String(currentFiscalYear + 1), category: "Rent", plannedCents: 1, programCode: "youth" },
  ],
  bankStatementImports: [{ _id: "imp1", societyId: S, accountId: "acc_bank", format: "ofx", fileName: "nov.ofx", inserted: 12, duplicates: 0, possibleDuplicates: 0, closedBooks: 0, invalid: 0, categorized: 3, importedByName: "Tess", createdAtISO: "2026-12-01T00:00:00.000Z" }],
};
const db = new MemoryDb({ seed });
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ctxFor = (userId: string): PortableQueryCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer, userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: nested,
});

const treasurer = await home.needsYouPortable(ctxFor("u_treasurer"), { societyId: S });
const c = treasurer.counts;
assert.deepEqual(c.transactionsToReview, { count: 100, capped: true }, "106 unreviewed lines read as 99+ from a capped, indexed read");
assert.equal(c.transactionsUncategorized?.count, 2, "no category and \"Uncategorized\" count; a split and another workspace's line do not");
assert.equal(c.suggestionsToAccept?.count, 1, "an uncategorised line with a learned suggestion waits for Accept");
assert.equal(c.claimsToApprove?.count, 1, "a claim of your own is not waiting for your approval");
assert.equal(c.receiptsUnmatched?.count, 1);
assert.equal(c.cardPaymentsToReview?.count, 1);
assert.equal(c.invoicesOverdue?.count, 1, "paid, future and draft invoices are not overdue");
assert.deepEqual(c.invoicesOverdue?.amounts, [{ currency: "CAD", cents: 20_000 }], "the overdue total is what is still owed");
assert.deepEqual(treasurer.receivables, { outstanding: [{ currency: "CAD", cents: 28_000 }], outstandingCount: 2, overdue: [{ currency: "CAD", cents: 20_000 }], overdueCount: 1, partial: false }, "receivables: everything still owed on sent invoices, and the overdue part");
assert.equal(c.billsOverdue?.count, 1);
assert.equal(c.billsDueSoon?.count, 1, "due within seven days of today (the organization's date)");
assert.deepEqual(treasurer.payables, { outstanding: [{ currency: "CAD", cents: 26_000 }], outstandingCount: 3, partial: false }, "payables: everything still owed on approved and scheduled bills (overdue, due soon and later); bills awaiting approval are not owed yet");
assert.equal(c.billsToApprove?.count, 1, "approvals come from expenseReports:waitingForMe: a bill you edited is not yours to approve");
assert.equal(c.batchesToApprove?.count, 1, "a payment run you made waits for someone else");
assert.deepEqual(
  [c.claimsToApprove?.count, c.billsToApprove?.count, c.batchesToApprove?.count],
  await (async () => {
    const { waitingForMePortable } = await import("../shared/functions/financeNotifications");
    const waiting = await waitingForMePortable(ctxFor("u_treasurer"), { societyId: S });
    return [waiting.claims, waiting.bills, waiting.payments];
  })(),
  "the card and the approvals count say the same",
);
assert.equal(c.payrollDrafts?.count, 1, "a draft nobody prepared waits for the Treasurer, who may approve payroll");
assert.equal(c.payrollToPost?.count, 1);
assert.equal(c.payrollNotInBooks?.count, 1, "only the run entered by hand is not in the books (its entry is a draft); future, reversed and other workspaces' runs don't count");
assert.equal(c.payrollRemittancesDue?.count, 1);
assert.equal(c.employeeRequests?.count ?? 0, 0, "a Treasurer cannot open payroll records, so employee requests are not counted for them");
const owner = await home.needsYouPortable(ctxFor("u_owner"), { societyId: S });
assert.equal(owner.counts.employeeRequests?.count, 1, "pending pay page requests, for someone who may review them");
assert.equal(owner.counts.payrollNotInBooks?.count, 1);
{
  const lines = visibleNeedsYouLines(owner.counts, everyone).map((row) => row.text);
  assert.ok(lines.includes("1 request from employees waiting for review"), lines.join(" | "));
  assert.ok(lines.includes("1 finished pay run not posted to the books"), lines.join(" | "));
  const noWrite = visibleNeedsYouLines(owner.counts, { can: (permission) => permission !== "employees:write", moduleEnabled: () => true });
  assert.ok(!noWrite.some((row) => row.line.key === "employeeRequests"), "employee requests need the payroll-record permission");
  assert.ok(visibleNeedsYouLines(owner.counts, everyone).every((row) => row.line.href.startsWith("/app/") && !row.line.href.includes("?tab=transactions")), "lines link to the pages' own addresses");
}
assert.equal(c.accountsUnreconciled?.count, 1, "the card has lines after its last reconciled month; the bank is reconciled to last month");

const bookkeeper = await home.needsYouPortable(ctxFor("u_book"), { societyId: S });
assert.equal(bookkeeper.counts.payrollDrafts, undefined, "no employees:read: payroll counts are not even read");
assert.equal(bookkeeper.counts.claimsToApprove?.count, 0, "a Bookkeeper approves nothing");
assert.equal(bookkeeper.counts.transactionsToReview?.capped, true);
await assert.rejects(home.needsYouPortable(ctxFor("u_member"), { societyId: S }), /financials:read/, "no finance access, no counts");

assert.deepEqual(await home.budgetYearPortable(ctxFor("u_treasurer"), { societyId: S }), { budgetFiscalYear: String(currentFiscalYear) }, "the budgeted year holding today (program budgets aside)");
const names = await home.referenceNamesPortable(ctxFor("u_book"), { societyId: S });
assert.deepEqual(names.fundRestrictions.map((fund) => fund.name), ["Youth fund"]);
assert.deepEqual(names.archivedFunds.map((fund) => fund.name), ["Old fund"]);
assert.ok(names.accounts.some((account) => account.code === "5300"));
const freshRows = await home.transactionsByIdsPortable(ctxFor("u_book"), { societyId: S, ids: ["t_reviewed", "t_other", "missing"] });
assert.deepEqual(freshRows.map((row) => row._id), ["t_reviewed"], "another workspace's line never comes back");
assert.equal("rawJson" in freshRows[0], false, "projected like the snapshot");

const history = await home.accountHistoryPortable(ctxFor("u_treasurer"), { societyId: S, accountId: "acc_card" });
assert.equal(history.months.length, 12);
assert.equal(history.months.find((month) => month.month === cardLineDate.slice(0, 7))?.inCents, 2_500);
assert.deepEqual(history.reconciliations.map((row) => row.endDate), [cardReconciledThrough]);
const balances = home.monthEndBalances(10_000, [{ month: "2026-10", netCents: 1_000 }, { month: "2026-11", netCents: -3_000 }, { month: "2026-12", netCents: 500 }]);
assert.deepEqual(balances.map((row) => row.balanceCents), [12_500, 9_500, 10_000], "month-end balances work back from today's balance");
const totals = home.accountMonthlyTotals([{ date: "2026-12-01", amountCents: 100 }, { date: "2026-12-20", amountCents: -40 }, { date: "2025-01-01", amountCents: 5 }], "2026-12-04", 2);
assert.deepEqual(totals.months, [{ month: "2026-11", inCents: 0, outCents: 0, netCents: 0, count: 0 }, { month: "2026-12", inCents: 100, outCents: 0, netCents: 100, count: 1 }]);
assert.equal(totals.futureNetCents, -40, "a post-dated line is kept out of the months");
await assert.rejects(home.accountHistoryPortable(ctxFor("u_member"), { societyId: S, accountId: "acc_bank" }), /financials:read/);

const picker = await pickerOptionsPortable(ctxFor("u_treasurer"), { societyId: S });
assert.ok(Array.isArray(picker));
console.log("PASS needs-you, budget year, names, fresh lines and account history on the portable engine");

/* ------------------------------------------------ insights: change against the comparison period */

const changes = flowChanges([{ key: "a", cents: 1_200 }, { key: "b", cents: 500 }, { key: "c", cents: 0 }], [{ key: "a", cents: 1_000 }, { key: "z", cents: 9 }]);
assert.deepEqual([...changes.values()].map(formatFlowChange), ["+20%", "New", "—"]);
assert.equal(formatFlowChange(-0.084), "−8%");
console.log("PASS top payees and categories show their change against the comparison period");
