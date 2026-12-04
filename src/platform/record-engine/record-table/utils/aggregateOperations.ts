import { FIELD_TYPES, type FieldType, type CurrencyFieldConfig } from "../../types/FieldType";
import type { AggregateOperation, RecordField } from "../../types/View";
import { isEmptyValue } from "./filterRecords";
import { DEFAULT_CURRENCY, formatMoney } from "../../../../lib/money";
import { moneyCellCents, rowCurrency } from "./moneyColumnWidth";

const NUMERIC_OPERATIONS: AggregateOperation[] = ["sum", "avg", "min", "max"];
const DATE_OPERATIONS: AggregateOperation[] = ["min", "max"];
const STANDARD_OPERATIONS: AggregateOperation[] = [
  "count",
  "countEmpty",
  "countNotEmpty",
  "countUniqueValues",
  "percentageEmpty",
  "percentageNotEmpty",
];

export function getAvailableAggregateOperationsForFieldType(
  fieldType?: FieldType,
): AggregateOperation[] {
  if (fieldType === FIELD_TYPES.RELATION) return ["count", "countEmpty", "countNotEmpty"];
  if (!fieldType) return STANDARD_OPERATIONS;
  if (isNumericFieldType(fieldType)) return [...STANDARD_OPERATIONS, ...NUMERIC_OPERATIONS];
  if (fieldType === FIELD_TYPES.DATE || fieldType === FIELD_TYPES.DATE_TIME) {
    return [...STANDARD_OPERATIONS, ...DATE_OPERATIONS];
  }
  return STANDARD_OPERATIONS;
}

export function isAggregateOperationValidForFieldType({
  operation,
  fieldType,
}: {
  operation?: AggregateOperation | null;
  fieldType?: FieldType;
}) {
  if (!operation) return true;
  return getAvailableAggregateOperationsForFieldType(fieldType).includes(operation);
}

export function defaultAggregateOperation(column: RecordField): AggregateOperation | null {
  if (isNumericFieldType(column.field.fieldType)) return "sum";
  if (
    column.field.fieldType === FIELD_TYPES.SELECT ||
    column.field.fieldType === FIELD_TYPES.MULTI_SELECT
  ) {
    return "countUniqueValues";
  }
  return null;
}

export function aggregateRecordValues({
  column,
  records,
  operation = column.aggregateOperation ?? defaultAggregateOperation(column),
}: {
  column: RecordField;
  records: any[];
  operation?: AggregateOperation | null;
}) {
  if (!operation || !isAggregateOperationValidForFieldType({ operation, fieldType: column.field.fieldType })) {
    return "";
  }

  const rawValues = records.map((record) => record[column.field.name]);
  const filledValues = rawValues.filter((value) => !isEmptyValue(value));

  if (operation === "count") return `${records.length} total`;
  if (operation === "countEmpty") return `${rawValues.length - filledValues.length} empty`;
  if (operation === "countNotEmpty") return `${filledValues.length} filled`;
  if (operation === "percentageEmpty") return formatPercent(rawValues.length - filledValues.length, rawValues.length);
  if (operation === "percentageNotEmpty") return formatPercent(filledValues.length, rawValues.length);
  if (operation === "countUniqueValues") return `${uniqueValueCount(filledValues)} unique`;

  if (column.field.fieldType === FIELD_TYPES.DATE || column.field.fieldType === FIELD_TYPES.DATE_TIME) {
    const times = filledValues.map((value) => Date.parse(String(value))).filter(Number.isFinite);
    if (times.length === 0) return "";
    const time = operation === "min" ? Math.min(...times) : operation === "max" ? Math.max(...times) : null;
    return time ? `${operation === "min" ? "Earliest" : "Latest"} ${new Date(time).toLocaleDateString()}` : "";
  }

  // Money is totalled per currency: rows in another currency are never added
  // to the home currency's total.
  if (operation === "sum" && column.field.fieldType === FIELD_TYPES.CURRENCY) return formatCurrencyTotals(sumByCurrency(column, records));
  const value = aggregateNumericValue({ column, records, operation });
  if (value === null) return "";
  const formatted = formatAggregateNumber(column, value);
  if (operation === "sum") return `Sum ${formatted}`;
  if (operation === "avg") return `Avg ${formatted}`;
  if (operation === "min") return `Min ${formatted}`;
  if (operation === "max") return `Max ${formatted}`;
  return "";
}

