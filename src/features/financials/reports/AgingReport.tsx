import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CustomerCreditLike } from "../../../../shared/customerCredits";
import { ArrowUpRight, Inbox } from "lucide-react";
import { DatePicker } from "../../../components/DatePicker";
import { Money } from "../../../components/Money";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { Select } from "../../../components/Select";
import { StatTile } from "../../../components/StatTile";
import { Segmented } from "../../../components/primitives";
import { Drawer, EmptyState } from "../../../components/ui";
import { formatDate, formatDateTime, pluralize } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { useIsMobile } from "../../../lib/useIsMobile";
import {
  AGING_DEFAULT_PERIOD_DAYS,
  AGING_DEFAULT_PERIODS,
  AGING_MAX_PERIOD_DAYS,
  AGING_MAX_PERIODS,
  agingCellDocuments,
  agingLayout,
  buildAgingReport,
  type AgingAgeBy,
  type AgingDocument,
  type AgingKind,
  type AgingReport as AgingReportData,
} from "../../../../shared/agingReport";
import { isIsoDate } from "../../../../shared/booksReports";
import { ReportControl } from "../components/FinanceReportControls";
import { AGING_PARTY, AGING_TITLES, agingAgeLabel, agingPdfData, agingSheet } from "./agingExport";
import { ReportPdfDownload } from "./ReportPdfDownload";
import { ReportOptions, ReportToolbar } from "./ReportToolbar";
import { SheetDownloadMenu } from "./SheetDownloadMenu";
import { useCompleteDocuments } from "./useCompleteDocuments";
import type { ReportContext } from "./types";

type Meta = { partyKey: string | null; documentId?: string };
type Drill = { title: string; columnLabel: string; partyKey: string | null; bucketId: string | null; documentId?: string; totalCents: number };

const TOTAL_ID = "total";
const CREDIT_ID = "unappliedCredit";
const OVERDUE_ID = "overdue";
const SHARE_ID = "share";
const PERIOD_OPTIONS = Array.from({ length: AGING_MAX_PERIODS }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }));
const AGE_BY_ITEMS: Array<{ id: AgingAgeBy; label: string }> = [
  { id: "due", label: "Due date" },
  { id: "document", label: "Document date" },
];

function shareText(share: number | null) {
  if (share == null) return <span className="money money--empty">—</span>;
  return <span className="report-table__pct">{(Math.round(share * 1000) / 10).toFixed(1)}%</span>;
}

