import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { SkeletonRows } from "../../../components/ui";
import { formatDate } from "../../../lib/format";
import { reportDrillLines, type AccountingBasis, type ReportLine, type ReportLineFilter } from "../../../../shared/booksReports";
import { FinanceDrilldownDrawer } from "../components/FinanceDrilldownDrawer";
import { ledgerLineToDrilldownItem } from "../components/TrialBalanceReport";
import { BASIS_LABELS } from "./reportFilters";
import { formatPeriodRange } from "./reportPeriods";
import { useCompleteBooks, type CompleteBooks } from "./useCompleteBooks";
import { useForcedLines } from "./useStoredReports";
import type { ReportContext } from "./types";

export type DrillScope = "balance" | "period" | "cash";

/** One clicked amount: the accounts behind it, how it is built and the dates it covers. */
export type DrillTarget = {
  accountIds: string[];
  scope: DrillScope;
  /** Omitted for balances, which count every line through `to`. */
  from?: string;
  to: string;
  title: string;
  columnLabel: string;
  totalCents: number | null;
};

type DrillPage = { available: true; lines: ReportLine[]; nextThrough: string | null } | { available: false; reason: string };

function scopeText(target: DrillTarget) {
  if (target.scope === "balance") return `Balance through ${formatDate(target.to)}: every posted line up to that date.`;
  const range = formatPeriodRange(target.from ?? target.to, target.to);
  if (target.scope === "cash") return `The other side of cash and bank entries posted ${range}.`;
  return `Lines posted ${range}.`;
}

/**
 * The lines behind an amount from the server, newest first, a page at a time
 * (api.storedReports.drillLines reads them by account and date); `available`
 * false when the stored totals aren't ready, and the drawer then builds them
 * from the books snapshot as before.
 */
function useStoredDrill(context: ReportContext, target: DrillTarget | null, basis: AccountingBasis, filter: ReportLineFilter | undefined, currency: string, enabled: boolean) {
  const [pages, setPages] = useState<ReportLine[][]>([]);
  const [through, setThrough] = useState<string | null>(null);
  const key = target ? JSON.stringify([target.accountIds, target.scope, target.from, target.to, basis, filter, currency]) : "";
  useEffect(() => {
    setPages([]);
    setThrough(null);
  }, [key]);
  const page = useQuery(
    api.storedReports.drillLines,
    target && enabled
      ? {
          societyId: context.societyId,
          accountIds: target.accountIds,
          scope: target.scope,
          ...(target.from ? { from: target.from } : {}),
          to: target.to,
          basis,
          currency,
          ...(filter ? { filter } : {}),
          ...(through ? { through } : {}),
        }
      : "skip",
  ) as DrillPage | undefined;
  const lines = useMemo(() => {
    if (!page?.available) return undefined;
    // Older pages first, then this one: oldest to newest, as the drawer lists them.
    return [...page.lines, ...pages.slice().reverse().flat()];
  }, [page, pages]);
  const more = page?.available ? page.nextThrough : null;
  const loadEarlier = () => {
    if (!page?.available || !page.nextThrough) return;
    setPages((current) => [...current, page.lines]);
    setThrough(page.nextThrough);
  };
  return { unavailable: page?.available === false, lines: page === undefined && pages.length ? pages.slice().reverse().flat() : lines, more, loadEarlier, loading: page === undefined };
}

/**
 * Drawer behind a statement amount: the journal lines on the report's basis,
 * filter and currency, with links to each entry. Built from `books` when the
 * report was (the snapshot path); otherwise read from the server a page at a
 * time, falling back to the snapshot when the stored totals aren't ready.
 */
export function ReportDrilldown({
  context,
  books,
  target,
  basis,
  filter,
  filterText,
  currency,
  onClose,
}: {
  context: ReportContext;
  books?: CompleteBooks;
  target: DrillTarget | null;
  basis: AccountingBasis;
  filter: ReportLineFilter | undefined;
  filterText: string | null;
  currency: string;
  onClose: () => void;
}) {
  const forced = useForcedLines();
  const stored = useStoredDrill(context, target, basis, filter, currency, !books && !forced);
  const fallback = Boolean(target) && !books && (forced || stored.unavailable);
  const complete = useCompleteBooks(context.societyId, fallback);
  const source = books ?? (fallback ? complete.books : undefined);
  const lines = useMemo(
    () => (source && target ? reportDrillLines({ ...source, basis, currency, filter, accountIds: target.accountIds, scope: target.scope, start: target.from, end: target.to }) : books || fallback ? undefined : stored.lines),
    [source, target, basis, currency, filter, books, fallback, stored.lines],
  );
  const items = useMemo(() => (lines ?? []).map((line) => ledgerLineToDrilldownItem(line, context.fundNames)), [lines, context.fundNames]);
  const partial = !source && Boolean(stored.more);

  return (
    <FinanceDrilldownDrawer
      open={Boolean(target)}
      onClose={onClose}
      title={target?.title ?? ""}
      subtitle={
        target ? (
          <>
            {scopeText(target)} {BASIS_LABELS[basis]} basis{filterText ? ` · ${filterText}` : ""}.
          </>
        ) : undefined
      }
      totalCents={target?.totalCents}
      totalLabel={target?.columnLabel}
      currency={currency}
      items={items}
      composition={
        target && lines === undefined ? (
          <SkeletonRows rows={4} columns={3} />
        ) : partial ? (
          <p className="finance-drilldown__more muted">
            Showing the latest {items.length.toLocaleString("en-CA")} lines, through {formatDate(target?.to ?? "")}.{" "}
            <button type="button" className="btn btn--sm btn--ghost" disabled={stored.loading} onClick={stored.loadEarlier}>
              {stored.loading ? "Loading…" : "Show earlier lines"}
            </button>
          </p>
        ) : undefined
      }
      emptyText={lines === undefined ? "Loading entries…" : "No posted lines make up this amount."}
    />
  );
}
