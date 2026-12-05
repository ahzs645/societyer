/**
 * PORTABLE FUNCTIONS: matching a bank line from the transaction panel.
 *
 * bankMatch (query) lists what a line is applied to, what is left, and the
 * open records it could settle, ranked with reasons (shared/bankMatching.ts).
 * matchBankLine records the match on each chosen record through that
 * record's own payment path, so the books post exactly as when the payment
 * is recorded from the invoice, bill, batch or claim:
 *   invoice        invoices:recordPayment with the bank line (one line may pay several invoices)
 *   bill           bills:recordPayment (posted bill) or bills:linkBankPayment (imported, never posted)
 *   payment_batch  paymentBatches:matchBankDebit
 *   claim          expenseReports:setStatus "Paid" (nothing posted; the line keeps its own category)
 * Pay runs and payroll remittances are offered but open their own page, where
 * the payroll payment is recorded with its own checks and evidence.
 * unmatchBankLine reverses one application the same way the record's own
 * "remove payment" does, leaving any other applications of the line intact.
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow } from "./access";
import { requireFinancePermission, holdsFinancePermission } from "./financeAccess";
import { principalHasPermission } from "./permissions";
import { requireSocietyMembership } from "./access";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { computeInvoiceTotals, paidCents as invoicePaidCents, deriveInvoiceStatus, isOpenStatus, addDays } from "../invoicing";
import { billPaidCents, billTotalCents, deriveBillStatus, canPayStatus, isUnpostedImportedBill } from "../bills";
import {
  allocationTotals,
  paymentMethodForLine,
  rankMatchCandidates,
  storedAllocations,
  validateAllocationPlan,
  BANK_MATCH_KIND_LABEL,
  isBankMatchKind,
  type AllocationRequest,
  type BankMatchKind,
  type MatchCandidateInput,
} from "../bankMatching";
import * as invoices from "./invoices";
import * as bills from "./bills";
import * as paymentBatches from "./paymentBatches";
import * as expenseReports from "./expenseReports";
import * as customerCredits from "./customerCredits";
import { payrollHydrate } from "./payrollCalculationData";
import { findLedgerAccount, loadLedgerAccounts, type StoredInvoicePayment } from "./invoiceLedger";
import { creditBalance, creditCustomerKey, creditTouched, invoiceCustomerKey } from "../customerCredits";
import { nameMentioned, remainderAllocations } from "../bankMatching";

type Row = { _id: string; societyId: string; [key: string]: any };

/** One record the line is applied to, as the panel shows it. */
export type BankMatchApplication = {
  kind: BankMatchKind;
  id: string;
  /** Opens the record: an invoice or bill id, a pay run id, a remittance id. */
  openId: string;
  label: string;
  amountCents: number;
  paymentKey?: string;
  /** Whether "Unmatch" works from the panel. */
  canUnmatch: boolean;
  /** Why it can't be unmatched here, when that isn't obvious. */
  note?: string;
};

