/**
 * Customer credits: money the organization holds for, or owes back to, a
 * customer (the customerCredits table, shared/functions/customerCredits.ts).
 *
 * A credit comes from
 *  - the part of a deposit beyond the invoices it paid ("overpayment"),
 *  - a deposit received before any invoice exists ("advance_deposit"),
 *  - an invoice's overpaid balance, such as a credit note on a paid invoice,
 *    kept for the customer instead of refunded ("credit_note"), or
 *  - a credit given by hand, with a reason ("manual").
 *
 * The books: every credit is a liability, "Customer credits and deposits",
 * on both bases. On the accrual basis that is plain. On the cash basis it
 * follows the invoice ledger's own rule for unapplied receipts (anything paid
 * beyond an invoice's total is "not revenue and is left out", see
 * cashBasisPostingLines in shared/invoiceLedger.ts): money received for
 * nothing yet invoiced is held, not earned, so it stays out of revenue until
 * it pays an invoice. Applying credit is then an invoice payment from the
 * liability (Dr liability / Cr receivable) with the invoice's ordinary
 * cash-basis recognition, so revenue and sales tax are recognised on the date
 * the credit is used, as for a cash payment.
 *
 * The amount available is derived, never stored: the original amount less the
 * live applications and refunds. "As of" a date counts only what was dated on
 * or before it and not reversed by then, so the receivables aging and customer
 * statements can show credits historically.
 *
 * Money is integer cents. Dates are `YYYY-MM-DD`. Pure TypeScript.
 */
import { partyKey, type CustomerSummary } from "./invoicing";

export const CUSTOMER_CREDIT_SOURCES = ["overpayment", "advance_deposit", "credit_note", "manual"] as const;
export type CustomerCreditSource = (typeof CUSTOMER_CREDIT_SOURCES)[number];

export const CUSTOMER_CREDIT_SOURCE_LABEL: Record<CustomerCreditSource, string> = {
  overpayment: "Overpayment",
  advance_deposit: "Deposit received in advance",
  credit_note: "Credit note kept as credit",
  manual: "Credit given",
};

/** The payment method stored on invoice settlements paid from, or kept as, customer credit. */
export const CUSTOMER_CREDIT_METHOD = "customer_credit";

export type CreditApplication = {
  key: string;
  invoiceId: string;
  invoiceNumber: string;
  paymentKey: string;
  date: string;
  amountCents: number;
  reversedDate?: string;
};

export type CreditRefund = {
  key: string;
  date: string;
  amountCents: number;
  method: string;
  reference?: string;
  note?: string;
  cashAccountId?: string;
  financialTransactionId?: string;
  journalEntryId?: string;
  reversedDate?: string;
};

export type CustomerCreditLike = {
  _id: string;
  customerKey: string;
  partyKind: string;
  memberId?: string;
  counterpartyId?: string;
  customerName: string;
  source: CustomerCreditSource;
  currency: string;
  date: string;
  amountCents: number;
  reason?: string;
  reference?: string;
  financialTransactionId?: string;
  sourceInvoiceId?: string;
  sourceInvoiceNumber?: string;
  reversedDate?: string;
  reversalReason?: string;
  applications: ReadonlyArray<CreditApplication>;
  refunds: ReadonlyArray<CreditRefund>;
  createdAtISO?: string;
  /** The entry that recorded the credit as owed to the customer. */
  journalEntryId?: string;
};

export type CreditBalance = { originalCents: number; usedCents: number; refundedCents: number; availableCents: number; active: boolean };

/** Whether a record dated `date` and reversed on `reversedDate` counts (as of `asOf`, or now). */
function liveAt(date: string, reversedDate: string | undefined, asOf?: string) {
  if (asOf && date > asOf) return false;
  if (!reversedDate) return true;
  return asOf ? reversedDate > asOf : false;
}

/** What is left of one credit (as of a date, or now): the original less live applications and refunds. */
export function creditBalance(credit: Pick<CustomerCreditLike, "date" | "amountCents" | "reversedDate" | "applications" | "refunds">, asOf?: string): CreditBalance {
  const originalCents = Math.round(credit.amountCents);
  if (!liveAt(credit.date, credit.reversedDate, asOf)) return { originalCents, usedCents: 0, refundedCents: 0, availableCents: 0, active: false };
  const usedCents = credit.applications.filter((row) => liveAt(row.date, row.reversedDate, asOf)).reduce((sum, row) => sum + row.amountCents, 0);
  const refundedCents = credit.refunds.filter((row) => liveAt(row.date, row.reversedDate, asOf)).reduce((sum, row) => sum + row.amountCents, 0);
  return { originalCents, usedCents, refundedCents, availableCents: originalCents - usedCents - refundedCents, active: true };
}

