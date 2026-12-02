/**
 * PORTABLE FUNCTIONS: Bank of Canada daily exchange rates kept per workspace
 * (`exchangeRates`), and the rate for a currency pair on a date.
 *
 * Rates are fetched from the Bank's Valet API by the browser (any runtime;
 * the API allows it) or, on hosted Convex, by the daily cron
 * (convex/exchangeRatesActions.ts), and saved here. Wherever an amount is
 * converted (invoice and payment exchange rates, an expense or bank line in
 * another currency, a books import line in another currency) the rate
 * offered is `quotePortable`'s: that day's rate, or the latest within a week
 * before it, with its date and source recorded beside the converted amount.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable } from "./permissions";
import { MAX_RATE_AGE_DAYS, isCurrencyCode, quoteRate, validateDailyRates, type DailyRate, type RateQuote, type StoredRate } from "../exchangeRates";
import { addDaysToDateOnly } from "../dateOnly";

type RateRow = PortableDoc & { societyId: string; currency: string; date: string; rate: string; rateMicros: number; source: string; fetchedAtISO: string };

const RATE_SUMMARY_LIMIT = 5_000;
const RATE_BATCH_LIMIT = 2_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Stored rates for one currency from `from` to `to` (inclusive). */
export async function ratesBetween(ctx: PortableQueryCtx, societyId: string, currency: string, from: string, to: string): Promise<StoredRate[]> {
  const rows = await ctx.db
    .query<RateRow>("exchangeRates")
    .withIndex("by_society_currency_date", (q) => q.eq("societyId", societyId).eq("currency", currency).gte("date", from).lte("date", to))
    .collect();
  return rows.map((row) => ({ currency: row.currency, date: row.date, rate: row.rate, rateMicros: row.rateMicros }));
}

/** The Bank of Canada quote for `from` → `to` on `date`, or null without a recent enough rate. No permission check. */
export async function quoteFor(ctx: PortableQueryCtx, societyId: string, from: string, to: string, date: string): Promise<RateQuote | null> {
  if (!isCurrencyCode(from) || !isCurrencyCode(to) || !DATE.test(date)) return null;
  if (from === to) return quoteRate([], from, to, date);
  const start = addDaysToDateOnly(date, -MAX_RATE_AGE_DAYS) ?? date;
  const rates = [
    ...(from === "CAD" ? [] : await ratesBetween(ctx, societyId, from, start, date)),
    ...(to === "CAD" ? [] : await ratesBetween(ctx, societyId, to, start, date)),
  ];
  return quoteRate(rates, from, to, date);
}

/** The exchange rate to offer for converting `from` into `to` on `date`. */
export async function quotePortable(ctx: PortableQueryCtx, args: { societyId: string; from: string; to: string; date: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const from = String(args.from ?? "").trim().toUpperCase();
  const to = String(args.to ?? "").trim().toUpperCase();
  return quoteFor(ctx, args.societyId, from, to, String(args.date ?? ""));
}

/** The latest stored rate per currency, and when rates were last fetched. */
export async function ratesPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const byDate = () => ctx.db.query<RateRow>("exchangeRates").withIndex("by_society_date", (q) => q.eq("societyId", societyId));
  const [recent, oldest] = await Promise.all([byDate().order("desc").take(RATE_SUMMARY_LIMIT + 1), byDate().first()]);
  const truncated = recent.length > RATE_SUMMARY_LIMIT;
  const rows = truncated ? recent.slice(0, RATE_SUMMARY_LIMIT) : recent;
  const latest = new Map<string, RateRow>();
  const previous = new Map<string, RateRow>();
  let lastFetchedAtISO: string | undefined;
  for (const row of rows) {
    const current = latest.get(row.currency);
    if (!current || row.date > current.date) {
      if (current) previous.set(row.currency, current);
      latest.set(row.currency, row);
    } else {
      const before = previous.get(row.currency);
      if (!before || row.date > before.date) previous.set(row.currency, row);
    }
    if (!lastFetchedAtISO || row.fetchedAtISO > lastFetchedAtISO) lastFetchedAtISO = row.fetchedAtISO;
  }
  const currencies = [...latest.values()]
    .map((row) => ({ currency: row.currency, date: row.date, rate: row.rate, previousRate: previous.get(row.currency)?.rate }))
    .sort((a, b) => (a.currency === "USD" ? -1 : b.currency === "USD" ? 1 : a.currency.localeCompare(b.currency)));
  const lastDate = currencies.reduce<string | undefined>((max, row) => (!max || row.date > max ? row.date : max), undefined);
  return { currencies, count: rows.length, truncated, firstDate: oldest?.date, lastDate, lastFetchedAtISO };
}

/** Insert or update rates (one row per currency and day). No permission check: callers check. */
export async function storeRates(ctx: PortableMutationCtx, societyId: string, rates: ReadonlyArray<DailyRate>) {
  if (rates.length > RATE_BATCH_LIMIT) throw new Error(`Save at most ${RATE_BATCH_LIMIT} daily rates at a time.`);
  const valid = validateDailyRates(rates);
  const nowISO = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  const byCurrency = new Map<string, StoredRate[]>();
  for (const row of valid) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);
  for (const [currency, list] of byCurrency) {
    const dates = list.map((row) => row.date).sort();
    const existing = await ctx.db
      .query<RateRow>("exchangeRates")
      .withIndex("by_society_currency_date", (q) => q.eq("societyId", societyId).eq("currency", currency).gte("date", dates[0]).lte("date", dates[dates.length - 1]))
      .collect();
    const byDate = new Map(existing.map((row) => [row.date, row]));
    for (const row of list) {
      const old = byDate.get(row.date);
      if (old) {
        if (old.rate !== row.rate) {
          await ctx.db.patch(old._id, { rate: row.rate, rateMicros: row.rateMicros, fetchedAtISO: nowISO });
          updated += 1;
        }
        continue;
      }
      await ctx.db.insert("exchangeRates", { societyId, currency, date: row.date, rate: row.rate, rateMicros: row.rateMicros, source: "bankofcanada", fetchedAtISO: nowISO });
      byDate.set(row.date, { _id: "new", societyId, currency, date: row.date, rate: row.rate, rateMicros: row.rateMicros, source: "bankofcanada", fetchedAtISO: nowISO });
      inserted += 1;
    }
  }
  return { inserted, updated, received: valid.length };
}

/** Save Bank of Canada rates fetched by the browser. */
export async function saveBankOfCanadaRatesPortable(ctx: PortableMutationCtx, args: { societyId: string; rates: DailyRate[] }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  return storeRates(ctx, args.societyId, args.rates);
}