async function organizationToday(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const iso = new Date().toISOString();
  return resolutionCalendarDate(iso, resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? iso.slice(0, 10);
}

function invoiceLabel(invoice: Row) {
  return `${invoice.number} · ${invoice.billToName}`;
}

function billName(bill: Row) {
  return [bill.vendorName, bill.billNumber ? `bill ${bill.billNumber}` : null].filter(Boolean).join(" · ") || "Bill";
}

async function holdsPermission(ctx: PortableQueryCtx, societyId: string, permission: "employees:read") {
  try {
    const user = await requireSocietyMembership(ctx, societyId);
    return principalHasPermission(ctx, user, permission);
  } catch {
    return false;
  }
}

/** What the line is applied to now, read from each record (bounded: at most 20 records). */
async function applicationsOf(ctx: PortableQueryCtx, txn: Row, canSeePayroll: boolean): Promise<BankMatchApplication[]> {
  const stored = storedAllocations({ amountCents: Number(txn.amountCents), matchedKind: txn.matchedKind, matchedId: txn.matchedId, matchAllocations: txn.matchAllocations }).slice(0, 20);
  const out: BankMatchApplication[] = [];
  const seen = new Set<string>();
  for (const allocation of stored) {
    if (!isBankMatchKind(allocation.kind) || seen.has(`${allocation.kind}:${allocation.id}`)) continue;
    seen.add(`${allocation.kind}:${allocation.id}`);
    if (allocation.kind === "invoice") {
      const invoice = (await ctx.db.get(allocation.id, "invoices")) as Row | null;
      if (!invoice || invoice.societyId !== txn.societyId) continue;
      for (const payment of (invoice.payments ?? []) as StoredInvoicePayment[]) {
        if (payment.reversedDate || payment.financialTransactionId !== txn._id) continue;
        out.push({ kind: "invoice", id: invoice._id, openId: invoice._id, label: invoiceLabel(invoice), amountCents: payment.baseAmountCents ?? payment.amountCents, paymentKey: payment.key, canUnmatch: (payment.kind ?? "payment") === "payment" });
      }
    } else if (allocation.kind === "bill") {
      const bill = (await ctx.db.get(allocation.id, "bills")) as Row | null;
      if (!bill || bill.societyId !== txn.societyId) continue;
      for (const payment of (bill.payments ?? []) as Array<{ key: string; amountCents: number; reversedDate?: string; financialTransactionId?: string; kind?: string }>) {
        if (payment.reversedDate || payment.financialTransactionId !== txn._id) continue;
        out.push({ kind: "bill", id: bill._id, openId: bill._id, label: billName(bill), amountCents: payment.amountCents, paymentKey: payment.key, canUnmatch: !payment.kind || payment.kind === "payment" });
      }
    } else if (allocation.kind === "payment_batch") {
      const batch = (await ctx.db.get(allocation.id, "paymentBatches")) as Row | null;
      if (!batch || batch.societyId !== txn.societyId) continue;
      const payroll = ((batch.items ?? []) as Array<{ kind: string }>).some((item) => item.kind === "payroll");
      out.push({ kind: "payment_batch", id: batch._id, openId: batch._id, label: `Payment batch ${batch.number}`, amountCents: Number(batch.totalCents), canUnmatch: !payroll });
    } else if (allocation.kind === "claim") {
      const claim = (await ctx.db.get(allocation.id, "expenseReports")) as Row | null;
      if (!claim || claim.societyId !== txn.societyId) continue;
      out.push({ kind: "claim", id: claim._id, openId: claim._id, label: `${claim.title} · ${claim.claimantName}`, amountCents: Math.abs(Number(claim.amountCents)), canUnmatch: !claim.journalEntryId });
    } else if (allocation.kind === "payroll") {
      // The pay run is named without any pay detail unless the viewer may see payroll.
      out.push({ kind: "payroll", id: allocation.id, openId: allocation.id, label: canSeePayroll ? "Pay run" : "A pay run", amountCents: Math.abs(Number(txn.amountCents)), canUnmatch: false });
    } else if (allocation.kind === "payroll_remittance") {
      out.push({ kind: "payroll_remittance", id: allocation.id, openId: allocation.id, label: "Payroll remittance to the CRA", amountCents: Math.abs(Number(txn.amountCents)), canUnmatch: false });
    } else if (allocation.kind === "customer_credit") {
      const credit = (await ctx.db.get(allocation.id, "customerCredits")) as customerCredits.CustomerCreditRow | null;
      if (!credit || credit.societyId !== txn.societyId || credit.reversedDate) continue;
      // Unmatching takes the credit back, so it waits until nothing has used or refunded it.
      out.push({ kind: "customer_credit", id: credit._id, openId: credit.customerKey, label: `Credit for ${credit.customerName}`, amountCents: credit.amountCents, canUnmatch: !creditTouched(credit), ...(creditTouched(credit) ? { note: `${creditBalance(credit).availableCents === 0 ? "All" : "Some"} of it has been used or refunded, so it can't be unmatched until that is taken back.` } : {}) });
    } else if (allocation.kind === "other_income") {
      const label = await customerCredits.remainderAccountLabel(ctx, txn.societyId, allocation.id);
      if (!label) continue;
      out.push({ kind: "other_income", id: allocation.id, openId: allocation.id, label, amountCents: allocation.amountCents, canUnmatch: true });
    } else if (allocation.kind === "credit_refund") {
      const credit = (await ctx.db.get(allocation.id, "customerCredits")) as customerCredits.CustomerCreditRow | null;
      if (!credit || credit.societyId !== txn.societyId) continue;
      const refund = credit.refunds.find((row) => row.key === allocation.paymentKey && !row.reversedDate);
      if (!refund) continue;
      out.push({ kind: "credit_refund", id: credit._id, openId: credit.customerKey, label: `Credit refunded to ${credit.customerName}`, amountCents: refund.amountCents, paymentKey: refund.key, canUnmatch: true });
    }
  }
  return out;
}

/** A customer the rest of a deposit can be kept for. */
type CreditCustomerOption = { key: string; partyKind: string; memberId?: string; counterpartyId?: string; name: string };

/**
 * Who a deposit's rest can be kept for: saved customers, the parties of the
 * open invoices offered, and anyone already holding credit (bounded reads).
 */
async function creditCustomerOptions(ctx: PortableQueryCtx, societyId: string, invoiceParties: CreditCustomerOption[]): Promise<CreditCustomerOption[]> {
  const [saved, credits] = await Promise.all([
    ctx.db.query("accountingCounterparties").withIndex("by_society_kind", (q) => q.eq("societyId", societyId).eq("kind", "customer")).take(300),
    customerCredits.loadCustomerCredits(ctx, societyId, 300),
  ]);
  const byKey = new Map<string, CreditCustomerOption>();
  const add = (option: CreditCustomerOption) => { if (option.name.trim() && !byKey.has(option.key)) byKey.set(option.key, option); };
  for (const party of saved as Row[]) add({ key: creditCustomerKey({ partyKind: "organization", counterpartyId: party._id, name: String(party.name ?? "") }), partyKind: "organization", counterpartyId: party._id, name: String(party.name ?? "") });
  for (const party of invoiceParties) add(party);
  for (const credit of credits) add({ key: credit.customerKey, partyKind: credit.partyKind, ...(credit.memberId ? { memberId: credit.memberId } : {}), ...(credit.counterpartyId ? { counterpartyId: credit.counterpartyId } : {}), name: credit.customerName });
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function invoiceParty(invoice: Row): CreditCustomerOption {
  return { key: invoiceCustomerKey(invoice), partyKind: String(invoice.partyKind ?? "custom"), ...(invoice.memberId ? { memberId: String(invoice.memberId) } : {}), ...(invoice.counterpartyId ? { counterpartyId: String(invoice.counterpartyId) } : {}), name: String(invoice.billToName ?? "") };
}

/** Open customer credits a withdrawal could pay back (money out): bounded, newest first. */
async function creditRefundCandidates(ctx: PortableQueryCtx, societyId: string, currency: string): Promise<MatchCandidateInput[]> {
  const credits = await customerCredits.loadCustomerCredits(ctx, societyId, 300);
  const out: MatchCandidateInput[] = [];
  for (const credit of credits) {
    if (credit.reversedDate || credit.currency !== currency) continue;
    const balance = creditBalance(credit);
    const unlinked = credit.refunds.filter((refund) => !refund.reversedDate && !refund.financialTransactionId);
    const available = balance.availableCents + Math.max(0, ...unlinked.map((refund) => refund.amountCents));
    if (available <= 0) continue;
    out.push({
      kind: "credit_refund", id: credit._id, label: `Credit · ${credit.customerName}`,
      detail: `Received ${credit.date}${unlinked.length ? ` · refund of ${unlinked.map((refund) => `$${(refund.amountCents / 100).toFixed(2)}`).join(", ")} recorded without its bank line` : ""}`,
      balanceCents: available, dueDate: credit.date, earliestDate: credit.date, name: credit.customerName, matchable: true, customerKey: credit.customerKey,
    });
  }
  return out;
}

/** Open invoices in the line's currency (money in), and their customers. Bounded: the newest 300 issued and 300 sent. */
async function invoiceCandidates(ctx: PortableQueryCtx, societyId: string, currency: string, today: string, excludeIds: ReadonlySet<string>): Promise<{ candidates: MatchCandidateInput[]; parties: CreditCustomerOption[] }> {
  const groups = await Promise.all(["sent", "issued"].map((status) => ctx.db.query("invoices").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status)).order("desc").take(300)));
  const out: MatchCandidateInput[] = [];
  const parties: CreditCustomerOption[] = [];
  for (const invoice of groups.flat() as Row[]) {
    if (excludeIds.has(invoice._id) || invoice.currency !== currency || invoice.money?.fx) continue;
    const totals = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money);
    const balanceCents = totals.totalCents - invoicePaidCents(invoice.payments);
    const status = deriveInvoiceStatus({ status: invoice.status, dueDate: invoice.dueDate, totalCents: totals.totalCents, payments: invoice.payments }, today);
    if (balanceCents <= 0 || !isOpenStatus(status)) continue;
    const party = invoiceParty(invoice);
    parties.push(party);
    out.push({
      kind: "invoice", id: invoice._id, label: invoiceLabel(invoice),
      detail: `Due ${invoice.dueDate}${status === "overdue" ? " · overdue" : ""}`,
      balanceCents, totalCents: totals.totalCents, dueDate: invoice.dueDate, earliestDate: invoice.issueDate,
      name: invoice.billToName, number: invoice.number, matchable: true, customerKey: party.key,
    });
  }
  return { candidates: out, parties };
}

