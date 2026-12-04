import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Link2, Search, Unlink } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../../hooks/usePermissionedMutation";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { formatDate } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import { payRunHref } from "../../businessRegisters/payrollLinks";
import { isSplittableMatchKind, type BankMatchKind } from "../../../../shared/bankMatching";
import { notifyTransactionsChanged } from "./transactionSnapshotSync";

/** One record the line is applied to (invoices:bankMatch). */
type Application = { kind: BankMatchKind; id: string; openId: string; label: string; amountCents: number; paymentKey?: string; canUnmatch: boolean };

/** An open record the line could settle, ranked with the reasons it is suggested. */
type Candidate = {
  kind: BankMatchKind;
  kindLabel: string;
  id: string;
  label: string;
  detail?: string;
  balanceCents: number;
  suggestedCents: number;
  score: number;
  exact: boolean;
  reasons: string[];
  matchable: boolean;
  note?: string;
  pairsWithId?: string;
};

type BankMatchView = {
  transaction: { _id: string; date: string; amountCents: number; currency: string; direction: "in" | "out" };
  applications: Application[];
  lineCents: number;
  allocatedCents: number;
  remainingCents: number;
  paymentDate: string;
  canWrite: boolean;
  open: boolean;
  closedReason: string | null;
  candidates: Candidate[];
};

/** Where a matched or suggested record opens. */
export function bankMatchHref(kind: BankMatchKind, id: string) {
  const encoded = encodeURIComponent(id);
  if (kind === "invoice") return `/app/invoices?invoice=${encoded}`;
  if (kind === "bill") return `/app/bills?bill=${encoded}`;
  if (kind === "payment_batch") return `/app/financials/payment-batches?batch=${encoded}`;
  if (kind === "claim") return `/app/approvals?claim=${encoded}`;
  if (kind === "payroll") return payRunHref(id);
  return "/app/payroll?tab=remittances";
}

const KIND_NOUN: Record<BankMatchKind, string> = {
  invoice: "Invoice",
  bill: "Bill",
  payment_batch: "Payment batch",
  claim: "Expense claim",
  payroll: "Pay run",
  payroll_remittance: "Remittance",
};

function errorText(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || fallback;
}

/**
 * The transaction panel's matching section: the records this bank line is
 * applied to (each linked, with Unmatch), the line amount, what is applied
 * and what is left, and "Match to…": open invoices for money in; open bills,
 * approved expense claims and payment batches for money out; pay runs and
 * remittances for payroll-sized withdrawals (opened on their own page).
 * Each suggestion says why it is suggested. Money in can be spread across
 * several invoices, each amount editable, never more than the line.
 */
