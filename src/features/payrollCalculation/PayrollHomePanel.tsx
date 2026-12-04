import { Suspense, lazy, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { AlertTriangle, CalendarDays, CheckCircle2, ChevronRight } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { PayrollHomeSummary } from "../../../shared/functions/payrollHome";
import { PAY_FREQUENCY_LABELS } from "../../../shared/payrollPaySchedule";
import { Money } from "../../components/Money";
import { Skeleton } from "../../components/ui";
import { formatDate, pluralize } from "../../lib/format";
import type { PayrollWorkspace } from "../businessRegisters/types";
import { payRunHref, payrollRemittanceHref } from "../businessRegisters/payrollLinks";
import { payRunBooksState, type PayrollLedgerStatus } from "../../../shared/payrollLabels";
import { scheduledPayHref } from "./payrollFinalPayLink";

const PayrollCostChart = lazy(() => import("./PayrollCostChart").then((module) => ({ default: module.PayrollCostChart })));

const CALCULATOR = "/app/payroll/calculator";
const DAY = 86_400_000;
const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

type Todo = { key: string; tone: "danger" | "warn"; text: ReactNode; to: string };

function runsLink(todo: { count: number; latestId: string | null }) {
  return todo.count === 1 && todo.latestId ? `${CALCULATOR}?tab=records&calculation=${encodeURIComponent(todo.latestId)}` : `${CALCULATOR}?tab=records`;
}

/**
 * What a treasurer needs first on the payroll page: the next pay date and the
 * period it covers, a short list of things to do (each a link), and payroll
 * cost by month for the last year.
 */
export function PayrollHomePanel({ societyId, workspace, ledger, children }: { societyId: string; workspace: PayrollWorkspace | undefined; ledger: PayrollLedgerStatus | undefined; children?: ReactNode }) {
  const home = useQuery(api.payrollCalculation.home, { societyId }) as PayrollHomeSummary | undefined;
  // TD1, address and bank detail changes employees asked for on their pay page.
  const requests = useQuery(api.payrollSelfService.pendingRequestCount, { societyId }) as { count: number; capped: boolean; href: string } | undefined;
  const today = home?.today ?? workspace?.today ?? "";
  const todos: Todo[] = [];
  if (home?.calculations) {
    const { drafts, awaitingOthers, approved } = home.calculations;
    if (drafts.count) todos.push({ key: "drafts", tone: "warn", text: `${pluralize(drafts.count, "draft pay run")} waiting for your approval`, to: runsLink(drafts) });
    if (awaitingOthers.count)
      todos.push({
        key: "awaiting",
        tone: "warn",
        text: `${pluralize(awaitingOthers.count, "draft pay run")} waiting for someone else to approve`,
        to: runsLink(awaitingOthers),
      });
    if (approved.count) todos.push({ key: "approved", tone: "warn", text: `${pluralize(approved.count, "approved pay run")} not finalized yet`, to: runsLink(approved) });
  }
  if (workspace && ledger && today) {
    // The runs the pay runs list marks "Not posted": calculated and entered runs, and
    // imported ones from the first posted run on (imported history isn't a to-do).
    const notInBooks = workspace.runs.filter((run) => payRunBooksState(run, today, ledger) === "awaiting");
    if (notInBooks.length) {
      const only = notInBooks.length === 1 ? notInBooks[0] : null;
      todos.push({
        key: "unposted",
        tone: "warn",
        text: `${pluralize(notInBooks.length, "finished pay run")} not posted to the books`,
        to: only ? (only.calculationId ? `${CALCULATOR}?tab=records&calculation=${encodeURIComponent(only.calculationId)}` : payRunHref(only._id)) : "/app/payroll?tab=runs&filter=unposted",
      });
    }
  }
  if (workspace && today) {
    const soon = plusDays(today, 14);
    const open = workspace.remittances.filter((row) => row.outstandingCents > 0 && row.status !== "paid" && row.status !== "unscheduled");
    const overdue = open.filter((row) => row.status === "overdue");
    const dueSoon = open.filter((row) => row.status !== "overdue" && row.dueDate && row.dueDate <= soon);
    for (const row of overdue)
      todos.push({ key: `overdue:${row._id}`, tone: "danger", text: <>CRA remittance for {row.period} is overdue: <Money cents={row.outstandingCents} currency="CAD" /></>, to: payrollRemittanceHref(row._id) });
    for (const row of dueSoon)
      todos.push({ key: `due:${row._id}`, tone: "warn", text: <>CRA remittance for {row.period} due {formatDate(row.dueDate!)}: <Money cents={row.outstandingCents} currency="CAD" /></>, to: payrollRemittanceHref(row._id) });
  }
  if (requests?.count)
    todos.push({
      key: "requests",
      tone: "warn",
      text: `${requests.capped ? "More than 100" : requests.count} employee ${requests.count === 1 && !requests.capped ? "request" : "requests"} waiting for review`,
      to: requests.href,
    });
  if (home?.td1?.count)
    todos.push({
      key: "td1",
      tone: "warn",
      text: `${pluralize(home.td1.count, "employee")} without a confirmed TD1${home.td1.names.length ? ` (${home.td1.names.join(", ")}${home.td1.count > home.td1.names.length ? " and others" : ""})` : ""}`,
      to: `${CALCULATOR}?tab=profiles`,
    });
  // Without a pay schedule, a run already in the register for a later date
  // (a provider's scheduled run) still says when people are next paid.
  const runs = workspace?.runs ?? [];
  const scheduledRun = today ? [...runs].filter((run) => run.payDate >= today).sort((a, b) => a.payDate.localeCompare(b.payDate))[0] : undefined;
  const lastRun = today ? runs.find((run) => run.payDate < today) : undefined;
  const next = home?.nextPay ?? (scheduledRun ? { payDate: scheduledRun.payDate, periodStart: scheduledRun.periodStart, periodEnd: scheduledRun.periodEnd, frequency: null } : null);
  const days = next && today ? daysUntil(today, next.payDate) : null;
  // A regular run already recorded for that pay date (not a reversal).
  const nextRun = next ? runs.find((run) => run.payDate === next.payDate && !run.reversedDate && run.source !== "native_reversal" && (run.runType ?? "regular") === "regular") ?? null : null;
  return (
    <section className="payroll-home" aria-label="Payroll at a glance">
      <div className="card payroll-home__next">
        <div className="card__head">
          <h2 className="card__title"><CalendarDays size={14} aria-hidden="true" /> Next pay date</h2>
        </div>
        <div className="card__body">
          {home === undefined ? (
            <Skeleton width="60%" height={28} />
          ) : next ? (
            <>
              <p className="payroll-home__date">{formatDate(next.payDate)}</p>
              <p className="muted">
                {days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`}
                {next.frequency ? ` · ${PAY_FREQUENCY_LABELS[next.frequency] ?? next.frequency}` : " · From the payroll register"}
                {nextRun ? " · Pay run recorded" : ""}
              </p>
              <p>
                {next.periodStart && next.periodEnd
                  ? `Pays for work from ${formatDate(next.periodStart)} to ${formatDate(next.periodEnd)}.`
                  : home?.previousPayDate
                    ? `Covers work since the last pay date, ${formatDate(home.previousPayDate)}.`
                    : "The first pay date on the schedule."}
              </p>
              {/* Already calculated and finalized for this pay date: open it rather than start another. */}
              {nextRun ? (
                <Link className="btn btn--sm" to={nextRun.calculationId ? `${CALCULATOR}?tab=records&calculation=${encodeURIComponent(nextRun.calculationId)}` : payRunHref(nextRun._id)}>Open this pay run</Link>
              ) : (
                <Link className="btn btn--sm" to={scheduledPayHref(next)}>Calculate this pay run</Link>
              )}
            </>
          ) : (
            <>
              <p>{home.scheduleMissing ? "No pay schedule is set up for this year." : "No more pay dates are scheduled."}</p>
              {lastRun && <p className="muted">The last pay run was paid {formatDate(lastRun.payDate)}.</p>}
              <Link className="btn btn--sm" to={`${CALCULATOR}?tab=employer`}>Set up the pay schedule</Link>
            </>
          )}
        </div>
      </div>
      <div className="card payroll-home__todo">
        <div className="card__head">
          <h2 className="card__title">To do</h2>
        </div>
        <div className="card__body">
          {home === undefined || workspace === undefined ? (
            <Skeleton width="80%" height={18} />
          ) : todos.length ? (
            <ul className="payroll-home__list">
              {todos.map((todo) => (
                <li key={todo.key}>
                  <Link to={todo.to} className={`payroll-home__item payroll-home__item--${todo.tone}`}>
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>{todo.text}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="payroll-home__clear"><CheckCircle2 size={14} aria-hidden="true" /> Nothing to do. Pay runs, remittances, TD1s and employee requests are up to date.</p>
          )}
        </div>
      </div>
      {children && <div className="payroll-home__wide">{children}</div>}
      <div className="payroll-home__chart">
        <Suspense fallback={<Skeleton height={220} />}>
          <PayrollCostChart runs={workspace?.runs ?? []} today={today} loading={workspace === undefined} />
        </Suspense>
      </div>
    </section>
  );
}