/** At most this many currencies are listed side by side in a total; more reads "Several currencies". */
const MAX_LISTED_CURRENCIES = 3;

/**
 * A money column's total in each currency among `records` (the row's own
 * `currency`, else the column's), home currency first, then by code. Empty
 * cells are skipped.
 */
export function sumByCurrency(column: RecordField, records: readonly unknown[]): Array<{ currency: string; cents: number }> {
  const totals = new Map<string, number>();
  for (const record of records) {
    const cents = moneyCellCents(record, column);
    if (cents === null) continue;
    const currency = rowCurrency(record, column);
    totals.set(currency, (totals.get(currency) ?? 0) + cents);
  }
  return [...totals.entries()]
    .map(([currency, cents]) => ({ currency, cents }))
    .sort((a, b) => (a.currency === DEFAULT_CURRENCY ? -1 : b.currency === DEFAULT_CURRENCY ? 1 : a.currency.localeCompare(b.currency)));
}

/**
 * Per-currency totals as one line: "$1,250.00", or "$1,250.00 · US$40.00"
 * when rows are in more than one currency (never added together), or
 * "Several currencies" past three. Empty when there is nothing to total.
 */
export function formatCurrencyTotals(totals: ReadonlyArray<{ currency: string; cents: number }>): string {
  if (totals.length === 0) return "";
  if (totals.length > MAX_LISTED_CURRENCIES) return "Several currencies";
  return totals.map((total) => formatMoney(total.cents, { currency: total.currency })).join(" · ");
}

const NUMERIC_AGGREGATES = new Set<AggregateOperation>(NUMERIC_OPERATIONS);

/** sum / avg / min / max of a numeric column (stored units); null when nothing to aggregate. */
export function aggregateNumericValue({
  column,
  records,
  operation,
}: {
  column: RecordField;
  records: any[];
  operation: AggregateOperation;
}): number | null {
  if (!NUMERIC_AGGREGATES.has(operation) || !isNumericFieldType(column.field.fieldType)) return null;
  const numbers: number[] = [];
  for (const record of records) {
    const raw = record[column.field.name];
    if (isEmptyValue(raw)) continue;
    const number = Number(raw);
    if (Number.isFinite(number)) numbers.push(number);
  }
  if (numbers.length === 0) return null;
  if (operation === "sum") return numbers.reduce((sum, value) => sum + value, 0);
  if (operation === "avg") return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
  if (operation === "min") return Math.min(...numbers);
  return Math.max(...numbers);
}

/** The operation a group header shows for a numeric column: its footer choice when numeric, else the sum. */
export function groupAggregateOperation(column: RecordField): AggregateOperation | null {
  if (!isNumericFieldType(column.field.fieldType) || column.field.fieldType === FIELD_TYPES.RATING) return null;
  return column.aggregateOperation && NUMERIC_AGGREGATES.has(column.aggregateOperation) ? column.aggregateOperation : "sum";
}

/**
 * Same formatting as the cells: currency through formatMoney (CAD by
 * default, the field's currency when set, minus-sign negatives), numbers
 * grouped with up to two decimals.
 */
export function formatAggregateNumber(column: RecordField, value: number) {
  if (column.field.fieldType === FIELD_TYPES.CURRENCY) {
    const config = column.field.config as CurrencyFieldConfig | undefined;
    const cents = config?.isCents ? value : value * 100;
    return formatMoney(cents, { currency: config?.currencyCode ?? DEFAULT_CURRENCY });
  }
  return formatNumber(value);
}

function isNumericFieldType(fieldType: FieldType) {
  return (
    fieldType === FIELD_TYPES.NUMBER ||
    fieldType === FIELD_TYPES.CURRENCY ||
    fieldType === FIELD_TYPES.RATING
  );
}

function uniqueValueCount(values: unknown[]) {
  return new Set(values.flatMap((value) => (Array.isArray(value) ? value : [value])).map(String)).size;
}

function formatPercent(part: number, total: number) {
  if (total === 0) return "0%";
  return `${formatNumber((part / total) * 100)}%`;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}