/** Approved, unpaid bills (money out). A bill takes a payment of exactly the line's amount. */
async function billCandidates(ctx: PortableQueryCtx, societyId: string, today: string): Promise<MatchCandidateInput[]> {
  const groups = await Promise.all(["approved", "scheduled"].map((status) => ctx.db.query("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status)).order("desc").take(300)));
  const out: MatchCandidateInput[] = [];
  for (const bill of groups.flat() as Row[]) {
    const totalCents = billTotalCents(bill.lines);
    const balanceCents = totalCents - billPaidCents(bill.payments);
    const status = deriveBillStatus({ lifecycle: bill.status, dueDate: bill.dueDate, totalCents, payments: bill.payments }, today);
    if (balanceCents <= 0 || !canPayStatus(status)) continue;
    out.push({
      kind: "bill", id: bill._id, label: billName(bill), detail: `Due ${bill.dueDate}${isUnpostedImportedBill({ provider: bill.provider, journalEntryId: bill.journalEntryId }) ? " · imported, not in these books" : ""}`,
      balanceCents, totalCents, dueDate: bill.dueDate, earliestDate: bill.billDate, name: bill.vendorName, number: bill.billNumber,
      matchable: true,
    });
  }
  return out;
}

/** Approved expense claims not yet paid or posted (money out). */
async function claimCandidates(ctx: PortableQueryCtx, societyId: string, currency: string): Promise<MatchCandidateInput[]> {
  const rows = (await ctx.db.query("expenseReports").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "Approved")).order("desc").take(200)) as Row[];
  return rows
    .filter((claim) => claim.currency === currency && !claim.journalEntryId && Math.abs(Number(claim.amountCents)) > 0)
    .map((claim) => ({
      kind: "claim" as const, id: claim._id, label: `${claim.title} · ${claim.claimantName}`,
      detail: `Approved${claim.approvedAtISO ? ` ${String(claim.approvedAtISO).slice(0, 10)}` : ""}`,
      balanceCents: Math.abs(Number(claim.amountCents)), dueDate: String(claim.approvedAtISO ?? claim.incurredAtISO ?? "").slice(0, 10) || String(claim.incurredAtISO).slice(0, 10),
      name: claim.claimantName, matchable: true,
    }));
}

/** Sent payment batches waiting for their bank debit (money out). */
async function batchCandidates(ctx: PortableQueryCtx, societyId: string, currency: string): Promise<MatchCandidateInput[]> {
  const rows = (await ctx.db.query("paymentBatches").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "sent")).order("desc").take(100)) as Row[];
  return rows
    .filter((batch) => batch.currency === currency)
    .map((batch) => ({
      kind: "payment_batch" as const, id: batch._id, label: `Payment batch ${batch.number}`,
      detail: `${((batch.items ?? []) as unknown[]).length} payments · paid ${batch.paymentDate}`,
      balanceCents: Number(batch.totalCents), dueDate: String(batch.paymentDate), number: String(batch.number), matchable: true,
    }));
}

