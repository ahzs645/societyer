import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BookOpen } from "lucide-react";
import { EmptyState, SkeletonRows } from "../../../components/ui";
import { formatDateTime, pluralize } from "../../../lib/format";
import type { SelectOption } from "../../../components/Select";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { LEDGER_SOURCE_KINDS, LEDGER_SOURCE_LABELS, buildGroupedGeneralLedger, reportCurrencies, type LedgerSourceKind } from "../../../../shared/booksReports";
import { accountLabel, groupedLedgerSheet } from "./generalLedgerExport";
import { useCompleteBooks } from "./useCompleteBooks";
import { GroupedLedgerTable } from "./GroupedLedgerTable";
import { LedgerEntryPanel } from "./LedgerEntryPanel";
import { LedgerFilterControls, type LedgerFilterValues } from "./LedgerFilterControls";
import { JournalNumberFinder } from "../components/JournalNumber";
import { ReportPdfDownload } from "./ReportPdfDownload";
import { SheetDownloadMenu } from "./SheetDownloadMenu";
import { groupedLedgerPdfData } from "./brandedReportData";
import { BASIS_LABELS, describeFilter, toReportFilter } from "./reportFilters";
import { REPORT_PRESETS, formatPeriodRange, rangeProblem } from "./reportPeriods";
import { PeriodControl, ReportFilterControls, ReportOptions, ReportToolbar, reportOptionsActive } from "./ReportToolbar";
import type { ReportState, ReportStateActions } from "./useReportState";
import type { BooksSettingsView, ChartAccountOption, ReportContext } from "./types";

const isSourceKind = (value: string): value is LedgerSourceKind => (LEDGER_SOURCE_KINDS as readonly string[]).includes(value);
const listParam = (value: string | null) => [...new Set((value ?? "").split(",").map((part) => part.trim()).filter(Boolean))];
const centsParam = (value: string | null) => {
  if (value == null || value === "") return null;
  const cents = Math.trunc(Number(value));
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
};

/**
 * General ledger for a date range, grouped by account in chart order: each
 * account's opening balance, its lines with the balance after each, the
 * totals and the closing balance. Several accounts can be picked, and lines
 * filtered by vendor or customer, source, amount, fund, program and tag;
 * balances always count every line. A line opens its entry in a side panel.
 */
