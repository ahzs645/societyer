import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { Link } from "react-router-dom";
import { HandCoins, Plus, Undo2, Wallet } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Drawer, EmptyState, Field } from "../../components/ui";
import { DatePicker } from "../../components/DatePicker";
import { Money } from "../../components/Money";
import { Select } from "../../components/Select";
import { StatusPill } from "../../components/StatusPill";
import { useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { formatMoney, parseMoneyInput } from "../../lib/money";
import { CUSTOMER_CREDIT_SOURCE_LABEL } from "../../../shared/customerCredits";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from "../../../shared/invoicing";
import type { CustomerCreditRow, InvoiceWorkspace } from "./types";
import { JournalEntryLink } from "../financials/components/JournalNumber";

function errorText(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || fallback;
}

type Customer = { key: string; name: string; partyKind: string; memberId?: string; counterpartyId?: string };
type Form = { kind: "refund"; creditId: string } | { kind: "give" } | null;

/**
 * A customer's credit (shared/customerCredits.ts): what they hold, each
 * credit's history (received, applied to which invoice, refunded), "Refund
 * credit" (amount, date, method, reference, the account it is paid from)
 * and "Give credit" (amount, date, reason, the account it is charged to).
 * A credit nothing has used can be taken back; a refund can be reversed.
 */
export function CustomerCreditDrawer({ customer, workspace, societyId, canWrite, onClose }: { customer: Customer | null; workspace: InvoiceWorkspace; societyId: string; canWrite: boolean; onClose: () => void }) {
  return customer ? <CreditPanel key={customer.key} customer={customer} workspace={workspace} societyId={societyId} canWrite={canWrite} onClose={onClose} /> : null;
}

function CreditPanel({ customer, workspace, societyId, canWrite, onClose }: { customer: Customer; workspace: InvoiceWorkspace; societyId: string; canWrite: boolean; onClose: () => void }) {
  const currency = workspace.ledger.workspaceCurrency;
  const credits = useMemo(() => (workspace.customerCredits ?? []).filter((credit) => credit.customerKey === customer.key), [workspace.customerCredits, customer.key]);
  const live = credits.filter((credit) => credit.active);
  const totals = live.reduce((sum, credit) => ({ available: sum.available + credit.availableCents, used: sum.used + credit.usedCents, refunded: sum.refunded + credit.refundedCents, received: sum.received + credit.originalCents }), { available: 0, used: 0, refunded: 0, received: 0 });
  const refundable = live.filter((credit) => credit.availableCents > 0);
  const [form, setForm] = useState<Form>(null);
  return (
    <Drawer open onClose={onClose} title={`Credit · ${customer.name}`} size="wide">
      <div className="customer-credit">
        <section className="customer-credit__summary" aria-label="Credit balance">
          <div className="customer-credit__balance">
            <span className="muted">Available credit</span>
            <Money cents={totals.available} currency={currency} variant="hero" />
          </div>
          <dl className="customer-credit__figures">
            <div><dt>Received</dt><dd><Money cents={totals.received} currency={currency} /></dd></div>
            <div><dt>Used on invoices</dt><dd><Money cents={totals.used} currency={currency} /></dd></div>
            <div><dt>Refunded</dt><dd><Money cents={totals.refunded} currency={currency} /></dd></div>
          </dl>
          {canWrite && (
            <div className="customer-credit__actions">
              <button type="button" className="btn btn--sm" disabled={!refundable.length} onClick={() => setForm({ kind: "refund", creditId: refundable[0]?._id ?? "" })}><Wallet size={14} aria-hidden="true" /> Refund credit</button>
              <button type="button" className="btn btn--sm" onClick={() => setForm({ kind: "give" })}><Plus size={14} aria-hidden="true" /> Give credit</button>
            </div>
          )}
          <p className="muted customer-credit__note">Credit is money held for the customer: a liability in the books, not income, until it pays one of their invoices or is refunded. Apply it from an open invoice.</p>
        </section>
        {form?.kind === "refund" && <RefundForm customer={customer} credits={refundable} initialCreditId={form.creditId} workspace={workspace} onDone={() => setForm(null)} />}
        {form?.kind === "give" && <GiveCreditForm customer={customer} workspace={workspace} societyId={societyId} onDone={() => setForm(null)} />}
        {credits.length === 0 ? (
          <EmptyState
            icon={<HandCoins size={20} />}
            title="No credit yet"
            description="Credit is kept here when this customer pays more than they owe or pays before an invoice exists (from Match to… on the bank line), or when you give them credit."
          />
        ) : (
          <ul className="customer-credit__list" aria-label="Credits">
            {credits.map((credit) => <CreditCard key={credit._id} credit={credit} canWrite={canWrite} workspace={workspace} onRefund={() => setForm({ kind: "refund", creditId: credit._id })} />)}
          </ul>
        )}
        {workspace.customerCreditsTruncated && <p className="muted customer-credit__note">Only the most recent credits are shown.</p>}
      </div>
    </Drawer>
  );
}

function CreditCard({ credit, canWrite, workspace, onRefund }: { credit: CustomerCreditRow; canWrite: boolean; workspace: InvoiceWorkspace; onRefund: () => void }) {
  const reverse = useMutation(api.invoices.reverseCustomerCredit);
  const reverseRefund = useMutation(api.invoices.reverseCreditRefund);
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const status: { meaning: "void" | "paid" | "partial" | "open"; label: string } = !credit.active ? { meaning: "void", label: "Reversed" } : credit.availableCents <= 0 ? { meaning: "paid", label: "Used up" } : credit.usedCents || credit.refundedCents ? { meaning: "partial", label: "Partly used" } : { meaning: "open", label: "Available" };
  const takeBack = async () => {
    const ok = await confirm({
      title: "Take this credit back?",
      message: credit.financialTransactionId
        ? `The ${formatMoney(credit.amountCents, { currency: credit.currency })} is no longer held for ${credit.customerName}. Its entry is reversed today, and the bank deposit it came from is left to match again.`
        : `The ${formatMoney(credit.amountCents, { currency: credit.currency })} is no longer held for ${credit.customerName}. Its entry is reversed today; the original stays in the history.`,
      confirmLabel: "Take back",
      tone: "warn",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await reverse({ id: credit._id as Id<"customerCredits"> });
      toast.success("Credit taken back");
    } catch (err) {
      toast.error("Couldn't take the credit back", errorText(err, ""));
    } finally {
      setBusy(false);
    }
  };
  const undoRefund = async (refundKey: string, amountCents: number) => {
    const ok = await confirm({ title: "Reverse this refund?", message: `The ${formatMoney(amountCents, { currency: credit.currency })} is the customer's credit again. The refund's entry is reversed today${credit.refunds.find((row) => row.key === refundKey)?.financialTransactionId ? ", and its bank withdrawal is left to match again" : ""}.`, confirmLabel: "Reverse refund", tone: "warn" });
    if (!ok) return;
    setBusy(true);
    try {
      await reverseRefund({ id: credit._id as Id<"customerCredits">, refundKey });
      toast.success("Refund reversed", "The credit is available again.");
    } catch (err) {
      toast.error("Couldn't reverse the refund", errorText(err, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="customer-credit__card">
      <div className="customer-credit__card-head">
        <span className="customer-credit__card-title">
          <strong>{CUSTOMER_CREDIT_SOURCE_LABEL[credit.source]}</strong>
          <span className="muted">Received {formatDate(credit.date)}{credit.sourceInvoiceId && credit.sourceInvoiceNumber ? <> · <Link to={`/app/invoices?invoice=${encodeURIComponent(credit.sourceInvoiceId)}`}>{credit.sourceInvoiceNumber}</Link></> : null}{credit.financialTransactionId ? <> · <Link to={`/app/financials?tab=transactions&transaction=${encodeURIComponent(credit.financialTransactionId)}`}>bank deposit</Link></> : null}</span>
        </span>
        <span className="customer-credit__card-amount">
          <Money cents={credit.availableCents} currency={credit.currency} />
          <span className="muted">of <Money cents={credit.amountCents} currency={credit.currency} /></span>
        </span>
        <StatusPill meaning={status.meaning}>{status.label}</StatusPill>
      </div>
      {credit.reason && <p className="muted customer-credit__reason">{credit.reason}</p>}
      <ol className="customer-credit__history" aria-label="History">
        {credit.history.map((event) => (
          <li key={event.key}>
            <span className="customer-credit__history-date">{formatDate(event.date)}</span>
            <span className="customer-credit__history-label">
              {event.invoiceId ? <Link to={`/app/invoices?invoice=${encodeURIComponent(event.invoiceId)}`}>{event.label}</Link> : event.label}
              {event.journalEntryId ? <> · <JournalEntryLink entryId={event.journalEntryId} fallback="Entry" /></> : null}
            </span>
            <Money cents={event.amountCents} currency={credit.currency} tone={event.amountCents >= 0 ? "in" : "out"} />
          </li>
        ))}
      </ol>
      {canWrite && credit.active && (
        <div className="customer-credit__card-actions">
          {credit.availableCents > 0 && <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={onRefund}><Wallet size={14} aria-hidden="true" /> Refund</button>}
          {credit.refunds.filter((refund) => !refund.reversedDate).map((refund) => (
            <button key={refund.key} type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void undoRefund(refund.key, refund.amountCents)}><Undo2 size={14} aria-hidden="true" /> Reverse the {formatDate(refund.date)} refund</button>
          ))}
          {credit.touched ? (
            <span className="muted customer-credit__locked">Used or refunded, so it can't be taken back until those are reversed.</span>
          ) : (
            <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void takeBack()}><Undo2 size={14} aria-hidden="true" /> Take back</button>
          )}
        </div>
      )}
      {!credit.active && credit.reversalReason && <p className="muted customer-credit__reason">Reversed {credit.reversedDate ? formatDate(credit.reversedDate) : ""}: {credit.reversalReason}</p>}
      {credit.availableCents > 0 && workspace.ledger.workspaceCurrency !== credit.currency && <p className="muted customer-credit__reason">Kept in {credit.currency}.</p>}
    </li>
  );
}

function RefundForm({ customer, credits, initialCreditId, workspace, onDone }: { customer: Customer; credits: CustomerCreditRow[]; initialCreditId: string; workspace: InvoiceWorkspace; onDone: () => void }) {
  const refund = useMutation(api.invoices.refundCustomerCredit);
  const toast = useToast();
  const currency = workspace.ledger.workspaceCurrency;
  const accounts = workspace.ledger.accounts.deposit.filter((account) => (account.currency ?? currency) === currency && !account.archivedAtISO);
  const [creditId, setCreditId] = useState(credits.some((credit) => credit._id === initialCreditId) ? initialCreditId : credits[0]?._id ?? "");
  const credit = credits.find((row) => row._id === creditId);
  const [amountText, setAmountText] = useState(((credit?.availableCents ?? 0) / 100).toFixed(2));
  const [date, setDate] = useState(workspace.today);
  const [method, setMethod] = useState<string>("cheque");
  const [reference, setReference] = useState("");
  const [cashAccountId, setCashAccountId] = useState(accounts.find((account) => account.accountType === "Bank")?._id ?? accounts[0]?._id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cents = parseMoneyInput(amountText) ?? 0;
  const save = async () => {
    if (!credit) return;
    if (!(cents > 0)) return setError("Enter an amount above zero.");
    if (cents > credit.availableCents) return setError(`Only ${formatMoney(credit.availableCents, { currency })} of this credit is left.`);
    if (!cashAccountId) return setError("Choose the account the refund is paid from.");
    setBusy(true);
    setError(null);
    try {
      await refund({ id: credit._id as Id<"customerCredits">, amountCents: cents, date, method, reference: reference.trim() || undefined, cashAccountId: cashAccountId as Id<"financialAccounts"> });
      toast.success("Refund recorded", `${formatMoney(cents, { currency })} paid back to ${customer.name}.`);
      onDone();
    } catch (err) {
      setError(errorText(err, "Couldn't record the refund."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="customer-credit__form" aria-label="Refund credit">
      <h3 className="customer-credit__form-title">Refund credit</h3>
      <p className="muted customer-credit__note">If the refund is already in your bank feed, match it from that bank line instead (Match to… on the withdrawal), so it isn't counted twice. A refund recorded here is linked when its withdrawal is matched.</p>
      {credits.length > 1 && (
        <Field label="From the credit">
          <Select<string> value={creditId} onChange={(value) => { setCreditId(value); setAmountText(((credits.find((row) => row._id === value)?.availableCents ?? 0) / 100).toFixed(2)); }} options={credits.map((row) => ({ value: row._id, label: `${formatDate(row.date)} · ${CUSTOMER_CREDIT_SOURCE_LABEL[row.source]} · ${formatMoney(row.availableCents, { currency })} left` }))} />
        </Field>
      )}
      <div className="customer-credit__fields">
        <Field label={`Amount (${currency})`}><input className="input" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} /></Field>
        <Field label="Date"><DatePicker value={date} max={workspace.today} min={credit?.date} clearable={false} onChange={(value) => value && setDate(value)} /></Field>
        <Field label="Method"><Select<string> value={method} onChange={setMethod} options={PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_METHOD_LABEL[value] }))} /></Field>
        <Field label="Reference" hint="A cheque number or e-Transfer reference."><input className="input" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} /></Field>
        <Field label="Paid from"><Select<string> value={cashAccountId} onChange={setCashAccountId} options={accounts.map((account) => ({ value: account._id, label: account.label }))} placeholder="Choose an account" /></Field>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="customer-credit__form-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>Cancel</button>
        <button type="button" className="btn btn--accent" disabled={busy || !credit} onClick={() => void save()}>{busy ? "Saving…" : "Record refund"}</button>
      </div>
    </section>
  );
}

function GiveCreditForm({ customer, workspace, societyId, onDone }: { customer: Customer; workspace: InvoiceWorkspace; societyId: string; onDone: () => void }) {
  const give = useMutation(api.invoices.recordCustomerCredit);
  const toast = useToast();
  const currency = workspace.ledger.workspaceCurrency;
  const accounts = workspace.ledger.accounts.revenue.filter((account) => (account.currency ?? currency) === currency && !account.archivedAtISO);
  const returns = accounts.find((account) => /return|allowance|discount|refund/i.test(account.label));
  const [amountText, setAmountText] = useState("");
  const [date, setDate] = useState(workspace.today);
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [accountId, setAccountId] = useState(returns?._id ?? workspace.settings.defaultRevenueAccountId ?? accounts[0]?._id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const cents = parseMoneyInput(amountText) ?? 0;
    if (!(cents > 0)) return setError("Enter an amount above zero.");
    if (!reason.trim()) return setError("Say why the customer is getting this credit.");
    if (!accountId) return setError("Choose the account the credit is charged to.");
    setBusy(true);
    setError(null);
    try {
      await give({
        societyId: societyId as Id<"societies">,
        customer: { partyKind: customer.partyKind, name: customer.name, ...(customer.memberId ? { memberId: customer.memberId as Id<"members"> } : {}), ...(customer.counterpartyId ? { counterpartyId: customer.counterpartyId as Id<"accountingCounterparties"> } : {}) },
        amountCents: cents,
        date,
        reason: reason.trim(),
        reference: reference.trim() || undefined,
        offsetAccountId: accountId as Id<"financialAccounts">,
      });
      toast.success("Credit given", `${formatMoney(cents, { currency })} is held for ${customer.name}.`);
      onDone();
    } catch (err) {
      setError(errorText(err, "Couldn't give the credit."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="customer-credit__form" aria-label="Give credit">
      <h3 className="customer-credit__form-title">Give credit</h3>
      <p className="muted customer-credit__note">For goodwill or a correction with no invoice to credit. To credit an invoice, use "Credits, write-offs and refunds" on that invoice.</p>
      <div className="customer-credit__fields">
        <Field label={`Amount (${currency})`}><input className="input" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} /></Field>
        <Field label="Date"><DatePicker value={date} max={workspace.today} clearable={false} onChange={(value) => value && setDate(value)} /></Field>
        <Field label="Charged to" hint="Usually sales returns or the income it gives back."><Select<string> value={accountId} onChange={setAccountId} options={accounts.map((account) => ({ value: account._id, label: account.label }))} placeholder="Choose an account" searchable /></Field>
        <Field label="Reference"><input className="input" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} /></Field>
      </div>
      <Field label="Reason" required><textarea className="input textarea" rows={2} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="customer-credit__form-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>Cancel</button>
        <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Give credit"}</button>
      </div>
    </section>
  );
}