/**
 * Finished pay runs near the withdrawal's date with no net-pay payment yet,
 * and unpaid payroll remittances. Only for people who may see payroll; they
 * open their own page to record the payment.
 */
async function payrollCandidates(ctx: PortableQueryCtx, societyId: string, lineDate: string): Promise<MatchCandidateInput[]> {
  const out: MatchCandidateInput[] = [];
  const runs = (await ctx.db.query("payrollCalculations").withIndex("by_society_pay_date", (q) => q.eq("societyId", societyId).gte("payDate", addDays(lineDate, -21)).lte("payDate", addDays(lineDate, 7))).take(40)) as Row[];
  for (const run of runs) {
    if (run.status !== "finalized" || (run.payments ?? []).length || !run.payRunId) continue;
    let net = 0;
    try {
      net = payrollHydrate(run).result.employees.reduce((sum, employee) => sum + (employee.deductions?.netCashCents ?? 0), 0);
    } catch {
      continue;
    }
    if (net <= 0) continue;
    out.push({ kind: "payroll", id: String(run.payRunId), label: `Pay run paid ${run.payDate}`, detail: "Net pay", balanceCents: net, dueDate: String(run.payDate), matchable: false, note: "Record the net pay on the pay run" });
  }
  const remittances = (await ctx.db.query("payrollRemittances").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(60)) as Row[];
  for (const remittance of remittances) {
    const owing = Number(remittance.amountDueCents) - Number(remittance.paidCents ?? 0);
    if (owing <= 0) continue;
    out.push({ kind: "payroll_remittance", id: remittance._id, label: `CRA remittance ${remittance.periodStart} to ${remittance.periodEnd}`, detail: remittance.dueDate ? `Due ${remittance.dueDate}` : undefined, balanceCents: owing, dueDate: String(remittance.dueDate ?? remittance.periodEnd), name: "Receiver General", matchable: false, note: "Record it on the remittance with the CRA confirmation" });
  }
  return out;
}

/**
 * The transaction panel's "Match to…" section: what the line is applied to,
 * what is left, and the open records it could settle, ranked with the
 * reasons each is suggested. `search` lists every open record of the right
 * direction instead of only the likely ones.
 */
