import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Banner, Field } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { formatDate, pluralize } from "../../../lib/format";
import { addDaysToDateOnly, parseDateOnly } from "../../../../shared/dateOnly";
import { MAX_RATE_AGE_DAYS } from "../../../../shared/exchangeRates";
import { mappedSections, mappingProblems, suggestAccountMappings, type AccountMappingChoice } from "../../../../shared/financeImport/booksMapping";
import { resolveLedger, type BooksSystem, type ResolvedEntry } from "../../../../shared/financeImport/ledgerFile";
import type {
  BooksEntryInput, BooksMappingInput, contextPortable, postEntriesPortable, startPortable,
} from "../../../../shared/functions/booksImport";
import { booksErrorMessage } from "../settings/booksSettings";
import { BooksAccountMappings } from "./BooksAccountMappings";
import type { BooksFile } from "./BooksImportDrawer";
import { RateDownloadForm } from "./ExchangeRatesSection";

type Context = Awaited<ReturnType<typeof contextPortable>>;
type StartResult = Awaited<ReturnType<typeof startPortable>>;
type PostResult = Awaited<ReturnType<typeof postEntriesPortable>>;
type Progress = {
  importId: string;
  accountsCreated: number;
  batches: BooksEntryInput[][];
  next: number;
  posted: number;
  skipped: number;
  converted: number;
  openingPosted: boolean;
};