export function GeneralLedgerReport({
  context,
  accounts,
  settings,
  state,
  actions,
}: {
  context: ReportContext;
  accounts: ChartAccountOption[];
  settings: BooksSettingsView;
  state: ReportState;
  actions: ReportStateActions;
}) {
  const { canWrite } = useFinancePermissions();
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => toReportFilter(state.filter, context.tags.groupOf), [state.filter, context.tags]);
  const filterText = useMemo(
    () => describeFilter(state.filter, context.fundNames, { tagName: context.tags.tagName, groupName: (id) => context.tags.group(context.tags.groupOf(id) ?? "")?.name }),
    [state.filter, context.fundNames, context.tags],
  );
  const problem = rangeProblem(state.range);
  // Ids from another workspace or a deleted account are dropped rather than failing the report.
  const known = useMemo(() => new Set(accounts.map((account) => String(account._id))), [accounts]);
  const accountIds = useMemo(() => state.accountIds.filter((id) => known.has(id)), [state.accountIds, known]);
  const values: LedgerFilterValues = useMemo(() => ({
    accountIds,
    counterpartyIds: listParam(params.get("cp")),
    sources: listParam(params.get("src")).filter(isSourceKind),
    minAmountCents: centsParam(params.get("min")),
    maxAmountCents: centsParam(params.get("max")),
  }), [accountIds, params]);
  const update = (patch: Record<string, string | null>) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    return next;
  }, { replace: true });

  const complete = useCompleteBooks(context.societyId);
  const archived = useMemo(() => new Set(accounts.filter((account) => account.archivedAtISO).map((account) => String(account._id))), [accounts]);
  const report = useMemo(() => complete.books && !problem ? buildGroupedGeneralLedger({
    ...complete.books,
    from: state.range.from,
    to: state.range.to,
    basis: state.basis,
    currency: state.currency,
    filter,
    accountIds: values.accountIds,
    counterpartyIds: values.counterpartyIds,
    sources: values.sources,
    minAmountCents: values.minAmountCents,
    maxAmountCents: values.maxAmountCents,
    counterpartyNames: complete.books.counterpartyNames,
    archivedAccountIds: archived,
  }) : undefined, [complete.books, problem, state.range.from, state.range.to, state.basis, state.currency, filter, values, archived]);
  const [openEntry, setOpenEntry] = useState<string | null>(null);

  // Keep the last ledger's programs and counterparties while the next one loads.
  const [programs, setPrograms] = useState<string[]>([]);
  const [parties, setParties] = useState<SelectOption[]>([]);
  useEffect(() => {
    if (!report) return;
    setPrograms(report.dimensionValues.programCode);
    setParties(report.counterparties.map((party) => ({ value: party.id, label: party.name })));
  }, [report]);
  const currencies = useMemo(() => reportCurrencies(accounts), [accounts]);
  const accountOptions = useMemo<SelectOption[]>(() => [...accounts]
    .filter((account) => !account.archivedAtISO || accountIds.includes(String(account._id)))
    .sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? ""), undefined, { numeric: true }) || a.name.localeCompare(b.name))
    .map((account) => ({ value: String(account._id), label: `${accountLabel(account)}${account.archivedAtISO ? " (archived)" : ""}` })), [accounts, accountIds]);

  const currency = report?.currency ?? state.currency ?? "CAD";
  const names = new Map(accountOptions.map((option) => [option.value, String(option.label)]));
  const scope = values.accountIds.length ? values.accountIds.map((id) => names.get(id) ?? "Account").join(", ") : "All accounts";
  const rangeText = formatPeriodRange(state.range.from, state.range.to);
  const lineFilterText = [
    values.counterpartyIds.length ? `Vendor or customer: ${values.counterpartyIds.map((id) => parties.find((party) => party.value === id)?.label ?? "Removed").join(", ")}` : null,
    values.sources.length ? `Source: ${values.sources.map((kind) => LEDGER_SOURCE_LABELS[kind]).join(", ")}` : null,
    values.minAmountCents != null || values.maxAmountCents != null ? `Amount: ${values.minAmountCents != null ? `from $${(values.minAmountCents / 100).toFixed(2)}` : ""}${values.maxAmountCents != null ? ` up to $${(values.maxAmountCents / 100).toFixed(2)}` : ""}`.trim() : null,
  ].filter((part): part is string => Boolean(part)).join(" · ");
  const allFilters = [filterText, lineFilterText].filter(Boolean).join(" · ");
  const titleLines = [context.societyName, `General ledger · ${scope}`, `${BASIS_LABELS[state.basis]} basis · ${currency}`, rangeText, ...(allFilters ? [allFilters] : [])];
  const pdfReport = useMemo(() => report ? groupedLedgerPdfData(report, scope, [
    `${BASIS_LABELS[report.basis]} basis · ${report.currency}`,
    `Period: ${report.from} to ${report.to}`,
    allFilters ? `Filters: ${allFilters}` : "Every line on the basis and currency",
    "Source: posted journal entries; draft and voided entries excluded.",
  ]) : undefined, [report, scope, allFilters]);
  const clearLineFilters = () => {
    actions.clearFilters();
    update({ cp: null, src: null, min: null, max: null });
  };

  return (
    <section className="books-report" aria-label="General ledger">
      <ReportToolbar label="Ledger period">
        <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
      </ReportToolbar>
      <ReportOptions active={reportOptionsActive(state.basis, state.defaultBasis, state.filter) + values.accountIds.length + values.counterpartyIds.length + values.sources.length + (values.minAmountCents != null ? 1 : 0) + (values.maxAmountCents != null ? 1 : 0)}>
      <LedgerFilterControls
        accounts={accountOptions}
        counterparties={parties}
        values={values}
        onAccounts={actions.setAccounts}
        onCounterparties={(next) => update({ cp: next.join(",") || null })}
        onSources={(next) => update({ src: next.join(",") || null })}
        onAmount={(min, max) => update({ min: min == null ? null : String(min), max: max == null ? null : String(max) })}
        extra={<JournalNumberFinder onFound={setOpenEntry} />}
      />
      <ReportFilterControls
        basis={state.basis}
        defaultBasis={state.defaultBasis}
        filter={state.filter}
        funds={context.funds}
        tags={context.tags}
        programs={programs}
        currencies={currencies}
        currency={currency}
        actions={actions}
      />

      <div className="books-report__meta">
        <div className="financials-snapshot books-report__note" role="status">
          <span className="financials-snapshot__text">
            {complete.books
              ? <>Complete ledger snapshot loaded at {formatDateTime(complete.books.loadedAtISO)}.<span className="finance-label-wide"> Downloads contain every matching line.</span></>
              : `Loading complete ledger: ${complete.progress.toLocaleString()} records…`}
          </span>
          <button className="btn btn--sm" onClick={complete.refresh}><span>Refresh<span className="finance-label-wide"> complete report</span></span></button>
        </div>
        {context.canExport && !problem && <ReportPdfDownload societyId={context.societyId} report={pdfReport} filename={`General ledger ${state.range.from} to ${state.range.to}`} />}
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}

      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : (
        <>
          {report?.warnings.map((warning) => (
            <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>
          ))}
          {report?.filtered && (
            <p className="books-report__note">
              Showing only lines that match {allFilters || "the filters"}. Opening, running and closing balances still count every line on each account.
            </p>
          )}
          <div className="books-ledger__bar">
            <span className="books-ledger__count muted">
              {report ? `${pluralize(report.groups.length, "account")} · ${pluralize(report.totals.lineCount, "line")}` : "Loading lines…"}
            </span>
            {context.canExport && <SheetDownloadMenu fileName={`General ledger ${state.range.from} to ${state.range.to}`} label="Download general ledger" sheet={report ? () => groupedLedgerSheet(report, titleLines) : undefined} />}
          </div>
          {!report ? (
            <SkeletonRows rows={8} columns={7} />
          ) : report.groups.length === 0 ? (
            <EmptyState
              icon={<BookOpen size={20} />}
              title={report.filtered ? "No lines match" : "No posted lines in this range"}
              description={report.filtered ? "Try a wider date range or fewer filters." : "The general ledger lists every posted journal line by account. Post an entry or pick another range."}
              action={report.filtered
                ? <button type="button" className="btn btn--sm" onClick={clearLineFilters}>Clear filters</button>
                : <Link className="btn btn--sm" to="/app/financials/journal-entries">Open journal entries</Link>}
            />
          ) : (
            <GroupedLedgerTable report={report} tags={context.tags} caption={`General ledger, ${scope}, ${rangeText}`} onOpen={setOpenEntry} />
          )}
        </>
      )}
      {openEntry && complete.books && (
        <LedgerEntryPanel
          societyId={context.societyId}
          books={complete.books}
          entryId={openEntry}
          closeDate={settings.closeDate ?? null}
          canWrite={canWrite}
          onClose={() => setOpenEntry(null)}
        />
      )}
    </section>
  );
}