export async function bankMatchPortable(ctx: PortableQueryCtx, { id, search }: { id: string; search?: boolean }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  const societyId = txn.societyId;
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [canWrite, canSeePayroll, today] = await Promise.all([
    holdsFinancePermission(ctx, societyId, "financials:write"),
    holdsPermission(ctx, societyId, "employees:read"),
    organizationToday(ctx, societyId),
  ]);
  const account = txn.accountId ? ((await ctx.db.get(txn.accountId, "financialAccounts")) as Row | null) : null;
  const currency = String(txn.currency ?? account?.currency ?? "CAD");
  const applications = await applicationsOf(ctx, txn, canSeePayroll);
  const totals = allocationTotals(Number(txn.amountCents), applications);
  const direction: "in" | "out" = Number(txn.amountCents) > 0 ? "in" : "out";
  // A line matched to something the panel can't share (a grant, a filing, a statement) offers nothing.
  const matchedOther = Boolean(txn.matchedKind && txn.matchedKind !== "manual" && txn.matchedKind !== "invoice" && !applications.length);
  // Invoices share a deposit (with any credit or other income kept beside them), and bills share a withdrawal; anything else takes the whole line.
  const shareable = direction === "in" ? applications.every((row) => row.kind === "invoice" || row.kind === "customer_credit" || row.kind === "other_income") : applications.every((row) => row.kind === "bill");
  const open = !matchedOther && shareable && totals.remainingCents > 0;
  let candidates: MatchCandidateInput[] = [];
  let invoiceParties: CreditCustomerOption[] = [];
  if (open) {
    if (direction === "in") ({ candidates, parties: invoiceParties } = await invoiceCandidates(ctx, societyId, currency, today, new Set(applications.map((row) => row.id))));
    else if (applications.length) {
      // Part of the withdrawal already pays a bill: what is left can go to other bills.
      const applied = new Set(applications.map((row) => row.id));
      candidates = (await billCandidates(ctx, societyId, today)).filter((row) => !applied.has(row.id) && (search || row.balanceCents <= totals.remainingCents));
    } else {
      const [billRows, claimRows, batchRows, payrollRows] = await Promise.all([
        billCandidates(ctx, societyId, today),
        claimCandidates(ctx, societyId, currency),
        batchCandidates(ctx, societyId, currency),
        canSeePayroll ? payrollCandidates(ctx, societyId, String(txn.date)) : Promise.resolve([]),
      ]);
      // A withdrawal settles a record of exactly its amount, or pays bills that together come to it.
      candidates = [...billRows, ...claimRows, ...batchRows, ...payrollRows].filter((row) => search || row.balanceCents === totals.remainingCents || (row.kind === "bill" && row.matchable && row.balanceCents < totals.remainingCents));
      // Or pays back a customer's credit that covers it, when the payee names the customer.
      const line = { description: txn.description, counterparty: txn.counterparty, memo: txn.memo };
      if (canWrite || search) candidates.push(...(await creditRefundCandidates(ctx, societyId, currency)).filter((row) => row.balanceCents >= totals.remainingCents && (search || nameMentioned(row.name, line))));
    }
  }
  const line = { amountCents: Number(txn.amountCents), date: String(txn.date), description: txn.description, counterparty: txn.counterparty, memo: txn.memo };
  const ranked = rankMatchCandidates(line, totals.remainingCents, candidates, { limit: search ? 60 : 8, includeWeak: Boolean(search) });
  const releasedDate = [txn.billPaymentRelease?.date, txn.invoicePaymentRelease?.date].filter(Boolean).sort().at(-1) as string | undefined;
  // What to do with the rest of a deposit: keep it as a customer's credit, or (beside invoices) record it as other income.
  const remainder = open && direction === "in" && canWrite ? await depositRemainderOptions(ctx, txn, applications, invoiceParties) : null;
  return {
    transaction: { _id: txn._id, date: String(txn.date), amountCents: Number(txn.amountCents), description: txn.description, counterparty: txn.counterparty, currency, direction },
    applications,
    ...totals,
    /** The date payments recorded from this line take (after any earlier reversal on it). */
    paymentDate: releasedDate && releasedDate > String(txn.date) ? releasedDate : String(txn.date),
    canWrite,
    open,
    /** Why nothing can be matched here, in plain words. */
    closedReason: open ? null : matchedOther ? (txn.matchedKind === "categorized" ? "This line was reconciled by its category. Undo that in Reconciliation to match it to a record." : `This line is already matched to ${String(txn.matchedKind).replaceAll("_", " ")} records elsewhere.`) : totals.remainingCents <= 0 ? null : direction === "out" ? (applications.some((row) => row.kind === "credit_refund") ? "This withdrawal refunds a customer's credit, which takes the whole line." : "This withdrawal pays a payment batch or a claim, which takes the whole line. Unmatch it first to choose bills.") : null,
    /**
     * A withdrawal partly applied to bills: what is left isn't in the books.
     * Bills' vendor credits settle a bill without cash and can't hold a
     * prepayment, so the rest still needs a category (said plainly on screen).
     */
    uncategorizedRestCents: direction === "out" && applications.length > 0 && applications.every((row) => row.kind === "bill") ? totals.remainingCents : 0,
    remainder,
    candidates: ranked.map((row) => ({ ...row, kindLabel: BANK_MATCH_KIND_LABEL[row.kind] })),
  };
}