function postingBatches(entries: BooksEntryInput[]) {
  const batches: BooksEntryInput[][] = [];
  let batch: BooksEntryInput[] = [];
  let lines = 0;
  for (const entry of entries) {
    if (batch.length && (batch.length >= 50 || lines + entry.lines.length > 400)) {
      batches.push(batch);
      batch = [];
      lines = 0;
    }
    batch.push(entry);
    lines += entry.lines.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function PreviewEntries({ entries, duplicates, currency }: { entries: ResolvedEntry[]; duplicates: Set<string>; currency: string }) {
  const shown = entries.slice(0, 20);
  return (
    <details>
      <summary>Preview journal entries ({entries.length})</summary>
      <div className="finance-import__table" role="region" aria-label="Journal import preview" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Lines</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {shown.map((entry) => <tr key={entry.key}>
              <td>{formatDate(entry.date)}</td>
              <td>{entry.memo}{entry.reference && <span className="muted"> · {entry.reference}</span>}</td>
              <td>{entry.lines.length}</td>
              <td>{duplicates.has(entry.key)
                ? "Already imported"
                : !entry.balanced ? <>Unbalanced by <Money cents={Math.abs(entry.differenceCents)} currency={currency} /></>
                  : entry.lines.some((line) => line.currency && line.currency !== currency) ? "Check exchange rates" : "Ready"}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {shown.length < entries.length && <p className="muted">Showing the first {shown.length} of {entries.length} entries.</p>}
    </details>
  );
}

export function BooksImportReview({ file, context, system, societyId, actingUserId, disabled, onBusy }: {
  file: BooksFile;
  context: Context;
  system: BooksSystem;
  societyId: string;
  actingUserId?: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const { chart, savedMappings, baseCurrency } = context;
  const { parsed } = file;
  const start = useMutation(api.booksImport.start);
  const post = useMutation(api.booksImport.postEntries);
  const finish = useMutation(api.booksImport.finish);
  const [choices, setChoices] = useState<Record<string, AccountMappingChoice>>({});
  const [opening, setOpening] = useState(true);
  const [dateEdit, setDateEdit] = useState<string | null>(null);
  const [skipUnbalanced, setSkipUnbalanced] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const mappings = useMemo(
    () => suggestAccountMappings(parsed.accounts, chart, savedMappings).map((row) => ({
      ...row,
      choice: Object.hasOwn(choices, row.source.key) ? choices[row.source.key] : row.choice,
    })),
    [parsed.accounts, chart, savedMappings, choices],
  );
  const resolution = useMemo(() => {
    if (parsed.kind !== "ledger") return null;
    const sections = mappedSections(mappings, chart);
    return resolveLedger(parsed, (key) => sections.get(key));
  }, [parsed, mappings, chart]);
  const keys = useMemo(() => resolution?.entries.map((entry) => entry.key) ?? [], [resolution]);
  const existing = useQuery(api.booksImport.existingKeys, keys.length && !progress ? { societyId, system, keys } : "skip") as string[] | undefined;
  const duplicates = useMemo(() => new Set(existing), [existing]);
  const pending = resolution?.entries.filter((entry) => !duplicates.has(entry.key)) ?? [];
  const postable = pending.filter((entry) => entry.balanced);
  const unbalanced = pending.filter((entry) => !entry.balanced);
  const openings = resolution?.openingBalances.length ?? 0;
  const hasOpening = openings > 0 && !context.openingBalancesPosted && opening;
  const openingDate = dateEdit ?? resolution?.openingDate ?? (parsed.kind === "ledger" ? parsed.firstDate ?? "" : "");
  const dates = [...new Set([...postable.map((entry) => entry.date), ...(hasOpening && openingDate ? [openingDate] : [])])].sort();
  const locked = dates.find((date) => (context.closeDate && date <= context.closeDate)
    || context.closedPeriods.some((period) => date >= period.startDate && date <= period.endDate));
  const problems = mappingProblems(mappings, chart);
  const currencies = new Map(chart.map((account) => [account._id, account.currency ?? baseCurrency]));
  const targetCurrency = new Map(mappings.map(({ source, choice }) => [
    source.key,
    choice.kind === "existing" ? currencies.get(choice.accountId) ?? baseCurrency : baseCurrency,
  ]));
  const rateDates = postable.filter((entry) => entry.lines.some((line) => line.currency && line.currency !== targetCurrency.get(line.accountKey))).map((entry) => entry.date).sort();
  const rateFirst = rateDates[0];
  const rateLast = rateDates.at(-1);
  const ratesStart = rateFirst ? addDaysToDateOnly(rateFirst, -MAX_RATE_AGE_DAYS) ?? rateFirst : undefined;
  const canSubmit = !disabled && !busy && !result && (
    progress || (problems.length === 0 && !locked && (parsed.kind === "chart" || (
      (!keys.length || existing !== undefined)
      && (unbalanced.length === 0 || skipUnbalanced)
      && (!hasOpening || Boolean(parseDateOnly(openingDate)))
      && (postable.length > 0 || hasOpening)
    )))
  );

  const run = async () => {
    if (!canSubmit) return;
    setBusy(true);
    onBusy(true);
    setError("");
    const args = { societyId, ...(actingUserId ? { actingUserId } : {}) };
    try {
      let current = progress;
      if (!current) {
        const options: BooksMappingInput[] = mappings.map(({ source, choice }) => ({
          sourceKey: source.key, ...(source.code ? { sourceCode: source.code } : {}),
          ...(choice.kind === "existing" ? { accountId: choice.accountId } : {
            create: { name: choice.name.trim(), section: choice.section!, ...(choice.code ? { code: choice.code } : {}) },
          }),
        }));
        const started: StartResult = await start({ ...args, system, fileName: file.name, fileHash: file.hash, kind: parsed.kind, dates, mappings: options });
        const accountIds = new Map(started.accountMappings.map(({ sourceKey, accountId }) => [sourceKey, accountId]));
        const accountIdFor = (key: string) => {
          const accountId = accountIds.get(key);
          if (!accountId) throw new Error(`Choose an account for “${key}”.`);
          return accountId;
        };
        // Posted in date order, so the books number them in date order within the import.
        const entries: BooksEntryInput[] = [...postable].sort((a, b) => a.date.localeCompare(b.date)).map(({ key, date, memo, reference, type, lines }) => ({
          key, date, memo, ...(reference ? { reference } : {}), ...(type ? { type } : {}),
          lines: lines.map(({ accountKey, ...line }) => ({ ...line, accountId: accountIdFor(accountKey) })),
        }));
        if (hasOpening && resolution) entries.unshift({
          key: `opening:${openingDate}`, date: openingDate, memo: "Opening balances", opening: true,
          lines: resolution.openingBalances.map(({ accountKey, side, amountCents }) => ({ accountId: accountIdFor(accountKey), side, amountCents })),
        });
        current = {
          importId: started.importId, accountsCreated: started.accountsCreated, batches: postingBatches(entries), next: 0,
          posted: 0, converted: 0, skipped: duplicates.size, openingPosted: false,
        };
        if (parsed.kind === "chart") { setResult(current); return; }
        setProgress(current);
      }
      while (current.next < current.batches.length) {
        const batch: PostResult = await post({ ...args, importId: current.importId, entries: current.batches[current.next] });
        current = {
          ...current, next: current.next + 1, posted: current.posted + batch.posted,
          skipped: current.skipped + batch.skipped, converted: current.converted + batch.converted, openingPosted: current.openingPosted || batch.openingPosted,
        };
        setProgress(current);
      }
      await finish({ ...args, importId: current.importId });
      setResult(current);
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not post the import.");
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  if (result) {
    return (
      <Banner tone="success" title={parsed.kind === "chart" ? "Chart imported" : `Posted ${pluralize(result.posted, "journal entry", "journal entries")}`}>
        {pluralize(result.accountsCreated, "account")} created
        {parsed.kind === "ledger" && ` · ${result.skipped} already imported or skipped · ${result.converted} lines converted`}
        {result.openingPosted && " · Opening balances posted"}
      </Banner>
    );
  }

  return (
    <div className="finance-import__stack">
      {error && <Banner tone="danger">{error}</Banner>}
      {!progress && (
        <>
          <dl className="finance-import__metrics">
            <div><dt>Report</dt><dd>{parsed.kind === "chart" ? "Chart of accounts" : "Journal history"}</dd></div>
            <div><dt>Accounts</dt><dd>{parsed.accounts.length}</dd></div>
            {parsed.kind === "ledger" && <>
              <div><dt>Entries</dt><dd>{parsed.entries.length}</dd></div>
              {parsed.firstDate && parsed.lastDate && <div><dt>Dates</dt><dd>{formatDate(parsed.firstDate)} – {formatDate(parsed.lastDate)}</dd></div>}
            </>}
          </dl>
          {parsed.warnings.map((warning) => <Banner key={warning} tone="warn">{warning}</Banner>)}
          {parsed.skipped.length > 0 && (
            <details><summary>{pluralize(parsed.skipped.length, "skipped report row")}</summary>
              <ul>{parsed.skipped.slice(0, 20).map(({ row, reason }, index) => <li key={`${row}-${index}`}>Row {row} · {reason}</li>)}</ul>
              {parsed.skipped.length > 20 && <p className="muted">Showing the first 20 skipped rows.</p>}
            </details>
          )}
          <BooksAccountMappings rows={mappings} chart={chart} disabled={disabled || busy} onChange={(key, choice) => setChoices((previous) => ({ ...previous, [key]: choice }))} />
          {problems.length > 0 && <Banner tone="warn" title={`Review ${pluralize(problems.length, "account mapping")}`}>{problems[0]}</Banner>}
          {resolution && (
            <>
              {openings > 0 && (context.openingBalancesPosted
                ? <p className="muted">Opening balances are already posted in this workspace.</p>
                : <>
                  <label className="finance-import__check"><input type="checkbox" checked={opening} disabled={busy || disabled} onChange={(event) => setOpening(event.target.checked)} /> Post opening balances for {pluralize(openings, "account")}</label>
                  {opening && <Field label="Opening balance date" required><input type="date" className="input" value={openingDate} disabled={busy || disabled} onChange={(event) => setDateEdit(event.target.value)} /></Field>}
                </>)}
              {keys.length > 0 && existing === undefined && <p role="status">Checking for previously imported entries…</p>}
              {duplicates.size > 0 && <p className="muted">{pluralize(duplicates.size, "entry", "entries")} already imported. They will be skipped.</p>}
              {unbalanced.length > 0 && (
                <label className="finance-import__check"><input type="checkbox" checked={skipUnbalanced} disabled={busy || disabled} onChange={(event) => setSkipUnbalanced(event.target.checked)} /> Skip {pluralize(unbalanced.length, "unbalanced entry", "unbalanced entries")}</label>
              )}
              {locked && <Banner tone="danger">An entry dated {formatDate(locked)} falls in closed books. Choose a report with dates in an open period.</Banner>}
              {!postable.length && !hasOpening && <p className="muted">There are no new entries or opening balances to post.</p>}
              {resolution.entries.length > 0 && <PreviewEntries entries={resolution.entries} duplicates={duplicates} currency={baseCurrency} />}
            </>
          )}
        </>
      )}
      {progress && <p role="status">Posted {pluralize(progress.posted, "journal entry", "journal entries")} · {progress.next} of {progress.batches.length} batches complete.</p>}
      {ratesStart && rateLast && !busy && !disabled && (
        <details>
          <summary>Fetch exchange rates for this import</summary>
          <p className="muted">Fetch Bank of Canada rates for the foreign-currency entries. Rates can be fetched in ranges of up to 400 calendar days.</p>
          <RateDownloadForm key={`${ratesStart}-${rateLast}`} societyId={societyId} startDate={ratesStart} endDate={rateLast} />
        </details>
      )}
      <button type="button" className="btn btn--accent" disabled={!canSubmit} onClick={() => void run()}>
        {busy ? "Importing…" : progress ? "Continue import" : parsed.kind === "chart" ? "Import chart of accounts" : "Post journal entries"}
      </button>
    </div>
  );
}