/** Whether anything has used or refunded the credit (so the deposit behind it can't simply be unmatched). */
export function creditTouched(credit: Pick<CustomerCreditLike, "applications" | "refunds">): boolean {
  return credit.applications.some((row) => !row.reversedDate) || credit.refunds.some((row) => !row.reversedDate);
}

/** The key a customer's credit and invoices share: the invoice party key. */
export function creditCustomerKey(party: { partyKind?: string; memberId?: string; counterpartyId?: string; name: string }): string {
  return partyKey({ partyKind: party.partyKind, memberId: party.memberId, counterpartyId: party.counterpartyId, billToName: party.name });
}

/** An invoice's customer key, from a stored invoice row. */
export function invoiceCustomerKey(invoice: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  return creditCustomerKey({ partyKind: text(invoice.partyKind), memberId: text(invoice.memberId), counterpartyId: text(invoice.counterpartyId), name: String(invoice.billToName ?? "") });
}

export type CustomerCreditTotal = { customerKey: string; currency: string; name: string; availableCents: number; creditCount: number };

/** Available credit per customer and currency (`${customerKey}|${currency}`), live credits only. */
export function creditTotalsByCustomer(credits: ReadonlyArray<CustomerCreditLike>, asOf?: string): Map<string, CustomerCreditTotal> {
  const out = new Map<string, CustomerCreditTotal>();
  for (const credit of credits) {
    const balance = creditBalance(credit, asOf);
    if (!balance.active || balance.availableCents <= 0) continue;
    const key = `${credit.customerKey}|${credit.currency}`;
    const row = out.get(key) ?? { customerKey: credit.customerKey, currency: credit.currency, name: credit.customerName, availableCents: 0, creditCount: 0 };
    row.availableCents += balance.availableCents;
    row.creditCount += 1;
    out.set(key, row);
  }
  return out;
}

/** What a customer has available in a currency. */
export function availableCreditFor(credits: ReadonlyArray<CustomerCreditLike>, customerKey: string, currency: string, asOf?: string): number {
  return creditTotalsByCustomer(credits.filter((credit) => credit.customerKey === customerKey && credit.currency === currency), asOf).get(`${customerKey}|${currency}`)?.availableCents ?? 0;
}

/**
 * How to take `amountCents` from a customer's credits: oldest first (by date,
 * then when recorded), each up to what it has left. Throws when the credits
 * don't cover the amount.
 */
export function planCreditUse(credits: ReadonlyArray<CustomerCreditLike>, amountCents: number, onDate?: string): Array<{ creditId: string; amountCents: number }> {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("Enter an amount above zero.");
  const usable = credits
    .map((credit) => ({ credit, available: creditBalance(credit).availableCents }))
    .filter((row) => row.available > 0 && (!onDate || row.credit.date <= onDate))
    .sort((a, b) => a.credit.date.localeCompare(b.credit.date) || String(a.credit.createdAtISO ?? "").localeCompare(String(b.credit.createdAtISO ?? "")) || a.credit._id.localeCompare(b.credit._id));
  const plan: Array<{ creditId: string; amountCents: number }> = [];
  let left = amountCents;
  for (const row of usable) {
    if (left <= 0) break;
    const take = Math.min(left, row.available);
    plan.push({ creditId: row.credit._id, amountCents: take });
    left -= take;
  }
  if (left > 0) throw new Error(`The customer has only ${centsText(amountCents - left)} of credit available${onDate ? ` on ${onDate}` : ""}.`);
  return plan;
}

/** The most credit that can go on an invoice: the lower of its balance and the customer's available credit. */
export function creditApplicable(input: { balanceCents: number; availableCents: number }): number {
  return Math.max(0, Math.min(input.balanceCents, input.availableCents));
}

export type CreditHistoryEvent = {
  key: string;
  date: string;
  kind: "received" | "applied" | "application_reversed" | "refunded" | "refund_reversed" | "reversed";
  label: string;
  /** Signed effect on what is available: received and reversals of uses add, uses and refunds take away. */
  amountCents: number;
  invoiceId?: string;
  /** The journal entry it posted (received and refunds; a use is posted as the invoice's payment). */
  journalEntryId?: string;
};