/**
 * The choices for the rest of a deposit: the customers it can be kept for
 * (defaulting to the customer of the invoices on the line, or the payer the
 * line names), and the income accounts it can be recorded to (beside
 * invoices only: a deposit with no invoice is categorized, or kept wholly as
 * a customer's deposit).
 */
async function depositRemainderOptions(ctx: PortableQueryCtx, txn: Row, applications: BankMatchApplication[], invoiceParties: CreditCustomerOption[]) {
  const societyId = txn.societyId;
  const appliedInvoices = (await Promise.all(applications.filter((row) => row.kind === "invoice").slice(0, 10).map((row) => ctx.db.get(row.id, "invoices")))).filter((row): row is Row => Boolean(row && row.societyId === societyId));
  const applied = appliedInvoices.map(invoiceParty);
  const customers = await creditCustomerOptions(ctx, societyId, [...applied, ...invoiceParties]);
  const named = customers.find((customer) => nameMentioned(customer.name, { description: txn.description, counterparty: txn.counterparty, memo: txn.memo }));
  const accounts = await loadLedgerAccounts(ctx, societyId);
  const incomeAccounts = accounts.filter((account) => account.accountType === "Income" && !account.archivedAtISO).map((account) => ({ _id: account._id, label: `${account.code ? `${account.code} ` : ""}${account.name}` })).sort((a, b) => a.label.localeCompare(b.label));
  const otherIncome = findLedgerAccount("otherIncome", accounts);
  const creditAccount = findLedgerAccount("customerCredits", accounts);
  return {
    customers,
    suggestedCustomerKey: applied[0]?.key ?? named?.key ?? null,
    /** Beside invoices only. */
    incomeAllowed: applications.some((row) => row.kind === "invoice"),
    incomeAccounts,
    defaultIncomeAccountId: otherIncome?._id ?? null,
    /** Where the credit posts ("created on first use" when null). */
    creditAccountLabel: creditAccount ? `${creditAccount.code ? `${creditAccount.code} ` : ""}${creditAccount.name}` : null,
  };
}

/**
 * Apply a bank line to one or more records. Each application goes through
 * the record's own payment path; everything is in one transaction, so a
 * refusal on any record leaves nothing recorded.
 */
/**
 * What to do with the rest of a deposit after the invoices chosen: keep it
 * as the customer's credit, or (beside invoices) record it to an income
 * account. With no invoice at all, `credit` records the whole deposit as a
 * deposit received in advance from the customer.
 */
export type DepositRemainderRequest = { kind: "credit" | "income"; customer?: customerCredits.CreditCustomerInput; accountId?: string };

