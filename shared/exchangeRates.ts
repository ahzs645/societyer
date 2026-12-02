/**
 * Bank of Canada daily exchange rates (the Valet API, group FX_RATES_DAILY):
 * Canadian dollars per one unit of each foreign currency, published once each
 * business day around 16:30 ET. Rates are kept as the decimal text the Bank
 * publishes (exact) plus micro-units for the invoice FX fields.
 *
 * Reading: a date with no rate (weekends, holidays, today before 16:30) uses
 * the latest earlier rate, at most a week old, and says which day it is from.
 * Converting between two foreign currencies goes through the Canadian dollar.
 */

export const BANK_OF_CANADA_SOURCE = "Bank of Canada";
export const BANK_OF_CANADA_VALET = "https://www.bankofcanada.ca/valet";
/** Older rates than this before the date asked for are not used. */
export const MAX_RATE_AGE_DAYS = 7;
/** At most this many days are fetched or saved at once. */
export const MAX_RATE_DAYS = 400;

export type DailyRate = { currency: string; date: string; rate: string };
export type StoredRate = DailyRate & { rateMicros: number };
export type RateQuote = {
  from: string;
  to: string;
  /** Units of `to` per one unit of `from`, as decimal text (up to 10 places). */
  rate: string;
  rateMicros: number;
  /** The Bank's publication day the rate comes from. */
  asOfDate: string;
  source: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,6}(\.\d{1,10})?$/;

export function isCurrencyCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

/** The Valet URL for the daily rates between two dates (inclusive). */
export function valetUrl(startDate: string, endDate: string): string {
  if (!DATE.test(startDate) || !DATE.test(endDate)) throw new Error("Choose valid dates.");
  return `${BANK_OF_CANADA_VALET}/observations/group/FX_RATES_DAILY/json?start_date=${startDate}&end_date=${endDate}`;
}

/** Decimal rate text to micro-units (rounded half up). */
export function rateToMicros(rate: string): number {
  if (!RATE.test(rate)) throw new Error(`“${rate}” is not an exchange rate.`);
  const [whole, fraction = ""] = rate.split(".");
  const padded = (fraction + "0000000").slice(0, 7);
  const micros = Number(whole) * 1_000_000 + Math.floor(Number(padded) / 10) + (Number(padded[6]) >= 5 ? 1 : 0);
  return micros;
}

type ValetObservation = Record<string, unknown> & { d?: unknown };

/**
 * Read the Valet JSON response: one entry per currency and day. Unknown
 * series, blank values and anything malformed are dropped; a response that
 * isn't Valet's shape throws.
 */
export function parseValetRates(body: unknown): DailyRate[] {
  if (!body || typeof body !== "object") throw new Error("The Bank of Canada sent something unexpected.");
  const observations = (body as { observations?: unknown }).observations;
  if (!Array.isArray(observations)) throw new Error("The Bank of Canada response has no rates in it.");
  if (observations.length > MAX_RATE_DAYS) throw new Error(`Ask for at most ${MAX_RATE_DAYS} days of rates at once.`);
  const rates: DailyRate[] = [];
  for (const raw of observations as ValetObservation[]) {
    if (!raw || typeof raw !== "object" || typeof raw.d !== "string" || !DATE.test(raw.d)) continue;
    for (const [series, cell] of Object.entries(raw)) {
      const match = /^FX([A-Z]{3})CAD$/.exec(series);
      if (!match || !cell || typeof cell !== "object") continue;
      const value = (cell as { v?: unknown }).v;
      if (typeof value !== "string" || !RATE.test(value.trim())) continue;
      const rate = value.trim();
      if (Number(rate) <= 0) continue;
      rates.push({ currency: match[1], date: raw.d, rate });
    }
  }
  return rates;
}

/** Validate rates handed to the save mutation; throws on the first bad one. */
export function validateDailyRates(rates: ReadonlyArray<DailyRate>): StoredRate[] {
  if (!Array.isArray(rates)) throw new Error("No rates to save.");
  if (rates.length > MAX_RATE_DAYS * 40) throw new Error("Too many rates at once.");
  return rates.map((row) => {
    if (!isCurrencyCode(row.currency) || row.currency === "CAD") throw new Error("Each rate needs a foreign currency code.");
    if (!DATE.test(row.date)) throw new Error("Each rate needs a date.");
    if (typeof row.rate !== "string" || !RATE.test(row.rate) || Number(row.rate) <= 0) throw new Error(`The ${row.currency} rate for ${row.date} is not valid.`);
    return { currency: row.currency, date: row.date, rate: row.rate, rateMicros: rateToMicros(row.rate) };
  });
}