/** Received, applied to which invoice, refunded, and any reversals, oldest first. */
export function creditHistory(credit: CustomerCreditLike): CreditHistoryEvent[] {
  const events: CreditHistoryEvent[] = [{
    key: `${credit._id}:received`,
    date: credit.date,
    kind: "received",
    label: `Received: ${CUSTOMER_CREDIT_SOURCE_LABEL[credit.source].toLowerCase()}${credit.sourceInvoiceNumber ? ` from ${credit.sourceInvoiceNumber}` : ""}`,
    amountCents: credit.amountCents,
    ...(credit.journalEntryId ? { journalEntryId: credit.journalEntryId } : {}),
  }];
  for (const row of credit.applications) {
    events.push({ key: `${row.key}:applied`, date: row.date, kind: "applied", label: `Applied to ${row.invoiceNumber}`, amountCents: -row.amountCents, invoiceId: row.invoiceId });
    if (row.reversedDate) events.push({ key: `${row.key}:reversed`, date: row.reversedDate, kind: "application_reversed", label: `Taken off ${row.invoiceNumber}`, amountCents: row.amountCents, invoiceId: row.invoiceId });
  }
  for (const row of credit.refunds) {
    events.push({ key: `${row.key}:refunded`, date: row.date, kind: "refunded", label: `Refunded${row.reference ? ` (${row.reference})` : ""}`, amountCents: -row.amountCents, ...(row.journalEntryId ? { journalEntryId: row.journalEntryId } : {}) });
    if (row.reversedDate) events.push({ key: `${row.key}:reversed`, date: row.reversedDate, kind: "refund_reversed", label: "Refund reversed", amountCents: row.amountCents });
  }
  if (credit.reversedDate) events.push({ key: `${credit._id}:reversed`, date: credit.reversedDate, kind: "reversed", label: credit.reversalReason ? `Reversed: ${credit.reversalReason}` : "Reversed", amountCents: -credit.amountCents });
  const order: Record<CreditHistoryEvent["kind"], number> = { received: 0, applied: 1, refunded: 1, application_reversed: 2, refund_reversed: 2, reversed: 3 };
  return events.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
}

/**
 * Each customer's unused credit in one currency (`creditCents`), and a row
 * for anyone holding credit who has no invoice or saved record yet.
 */
export function attachCustomerCredit<T extends CustomerSummary>(customers: ReadonlyArray<T>, credits: ReadonlyArray<CustomerCreditLike>, currency: string): Array<T | CustomerSummary> {
  const totals = creditTotalsByCustomer(credits);
  const out: Array<T | CustomerSummary> = customers.map((customer) => ({ ...customer, creditCents: totals.get(`${customer.key}|${currency}`)?.availableCents ?? 0 }));
  const known = new Set(out.map((customer) => customer.key));
  for (const total of totals.values()) {
    if (total.currency !== currency || known.has(total.customerKey)) continue;
    const [kind, id] = total.customerKey.split(":", 2);
    out.push({
      key: total.customerKey,
      name: total.name,
      partyKind: kind === "member" ? "member" : kind === "organization" ? "organization" : "custom",
      ...(kind === "member" ? { memberId: id } : kind === "organization" ? { counterpartyId: id } : {}),
      invoiceCount: 0,
      billedCents: 0,
      outstandingCents: 0,
      overdueCents: 0,
      creditCents: total.availableCents,
    });
    known.add(total.customerKey);
  }
  return out;
}

/* ---------------------------------------------------------------- aging */

/** The receivables aging's party key for a credit (shared/agingReport.ts groups invoices the same way). */
export function agingPartyKeyOfCredit(credit: Pick<CustomerCreditLike, "counterpartyId" | "memberId" | "customerName">) {
  const name = String(credit.customerName ?? "").trim() || "Unnamed customer";
  const id = credit.counterpartyId ?? credit.memberId;
  return { key: id ? `party:${id}` : `name:${name.toLowerCase()}`, name };
}

export type AgingCredit = { partyKey: string; partyName: string; cents: number };

/** Unapplied credit per aging party, in one currency, as of a date (positive cents). */
export function agingCredits(credits: ReadonlyArray<CustomerCreditLike>, options: { asOf: string; currency: string; party?: string }): AgingCredit[] {
  const search = String(options.party ?? "").trim().toLowerCase();
  const byParty = new Map<string, AgingCredit>();
  for (const credit of credits) {
    if (credit.currency !== options.currency) continue;
    const cents = creditBalance(credit, options.asOf).availableCents;
    if (cents <= 0) continue;
    const party = agingPartyKeyOfCredit(credit);
    if (search && !party.name.toLowerCase().includes(search)) continue;
    const row = byParty.get(party.key) ?? { partyKey: party.key, partyName: party.name, cents: 0 };
    row.cents += cents;
    byParty.set(party.key, row);
  }
  return [...byParty.values()];
}