export async function matchBankLinePortable(ctx: PortableMutationCtx, { id, allocations, remainder }: { id: string; allocations: AllocationRequest[]; remainder?: DepositRemainderRequest }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  const societyId = txn.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  const applications = await applicationsOf(ctx, txn, false);
  const totals = allocationTotals(Number(txn.amountCents), applications);
  if (Number(txn.amountCents) > 0 && applications.some((row) => row.kind !== "invoice")) throw new Error(applications.some((row) => row.kind === "customer_credit" || row.kind === "other_income") ? "The rest of this deposit is already kept as credit or other income. Unmatch that first to match more invoices." : "This line is matched to another kind of record. Unmatch it first.");
  if (Number(txn.amountCents) < 0 && applications.some((row) => row.kind !== "bill")) throw new Error("This line is matched to another kind of record. Unmatch it first.");
  if (remainder && !(Number(txn.amountCents) > 0)) throw new Error("Only a deposit can keep what is left as a customer's credit.");
  if (allocations.length || !remainder) validateAllocationPlan({ lineCents: Number(txn.amountCents), allocatedCents: totals.allocatedCents, plan: allocations, appliedKinds: applications.map((row) => row.kind) });
  const planCents = allocations.reduce((sum, row) => sum + row.amountCents, 0);
  const restCents = totals.remainingCents - planCents;
  if (remainder) {
    if (!(restCents > 0)) throw new Error("Nothing is left on this deposit after the invoices chosen.");
    if (remainder.kind === "income" && !applications.length && !allocations.length) throw new Error("This deposit pays no invoice. Categorize it instead, or keep it as a customer's deposit.");
    if (remainder.kind === "credit" && !remainder.customer) throw new Error("Choose the customer to keep the credit for.");
  }
  const releasedDate = [txn.billPaymentRelease?.date, txn.invoicePaymentRelease?.date].filter(Boolean).sort().at(-1) as string | undefined;
  const date = releasedDate && releasedDate > String(txn.date) ? releasedDate : String(txn.date);
  const reference = String(txn.description ?? "").trim().slice(0, 100) || undefined;
  const method = paymentMethodForLine({ method: txn.method, description: txn.description });
  // The rest of the deposit is checked before any invoice payment is recorded, so a refusal leaves nothing behind.
  if (remainder) await customerCredits.assertDepositRemainderPossible(ctx, { txn, kind: remainder.kind, customer: remainder.customer, accountId: remainder.accountId, date, holdsLine: !applications.length && !allocations.length });
  const recorded: Array<{ kind: string; id: string; paymentKey?: string }> = [];
  for (const allocation of allocations) {
    if (allocation.kind === "invoice") {
      await getOwned(ctx, "invoices", allocation.id, societyId);
      const paymentKey = await invoices.recordPaymentPortable(ctx, { id: allocation.id, date, amountCents: allocation.amountCents, method, reference, financialTransactionId: txn._id });
      recorded.push({ kind: "invoice", id: allocation.id, paymentKey });
    } else if (allocation.kind === "bill") {
      const bill = await getOwned<Row>(ctx, "bills", allocation.id, societyId);
      if (isUnpostedImportedBill({ provider: bill.provider, journalEntryId: bill.journalEntryId })) {
        // Never posted: it is only linked to the line, so it takes the whole withdrawal on its own.
        if (allocations.length > 1 || applications.length || allocation.amountCents !== Math.abs(Number(txn.amountCents))) throw new Error("An imported bill that was never posted takes the whole withdrawal on its own.");
        await bills.linkBankPaymentPortable(ctx, { id: bill._id, financialTransactionId: txn._id, reference });
        recorded.push({ kind: "bill", id: bill._id });
      } else {
        // The same bill payment as "Record payment": several bills can share the withdrawal, each for its amount.
        const paid = await bills.recordPaymentPortable(ctx, { id: bill._id, date, amountCents: allocation.amountCents, method: method === "e_transfer" ? "e_transfer" : method === "cheque" ? "cheque" : "eft", reference, financialTransactionId: txn._id, shareBankLine: true });
        recorded.push({ kind: "bill", id: bill._id, paymentKey: paid.key });
      }
    } else if (allocation.kind === "payment_batch") {
      await paymentBatches.matchBankDebitPortable(ctx, { id: allocation.id, financialTransactionId: txn._id });
      recorded.push({ kind: "payment_batch", id: allocation.id });
    } else if (allocation.kind === "claim") {
      const claim = await getOwned<Row>(ctx, "expenseReports", allocation.id, societyId);
      if (claim.status !== "Approved" || claim.journalEntryId) throw new Error("Only an approved claim that isn't paid yet can be matched.");
      if (allocation.amountCents !== Math.abs(Number(claim.amountCents)) || allocation.amountCents !== Math.abs(Number(txn.amountCents))) throw new Error("The withdrawal must be the claim's full amount.");
      // Marked paid with the bank line as the reference; nothing is posted, the line keeps its own category.
      await expenseReports.setStatusPortable(ctx, { id: claim._id, status: "Paid", paymentReference: reference ?? `Bank ${txn.date}` });
      await ctx.db.patch(txn._id, { matchedKind: "claim", matchedId: claim._id, matchAllocations: [{ kind: "claim", id: claim._id, amountCents: allocation.amountCents }] });
      recorded.push({ kind: "claim", id: claim._id });
    } else if (allocation.kind === "credit_refund") {
      // Pays a customer's credit back: the whole withdrawal, as a refund of that credit.
      if (allocation.amountCents !== Math.abs(Number(txn.amountCents)) || applications.length) throw new Error("A credit refund takes the whole withdrawal on its own.");
      const refundKey = await customerCredits.refundFromBankLine(ctx, { creditId: allocation.id, txn: await getOwned<Row>(ctx, "financialTransactions", txn._id, societyId), date, method, reference });
      recorded.push({ kind: "credit_refund", id: allocation.id, paymentKey: refundKey });
    } else {
      throw new Error("Record payroll payments on the pay run or remittance.");
    }
  }
  if (remainder) {
    // The invoices just recorded changed the line (its match and category): read it again.
    const fresh = await getOwned<Row>(ctx, "financialTransactions", txn._id, societyId);
    const holdsLine = !applications.length && !allocations.length;
    if (remainder.kind === "credit") {
      const invoiceIds = [...new Set([...applications.filter((row) => row.kind === "invoice").map((row) => row.id), ...allocations.filter((row) => row.kind === "invoice").map((row) => row.id)])].slice(0, 20);
      const numbers = (await Promise.all(invoiceIds.map((invoiceId) => getOwned<Row>(ctx, "invoices", invoiceId, societyId)))).map((row) => String(row.number));
      const creditId = await customerCredits.creditFromDeposit(ctx, { txn: fresh, amountCents: restCents, date, customer: remainder.customer!, holdsLine, invoiceNumbers: numbers, reference });
      recorded.push({ kind: "customer_credit", id: creditId });
    } else {
      const entryId = await customerCredits.remainderToIncome(ctx, { txn: fresh, amountCents: restCents, date, accountId: remainder.accountId });
      recorded.push({ kind: "other_income", id: entryId });
    }
    return { recorded, remainingCents: 0 };
  }
  return { recorded, remainingCents: Math.max(0, totals.remainingCents - allocations.reduce((sum, row) => sum + row.amountCents, 0)) };
}

