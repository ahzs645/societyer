import { formatMoney } from "../../../lib/money";
import type { BrandedReportData, BrandedReportSection } from "../reports/brandedReportTypes";
import type { XlsxColumn, XlsxRowInput, XlsxSheet } from "../../../lib/xlsx/types";
import { formatPeriodRange } from "./PeriodStatusPill";
import type { StatementData } from "./types";

/**
 * The bank reconciliation report for one statement: the figures, the
 * outstanding items and who completed it. A statement completed since
 * reports were kept reads its stored report; an older completed one is
 * rebuilt from its stored statement figures and today's books, and says so.
 */
export type ReconciliationReportView = {
  title: string;
  accountLabel: string;
  currency: string;
  startDate: string;
  endDate: string;
  rangeLabel: string;
  completedByName?: string;
  completedAtISO?: string;
  /** No stored report: an older statement, or one not completed yet. */
  rebuilt: boolean;
  statement: {
    beginningBalanceCents: number;
    clearedDepositsCents: number;
    clearedPaymentsCents: number;
    clearedBalanceCents: number;
    endingBalanceCents: number;
    differenceCents: number;
  };
  books: {
    ledgerAccountLabel: string;
    outstandingPaymentsCents: number;
    depositsInTransitCents: number;
    adjustedBankBalanceCents: number;
    bookBalanceCents: number;
    differenceCents: number;
  } | null;
  outstanding: Array<{ date: string; description: string; amountCents: number }>;
  /** More outstanding items than the report lists. */
  outstandingCount: number;
};

export function reconciliationReportView(data: StatementData): ReconciliationReportView {
  const { period, account, report } = data;
  const accountLabel = account.code ? `${account.code} · ${account.name}` : account.name;
  const base = {
    title: "Bank reconciliation",
    accountLabel,
    currency: account.currency,
    startDate: period.startDate,
    endDate: period.endDate,
    rangeLabel: formatPeriodRange(period.startDate, period.endDate),
  };
  if (report) {
    const outstanding = report.outstanding ?? [];
    return {
      ...base,
      completedByName: report.completedByName,
      completedAtISO: report.generatedAtISO,
      rebuilt: false,
      statement: {
        beginningBalanceCents: report.beginningBalanceCents,
        clearedDepositsCents: report.clearedDepositsCents,
        clearedPaymentsCents: report.clearedPaymentsCents,
        clearedBalanceCents: report.clearedBalanceCents,
        endingBalanceCents: report.statementEndingBalanceCents,
        differenceCents: report.statementDifferenceCents,
      },
      books: report.booksCompared
        ? {
            ledgerAccountLabel: report.ledgerAccountLabel ?? accountLabel,
            outstandingPaymentsCents: report.outstandingPaymentsCents ?? 0,
            depositsInTransitCents: report.depositsInTransitCents ?? 0,
            adjustedBankBalanceCents: report.adjustedBankBalanceCents ?? report.statementEndingBalanceCents,
            bookBalanceCents: report.bookBalanceCents ?? 0,
            differenceCents: report.differenceCents ?? 0,
          }
        : null,
      outstanding: outstanding.map((item) => ({ date: item.date, description: item.description, amountCents: item.amountCents })),
      outstandingCount: report.outstandingCount ?? outstanding.length,
    };
  }
  const books = data.books;
  return {
    ...base,
    completedByName: period.completedByName,
    completedAtISO: period.completedAtISO,
    rebuilt: true,
    statement: {
      beginningBalanceCents: period.beginningBalanceCents,
      clearedDepositsCents: period.clearedDepositsCents,
      clearedPaymentsCents: period.clearedPaymentsCents,
      clearedBalanceCents: period.clearedBalanceCents,
      endingBalanceCents: period.endingBalanceCents,
      differenceCents: period.differenceCents,
    },
    books: books && data.ledger
      ? {
          ledgerAccountLabel: data.ledger.label,
          outstandingPaymentsCents: books.outstandingPaymentsCents,
          depositsInTransitCents: books.depositsInTransitCents,
          adjustedBankBalanceCents: books.adjustedBankBalanceCents,
          bookBalanceCents: books.bookBalanceCents,
          differenceCents: books.differenceCents,
        }
      : null,
    outstanding: (books?.outstanding ?? []).map((item) => ({ date: item.date, description: item.description, amountCents: item.amountCents })),
    outstandingCount: books?.outstanding.length ?? 0,
  };
}

/** The report's figures as label and amount pairs, in reading order. */
export function reportFigures(view: ReconciliationReportView): Array<{ key: string; label: string; cents: number; kind?: "total" | "difference" }> {
  const rows: Array<{ key: string; label: string; cents: number; kind?: "total" | "difference" }> = [
    { key: "beginning", label: "Beginning balance", cents: view.statement.beginningBalanceCents },
    { key: "cleared-deposits", label: "Cleared deposits", cents: view.statement.clearedDepositsCents },
    { key: "cleared-payments", label: "Cleared payments", cents: -view.statement.clearedPaymentsCents },
    { key: "cleared-balance", label: "Cleared balance", cents: view.statement.clearedBalanceCents, kind: "total" },
    { key: "ending", label: "Statement ending balance", cents: view.statement.endingBalanceCents },
  ];
  if (!view.books) return [...rows, { key: "difference", label: "Difference", cents: view.statement.differenceCents, kind: "difference" }];
  return [
    ...rows,
    { key: "outstanding-payments", label: "Less outstanding payments", cents: -view.books.outstandingPaymentsCents },
    { key: "deposits-in-transit", label: "Plus deposits in transit", cents: view.books.depositsInTransitCents },
    { key: "adjusted", label: "Adjusted bank balance", cents: view.books.adjustedBankBalanceCents, kind: "total" },
    { key: "book", label: `Book balance (${view.books.ledgerAccountLabel})`, cents: view.books.bookBalanceCents },
    { key: "difference", label: "Difference", cents: view.books.differenceCents, kind: "difference" },
  ];
}