function daysBetween(earlier: string, later: string): number {
  return Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86_400_000);
}

/** The rate for a currency on a date: that day's, else the latest within MAX_RATE_AGE_DAYS before it. */
export function rateOnOrBefore(rates: ReadonlyArray<StoredRate>, currency: string, date: string): StoredRate | null {
  let best: StoredRate | null = null;
  for (const row of rates) {
    if (row.currency !== currency || row.date > date) continue;
    if (!best || row.date > best.date) best = row;
  }
  return best && daysBetween(best.date, date) <= MAX_RATE_AGE_DAYS ? best : null;
}

/** Exact decimal division a / b to `places` decimals (half up), on decimal text. */
function divideDecimal(a: string, b: string, places: number): string {
  const scale = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return { int: BigInt(whole + fraction), exp: fraction.length };
  };
  const x = scale(a);
  const y = scale(b);
  if (y.int === 0n) throw new Error("Division by a zero rate.");
  // a/b = (x.int / 10^x.exp) / (y.int / 10^y.exp)
  const numerator = x.int * 10n ** BigInt(y.exp + places + 1);
  const denominator = y.int * 10n ** BigInt(x.exp);
  const raw = numerator / denominator;
  const rounded = (raw + 5n) / 10n;
  const text = rounded.toString().padStart(places + 1, "0");
  const whole = text.slice(0, text.length - places);
  const fraction = text.slice(text.length - places).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * Units of `to` per one `from` on `date` from stored Bank of Canada rates,
 * or null when a rate is missing. CAD needs no rate.
 */
export function quoteRate(rates: ReadonlyArray<StoredRate>, from: string, to: string, date: string): RateQuote | null {
  if (!isCurrencyCode(from) || !isCurrencyCode(to) || !DATE.test(date)) return null;
  if (from === to) return { from, to, rate: "1", rateMicros: 1_000_000, asOfDate: date, source: BANK_OF_CANADA_SOURCE };
  const fromRate = from === "CAD" ? null : rateOnOrBefore(rates, from, date);
  const toRate = to === "CAD" ? null : rateOnOrBefore(rates, to, date);
  if ((from !== "CAD" && !fromRate) || (to !== "CAD" && !toRate)) return null;
  const fromCad = fromRate?.rate ?? "1";
  const toCad = toRate?.rate ?? "1";
  const rate = to === "CAD" ? fromCad : divideDecimal(fromCad, toCad, 10);
  const asOfDate = [fromRate?.date, toRate?.date].filter((value): value is string => Boolean(value)).sort()[0] ?? date;
  return { from, to, rate, rateMicros: rateToMicros(rate), asOfDate, source: BANK_OF_CANADA_SOURCE };
}

/** Convert integer cents with a decimal rate (round half away from zero, once). */
export function convertCents(amountCents: number, rate: string): number {
  if (!Number.isSafeInteger(amountCents)) throw new Error("Amounts must be whole cents.");
  if (!RATE.test(rate)) throw new Error("The exchange rate is not valid.");
  const [whole, fraction = ""] = rate.split(".");
  const numerator = BigInt(whole + fraction);
  const denominator = 10n ** BigInt(fraction.length);
  const absolute = (BigInt(Math.abs(amountCents)) * numerator * 2n + denominator) / (2n * denominator);
  const converted = Number(absolute) * Math.sign(amountCents);
  if (!Number.isSafeInteger(converted)) throw new Error("The converted amount is too large.");
  return converted;
}

/** A plain label for a quote: "1 USD = 1.3954 CAD (Bank of Canada, 2026-11-28)". */
export function quoteLabel(quote: RateQuote): string {
  return `1 ${quote.from} = ${quote.rate} ${quote.to} (${quote.source}, ${quote.asOfDate})`;
}
