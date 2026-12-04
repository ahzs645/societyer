import { DocumentPreviewByIdButton } from "../../../components/DocumentFilePreview";
import { useMutation } from "convex/react";
import { Link } from "react-router-dom";
import { ArrowLeft, CheckCircle2, FileText, MoreHorizontal, Pencil, RotateCcw, ScrollText, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Banner } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { Menu } from "../../../components/Menu";
import { useConfirm, usePrompt } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate, pluralize } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import { PeriodStatusPill, formatPeriodRange } from "./PeriodStatusPill";
import type { ReconAccount, ReconPeriod, StatementBooks } from "./types";
import type { Id } from "../../../../convex/_generated/dataModel";

/**
 * Header for one statement reconciliation: beginning balance, cleared
 * deposits and payments, the computed cleared balance against the statement
 * ending balance, and the difference that must reach $0.00 to complete.
 */
export function ReconciliationBanner({
  period,
  account,
  canWrite,
  books = null,
  hasReport = false,
  onOpenReport,
  onBack,
  onDiscarded,
  openPeriod,
}: {
  period: ReconPeriod;
  account?: ReconAccount;
  canWrite: boolean;
  /** The statement against the books, when the account's books are kept here; its difference must be $0.00 too. */
  books?: StatementBooks | null;
  /** The statement's full data has loaded, so its report can open. */
  hasReport?: boolean;
  onOpenReport?: () => void;
  onBack: () => void;
  onDiscarded: () => void;
  /**
   * Another statement of this account that is open (a later month blocked by
   * this one). Only one may be open at a time, so reopening this one offers
   * to discard that first.
   */
  openPeriod?: ReconPeriod;
}) {
  const updatePeriod = useMutation(api.reconciliation.updatePeriod);
  const completePeriod = useMutation(api.reconciliation.completePeriod);
  const reopenPeriod = useMutation(api.reconciliation.reopenPeriod);
  const removePeriod = useMutation(api.reconciliation.removePeriod);
  const prompt = usePrompt();
  const confirm = useConfirm();
  const toast = useToast();
  const status = period.effectiveStatus;
  const open = period.status === "in_progress";
  const balanced = period.differenceCents === 0;
  const booksBalanced = !books || books.differenceCents === 0;
  const isLatest = account?.latestEndDate === period.endDate;

  const editEnding = async () => {
    const value = await prompt({
      title: "Edit ending balance",
      message: `The closing balance printed on the ${formatPeriodRange(period.startDate, period.endDate)} statement.`,
      defaultValue: (period.endingBalanceCents / 100).toFixed(2),
      confirmLabel: "Save",
      required: true,
    });
    if (value == null) return;
    const cents = parseMoneyInput(value);
    if (cents === undefined) {
      toast.error("Enter an amount, for example 12,345.67");
      return;
    }
    try {
      await updatePeriod({ id: period._id as any, endingBalanceCents: cents });
      toast.success("Ending balance updated", formatMoney(cents));
    } catch (error: any) {
      toast.error("Could not update the ending balance", error?.message);
    }
  };

  const complete = async () => {
    try {
      await completePeriod({ id: period._id as any });
      toast.success("Reconciliation completed", `${period.accountName} is reconciled through ${formatDate(period.endDate)}. The reconciliation report is kept with the statement.`);
      onOpenReport?.();
    } catch (error: any) {
      toast.error("Could not complete the reconciliation", error?.message);
    }
  };

  const otherOpen = openPeriod && openPeriod._id !== period._id ? openPeriod : undefined;
  const reopen = async () => {
    const ok = await confirm(otherOpen ? {
      title: "Reopen this reconciliation?",
      message: `The ${formatPeriodRange(otherOpen.startDate, otherOpen.endDate)} reconciliation is open, and only one can be open at a time. Reopening this one discards that one first: the matches on its transactions are kept, and you start it again, with its statement's ending balance (${formatMoney(otherOpen.endingBalanceCents)}), once this one is complete.`,
      confirmLabel: `Discard ${formatPeriodRange(otherOpen.startDate, otherOpen.endDate)} and reopen`,
      tone: "warn",
    } : {
      title: "Reopen this reconciliation?",
      message: "You can then change its ending balance and matches. Complete it again once the difference is $0.00; a new reconciliation report is kept then.",
      confirmLabel: "Reopen",
      tone: "warn",
    });
    if (!ok) return;
    try {
      if (otherOpen) await removePeriod({ id: otherOpen._id as Id<"reconciliationPeriods"> });
      await reopenPeriod({ id: period._id as any });
      toast.info("Reconciliation reopened");
    } catch (error: any) {
      toast.error("Could not reopen", error?.message);
    }
  };

  const discard = async () => {
    const ok = await confirm({
      title: "Discard this reconciliation?",
      message: "The statement period is removed. Matches on its transactions are kept.",
      confirmLabel: "Discard",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await removePeriod({ id: period._id as any });
      toast.success("Reconciliation discarded");
      onDiscarded();
    } catch (error: any) {
      toast.error("Could not discard", error?.message);
    }
  };

  const blockedBy = open ? period.blockedBy : undefined;
  const completeBlockedReason = blockedBy
    ? blockedBy.message
    : !balanced
      ? `The difference must be ${formatMoney(0)} to complete.${period.unclearedCount ? ` Match or mark the ${pluralize(period.unclearedCount, "uncleared transaction")} below, or check the ending balance.` : " Check the ending balance against the statement."}`
      : !booksBalanced
        ? `The books differ from the statement by ${formatMoney(books!.differenceCents)}.${books!.notRecorded.length ? ` Record the ${pluralize(books!.notRecorded.length, "bank line")} not in the books yet, under Against the books.` : " Check the outstanding items under Against the books."}`
        : undefined;

  return (
    <section className={`recon-banner recon-banner--${status.replace(/_/g, "-")}`} aria-labelledby="recon-banner-title">
      <div className="recon-banner__head">
        <button type="button" className="btn btn--ghost btn--sm recon-banner__back" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" /> All statements
        </button>
        <div className="recon-banner__identity">
          <div className="recon-banner__eyebrow">{period.accountName}{account?.code ? ` · ${account.code}` : ""}</div>
          <h2 className="recon-banner__title" id="recon-banner-title">{formatPeriodRange(period.startDate, period.endDate)}</h2>
        </div>
        <PeriodStatusPill status={status} />
        <div className="recon-banner__actions">
          {open ? (
            <>
              <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={() => void editEnding()}>
                <Pencil size={12} aria-hidden="true" /> Edit ending balance
              </button>
              <button
                type="button"
                className="btn btn--sm btn--accent"
                disabled={!canWrite || !balanced || !booksBalanced || Boolean(blockedBy)}
                aria-describedby={completeBlockedReason ? "recon-complete-reason" : undefined}
                onClick={() => void complete()}
              >
                <CheckCircle2 size={12} aria-hidden="true" /> Complete reconciliation
              </button>
            </>
          ) : (
            <>
              {onOpenReport && (
                <button type="button" className="btn btn--sm" disabled={!hasReport} onClick={onOpenReport}>
                  <ScrollText size={12} aria-hidden="true" /> Report
                </button>
              )}
              <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={() => void reopen()}>
                <RotateCcw size={12} aria-hidden="true" /> Reopen
              </button>
            </>
          )}
          {open && isLatest && (
            <Menu
              align="right"
              trigger={
                <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label="Reconciliation actions">
                  <MoreHorizontal size={14} />
                </button>
              }
              sections={[{ id: "period", items: [{ id: "discard", label: "Discard reconciliation", icon: <Trash2 size={14} />, destructive: true, disabled: !canWrite, onSelect: () => void discard() }] }]}
            />
          )}
        </div>
      </div>

      {status === "out_of_balance" && (
        <Banner tone="danger" title="Balances no longer match">
          A transaction dated in this statement period was added, changed or unmatched after the reconciliation was
          completed{period.outOfBalanceAtISO ? ` (noticed ${formatDate(period.outOfBalanceAtISO)})` : ""}.
          {period.outOfBalanceByName ? ` ${period.outOfBalanceNote ?? "A line was changed"} by ${period.outOfBalanceByName}.` : ""} Reopen it to review
          the lines below and complete it again.
        </Banner>
      )}

      <dl className="recon-banner__figures">
        <div className="recon-figure">
          <dt>Beginning balance</dt>
          <dd><Money cents={period.beginningBalanceCents} /></dd>
        </div>
        <div className="recon-figure">
          <dt>Cleared deposits</dt>
          <dd><Money cents={period.clearedDepositsCents} tone="in" signDisplay="always" /></dd>
        </div>
        <div className="recon-figure">
          <dt>Cleared payments</dt>
          <dd><Money cents={-period.clearedPaymentsCents} tone="out" signDisplay="exceptZero" /></dd>
        </div>
        <div className="recon-figure recon-figure--computed">
          <dt>Cleared balance</dt>
          <dd><Money cents={period.clearedBalanceCents} /></dd>
        </div>
        <div className="recon-figure">
          <dt>Statement ending balance</dt>
          <dd><Money cents={period.endingBalanceCents} /></dd>
        </div>
        <div className={`recon-figure recon-figure--difference${balanced ? " is-zero" : " is-off"}`}>
          <dt>{books ? "Ticked-off difference" : "Difference"}</dt>
          <dd><Money cents={period.differenceCents} signDisplay="exceptZero" /></dd>
        </div>
      </dl>

      <div className="recon-banner__foot">
        <span>
          {period.clearedCount} of {pluralize(period.transactionCount, "transaction")} cleared
          {period.completedAtISO && !open ? ` · completed ${formatDate(period.completedAtISO)}${period.completedByName ? ` by ${period.completedByName}` : ""}` : ""}
        </span>
        {period.statementDocumentId && (
          <><DocumentPreviewByIdButton documentId={period.statementDocumentId} label="Preview statement" /><Link to={`/app/documents/${period.statementDocumentId}`} className="recon-banner__doc">
            <FileText size={12} aria-hidden="true" /> Statement
          </Link></>
        )}
        {open && completeBlockedReason && (
          <span id="recon-complete-reason" className="recon-banner__reason">
            {completeBlockedReason}
            {blockedBy && (
              <>
                {" "}
                <Link to={`/app/reconciliation?account=${encodeURIComponent(period.accountId)}&period=${encodeURIComponent(blockedBy.periodId)}`}>
                  Open the {formatPeriodRange(blockedBy.startDate, blockedBy.endDate)} statement
                </Link>
              </>
            )}
          </span>
        )}
      </div>
    </section>
  );
}