export function TransactionMatchSection({ transactionId, societyId }: { transactionId: string; societyId: string }) {
  const [searching, setSearching] = useState(false);
  const view = useQuery(api.invoices.bankMatch, { id: transactionId as Id<"financialTransactions">, ...(searching ? { search: true } : {}) }) as BankMatchView | undefined | null;
  const canWrite = Boolean(view?.canWrite);
  const match = usePermissionedMutation(api.invoices.matchBankLine, canWrite);
  const unmatch = usePermissionedMutation(api.invoices.unmatchBankLine, canWrite);
  const toast = useToast();
  // Chosen records and the amount applied to each (cents), keyed by kind:id.
  const [chosen, setChosen] = useState<Record<string, { kind: BankMatchKind; id: string; amountText: string }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const picks = useMemo(() => Object.values(chosen).map((row) => ({ ...row, cents: parseMoneyInput(row.amountText) ?? 0 })), [chosen]);
  if (view === undefined) return <p className="muted bank-match__state">Loading matches…</p>;
  if (view === null) return null;
  const moneyIn = view.transaction.direction === "in";
  const pickedCents = picks.reduce((sum, row) => sum + row.cents, 0);
  const leftAfter = view.remainingCents - pickedCents;
  const overApplied = leftAfter < 0;
  const invalid = picks.some((row) => !(row.cents > 0));

  const toggle = (candidate: Candidate) => {
    const key = `${candidate.kind}:${candidate.id}`;
    setError(null);
    setChosen((current) => {
      const next = { ...current };
      if (next[key]) delete next[key];
      else {
        // Invoices share a deposit and bills share a withdrawal, each defaulting to its balance,
        // capped at what is left; a payment batch or a claim takes the whole line on its own.
        const splittable = isSplittableMatchKind(candidate.kind, moneyIn ? "in" : "out");
        for (const other of Object.keys(next)) if (!splittable || !isSplittableMatchKind(next[other].kind, moneyIn ? "in" : "out")) delete next[other];
        const left = Math.max(0, view.remainingCents - Object.values(next).reduce((sum, row) => sum + (parseMoneyInput(row.amountText) ?? 0), 0));
        const cents = splittable ? Math.min(candidate.balanceCents, left || candidate.suggestedCents) : view.remainingCents;
        next[key] = { kind: candidate.kind, id: candidate.id, amountText: (cents / 100).toFixed(2) };
      }
      return next;
    });
  };

  const submit = async () => {
    if (!picks.length || overApplied || invalid) return;
    setBusy(true);
    setError(null);
    try {
      const result = await match({ id: transactionId as Id<"financialTransactions">, allocations: picks.map((row) => ({ kind: row.kind, id: row.id, amountCents: row.cents })) }) as { remainingCents: number };
      // The table and the review queue show the line as matched at once.
      notifyTransactionsChanged(societyId, [transactionId]);
      setChosen({});
      toast.success(
        picks.length > 1 ? `Matched to ${picks.length} records` : "Matched",
        result.remainingCents > 0 ? `${formatMoney(result.remainingCents)} of this line is still unmatched.` : "The whole line is applied.",
      );
    } catch (err) {
      setError(errorText(err, "Couldn't record the match."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: Application) => {
    setBusy(true);
    setError(null);
    try {
      await unmatch({ id: transactionId as Id<"financialTransactions">, kind: row.kind, documentId: row.id, ...(row.paymentKey ? { paymentKey: row.paymentKey } : {}) });
      notifyTransactionsChanged(societyId, [transactionId]);
      setConfirming(null);
      toast.success("Unmatched", row.kind === "invoice" || row.kind === "bill" ? "The payment was reversed today; the original stays in its history." : undefined);
    } catch (err) {
      setError(errorText(err, "Couldn't unmatch this record."));
    } finally {
      setBusy(false);
    }
  };

  const showTotals = view.applications.length > 0 || picks.length > 0;
  return (
    <div className="bank-match">
      {view.applications.length > 0 && (
        <ul className="bank-match__applied" aria-label="Matched records">
          {view.applications.map((row) => {
            const key = `${row.kind}:${row.id}:${row.paymentKey ?? ""}`;
            return (
              <li key={key} className="bank-match__applied-row">
                <span className="bank-match__applied-text">
                  <span className="muted">{KIND_NOUN[row.kind]}</span>
                  <Link to={bankMatchHref(row.kind, row.openId)}>{row.label}</Link>
                </span>
                <Money cents={row.amountCents} currency={view.transaction.currency} />
                {canWrite && row.canUnmatch && (confirming === key ? (
                  <span className="bank-match__confirm">
                    <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void remove(row)}>Unmatch</button>
                    <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setConfirming(null)}>Keep</button>
                  </span>
                ) : (
                  <button type="button" className="btn btn--sm btn--ghost bank-match__unmatch" onClick={() => setConfirming(key)} aria-label={`Unmatch ${row.label}`}>
                    <Unlink size={12} aria-hidden="true" /> Unmatch
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {confirming && <p className="muted bank-match__hint">Unmatching reverses this payment today and keeps the original in the record's history. Other records sharing this line keep their payments.</p>}

      {showTotals && (
        <dl className="bank-match__totals">
          <div><dt>Line amount</dt><dd><Money cents={view.lineCents} currency={view.transaction.currency} /></dd></div>
          <div><dt>Applied</dt><dd><Money cents={view.allocatedCents + pickedCents} currency={view.transaction.currency} /></dd></div>
          <div className={overApplied ? "is-over" : undefined}><dt>Remaining to match</dt><dd><Money cents={leftAfter} currency={view.transaction.currency} /></dd></div>
        </dl>
      )}

      {view.closedReason && <p className="muted bank-match__hint">{view.closedReason}</p>}

      {view.open && (
        <div className="bank-match__picker">
          <div className="bank-match__picker-head">
            <strong>Match to…</strong>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSearching((value) => !value)} aria-pressed={searching}>
              <Search size={12} aria-hidden="true" /> {searching ? "Likely matches only" : moneyIn ? "All open invoices" : "All open records"}
            </button>
          </div>
          {view.candidates.length === 0 ? (
            <p className="muted bank-match__state">
              {searching
                ? moneyIn ? "No open invoices in this currency." : "No open bills, claims or payment batches of this amount."
                : moneyIn ? "No open invoice looks like this deposit. Show all open invoices to choose one." : "No open bill, claim or batch looks like this withdrawal. Show all open records to choose one."}
            </p>
          ) : (
            <ul className="bank-match__list">
              {view.candidates.map((candidate) => {
                const key = `${candidate.kind}:${candidate.id}`;
                const picked = chosen[key];
                return (
                  <li key={key} className={`bank-match__candidate${picked ? " is-selected" : ""}`}>
                    {candidate.matchable && canWrite ? (
                      <input type={isSplittableMatchKind(candidate.kind, moneyIn ? "in" : "out") ? "checkbox" : "radio"} name={`match-${transactionId}`} checked={Boolean(picked)} onChange={() => toggle(candidate)} aria-label={`Match to ${candidate.label}`} />
                    ) : <span aria-hidden="true" />}
                    <span className="bank-match__candidate-text">
                      <span className="bank-match__candidate-label">
                        <span className="muted">{candidate.kindLabel}</span>{" "}
                        <Link to={bankMatchHref(candidate.kind, candidate.id)}>{readableDates(candidate.label)}</Link>
                      </span>
                      {candidate.detail && <span className="muted">{readableDates(candidate.detail)}</span>}
                      {candidate.reasons.length > 0 && (
                        <span className="bank-match__reasons">{candidate.reasons.map((reason) => <span key={reason} className="bank-match__reason">{reason}</span>)}</span>
                      )}
                      {!candidate.matchable && candidate.note && <span className="muted">{candidate.note}.</span>}
                    </span>
                    <span className="bank-match__candidate-amount">
                      <Money cents={candidate.balanceCents} currency={view.transaction.currency} />
                      <span className="muted">{candidate.kind === "invoice" || candidate.kind === "bill" ? "owing" : "amount"}</span>
                    </span>
                    {picked && isSplittableMatchKind(candidate.kind, moneyIn ? "in" : "out") && (
                      <label className="bank-match__apply">
                        <span>Apply</span>
                        <input
                          className="input"
                          inputMode="decimal"
                          value={picked.amountText}
                          onChange={(event) => setChosen((current) => ({ ...current, [key]: { ...picked, amountText: event.target.value } }))}
                          aria-label={`Amount applied to ${candidate.label}`}
                        />
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {(moneyIn || view.candidates.some((candidate) => candidate.kind === "bill")) && (
            <p className="muted bank-match__hint">
              {moneyIn ? "Anything you don't apply stays unmatched on this line." : "One withdrawal can pay several bills; a payment batch or a claim takes the whole line. Anything you don't apply stays unmatched."} Payments are recorded on {formatDate(view.paymentDate)}.
            </p>
          )}
          {error && <p className="field__error" role="alert">{error}</p>}
          {overApplied && <p className="field__error" role="alert">That's {formatMoney(-leftAfter)} more than is left on this line.</p>}
          {canWrite && (
            <div className="bank-match__actions">
              {picks.length > 0 && <button type="button" className="btn btn--sm" onClick={() => setChosen({})} disabled={busy}>Clear</button>}
              <button type="button" className="btn btn--sm btn--accent" disabled={busy || !picks.length || overApplied || invalid} onClick={() => void submit()}>
                <Link2 size={12} aria-hidden="true" /> {busy ? "Matching…" : picks.length > 1 ? `Match ${picks.length} records` : "Match"}
              </button>
            </div>
          )}
        </div>
      )}
      {!view.open && error && <p className="field__error" role="alert">{error}</p>}
    </div>
  );
}

/** The server names dates as 2026-12-19 ("Due 2026-12-19"); show them as the rest of the app does. */
function readableDates(text: string): string {
  return text.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (iso) => formatDate(iso));
}
