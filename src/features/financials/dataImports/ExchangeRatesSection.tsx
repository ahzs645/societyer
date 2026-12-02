import { useId, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Banner, Field } from "../../../components/ui";
import { formatDate, pluralize } from "../../../lib/format";
import { addDaysToDateOnly, parseDateOnly, todayDateOnly } from "../../../../shared/dateOnly";
import {
  MAX_RATE_DAYS, isCurrencyCode, parseValetRates, quoteLabel, valetUrl, type RateQuote,
} from "../../../../shared/exchangeRates";
import type { ratesPortable, storeRates } from "../../../../shared/functions/exchangeRates";
import { booksErrorMessage } from "../settings/booksSettings";

type StoredRates = Awaited<ReturnType<typeof ratesPortable>>;
type DownloadResult = Awaited<ReturnType<typeof storeRates>>;
const DAY_MS = 86_400_000;

export function RateDownloadForm({ societyId, startDate, endDate }: { societyId: string; startDate: string; endDate: string }) {
  const save = useMutation(api.exchangeRates.saveBankOfCanadaRates);
  const [start, setStart] = useState(startDate);
  const [end, setEnd] = useState(endDate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DownloadResult | null>(null);

  const fetchRates = async () => {
    const first = parseDateOnly(start);
    const last = parseDateOnly(end);
    setError("");
    setResult(null);
    if (!first || !last || start > end || end > todayDateOnly()) {
      setError("Choose a start date and an end date through today.");
      return;
    }
    if ((Date.parse(end) - Date.parse(start)) / DAY_MS >= MAX_RATE_DAYS) {
      setError(`Fetch up to ${MAX_RATE_DAYS} calendar days at a time.`);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(valetUrl(start, end), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error(`Bank of Canada returned HTTP ${response.status}. Try again in a moment.`);
      const text = await response.text();
      if (text.length > 2_000_000) throw new Error("The Bank of Canada response was unexpectedly large.");
      const rates = parseValetRates(JSON.parse(text));
      if (!rates.length) throw new Error("No rates were published for those dates. Include at least one business day.");
      const summary = { received: 0, inserted: 0, updated: 0 };
      // Save manageable batches while preserving exact published decimal values.
      for (let offset = 0; offset < rates.length; offset += 1_000) {
        const batch: DownloadResult = await save({ societyId, rates: rates.slice(offset, offset + 1_000) });
        summary.received += batch.received;
        summary.inserted += batch.inserted;
        summary.updated += batch.updated;
      }
      setResult(summary);
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not fetch Bank of Canada rates.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="finance-import__stack">
      <div className="finance-import__grid">
        <Field label="Rates from"><input type="date" className="input" value={start} max={end || todayDateOnly()} disabled={busy} onChange={(event) => { setStart(event.target.value); setResult(null); }} /></Field>
        <Field label="Rates through"><input type="date" className="input" value={end} min={start} max={todayDateOnly()} disabled={busy} onChange={(event) => { setEnd(event.target.value); setResult(null); }} /></Field>
      </div>
      <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void fetchRates()}>{busy ? "Fetching rates…" : "Fetch Bank of Canada rates"}</button>
      {error && <Banner tone="danger">{error}</Banner>}
      {result && <Banner tone="success" title={`Received ${pluralize(result.received, "daily rate")}`}>{result.inserted} added · {result.updated} updated · {result.received - result.inserted - result.updated} already saved</Banner>}
    </div>
  );
}

export function ExchangeRatesSection({ societyId, canWrite }: { societyId: string; canWrite: boolean }) {
  const titleId = useId();
  const rates = useQuery(api.exchangeRates.rates, { societyId }) as StoredRates | undefined;
  const today = todayDateOnly();
  const [from, setFrom] = useState("USD");
  const [to, setTo] = useState("CAD");
  const [date, setDate] = useState(today);
  const fromCode = from.trim().toUpperCase();
  const toCode = to.trim().toUpperCase();
  const valid = Boolean(parseDateOnly(date) && date <= today && isCurrencyCode(fromCode) && isCurrencyCode(toCode) && fromCode !== toCode);
  const quote = useQuery(api.exchangeRates.quote, valid ? { societyId, from: fromCode, to: toCode, date } : "skip") as RateQuote | null | undefined;

  return (
    <section className="card settings-section books-settings__card finance-import__stack" aria-labelledby={titleId} id="exchange-rates">
      <h2 className="settings-section__title" id={titleId}>Exchange rates</h2>
      <p className="muted">Save daily Bank of Canada rates for books imports and look up a currency pair. A lookup can use a publication up to seven days before the requested date.</p>
      {canWrite && <RateDownloadForm societyId={societyId} startDate={addDaysToDateOnly(today, -30) ?? today} endDate={today} />}
      <fieldset className="finance-import__fieldset finance-import__stack">
        <legend>Look up a rate</legend>
        <div className="finance-import__grid finance-import__grid--three">
          <Field label="From currency" hint="Three-letter code"><input className="input" value={from} maxLength={3} onChange={(event) => setFrom(event.target.value.toUpperCase())} /></Field>
          <Field label="To currency" hint="Three-letter code"><input className="input" value={to} maxLength={3} onChange={(event) => setTo(event.target.value.toUpperCase())} /></Field>
          <Field label="Rate date"><input className="input" type="date" value={date} max={today} onChange={(event) => setDate(event.target.value)} /></Field>
        </div>
        {valid && <p role="status">{quote === undefined ? "Looking up rate…" : quote ? quoteLabel(quote) : "No saved rate for this currency pair and date."}</p>}
        {!valid && <p className="muted">Enter two different currency codes and a date through today.</p>}
      </fieldset>
      {rates === undefined ? <p role="status">Loading stored rates…</p> : rates.currencies.length ? (
        <details>
          <summary>{rates.truncated ? "Recent" : "Latest"} saved rates ({rates.currencies.length} currencies)</summary>
          <p className="muted">{pluralize(rates.count, "observation")} {rates.truncated ? "in this summary" : "stored"}{rates.firstDate && rates.lastDate ? `. Available dates run from ${formatDate(rates.firstDate)} to ${formatDate(rates.lastDate)}` : ""}.</p>
          <div className="finance-import__table" role="region" aria-label="Stored exchange rates" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Currency</th><th scope="col">CAD per unit</th><th scope="col">Published</th></tr></thead>
              <tbody>{rates.currencies.map((row) => <tr key={row.currency}><td>{row.currency}</td><td className="num">{row.rate}</td><td>{formatDate(row.date)}</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      ) : <p className="muted">No Bank of Canada rates saved yet.</p>}
      <p><a href="https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/" target="_blank" rel="noreferrer">Bank of Canada daily exchange rates</a></p>
    </section>
  );
}