function completedLine(view: ReconciliationReportView) {
  if (!view.completedAtISO) return "Not completed yet";
  const when = view.completedAtISO.slice(0, 10);
  return `Completed ${when}${view.completedByName ? ` by ${view.completedByName}` : ""}`;
}

/** Branded PDF data, through the shared report PDF renderer. */
export function reconciliationReportDocument(view: ReconciliationReportView): BrandedReportData {
  const money = (cents: number) => formatMoney(cents, { currency: view.currency });
  const sections: BrandedReportSection[] = [
    {
      title: "Reconciliation",
      columns: [{ key: "label", label: "", width: 70 }, { key: "amount", label: `Amount (${view.currency})`, align: "right" }],
      rows: reportFigures(view).map((row) => ({ key: row.key, cells: [row.label, money(row.cents)], ...(row.kind ? { kind: "total" as const } : {}) })),
    },
  ];
  if (view.books) {
    sections.push({
      title: "Outstanding items",
      ...(view.outstanding.length ? { description: "In the books, not yet through the bank at the statement end. They carry forward to the next statement." } : {}),
      columns: [{ key: "date", label: "Date", width: 18 }, { key: "description", label: "Description", width: 52 }, { key: "amount", label: "Amount", align: "right" }],
      rows: [
        // An empty table would print the renderer's "No matching rows for these filters".
        ...(view.outstanding.length ? [] : [{ key: "none", cells: ["", "None: every book entry up to the statement end has cleared the bank.", ""], kind: "note" as const }]),
        ...view.outstanding.map((item, index) => ({ key: `item-${index}`, cells: [item.date, item.description, money(item.amountCents)] })),
        ...(view.outstandingCount > view.outstanding.length
          ? [{ key: "more", cells: ["", `${view.outstandingCount - view.outstanding.length} more items, listed on the statement in Societyer`, ""], kind: "note" as const }]
          : []),
      ],
    });
  }
  return {
    title: view.title,
    subtitle: `${view.accountLabel} · ${view.rangeLabel}`,
    currency: view.currency,
    filterSummary: [`Account: ${view.accountLabel}`, `Statement: ${view.startDate} to ${view.endDate}`, completedLine(view)],
    sections,
    warnings: view.rebuilt
      ? [view.completedAtISO
          ? "This statement was completed before reconciliation reports were kept: its statement figures are as stored, and the book figures are today's."
          : "This statement isn't completed yet: the figures are as they stand now."]
      : undefined,
  };
}

/** CSV rows: the figures, then the outstanding items. */
export function reconciliationReportCsv(view: ReconciliationReportView): string[][] {
  const amount = (cents: number) => (cents / 100).toFixed(2);
  const rows: string[][] = [
    ["Bank reconciliation"],
    ["Account", view.accountLabel],
    ["Statement", `${view.startDate} to ${view.endDate}`],
    ["Status", completedLine(view)],
    [],
    ["Figure", `Amount (${view.currency})`],
    ...reportFigures(view).map((row) => [row.label, amount(row.cents)]),
  ];
  if (view.books) {
    rows.push([], ["Outstanding items"], ["Date", "Description", `Amount (${view.currency})`]);
    for (const item of view.outstanding) rows.push([item.date, item.description, amount(item.amountCents)]);
    if (view.outstandingCount > view.outstanding.length) rows.push(["", `${view.outstandingCount - view.outstanding.length} more items`, ""]);
  }
  return rows;
}

/**
 * The report as a sheet, for the Excel / CSV download the other financial
 * reports use (reports/SheetDownloadMenu): the figures, then the outstanding items.
 */
export function reconciliationReportSheet(view: ReconciliationReportView): XlsxSheet {
  const columns: XlsxColumn[] = [
    { header: "Date", type: "date" },
    { header: "Figure or item" },
    { header: "Amount", type: "accounting", cents: true, currency: view.currency },
  ];
  const rows: XlsxRowInput[] = reportFigures(view).map((row) => ({ cells: [null, row.label, row.cents], ...(row.kind ? { style: "subtotal" as const } : {}) }));
  if (view.books) {
    rows.push({ cells: [null, "Outstanding items", null], style: "section" });
    if (view.outstanding.length === 0) rows.push([null, "None: every book entry up to the statement end has cleared the bank.", null]);
    for (const item of view.outstanding) rows.push([item.date || null, item.description, item.amountCents]);
    if (view.outstandingCount > view.outstanding.length) rows.push([null, `${view.outstandingCount - view.outstanding.length} more items`, null]);
  }
  return {
    name: "Bank reconciliation",
    columns,
    rows,
    title: [view.title, view.accountLabel, `Statement ${view.startDate} to ${view.endDate}`, completedLine(view)],
    autoFilter: false,
  };
}
