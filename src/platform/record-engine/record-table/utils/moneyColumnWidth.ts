import type { CurrencyFieldConfig, RecordField } from "../../types";
import { DEFAULT_CURRENCY, formatMoney } from "../../../../lib/money";

/*
 * Money columns are never narrower than their widest amount, so "$30,700.00"
 * cannot read "$30,70". The width is estimated from the formatted text of the
 * largest amount among the table's rows (tabular figures make every digit the
 * same width), not measured, so it is cheap enough to run on every render.
 */

/** Approximate advance of a tabular digit, "$" or "−" in the table's 14px font. */
const WIDE_CHAR_PX = 8.6;
/** "," "." and spaces. */
const NARROW_CHAR_PX = 4.4;
/** Cell padding (8px a side), plus room for the sort arrow and a little air. */
const CELL_CHROME_PX = 28;

/** Pixel width the text of one formatted amount needs. */
export function moneyTextWidth(text: string): number {
  let width = 0;
  for (const char of text) width += /[.,\s']/.test(char) ? NARROW_CHAR_PX : WIDE_CHAR_PX;
  return Math.ceil(width);
}

/** The currency a row's amount is in: the row's own `currency` when it has one, else the column's. */
export function rowCurrency(record: unknown, column: RecordField): string {
  const own = record && typeof record === "object" ? (record as { currency?: unknown }).currency : undefined;
  if (typeof own === "string" && /^[A-Z]{3}$/.test(own)) return own;
  return ((column.field.config ?? {}) as CurrencyFieldConfig).currencyCode || DEFAULT_CURRENCY;
}

/** A money cell's value in cents (the field stores cents or dollars), or null when empty. */
export function moneyCellCents(record: unknown, column: RecordField): number | null {
  if (!record || typeof record !== "object") return null;
  const raw = (record as Record<string, unknown>)[column.field.name];
  if (raw === null || raw === undefined || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  const config = (column.field.config ?? {}) as CurrencyFieldConfig;
  return config.isCents ? value : Math.round(value * 100);
}

const cache = new WeakMap<readonly unknown[], Map<string, number>>();

/**
 * The width (px) a money column needs to show its widest amount among
 * `records` in full, including a minus sign and a foreign currency symbol.
 * 0 when there is nothing to show.
 */
export function moneyColumnFitWidth(column: RecordField, records: readonly unknown[]): number {
  const config = (column.field.config ?? {}) as CurrencyFieldConfig;
  const key = `${column.field.name}:${config.isCents ? "c" : "d"}:${config.currencyCode ?? ""}`;
  let byColumn = cache.get(records);
  if (!byColumn) {
    byColumn = new Map();
    cache.set(records, byColumn);
  }
  const cached = byColumn.get(key);
  if (cached !== undefined) return cached;
  // The widest text comes from the largest magnitude; a negative adds "−", a
  // foreign currency its symbol. Track the worst case of each.
  let largest = 0;
  let negative = false;
  let widestCurrency = config.currencyCode || DEFAULT_CURRENCY;
  for (const record of records) {
    const cents = moneyCellCents(record, column);
    if (cents === null) continue;
    if (Math.abs(cents) > largest) largest = Math.abs(cents);
    if (cents < 0) negative = true;
    const currency = rowCurrency(record, column);
    if (currency !== DEFAULT_CURRENCY) widestCurrency = currency;
  }
  const text = formatMoney(negative ? -largest : largest, { currency: widestCurrency });
  const width = largest === 0 && !records.length ? 0 : moneyTextWidth(text) + CELL_CHROME_PX;
  byColumn.set(key, width);
  return width;
}