/**
 * Take one application off a bank line, the way the record's own "remove
 * payment" does: an invoice or bill payment is reversed (dated today, the
 * original kept for audit) and the line goes back to what it was, unless
 * other invoices still share it; a batch is unmatched; a claim returns to
 * approved. Other applications of the same line stay as they are.
 */
export async function unmatchBankLinePortable(ctx: PortableMutationCtx, { id, kind, documentId, paymentKey }: { id: string; kind: string; documentId: string; paymentKey?: string }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  const societyId = txn.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  const reason = "Unmatched from the bank transaction";
  if (kind === "invoice") {
    const invoice = await getOwned<Row>(ctx, "invoices", documentId, societyId);
    const payment = ((invoice.payments ?? []) as StoredInvoicePayment[]).find((row) => row.key === paymentKey && row.financialTransactionId === txn._id && !row.reversedDate);
    if (!payment) throw new Error("That payment is no longer linked to this bank line.");
    await invoices.removePaymentPortable(ctx, { id: invoice._id, paymentKey: payment.key, reason });
  } else if (kind === "bill") {
    const bill = await getOwned<Row>(ctx, "bills", documentId, societyId);
    const payment = ((bill.payments ?? []) as Array<{ key: string; reversedDate?: string; financialTransactionId?: string }>).find((row) => (!paymentKey || row.key === paymentKey) && row.financialTransactionId === txn._id && !row.reversedDate);
    if (!payment) throw new Error("That payment is no longer linked to this bank line.");
    await bills.removePaymentPortable(ctx, { id: bill._id, paymentKey: payment.key, reason });
  } else if (kind === "payment_batch") {
    await paymentBatches.unmatchBankDebitPortable(ctx, { id: documentId });
  } else if (kind === "claim") {
    const claim = await getOwned<Row>(ctx, "expenseReports", documentId, societyId);
    if (claim.status !== "Paid" || claim.journalEntryId) throw new Error("This claim's payment was posted to the books; correct it from the claim.");
    if (txn.matchedKind !== "claim" || txn.matchedId !== claim._id) throw new Error("This claim is no longer matched to this bank line.");
    const at = new Date().toISOString();
    const actor = await expenseReports.actorFor(ctx, societyId);
    const entry = { atISO: at, action: "payment unmatched", actorName: actor.name, ...(actor.id ? { actorUserId: actor.id } : {}), note: reason };
    await ctx.db.patch(claim._id, { status: "Approved", paidAtISO: undefined, paymentReference: undefined, updatedAtISO: at, approvalTrail: [...((claim.approvalTrail ?? []) as unknown[]), entry].slice(-100) });
    await ctx.db.patch(txn._id, { matchedKind: undefined, matchedId: undefined, matchAllocations: undefined });
  } else if (kind === "customer_credit") {
    // Refused, with the reason, once any of the credit was used or refunded.
    const credit = await getOwned<customerCredits.CustomerCreditRow>(ctx, "customerCredits", documentId, societyId);
    if (credit.financialTransactionId !== txn._id) throw new Error("That credit didn't come from this bank line.");
    await customerCredits.reverseCustomerCreditPortable(ctx, { id: credit._id, reason });
  } else if (kind === "other_income") {
    if (!remainderAllocations(storedAllocations({ amountCents: Number(txn.amountCents), matchedKind: txn.matchedKind, matchedId: txn.matchedId, matchAllocations: txn.matchAllocations })).some((row) => row.kind === "other_income" && row.id === documentId)) throw new Error("That part of the deposit is no longer recorded to an account.");
    await customerCredits.reverseRemainder(ctx, { txn, entryId: documentId });
  } else if (kind === "credit_refund") {
    const credit = await getOwned<customerCredits.CustomerCreditRow>(ctx, "customerCredits", documentId, societyId);
    const refund = credit.refunds.find((row) => row.key === paymentKey && row.financialTransactionId === txn._id && !row.reversedDate);
    if (!refund) throw new Error("That refund is no longer linked to this bank line.");
    await customerCredits.reverseCreditRefundPortable(ctx, { id: credit._id, refundKey: refund.key, reason });
  } else {
    throw new Error("Correct payroll payments on the pay run or remittance.");
  }
  return null;
}
