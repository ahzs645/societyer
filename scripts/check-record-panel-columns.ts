/**
 * The shared finance list and record panel rules (views-design findings 1, 2,
 * 5, 11 and 13):
 *
 * - folding beside an open panel keeps the identifier and every column marked
 *   always-kept, and folds the rest; without marks, the first three columns
 *   and money stay;
 * - too wide a table narrows its description first, then other plain text,
 *   never money, dates or statuses;
 * - a money column is at least as wide as its widest amount;
 * - footer and selection totals never add currencies together;
 * - "is between" on an amount is inclusive and checks its bounds;
 * - one status colour per meaning (overdue is red on bills and invoices);
 * - a remembered list with no calculation picks up the list's money total;
 * - previous / next for a record panel stop at either end, and unsaved edits hold it.
 */
import assert from "node:assert/strict";
import { FIELD_TYPES, type FieldType } from "../src/platform/record-engine/types/FieldType";
import type { FieldMetadata, HydratedView, RecordField, ViewFilter } from "../src/platform/record-engine/types";
import {
  foldedColumns,
  isCollapsibleWhenPanelOpen,
  planColumnShrink,
  shrinkOrder,
  SHRINK_MIN_WIDTH,
  withColumnDefaults,
} from "../src/platform/record-engine/record-table/hooks/useRecordTableColumns";
import { moneyColumnFitWidth, moneyTextWidth } from "../src/platform/record-engine/record-table/utils/moneyColumnWidth";
import { aggregateRecordValues, formatCurrencyTotals, sumByCurrency } from "../src/platform/record-engine/record-table/utils/aggregateOperations";
import { filterRecords } from "../src/platform/record-engine/record-table/utils/filterRecords";
import { describeFilter, operatorLabel, operatorsForField } from "../src/platform/record-engine/record-table/utils/filterLabels";
import { amountRangeProblem, isAmountRangeValue } from "../src/lib/amountRange";
import { tableSlicesFromListViewState, listViewStateFromTable } from "../src/platform/record-engine/record-table/utils/listViewState";
import { canStep, publishRecordPanelNavigation, recordPanelHeld, recordPanelNavigationFor, registerRecordPanelStepGuard } from "../src/platform/record-engine/record-panel/recordPanelNavigation";
import { STATUS_MEANING_TONE } from "../src/components/StatusPill";
import { BILL_STATUS_MEANING, BILL_STATUS_TONE } from "../src/features/bills/BillStatusPill";
import { INVOICE_STATUS_MEANING } from "../src/features/invoicing/InvoiceStatusPill";
import { CLAIM_STATUS_TONE } from "../src/features/financials/approvals/ApprovalProgress";
import { formatMoney } from "../src/lib/money";
import { formatShortDate } from "../src/lib/format";

