import type { MoneyInTransaction } from "./types";

/**
 * Money-in bank lines an invoice payment can link: in the books currency,
 * not matched to another kind of record, and either free or a deposit other
 * invoices only part-applied (one e-Transfer paying two invoices). A
 * part-applied line is offered for what is left on it, so suggestions score
 * against that amount. `keepId` keeps the payment's current deposit listed.
 */
export function linkableDeposits(transactions: MoneyInTransaction[], invoiceId: string, currency: string, keepId?: string): MoneyInTransaction[] {
  const out: MoneyInTransaction[] = [];
  for (const txn of transactions) {
    if (txn.matchedElsewhere || (txn.currency ?? "CAD") !== currency) continue;
    if (txn._id === keepId || !txn.linkedInvoiceId) { out.push(txn); continue; }
    const linkedHere = (txn.linkedInvoiceIds?.length ? txn.linkedInvoiceIds : [txn.linkedInvoiceId]).includes(invoiceId);
    const left = txn.remainingCents ?? 0;
    if (linkedHere || left <= 0) continue;
    out.push({ ...txn, amountCents: left, description: `${txn.description ?? txn.counterparty ?? "Deposit"} · ${txn.linkedInvoiceNumber ? `part applied to ${txn.linkedInvoiceNumber}` : "part applied"}` });
  }
  return out;
}
