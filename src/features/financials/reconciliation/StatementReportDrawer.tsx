import { useMemo } from "react";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";
import { Banner, Drawer } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { formatDate } from "../../../lib/format";
import { SheetDownloadMenu } from "../reports/SheetDownloadMenu";
import { ReportPdfDownload } from "../reports/ReportPdfDownload";
import {
  reconciliationReportDocument,
  reconciliationReportSheet,
  reconciliationReportView,
  reportFigures,
  type ReconciliationReportView,
} from "./reconciliationReport";
import type { StatementData } from "./types";

/**
 * The reconciliation report for one statement, on screen, printable, as a
 * branded PDF (the shared report header) and as Excel or CSV (the shared report download). Kept with the statement when it was completed.
 */
export function StatementReportDrawer({
  open,
  onClose,
  data,
  societyId,
  canExport,
}: {
  open: boolean;
  onClose: () => void;
  data: StatementData;
  societyId: string;
  canExport: boolean;
}) {
  const view = useMemo(() => reconciliationReportView(data), [data]);
  const document = useMemo(() => reconciliationReportDocument(view), [view]);
  const fileName = `Bank reconciliation ${view.accountLabel} ${view.endDate}`;
  const sheet = useMemo(() => () => reconciliationReportSheet(view), [view]);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Reconciliation report"
      size="wide"
      footer={
        <div className="recon-report__actions">
          <button type="button" className="btn btn--sm" onClick={() => window.print()} disabled={!canExport}>
            <Printer size={14} aria-hidden="true" /> Print
          </button>
          <SheetDownloadMenu fileName={fileName} sheet={sheet} label="Download the reconciliation report as Excel or CSV" disabled={!canExport} />
          <ReportPdfDownload societyId={societyId} report={document} filename={fileName} disabled={!canExport} label="Download PDF" />
        </div>
      }
    >
      <ReconciliationReportBody view={view} />
      {open && typeof window !== "undefined" && createPortal(
        <div className="recon-report-print" aria-hidden="true">
          <ReconciliationReportBody view={view} printing />
        </div>,
        window.document.body,
      )}
    </Drawer>
  );
}

function ReconciliationReportBody({ view, printing = false }: { view: ReconciliationReportView; printing?: boolean }) {
  return (
    <article className="recon-report">
      <header className="recon-report__head">
        {printing && <h1 className="recon-report__title">{view.title}</h1>}
        <div className="recon-report__account">{view.accountLabel}</div>
        <div className="recon-report__range">{view.rangeLabel}</div>
        <div className="recon-report__completed muted">
          {view.completedAtISO ? `Completed ${formatDate(view.completedAtISO)}${view.completedByName ? ` by ${view.completedByName}` : ""}` : "Not completed yet"}
        </div>
      </header>
      {view.rebuilt && (
        <Banner tone="info">
          {view.completedAtISO
            ? "This statement was completed before reconciliation reports were kept. Its statement figures are as stored; the book figures are today's."
            : "This statement isn't completed yet, so the figures are as they stand now."}
        </Banner>
      )}
      <dl className="recon-report__figures">
        {reportFigures(view).map((row) => (
          <div key={row.key} className={`recon-report__figure${row.kind ? ` recon-report__figure--${row.kind}` : ""}`}>
            <dt>{row.label}</dt>
            <dd><Money cents={row.cents} currency={view.currency} /></dd>
          </div>
        ))}
      </dl>
      {view.books && (
        <section className="recon-report__items" aria-label="Outstanding items">
          <h3 className="recon-report__subtitle">Outstanding items</h3>
          {view.outstanding.length === 0 ? (
            <p className="muted">None. Every book entry up to the statement end has cleared the bank.</p>
          ) : (
            <ul className="recon-report__list">
              {view.outstanding.map((item, index) => (
                <li key={`${item.date}-${index}`} className="recon-report__item">
                  <span className="recon-report__item-date">{formatDate(item.date)}</span>
                  <span className="recon-report__item-text">{item.description}</span>
                  <Money cents={item.amountCents} currency={view.currency} />
                </li>
              ))}
            </ul>
          )}
          {view.outstandingCount > view.outstanding.length && (
            <p className="muted">{view.outstandingCount - view.outstanding.length} more items are listed on the statement.</p>
          )}
        </section>
      )}
    </article>
  );
}