/** Days-per-period box: keeps what is typed, applies a whole number from 1 to 365. */
function PeriodDaysInput({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(String(value));
  }
  const commit = () => {
    const next = agingLayout(1, text).periodDays;
    setText(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <ReportControl label="Days per period">
      <input
        className="input input--sm aging-report__days"
        type="number"
        inputMode="numeric"
        min={1}
        max={AGING_MAX_PERIOD_DAYS}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </ReportControl>
  );
}

function documentLabel(kind: AgingKind) {
  return kind === "payable" ? "Open bill" : "Open invoice";
}

/** The documents behind a clicked amount, each with a link to the invoice or bill. */
function AgingDrilldown({ report, drill, onClose }: { report: AgingReportData; drill: Drill | null; onClose: () => void }) {
  const documents = useMemo(() => {
    if (!drill) return [];
    const list = agingCellDocuments(report, drill.partyKey, drill.bucketId);
    return drill.documentId ? list.filter((document) => document.id === drill.documentId) : list;
  }, [drill, report]);
  const ageLabel = agingAgeLabel(report).toLowerCase();
  return (
    <Drawer open={Boolean(drill)} onClose={onClose} title={drill?.title ?? ""} size="wide">
      <div className="finance-drilldown">
        <div className="finance-drilldown__summary">
          <div className="finance-drilldown__subtitle muted">
            {drill?.columnLabel}, as of {formatDate(report.asOf)}. {pluralize(documents.length, report.kind === "payable" ? "bill" : "invoice")}.
          </div>
          {drill && (
            <div className="finance-drilldown__total">
              <span className="muted">Open amount</span>
              <Money cents={drill.totalCents} currency={report.currency} negativeStyle="parentheses" variant="hero" />
            </div>
          )}
        </div>
        {documents.length ? (
          <ul className="finance-drilldown__list" aria-label={pluralize(documents.length, "document")}>
            {documents.map((document: AgingDocument) => (
              <li key={document.id} className="finance-drilldown__item">
                <div className="finance-drilldown__item-main">
                  <div className="finance-drilldown__item-title">{document.number} · {document.partyName}</div>
                  <div className="finance-drilldown__item-meta muted">
                    <span>Due {formatDate(document.dueDate)}</span>
                    <span>· {document.ageDays > 0 ? `${pluralize(document.ageDays, "day")} ${report.ageBy === "document" ? "old" : "overdue"}` : report.ageBy === "document" ? "Issued today" : "Not yet due"}</span>
                    {document.settledCents !== 0 && (
                      <span>
                        · <Money cents={document.totalCents} currency={report.currency} /> less <Money cents={document.settledCents} currency={report.currency} /> paid or credited
                      </span>
                    )}
                  </div>
                  <div className="finance-drilldown__links">
                    <Link to={document.href} className="btn btn--ghost btn--sm" onClick={onClose}>
                      <ArrowUpRight size={12} aria-hidden="true" /> {documentLabel(report.kind)}
                    </Link>
                  </div>
                </div>
                <div className="finance-drilldown__amounts">
                  <Money cents={document.openCents} currency={report.currency} negativeStyle="parentheses" />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState size="sm" title="Nothing in this cell" description={`No ${report.kind === "payable" ? "bills" : "invoices"} are open in this ${ageLabel} range.`} />
        )}
      </div>
    </Drawer>
  );
}

/**
 * Receivables or payables aging (/app/financials/reports/receivables-aging
 * and /payables-aging): what is owed as of a date, by customer or vendor,
 * spread over aging buckets the reader can size. Any amount opens the
 * invoices or bills behind it.
 */
export function AgingReport({ kind, context, today }: { kind: AgingKind; context: ReportContext; today: string }) {
  const [params, setParams] = useSearchParams();
  const isMobile = useIsMobile();
  const title = AGING_TITLES[kind];
  const rawAsOf = params.get("asof");
  const asOf = rawAsOf && isIsoDate(rawAsOf) ? rawAsOf : today;
  const ageBy: AgingAgeBy = params.get("age") === "document" ? "document" : "due";
  const layout = agingLayout(params.get("periods") ?? AGING_DEFAULT_PERIODS, params.get("days") ?? AGING_DEFAULT_PERIOD_DAYS);
  const partySearch = params.get("party") ?? "";
  const update = (patch: Record<string, string | null>) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value == null || value === "") next.delete(key);
        else next.set(key, value);
      }
      return next;
    }, { replace: true });

  const complete = useCompleteDocuments(context.societyId, kind);
  // Receivables: customers' unapplied credit is its own negative column, so the total ties to receivables less credits.
  const creditsResult = useQuery(api.invoices.customerCredits, kind === "receivable" && context.societyId ? { societyId: context.societyId as Id<"societies"> } : "skip") as { credits: CustomerCreditLike[]; truncated: boolean } | undefined;
  const creditsReady = kind !== "receivable" || creditsResult !== undefined;
  const report = useMemo(
    () => complete.documents && creditsReady ? buildAgingReport(complete.documents.rows, { kind, asOf, ageBy, currency: params.get("currency"), periods: layout.periods, periodDays: layout.periodDays, party: partySearch, credits: creditsResult?.credits }) : undefined,
    [complete.documents, creditsReady, creditsResult, kind, asOf, ageBy, params, layout.periods, layout.periodDays, partySearch],
  );
  const [drill, setDrill] = useState<Drill | null>(null);
  const currency = report?.currency ?? "CAD";
  const party = AGING_PARTY[kind];
  const ageLabel = ageBy === "document" ? "Aged by document date" : "Aged by due date";
  const titleLines = [context.societyName, title, `As of ${asOf} · ${ageLabel.toLowerCase()} · ${currency}`, ...(partySearch ? [`${party} matching “${partySearch}”`] : [])];

  const columns = useMemo<ReportColumn[]>(() => {
    if (!report) return [{ id: "loading", label: "", title: "Loading" }];
    const total: ReportColumn = { id: TOTAL_ID, label: report.hasCredits ? "Net owed" : "Total", title: report.hasCredits ? "Open invoices less unapplied credit" : "Total open", emphasis: true };
    const share: ReportColumn = { id: SHARE_ID, label: "% of total", title: "Share of the total" };
    const credit: ReportColumn = { id: CREDIT_ID, label: isMobile ? "Credit" : "Unapplied credit", title: "Customer credit held, not yet applied to an invoice" };
    if (isMobile) return report.hasCredits ? [total, { id: OVERDUE_ID, label: "Overdue", title: "Overdue" }, credit] : [total, { id: OVERDUE_ID, label: "Overdue", title: "Overdue" }, share];
    return [...report.buckets.map((bucket) => ({ id: bucket.id, label: bucket.label, title: bucket.overdue ? `${bucket.label} days ${ageBy === "document" ? "old" : "overdue"}` : "Current" })), ...(report.hasCredits ? [credit] : []), total, share];
  }, [report, isMobile, ageBy]);

  const rows = useMemo<ReportRow<Meta>[]>(() => {
    if (!report || !report.rows.length) return [];
    const bucketValues = (values: Record<string, number>, total: number, overdue: number) => ({ ...values, [TOTAL_ID]: total, [OVERDUE_ID]: overdue });
    // Credit isn't aged and has no invoices behind it: shown, never drilled into.
    const creditCell = (cents: number) => cents ? <Money cents={cents} currency={report.currency} negativeStyle="parentheses" /> : <span className="money money--empty">—</span>;
    const partyRows: ReportRow<Meta>[] = report.rows.map((row) => ({
      id: `party:${row.key}`,
      kind: "row",
      label: row.name,
      title: row.name,
      values: bucketValues(row.values, row.totalCents, row.overdueCents),
      cells: { [SHARE_ID]: shareText(row.share), ...(report.hasCredits ? { [CREDIT_ID]: creditCell(row.unappliedCreditCents) } : {}) },
      drilldown: true,
      meta: { partyKey: row.key },
      children: row.documents.map((document) => {
        const values: Record<string, number> = { [document.bucketId]: document.openCents, [TOTAL_ID]: document.openCents };
        if (report.buckets.find((bucket) => bucket.id === document.bucketId)?.overdue) values[OVERDUE_ID] = document.openCents;
        return {
          id: `document:${document.id}`,
          kind: "row" as const,
          label: document.number,
          title: `${document.number}, ${row.name}`,
          note: `Due ${formatDate(document.dueDate)}${document.ageDays > 0 ? ` · ${pluralize(document.ageDays, "day")} ${ageBy === "document" ? "old" : "overdue"}` : ""}`,
          values,
          cells: { [SHARE_ID]: null, ...(report.hasCredits ? { [CREDIT_ID]: null } : {}) },
          drilldown: true,
          meta: { partyKey: row.key, documentId: document.id },
        };
      }),
    }));
    return [
      ...partyRows,
      {
        id: "total",
        kind: "total",
        label: "Total",
        values: bucketValues(report.totals.values, report.totals.totalCents, report.totals.overdueCents),
        cells: { [SHARE_ID]: shareText(report.totals.totalCents ? 1 : null), ...(report.hasCredits ? { [CREDIT_ID]: creditCell(report.totals.unappliedCreditCents) } : {}) },
        drilldown: true,
        meta: { partyKey: null },
      },
    ];
  }, [report, ageBy]);

  const openDrill = (row: ReportRow<Meta>, column: ReportColumn) => {
    if (!report || !row.meta) return;
    const bucketId = column.id === TOTAL_ID ? null : column.id;
    const columnLabel = column.id === TOTAL_ID ? "All open amounts" : column.id === OVERDUE_ID ? "Overdue" : report.buckets.find((bucket) => bucket.id === column.id)?.label ?? "Open";
    setDrill({
      title: row.title ?? String(row.label),
      columnLabel: column.id === TOTAL_ID || column.id === OVERDUE_ID ? columnLabel : `${columnLabel}${column.id === "current" ? "" : ` days ${ageBy === "document" ? "old" : "overdue"}`}`,
      partyKey: row.meta.partyKey,
      bucketId,
      documentId: row.meta.documentId,
      totalCents: row.values?.[column.id] ?? 0,
    });
  };
  const openBucket = (bucketId: string) => {
    if (!report) return;
    const bucket = report.buckets.find((candidate) => candidate.id === bucketId);
    setDrill({ title: `${title}, ${bucket?.label ?? "bucket"}`, columnLabel: bucket?.label ?? "", partyKey: null, bucketId, totalCents: report.totals.values[bucketId] ?? 0 });
  };

  const pdfReport = useMemo(() => report ? agingPdfData(report, [`As of ${asOf}`, ageLabel, ...(partySearch ? [`${party} matching “${partySearch}”`] : [`Every ${party.toLowerCase()}`]), "Source: issued invoices and approved bills, less payments and credits dated on or before the as-of date."]) : undefined, [report, asOf, ageLabel, partySearch, party]);
  const largestBucket = report ? Math.max(1, ...report.buckets.map((bucket) => Math.abs(report.totals.values[bucket.id] ?? 0))) : 1;
  const fileName = `${title} ${asOf}`;
  const emptyLink = kind === "payable" ? { to: "/app/financials/bills", label: "Open bills" } : { to: "/app/invoices", label: "Open invoices" };

  const bucketControls = (
    <>
      <div className="books-report-toolbar__group" role="group" aria-label="Age by">
        <span className="finance-report-control__label">Age by</span>
        <Segmented<AgingAgeBy> value={ageBy} onChange={(value) => update({ age: value === "document" ? "document" : null })} items={AGE_BY_ITEMS} />
      </div>
      <ReportControl label="Periods">
        <Select size="sm" value={String(layout.periods)} onChange={(value) => update({ periods: Number(value) === AGING_DEFAULT_PERIODS ? null : value })} options={PERIOD_OPTIONS} />
      </ReportControl>
      <PeriodDaysInput value={layout.periodDays} onChange={(days) => update({ days: days === AGING_DEFAULT_PERIOD_DAYS ? null : String(days) })} />
    </>
  );
  const partyControl = (
    <ReportControl label={party}>
      <input className="input input--sm aging-report__search" type="search" placeholder={`Search ${party.toLowerCase()}s`} value={partySearch} onChange={(event) => update({ party: event.target.value || null })} />
    </ReportControl>
  );

  return (
    <section className="books-report aging-report" aria-label={title}>
      <ReportToolbar label="Aging options">
        <ReportControl label="As of">
          <DatePicker size="sm" clearable={false} value={asOf} onChange={(value) => update({ asof: value && value !== today ? value : null })} />
        </ReportControl>
        {isMobile ? partyControl : bucketControls}
      </ReportToolbar>
      <ReportOptions active={(ageBy === "due" ? 0 : 1) + (layout.periods === AGING_DEFAULT_PERIODS ? 0 : 1) + (layout.periodDays === AGING_DEFAULT_PERIOD_DAYS ? 0 : 1) + (params.get("currency") ? 1 : 0)}>
      <ReportToolbar label={isMobile ? "Age buckets" : "Aging filters"}>
        {isMobile ? bucketControls : partyControl}
        {report && report.currencies.length > 1 && (
          <ReportControl label="Currency">
            <Select size="sm" value={currency} onChange={(value) => update({ currency: value })} options={report.currencies.map((code) => ({ value: code, label: code }))} />
          </ReportControl>
        )}
      </ReportToolbar>

      <div className="books-report__meta">
        <div className="financials-snapshot books-report__note" role="status">
          <span className="financials-snapshot__text">
            {complete.documents
              ? <>{kind === "payable" ? "Bills" : "Invoices"} loaded at {formatDateTime(complete.documents.loadedAtISO)}.<span className="finance-label-wide"> Refresh after recording payments.</span></>
              : `Loading ${kind === "payable" ? "bills" : "invoices"}: ${complete.progress.toLocaleString()}…`}
          </span>
          <button className="btn btn--sm" onClick={complete.refresh}><span>Refresh<span className="finance-label-wide"> report</span></span></button>
        </div>
        {context.canExport && <ReportPdfDownload societyId={context.societyId} report={pdfReport} filename={fileName} />}
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}

      {report && (
        <div className="stat-grid aging-report__tiles">
          <StatTile label={report.hasCredits ? "Owed, less credits" : "Total outstanding"} value={<Money cents={report.totals.totalCents} currency={currency} variant="hero" />} sub={`${pluralize(report.totals.documentCount, kind === "payable" ? "open bill" : "open invoice")}${report.totals.creditCents ? ` · includes credit balances` : ""}${report.hasCredits ? ` · ${formatMoney(-report.totals.unappliedCreditCents, { currency })} of unapplied credit` : ""}`} onClick={report.totals.documentCount ? () => setDrill({ title, columnLabel: "All open amounts", partyKey: null, bucketId: null, totalCents: report.totals.totalCents }) : undefined} actionLabel="Show every open document" />
          <StatTile
            label={ageBy === "document" ? "Older than current" : "Total overdue"}
            value={<Money cents={report.totals.overdueCents} currency={currency} variant="hero" />}
            tone={report.totals.overdueCents > 0 ? "warn" : "neutral"}
            sub={report.totals.totalCents ? `${(Math.round((report.totals.overdueCents / report.totals.totalCents) * 1000) / 10).toFixed(1)}% of the total` : undefined}
            onClick={report.totals.overdueCents ? () => setDrill({ title, columnLabel: "Overdue", partyKey: null, bucketId: OVERDUE_ID, totalCents: report.totals.overdueCents }) : undefined}
            actionLabel="Show overdue documents"
          />
          <StatTile
            label="Oldest item"
            compact
            value={report.oldest ? report.oldest.number : "None"}
            sub={report.oldest ? `${report.oldest.partyName} · ${report.oldest.ageDays > 0 ? `${pluralize(report.oldest.ageDays, "day")} ${ageBy === "document" ? "old" : "overdue"}` : "not yet due"}` : "Nothing is open"}
            onClick={report.oldest ? () => setDrill({ title: report.oldest!.number, columnLabel: "Oldest item", partyKey: report.oldest!.partyKey, bucketId: null, documentId: report.oldest!.id, totalCents: report.oldest!.openCents }) : undefined}
            actionLabel="Show the oldest document"
          />
        </div>
      )}

      {report && report.totals.documentCount > 0 && (
        <ul className="aging-report__buckets" aria-label="Open amount by age">
          {report.buckets.map((bucket) => {
            const cents = report.totals.values[bucket.id] ?? 0;
            return (
              <li key={bucket.id}>
                <button type="button" className={`aging-report__bucket${bucket.overdue ? " is-overdue" : ""}`} onClick={() => openBucket(bucket.id)} aria-label={`${bucket.label}${bucket.overdue ? " days" : ""}: show documents`}>
                  <span className="aging-report__bucket-label">{bucket.label}</span>
                  <Money cents={cents} currency={currency} negativeStyle="parentheses" />
                  <span className="aging-report__bar" aria-hidden="true"><span style={{ width: `${Math.round((Math.abs(cents) / largestBucket) * 100)}%` }} /></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {report && report.totals.documentCount === 0 && !report.hasCredits ? (
        <EmptyState
          icon={<Inbox size={20} />}
          title={partySearch ? `No ${party.toLowerCase()}s match` : kind === "payable" ? "Nothing owed to vendors" : "Nothing owed to you"}
          description={partySearch
            ? `No open ${kind === "payable" ? "bills" : "invoices"} for a ${party.toLowerCase()} matching “${partySearch}” as of ${formatDate(asOf)}.`
            : `This report lists ${kind === "payable" ? "approved bills" : "issued invoices"} that are not fully paid as of ${formatDate(asOf)}, by how long they have been waiting.`}
          action={partySearch
            ? <button type="button" className="btn btn--sm" onClick={() => update({ party: null })}>Clear search</button>
            : <Link className="btn btn--sm" to={emptyLink.to}>{emptyLink.label}</Link>}
        />
      ) : (
        <>
          <div className="books-ledger__bar">
            <span className="books-ledger__count muted">{report ? `${pluralize(report.rows.length, party.toLowerCase())} · ${ageLabel.toLowerCase()}` : "Loading…"}</span>
            {context.canExport && <SheetDownloadMenu fileName={fileName} label={`Download ${title.toLowerCase()}`} sheet={report ? () => agingSheet(report, titleLines) : undefined} />}
          </div>
          <ReportTable<Meta>
            key={`${kind}:${isMobile ? "phone" : "wide"}:${report?.buckets.length ?? 0}`}
            ariaLabel={title}
            labelHeader={party}
            columns={columns}
            rows={rows}
            currency={currency}
            loading={!report}
            defaultCollapsed
            onDrilldown={openDrill}
            drillColumn={TOTAL_ID}
            maxHeight="none"
            zeroAsDash
            empty="Nothing open as of this date."
          />
          {isMobile && report && <p className="books-report__note muted">Tap a bar above to see the documents in each age range.</p>}
        </>
      )}
      {report && <AgingDrilldown report={report} drill={drill} onClose={() => setDrill(null)} />}
    </section>
  );
}