let passed = 0;
function check(name: string, run: () => void) {
  try {
    run();
    passed += 1;
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

function column(name: string, fieldType: FieldType, options: { size?: number; config?: Record<string, unknown>; label?: string; aggregate?: RecordField["aggregateOperation"] } = {}): RecordField {
  const field: FieldMetadata = {
    _id: `f-${name}`,
    objectMetadataId: "object",
    name,
    label: options.label ?? name,
    fieldType,
    config: options.config ?? {},
    defaultValue: undefined,
    isSystem: false,
    isHidden: false,
    isNullable: true,
    isReadOnly: true,
    position: 0,
  };
  return { viewFieldId: `vf-${name}`, fieldMetadataId: field._id, position: 0, size: options.size ?? 160, isVisible: true, aggregateOperation: options.aggregate ?? null, field };
}

const CENTS = { isCents: true, currencyCode: "CAD" };
const keep = { panelPriority: "high" };

/* ------------------------------------------------------------- folding */

check("finance lists keep identifier, date, amount and status beside a panel and fold the rest", () => {
  const bills = [
    column("billNumber", FIELD_TYPES.TEXT, { config: keep }),
    column("vendorName", FIELD_TYPES.TEXT, { config: keep }),
    column("billDate", FIELD_TYPES.DATE),
    column("dueDate", FIELD_TYPES.DATE, { config: keep }),
    column("status", FIELD_TYPES.SELECT, { config: keep }),
    column("totalCents", FIELD_TYPES.CURRENCY, { config: CENTS }),
    column("balanceCents", FIELD_TYPES.CURRENCY, { config: { ...CENTS, ...keep } }),
    column("accountSummary", FIELD_TYPES.TEXT),
  ];
  const folded = foldedColumns(bills, "vendorName");
  assert.deepEqual(
    bills.filter((entry) => !folded.has(entry.viewFieldId)).map((entry) => entry.field.name),
    ["billNumber", "vendorName", "dueDate", "status", "balanceCents"],
    "the kept columns stay, Status included (it fell off the right edge before)",
  );
  assert.ok(folded.has("vf-totalCents"), "an unmarked money column folds once a list marks what it keeps");
  assert.ok(folded.has("vf-accountSummary"));
});

check("the record's identifier never folds, marked or not", () => {
  const columns = [column("a", FIELD_TYPES.TEXT, { config: keep }), column("b", FIELD_TYPES.TEXT), column("c", FIELD_TYPES.TEXT), column("name", FIELD_TYPES.TEXT), column("e", FIELD_TYPES.TEXT)];
  assert.equal(foldedColumns(columns, "name").has("vf-name"), false);
});

check("unmarked lists keep the first three columns and money columns", () => {
  const columns = [
    column("name", FIELD_TYPES.TEXT),
    column("date", FIELD_TYPES.DATE),
    column("kind", FIELD_TYPES.TEXT),
    column("notes", FIELD_TYPES.TEXT),
    column("amount", FIELD_TYPES.CURRENCY),
    column("owner", FIELD_TYPES.TEXT),
  ];
  const folded = foldedColumns(columns, "name");
  assert.deepEqual([...folded].sort(), ["vf-notes", "vf-owner"]);
  assert.equal(isCollapsibleWhenPanelOpen(columns[4], 4, false), false, "money stays");
  assert.equal(isCollapsibleWhenPanelOpen(columns[5], 5, false, true), true, "with marks elsewhere, an unmarked column folds");
});

check("a short table does not fold at all", () => {
  const columns = [column("a", FIELD_TYPES.TEXT), column("b", FIELD_TYPES.TEXT), column("c", FIELD_TYPES.TEXT), column("d", FIELD_TYPES.TEXT)];
  assert.equal(foldedColumns(columns, "a").size, 0);
});

check("page defaults mark kept columns and turn on money totals without overriding a view", () => {
  const view: HydratedView = {
    view: { _id: "v", objectMetadataId: "o", name: "All", type: "table", filters: [], filterGroups: [], sorts: [], fieldGroups: [], groups: [], density: "compact", visibility: "system", openRecordIn: "drawer", isShared: true, isSystem: true, position: 0 },
    columns: [column("memo", FIELD_TYPES.TEXT), column("amountCents", FIELD_TYPES.CURRENCY, { config: CENTS }), column("fee", FIELD_TYPES.CURRENCY, { aggregate: "avg" })],
  };
  const next = withColumnDefaults(view, { keep: ["memo"], sum: ["amountCents", "fee"] })!;
  assert.equal((next.columns[0].field.config as { panelPriority?: string }).panelPriority, "high");
  assert.equal(next.columns[1].aggregateOperation, "sum");
  assert.equal(next.columns[2].aggregateOperation, "avg", "a calculation the view chose stays");
  assert.equal(withColumnDefaults(view, {}), view, "no defaults: the same view");
});

/* ------------------------------------------------------------- widths */

check("too wide a table narrows the description, then other text, never money, dates or statuses", () => {
  const journal = [
    column("memo", FIELD_TYPES.TEXT, { size: 280, label: "Description" }),
    column("date", FIELD_TYPES.DATE, { size: 120 }),
    column("debitAccountNames", FIELD_TYPES.TEXT, { size: 230 }),
    column("creditAccountNames", FIELD_TYPES.TEXT, { size: 230 }),
    column("amountCents", FIELD_TYPES.CURRENCY, { size: 140, config: CENTS }),
    column("status", FIELD_TYPES.TEXT, { size: 110 }),
  ];
  const order = shrinkOrder(journal, new Set(), "memo");
  assert.deepEqual(order.map((entry) => entry.viewFieldId), ["vf-memo", "vf-debitAccountNames", "vf-creditAccountNames"]);
  assert.equal(order[0].min, SHRINK_MIN_WIDTH.description);
  const cuts = planColumnShrink(order, 200);
  assert.equal(cuts.get("vf-memo"), 280 - SHRINK_MIN_WIDTH.description, "the description gives up all it can first");
  assert.equal(cuts.get("vf-debitAccountNames"), 200 - (280 - SHRINK_MIN_WIDTH.description), "then the next text column");
  assert.equal(cuts.has("vf-creditAccountNames"), false);
  assert.equal(planColumnShrink(order, 0).size, 0, "a table that fits keeps its widths");
  assert.equal(planColumnShrink(order, -50).size, 0);
});

check("the record's name narrows last, and only when nothing else can", () => {
  const chart = [column("name", FIELD_TYPES.TEXT, { size: 280 }), column("code", FIELD_TYPES.TEXT, { size: 100 }), column("balanceCents", FIELD_TYPES.CURRENCY, { size: 150 })];
  const order = shrinkOrder(chart, new Set(), "name");
  assert.deepEqual(order.map((entry) => [entry.viewFieldId, entry.min]), [["vf-code", SHRINK_MIN_WIDTH.text], ["vf-name", SHRINK_MIN_WIDTH.identifier]]);
  const cuts = planColumnShrink(order, 60);
  assert.equal(cuts.get("vf-code"), 4);
  assert.equal(cuts.get("vf-name"), 56);
});

check("a money column is at least as wide as its widest amount", () => {
  const balance = column("balanceCents", FIELD_TYPES.CURRENCY, { size: 60, config: CENTS });
  const rows = [{ balanceCents: 3_070_000 }, { balanceCents: 125 }, { balanceCents: null }];
  const width = moneyColumnFitWidth(balance, rows);
  assert.ok(width >= moneyTextWidth("$30,700.00") + 16, `"$30,700.00" fits in ${width}px with the cell padding`);
  const negative = moneyColumnFitWidth(balance, [...rows, { balanceCents: -3_070_000 }]);
  assert.ok(negative > width, "a minus sign needs room too");
  const foreign = moneyColumnFitWidth(balance, [{ balanceCents: 3_070_000, currency: "USD" }]);
  assert.ok(foreign > width, "US$ is wider than $");
  const dollars = column("amount", FIELD_TYPES.CURRENCY);
  assert.equal(moneyColumnFitWidth(dollars, [{ amount: 30700 }]), width, "a dollars field fits the same amount the same way");
});

/* ------------------------------------------------------------- totals */

check("money totals are per currency and never add currencies together", () => {
  const amount = column("amountCents", FIELD_TYPES.CURRENCY, { config: CENTS, aggregate: "sum" });
  const rows = [{ amountCents: 10_000, currency: "CAD" }, { amountCents: 2_550 }, { amountCents: 4_000, currency: "USD" }, { amountCents: null }];
  assert.deepEqual(sumByCurrency(amount, rows), [{ currency: "CAD", cents: 12_550 }, { currency: "USD", cents: 4_000 }]);
  assert.equal(aggregateRecordValues({ column: amount, records: rows }), `${formatMoney(12_550)} · ${formatMoney(4_000, { currency: "USD" })}`);
  assert.equal(aggregateRecordValues({ column: amount, records: rows.slice(0, 2) }), formatMoney(12_550), "one currency: one total, no prefix");
  assert.equal(formatCurrencyTotals([{ currency: "CAD", cents: 1 }, { currency: "USD", cents: 1 }, { currency: "EUR", cents: 1 }, { currency: "GBP", cents: 1 }]), "Several currencies");
  assert.equal(formatCurrencyTotals([]), "");
});

/* ------------------------------------------------------------- amount range filter */

check("amounts can be filtered between two values, both included", () => {
  const amount = column("amountCents", FIELD_TYPES.CURRENCY, { config: CENTS });
  assert.ok(operatorsForField(FIELD_TYPES.CURRENCY).includes("between"));
  assert.equal(operatorLabel("between", FIELD_TYPES.CURRENCY), "is between");
  assert.equal(operatorLabel("between", FIELD_TYPES.DATE), "is within", "dates keep their range wording");
  const filter: ViewFilter = { fieldMetadataId: amount.fieldMetadataId, operator: "between", value: { min: 5_000, max: 20_000 } };
  const rows = [
    { _id: "low", amountCents: 4_999 },
    { _id: "min", amountCents: 5_000 },
    { _id: "mid", amountCents: 12_000 },
    { _id: "max", amountCents: 20_000 },
    { _id: "high", amountCents: 20_001 },
    { _id: "empty", amountCents: null },
  ];
  assert.deepEqual(filterRecords({ records: rows, columns: [amount], filters: [filter] }).map((row) => row._id), ["min", "mid", "max"]);
  assert.equal(describeFilter(filter, amount), "amountCents is between $50 and $200");
  assert.ok(isAmountRangeValue({ min: 1, max: 2 }));
  assert.equal(isAmountRangeValue({ start: "2026-01-01" }), false, "a date range is not an amount range");
  assert.equal(amountRangeProblem(500, 100), "The first amount must not be larger than the second.");
  assert.equal(amountRangeProblem(100, undefined), "Enter both amounts.");
  assert.equal(amountRangeProblem(100, 100), null, "equal bounds are fine");
});

/* ------------------------------------------------------------- statuses and dates */

check("one colour per status meaning across finance records", () => {
  assert.equal(BILL_STATUS_TONE.overdue, STATUS_MEANING_TONE.overdue);
  assert.equal(STATUS_MEANING_TONE[INVOICE_STATUS_MEANING.overdue], BILL_STATUS_TONE.overdue, "overdue is the same red on invoices and bills");
  assert.equal(STATUS_MEANING_TONE[INVOICE_STATUS_MEANING.partially_paid], BILL_STATUS_TONE.partially_paid, "partly paid is the same amber");
  assert.equal(STATUS_MEANING_TONE.overdue, "danger");
  assert.equal(STATUS_MEANING_TONE.partial, "warn");
  assert.equal(BILL_STATUS_MEANING.canceled, "void");
  assert.equal(CLAIM_STATUS_TONE.Paid, STATUS_MEANING_TONE.paid);
  assert.equal(CLAIM_STATUS_TONE.Rejected, STATUS_MEANING_TONE.declined);
});

check("table dates are short in the organization's year and carry the year otherwise", () => {
  assert.equal(formatShortDate("2026-11-03", "2026-12-04"), "Nov 3");
  assert.equal(formatShortDate("2025-11-03", "2026-12-04"), "Nov 3, 2025");
});

/* ------------------------------------------------------------- remembered lists */

check("a remembered list without a calculation picks up the list's money total", () => {
  const amount = column("totalCents", FIELD_TYPES.CURRENCY, { config: CENTS, aggregate: "sum" });
  const base: HydratedView = {
    view: { _id: "v", objectMetadataId: "o", name: "All", type: "table", filters: [], filterGroups: [], sorts: [], fieldGroups: [], groups: [], density: "compact", visibility: "system", openRecordIn: "page", isShared: true, isSystem: true, position: 0 },
    columns: [amount],
  };
  const remembered = listViewStateFromTable({ columns: [{ ...amount, aggregateOperation: null }], sorts: [], filters: [], filterGroups: [], viewGroups: [], density: "compact" } as Parameters<typeof listViewStateFromTable>[0]);
  const slices = tableSlicesFromListViewState(base, remembered);
  assert.equal(slices.columns[0].aggregateOperation, "sum");
});

/* ------------------------------------------------------------- previous / next */

check("previous and next step through the table's rows and stop at either end", () => {
  const steps: number[] = [];
  const owner = Symbol("table");
  publishRecordPanelNavigation(owner, { recordId: "b", position: 0, count: 3, step: (delta) => steps.push(delta) });
  const first = recordPanelNavigationFor("b");
  assert.ok(first);
  assert.equal(canStep(first, -1), false, "the first row has no previous");
  assert.equal(canStep(first, 1), true);
  publishRecordPanelNavigation(owner, { recordId: "b", position: 2, count: 3, step: (delta) => steps.push(delta) });
  assert.equal(canStep(recordPanelNavigationFor("b"), 1), false, "the last row has no next");
  assert.equal(recordPanelNavigationFor("elsewhere"), null, "a record the table doesn't show gets no buttons");
  publishRecordPanelNavigation(owner, { recordId: "b", position: -1, count: 3, step: () => undefined });
  assert.equal(canStep(recordPanelNavigationFor("b"), 1), false, "filtered out of the table: no stepping");
  publishRecordPanelNavigation(owner, null);
  assert.equal(recordPanelNavigationFor("b"), null);
});

check("unsaved edits in a panel hold its record", () => {
  let dirty = true;
  const unregister = registerRecordPanelStepGuard("run-1", () => dirty);
  assert.equal(recordPanelHeld("run-1"), true);
  dirty = false;
  assert.equal(recordPanelHeld("run-1"), false);
  unregister();
  dirty = true;
  assert.equal(recordPanelHeld("run-1"), false, "a closed panel holds nothing");
});

console.log(`record panel and finance column checks passed: ${passed}`);