/* ----------------------------------------------------------- statements */

export type CreditStatementMovement = { id: string; order: number; date: string; kind: string; reference: string; description: string; chargeCents: number; creditCents: number };

/**
 * A customer's credits as statement movements: credit received lowers what
 * they owe, a refund raises it again, a reversal undoes the receipt. Using
 * credit on an invoice moves nothing between the two (the invoice's own
 * "Paid by credit" row shows it), so it isn't repeated here.
 */
export function creditStatementMovements(credits: ReadonlyArray<CustomerCreditLike>, customerKey: string, currency: string): CreditStatementMovement[] {
  const out: CreditStatementMovement[] = [];
  for (const credit of credits) {
    if (credit.customerKey !== customerKey || credit.currency !== currency) continue;
    const reference = credit.reference || credit.sourceInvoiceNumber || "Credit";
    out.push({ id: `${credit._id}:received`, order: 1, date: credit.date, kind: "Credit received", reference, description: `${CUSTOMER_CREDIT_SOURCE_LABEL[credit.source]}${credit.reason ? `: ${credit.reason}` : ""}`, chargeCents: 0, creditCents: credit.amountCents });
    for (const refund of credit.refunds) {
      out.push({ id: `${credit._id}:${refund.key}`, order: 1, date: refund.date, kind: "Credit refunded", reference: refund.reference || reference, description: "Credit paid back to the customer", chargeCents: refund.amountCents, creditCents: 0 });
      if (refund.reversedDate) out.push({ id: `${credit._id}:${refund.key}:reversed`, order: 2, date: refund.reversedDate, kind: "Refund reversed", reference: refund.reference || reference, description: "Credit refund reversed", chargeCents: 0, creditCents: refund.amountCents });
    }
    if (credit.reversedDate) out.push({ id: `${credit._id}:reversed`, order: 2, date: credit.reversedDate, kind: "Credit reversed", reference, description: credit.reversalReason || "Credit reversed", chargeCents: credit.amountCents, creditCents: 0 });
  }
  return out;
}

/* ------------------------------------------------------------ needs you */

/**
 * Customers whose available credit could pay one of their overdue invoices
 * (same customer and currency). Returns the customer keys.
 */
export function customersWithCreditForOverdue(
  credits: ReadonlyArray<CustomerCreditLike>,
  overdue: ReadonlyArray<{ customerKey: string; currency: string; balanceCents: number }>,
): string[] {
  const totals = creditTotalsByCustomer(credits);
  const keys = new Set<string>();
  for (const invoice of overdue) {
    if (invoice.balanceCents > 0 && (totals.get(`${invoice.customerKey}|${invoice.currency}`)?.availableCents ?? 0) > 0) keys.add(invoice.customerKey);
  }
  return [...keys].sort();
}

/* -------------------------------------------------------------- postings */

type CreditLine = { accountId: string; side: "debit" | "credit"; amountCents: number; description?: string; financialTransactionId?: string };

/** Credit received: Dr the bank (or the account a manual credit is charged to) / Cr the customer credits liability. */
export function creditReceiptLines(input: { debitAccountId: string; liabilityAccountId: string; amountCents: number; financialTransactionId?: string; description: string }): CreditLine[] {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Error("A credit must be above zero.");
  const link = input.financialTransactionId ? { financialTransactionId: input.financialTransactionId } : {};
  return [
    { accountId: input.debitAccountId, side: "debit", amountCents: input.amountCents, description: input.description, ...link },
    { accountId: input.liabilityAccountId, side: "credit", amountCents: input.amountCents, description: input.description, ...link },
  ];
}

/** Credit refunded: Dr the customer credits liability / Cr the bank or cash account it was paid from. */
export function creditRefundLines(input: { liabilityAccountId: string; cashAccountId: string; amountCents: number; financialTransactionId?: string; description: string }): CreditLine[] {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Error("A refund must be above zero.");
  const link = input.financialTransactionId ? { financialTransactionId: input.financialTransactionId } : {};
  return [
    { accountId: input.liabilityAccountId, side: "debit", amountCents: input.amountCents, description: input.description, ...link },
    { accountId: input.cashAccountId, side: "credit", amountCents: input.amountCents, description: input.description, ...link },
  ];
}

function centsText(cents: number) {
  return `$${(cents / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
