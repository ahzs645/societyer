/**
 * PORTABLE FUNCTIONS: sales tax returns (GST/HST, B.C. PST) and the public
 * service bodies' rebate.
 *
 * - Worksheets are worked out on read from the period's tax facts: issued
 *   invoices (by issue date), approved bills (by bill date, lines with a tax
 *   code), paid expense claims (by payment date) and coded bank lines that no
 *   bill or invoice payment holds (by transaction date). Cancelling a bill or
 *   voiding an invoice adds a negative row on the day it happened, so a filed
 *   period's figures never move. Line 101 comes from the revenue the books
 *   recorded (accrual view).
 * - Marking a return as filed keeps its figures, the reference and date, and
 *   locks its period (shared/functions/salesTaxLock.ts). An Owner or Admin can
 *   reopen it.
 * - Recording the payment or refund posts one entry that clears what the
 *   period put on the tax accounts: Dr GST/HST payable for the tax collected,
 *   Cr GST/HST paid (ITCs) for the credits claimed, Cr GST/HST rebate
 *   receivable for a rebate claimed on line 111, Cr (or Dr) the bank for
 *   line 113C, and any difference from hand-entered lines or the charities'
 *   60% method to "GST/HST adjustments". The PST payment clears PST payable,
 *   puts self-assessed PST on the accounts of the purchases it came from, and
 *   the commission to "PST commission".
 * - Recording a rebate claim posts Dr GST/HST rebate receivable / Cr the cost
 *   accounts the non-creditable GST was charged to (RC4034).
 *
 * Rules and sources: shared/salesTax/*.ts.
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireRolePortable, requireSocietyMembership } from "./access";
import { assertBooksOpen } from "./booksLock";
import { assertPeriodOpen, postedJournalForTransaction } from "./accounting";
import { loadJournalForLog, recordLedgerChange } from "./ledgerChangeLog";
import { journalSnapshot } from "../ledgerChanges";
import { ensureLedgerAccount, loadLedgerAccounts, type LedgerAccount } from "./invoiceLedger";
import { validateBalancedJournalLines } from "../accountingCore";
import { entryCountsForBasis, fiscalYearOf, fiscalYearStartMonth } from "../booksReports";
import { convertInvoiceCents, computeInvoiceTotals, isIssuedInvoice, type InvoiceDiscount, type InvoiceLine } from "../invoicing";
import type { InvoiceMoneyOptions } from "../invoiceMoney";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { isCalendarDate } from "../bills";
import { addDaysToDateOnly } from "../dateOnly";
import { gstHstCents, purchaseCostAndItc, splitLineTax, taxCodeLabel, FEDERAL_RATE_PERCENT } from "../salesTax/taxCodes";
import { inPeriod, isGstFrequency, isPstFrequency, periodContaining, recentPeriods, type TaxPeriod } from "../salesTax/periods";
import { cleanAdjustments, computeGstReturn, computePstReturn, lineCents, GST_ADJUSTABLE_LINES, PST_ADJUSTABLE_LINES, type ReturnAdjustment, type ReturnLine, type TaxFact } from "../salesTax/returns";
import { computeRebate, needsGst523, rebateClaimPeriod, rebateDeadline, rebateEligibility, STUDENT_LEVY_GUIDANCE, type FundingYear, type RebateWorksheet } from "../salesTax/psbRebate";
import {
  claimsItc,
  GST_METHODS,
  PUBLIC_SERVICE_BODIES,
  salesTaxSettingsOf,
  salesTaxSettingsRow,
  type SalesTaxReturnRow,
  type SalesTaxSettings,
} from "./salesTaxLock";

export type ReturnKind = "gst_hst" | "bc_pst" | "psb_rebate";
const RETURN_KINDS: readonly ReturnKind[] = ["gst_hst", "bc_pst", "psb_rebate"];
const isReturnKind = (value: unknown): value is ReturnKind => RETURN_KINDS.includes(value as ReturnKind);

/* ------------------------------------------------------------------ rows */

type InvoiceRow = {
  _id: string; societyId: string; number: string; status: string; billToName: string; issueDate: string; currency: string;
  lines: InvoiceLine[]; discount?: InvoiceDiscount; money?: InvoiceMoneyOptions; journalEntryId?: string; reversalJournalEntryId?: string; issuedAtISO?: string; voidedAtISO?: string;
};
type BillLineRow = { key: string; accountId?: string; amountCents: number; memo?: string; taxCode?: string; taxIncluded?: boolean; noItc?: boolean };
type BillRow = {
  _id: string; societyId: string; billNumber?: string; vendorName?: string; billDate: string; status: string; currency: string; lines: BillLineRow[];
  journalEntryId?: string; reversalJournalEntryId?: string; canceledAtISO?: string; taxItcAccountId?: string;
};
type ClaimRow = {
  _id: string; societyId: string; title: string; claimantName: string; category?: string; amountCents: number; currency: string; status: string;
  paidAtISO?: string; journalEntryId?: string; taxCode?: string; noItc?: boolean; taxItcAccountId?: string;
};
const WORKSHEET_READ_LIMIT = 2200;

type TransactionLineRow = { id: string; amountCents: number; category?: string; accountingAccountId?: string; memo?: string; taxCode?: string; noItc?: boolean };
type TransactionRow = {
  _id: string; societyId: string; date: string; description?: string; counterparty?: string; amountCents: number; category?: string;
  accountingAccountId?: string; matchedKind?: string; lines?: TransactionLineRow[];
};
type EntryRow = { _id: string; societyId: string; date: string; status: string; source?: string; basis?: string; memo?: string };
type JournalLineRow = { _id: string; journalEntryId: string; accountId: string; amountCents: number; side: string; description?: string };
type StoredReturn = SalesTaxReturnRow & {
  frequency?: string;
  lines: Array<{ line: string; label: string; cents: number }>;
  adjustments?: ReturnAdjustment[];
  sourceKeys?: string[];
  claimCommission?: boolean;
  dueDate?: string;
  excludedRebateKeys?: string[];
  settlementBasis?: SettlementBasisLine[];
  notes?: string;
  filedByName?: string;
  filedAtISO: string;
  payment?: { direction: string; date: string; amountCents: number; accountId: string; reference?: string; journalEntryId?: string; recordedAtISO: string; recordedByName?: string };
  claimJournalEntryId?: string;
  reopenedAtISO?: string;
  reopenedByName?: string;
  reopenReason?: string;
  createdAtISO: string;
  updatedAtISO: string;
};
type FundingRow = { fiscalYearEnd: string; governmentFundingCents: number; totalRevenueCents: number };

const nowISO = () => new Date().toISOString();

async function organizationContext(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const timeZone = resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0]);
  const localDate = (iso: string | undefined) => (iso ? resolutionCalendarDate(iso, timeZone) ?? iso.slice(0, 10) : undefined);
  const registrationDate = isCalendarDate(organization?.registrationDate) ? organization.registrationDate : null;
  const fiscalYearEnd = typeof organization?.fiscalYearEnd === "string" ? organization.fiscalYearEnd : null;
  return { today: localDate(nowISO())!, localDate, fiscalYearEnd, registrationDate, fiscalStartMonth: fiscalYearStartMonth(fiscalYearEnd), name: String(organization?.name ?? "") };
}

async function entryDate(ctx: PortableQueryCtx, entryId: string | undefined): Promise<string | undefined> {
  if (!entryId) return undefined;
  const entry = await ctx.db.get<EntryRow>(entryId, "journalEntries");
  return entry?.date;
}

function accountLabel(account: LedgerAccount | undefined): string | undefined {
  return account ? `${account.code ? `${account.code} ` : ""}${account.name}` : undefined;
}

/* ----------------------------------------------------------------- facts */

const upper = (label: string) => label.trim().toUpperCase();

/** An invoice's sales tax facts in the books currency: GST and HST to line 103, PST to the PST return. */
async function invoiceFact(ctx: PortableQueryCtx, invoice: InvoiceRow, date: string, sign: 1 | -1, key: string): Promise<TaxFact> {
  const totals = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money);
  const rate = invoice.money?.fx?.rateMicros;
  const base = (cents: number) => (rate ? convertInvoiceCents(cents, rate) : cents);
  const tax = (labels: string[]) => totals.taxes.filter((row) => labels.includes(upper(row.label))).reduce((total, row) => total + row.cents, 0);
  const gst = tax(["GST"]), hst = tax(["HST"]), pst = tax(["PST"]);
  const net = totals.grossTotalCents - totals.taxCents;
  const journal = invoice.journalEntryId && (gst || hst || pst)
    ? await ctx.db.query<JournalLineRow>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", invoice.journalEntryId!)).take(501)
    : [];
  const postedTaxAccount = (labels: string[]) => {
    const matchingTax = totals.taxes.filter((row) => row.cents && labels.includes(upper(row.label)));
    const ids = new Set(matchingTax.map((row) => journal.find((line) => line.description?.split(", ").includes(`${row.label} ${row.ratePercent}% collected`))?.accountId));
    return ids.size === 1 ? ids.values().next().value : undefined;
  };
  const gstPostingAccountId = postedTaxAccount(["GST", "HST"]);
  const pstPostingAccountId = postedTaxAccount(["PST"]);
  return {
    key,
    source: "invoice",
    sourceId: invoice._id,
    side: "sale",
    date,
    reference: `Invoice ${invoice.number}`,
    counterparty: invoice.billToName,
    ...(sign < 0 ? { reversal: true, description: "Voided" } : {}),
    netCents: sign * base(net),
    gstCents: sign * base(gst + hst),
    hstProvincialCents: 0,
    pstCents: sign * base(pst),
    ...(gstPostingAccountId ? { gstPostingAccountId } : {}),
    ...(pstPostingAccountId ? { pstPostingAccountId } : {}),
    selfAssessPstCents: 0,
    itcCents: 0,
  };
}

function lineFact(args: {
  key: string; source: TaxFact["source"]; sourceId: string; side: "sale" | "purchase"; date: string; reference: string; counterparty?: string; description?: string;
  accountId?: string; itcAccountId?: string; accounts: Map<string, LedgerAccount>; amountCents: number; taxCode: string; taxIncluded: boolean; claimItc: boolean; sign: 1 | -1;
}): TaxFact {
  const split = splitLineTax(args.amountCents, args.taxCode, args.taxIncluded);
  const { itcCents } = args.side === "purchase" ? purchaseCostAndItc(split, args.claimItc) : { itcCents: 0 };
  const s = args.sign;
  return {
    key: args.key,
    source: args.source,
    sourceId: args.sourceId,
    side: args.side,
    date: args.date,
    reference: args.reference,
    ...(args.counterparty ? { counterparty: args.counterparty } : {}),
    ...(args.description ? { description: args.description } : {}),
    ...(args.accountId ? { accountId: args.accountId, accountLabel: accountLabel(args.accounts.get(args.accountId)) } : {}),
    taxCode: args.taxCode,
    ...(s < 0 ? { reversal: true } : {}),
    netCents: s * split.netCents,
    gstCents: s * split.gstCents,
    hstProvincialCents: s * split.hstProvincialCents,
    ...(split.province ? { province: split.province } : {}),
    pstCents: s * split.pstCents,
    selfAssessPstCents: s * split.selfAssessPstCents,
    itcCents: s * itcCents,
    ...(itcCents && args.itcAccountId ? { itcAccountId: args.itcAccountId } : {}),
  };
}

/** Every sales and purchase tax fact dated in the period. */
export async function collectTaxFacts(ctx: PortableQueryCtx, societyId: string, period: { start: string; end: string }, settings: SalesTaxSettings): Promise<TaxFact[]> {
  const org = await organizationContext(ctx, societyId);
  // Timestamp-indexed reversals and payments use UTC. Include adjacent UTC
  // days, then check the exact local posting date before using a row.
  const lower = addDaysToDateOnly(period.start, -1)!;
  const upper = addDaysToDateOnly(period.end, 2)!;
  const inRange = <T extends { _id: string }>(dated: T[], reversed: T[]) =>
    new Map([...dated, ...reversed].map((row) => [row._id, row])).values();
  const [issued, voided, accrued, canceled, claims, transactions, accounts] = await Promise.all([
    ctx.db.query<InvoiceRow>("invoices").withIndex("by_society_issueDate", (q) => q.eq("societyId", societyId).gte("issueDate", period.start).lte("issueDate", period.end)).take(WORKSHEET_READ_LIMIT + 1),
    ctx.db.query<InvoiceRow>("invoices").withIndex("by_society_voidedAtISO", (q) => q.eq("societyId", societyId).gte("voidedAtISO", lower).lt("voidedAtISO", upper)).take(WORKSHEET_READ_LIMIT + 1),
    ctx.db.query<BillRow>("bills").withIndex("by_society_billDate", (q) => q.eq("societyId", societyId).gte("billDate", period.start).lte("billDate", period.end)).take(WORKSHEET_READ_LIMIT + 1),
    ctx.db.query<BillRow>("bills").withIndex("by_society_canceledAtISO", (q) => q.eq("societyId", societyId).gte("canceledAtISO", lower).lt("canceledAtISO", upper)).take(WORKSHEET_READ_LIMIT + 1),
    ctx.db.query<ClaimRow>("expenseReports").withIndex("by_society_status_paidAtISO", (q) => q.eq("societyId", societyId).eq("status", "Paid").gte("paidAtISO", lower).lt("paidAtISO", upper)).take(WORKSHEET_READ_LIMIT + 1),
    ctx.db.query<TransactionRow>("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", period.start).lte("date", period.end)).take(WORKSHEET_READ_LIMIT + 1),
    loadLedgerAccounts(ctx, societyId),
  ]);
  if ([issued, voided, accrued, canceled, claims, transactions].reduce((count, rows) => count + rows.length, 0) > WORKSHEET_READ_LIMIT) {
    throw new Error("This reporting period exceeds the worksheet's transaction limit. Reconcile it in your accounting records.");
  }
  const invoices = inRange(issued, voided);
  const bills = inRange(accrued, canceled);
  const accountsById = new Map(accounts.map((account) => [String(account._id), account]));
  const facts: TaxFact[] = [];

  for (const invoice of invoices) {
    const issued = isIssuedInvoice(invoice.status) || (invoice.status === "void" && Boolean(invoice.issuedAtISO || invoice.journalEntryId));
    if (!issued || !isCalendarDate(invoice.issueDate)) continue;
    if (inPeriod(invoice.issueDate, period)) facts.push(await invoiceFact(ctx, invoice, invoice.issueDate, 1, `invoice:${invoice._id}`));
    if (invoice.status === "void") {
      const voidDate = (await entryDate(ctx, invoice.reversalJournalEntryId)) ?? org.localDate(invoice.voidedAtISO);
      if (voidDate && inPeriod(voidDate, period)) facts.push(await invoiceFact(ctx, invoice, voidDate, -1, `invoice:${invoice._id}:void`));
    }
  }

  for (const bill of bills) {
    if (!bill.lines?.some((line) => line.taxCode)) continue;
    const posted = bill.status === "approved" || bill.status === "scheduled" || (bill.status === "canceled" && Boolean(bill.journalEntryId));
    if (!posted) continue;
    const reference = `Bill${bill.billNumber ? ` ${bill.billNumber}` : ""}`;
    const add = (date: string, sign: 1 | -1, suffix: string) => {
      for (const line of bill.lines) {
        if (!line.taxCode) continue;
        facts.push(lineFact({
          key: `bill:${bill._id}:${line.key}${suffix}`, source: "bill", sourceId: bill._id, side: "purchase", date, reference, counterparty: bill.vendorName,
          description: sign < 0 ? `Canceled${line.memo ? `: ${line.memo}` : ""}` : line.memo, accountId: line.accountId, accounts: accountsById,
          amountCents: line.amountCents, taxCode: line.taxCode, taxIncluded: line.taxIncluded !== false, claimItc: Boolean(bill.taxItcAccountId) && !line.noItc, itcAccountId: bill.taxItcAccountId, sign,
        }));
      }
    };
    if (inPeriod(bill.billDate, period)) add(bill.billDate, 1, "");
    if (bill.status === "canceled" && bill.reversalJournalEntryId) {
      const cancelDate = (await entryDate(ctx, bill.reversalJournalEntryId)) ?? org.localDate(bill.canceledAtISO);
      if (cancelDate && inPeriod(cancelDate, period)) add(cancelDate, -1, ":canceled");
    }
  }

  for (const claim of claims) {
    if (claim.status !== "Paid" || !claim.taxCode) continue;
    const date = (await entryDate(ctx, claim.journalEntryId)) ?? org.localDate(claim.paidAtISO);
    if (!date || !inPeriod(date, period)) continue;
    const posting = claim.journalEntryId ? await ctx.db.query<JournalLineRow>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", claim.journalEntryId!)).collect() : [];
    const costLine = posting.find((line) => line.side === "debit" && line.accountId !== claim.taxItcAccountId);
    facts.push(lineFact({
      key: `expense_claim:${claim._id}`, source: "expense_claim", sourceId: claim._id, side: "purchase", date, reference: `Expense claim: ${claim.title}`, counterparty: claim.claimantName,
      accountId: costLine?.accountId, accounts: accountsById, amountCents: Math.abs(claim.amountCents), taxCode: claim.taxCode, taxIncluded: true,
      claimItc: !claim.noItc && (claim.journalEntryId ? Boolean(claim.taxItcAccountId) : claimsItc(settings)), itcAccountId: claim.taxItcAccountId, sign: 1,
    }));
  }

  for (const txn of transactions) {
    // A bank line a bill or invoice payment holds is counted on that bill or invoice.
    if (txn.matchedKind === "bill" || txn.matchedKind === "invoice" || !Array.isArray(txn.lines)) continue;
    const split = txn.lines.length > 1;
    const posting = txn.lines.some((line) => line.taxCode) && txn.amountCents < 0
      ? await postedJournalForTransaction(ctx, txn._id)
      : null;
    const postedItcLines = new Map<string, string>();
    for (const line of posting?.lines ?? []) {
      if (accountsById.get(String(line.accountId))?.subtype !== "sales_tax_itc_receivable" || typeof line.rawJson !== "string") continue;
      try {
        const data = JSON.parse(line.rawJson);
        if (data.backfillRole === "tax" && typeof data.lineId === "string") postedItcLines.set(data.lineId, String(line.accountId));
      } catch {
        // Older posting metadata may be absent or unparsable.
      }
    }
    for (const line of txn.lines) {
      if (!line.taxCode || line.taxCode === "OUT_OF_SCOPE" || !line.amountCents) continue;
      const amount = split ? line.amountCents : txn.amountCents;
      const accountId = split ? line.accountingAccountId : txn.accountingAccountId;
      facts.push(lineFact({
        key: `bank:${txn._id}:${line.id}`, source: "bank", sourceId: txn._id, side: amount < 0 ? "purchase" : "sale", date: txn.date, reference: txn.description || "Bank transaction",
        counterparty: txn.counterparty, description: line.memo ?? (split ? line.category : txn.category), accountId, accounts: accountsById,
        amountCents: Math.abs(amount), taxCode: line.taxCode, taxIncluded: true, claimItc: !line.noItc && (posting?.entries.length ? postedItcLines.has(line.id) : claimsItc(settings)), itcAccountId: postedItcLines.get(line.id), sign: 1,
      }));
    }
  }
  return facts.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
}

/** Line 101: revenue the books recorded in the period (credits less debits on income accounts, accrual view). */
export async function collectRevenueFacts(ctx: PortableQueryCtx, societyId: string, period: { start: string; end: string }): Promise<TaxFact[]> {
  const [entries, accounts] = await Promise.all([
    ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("status", "posted").gte("date", period.start).lte("date", period.end)).take(WORKSHEET_READ_LIMIT + 1),
    loadLedgerAccounts(ctx, societyId),
  ]);
  if (entries.length > WORKSHEET_READ_LIMIT) throw new Error("This period exceeds the worksheet’s journal limit. Reconcile line 101 in your accounting records.");
  const income = new Map(accounts.filter((account) => account.accountType === "Income" || account.accountType === "Revenue").map((account) => [String(account._id), account]));
  const inRange = entries.filter((entry) => inPeriod(entry.date, period) && entryCountsForBasis(entry, "accrual"));
  const byAccount = new Map<string, number>();
  for (const entry of inRange) {
    const lines = await ctx.db.query<JournalLineRow>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id)).take(501);
    if (lines.length > 500) throw new Error("A journal entry exceeds the line limit for this worksheet.");
    for (const line of lines) {
      if (!income.has(String(line.accountId))) continue;
      byAccount.set(String(line.accountId), (byAccount.get(String(line.accountId)) ?? 0) + (line.side === "credit" ? line.amountCents : -line.amountCents));
    }
  }
  return [...byAccount.entries()].filter(([, cents]) => cents !== 0).map(([accountId, cents]) => {
    const account = income.get(accountId);
    return {
      key: `ledger:${accountId}`, source: "ledger" as const, sourceId: accountId, side: "revenue" as const, date: period.end,
      reference: accountLabel(account) ?? "Revenue", accountId, accountLabel: accountLabel(account),
      netCents: cents, gstCents: 0, hstProvincialCents: 0, pstCents: 0, selfAssessPstCents: 0, itcCents: 0,
    };
  }).sort((a, b) => a.reference.localeCompare(b.reference));
}

/* --------------------------------------------------------------- reading */

async function loadReturns(ctx: PortableQueryCtx, societyId: string): Promise<StoredReturn[]> {
  const rows = await ctx.db.query<StoredReturn>("salesTaxReturns").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1001);
  if (rows.length > 1000) throw new Error("The sales tax filing history exceeds the worksheet’s limit.");
  return rows.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || b.createdAtISO.localeCompare(a.createdAtISO));
}

async function registeredCharity(ctx: PortableQueryCtx, societyId: string): Promise<boolean> {
  const rows = await ctx.db.query<{ _id: string; societyId: string; revisionNumber: number; status: string }>("organizationTaxRegistrations").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const latest = rows.sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
  return latest?.status === "registered";
}

function fundingYearsOf(row: { fundingYears?: unknown } | null): FundingRow[] {
  if (!row || !Array.isArray(row.fundingYears)) return [];
  return (row.fundingYears as FundingRow[]).filter((year) => isCalendarDate(year?.fiscalYearEnd)).sort((a, b) => b.fiscalYearEnd.localeCompare(a.fiscalYearEnd));
}

function periodsFor(kind: ReturnKind, settings: SalesTaxSettings, today: string, fiscalStartMonth: number): TaxPeriod[] {
  if (kind === "gst_hst") return recentPeriods(today, settings.gstFrequency, fiscalStartMonth, "gst", settings.gstFrequency === "monthly" ? 50 : settings.gstFrequency === "quarterly" ? 18 : 8);
  if (kind === "bc_pst") return recentPeriods(today, settings.pstFrequency, 1, "pst", settings.pstFrequency === "monthly" ? 50 : settings.pstFrequency === "quarterly" ? 18 : 10);
  return settings.gstRegistered ? periodsFor("gst_hst", settings, today, fiscalStartMonth) : recentPeriods(today, "semiannual", fiscalStartMonth, "gst", 10);
}

/**
 * The sales tax page: settings, recent periods for each return with whether
 * it was filed, the filed returns, the charity registration on record and the
 * bank accounts a payment can come from.
 */
export async function overviewPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [settingsRow, org, returns, charity, accounts] = await Promise.all([
    salesTaxSettingsRow(ctx, societyId),
    organizationContext(ctx, societyId),
    loadReturns(ctx, societyId),
    registeredCharity(ctx, societyId),
    loadLedgerAccounts(ctx, societyId),
  ]);
  const settings = salesTaxSettingsOf(settingsRow);
  const filedFor = (kind: ReturnKind, period: TaxPeriod) => returns.find((row) => row.kind === kind && row.periodStart === period.start && row.periodEnd === period.end && row.status === "filed");
  const periods = (kind: ReturnKind) => periodsFor(kind, settings, org.today, org.fiscalStartMonth).map((period) => {
    const filed = filedFor(kind, period);
    const deadline = kind === "psb_rebate" ? rebateDeadline(period, settings.gstRegistered) : undefined;
    return { ...period, ...(deadline ? { claimDeadline: deadline } : {}), current: org.today >= period.start && org.today <= period.end, filedReturnId: filed?._id, filedDate: filed?.filedDate, reference: filed?.reference };
  });
  const bankAccounts = accounts
    .filter((account) => account.accountType === "Bank" || account.subtype === "cash" || account.subtype === "bank")
    .map((account) => ({ _id: account._id, label: accountLabel(account) ?? account.name }));
  return {
    settings,
    fundingYears: fundingYearsOf(settingsRow),
    today: org.today,
    fiscalYearEnd: org.fiscalYearEnd,
    registeredCharity: charity,
    periods: { gst_hst: periods("gst_hst"), bc_pst: periods("bc_pst"), psb_rebate: periods("psb_rebate") },
    returns: returns.map((row) => ({
      _id: row._id, kind: row.kind, periodStart: row.periodStart, periodEnd: row.periodEnd, status: row.status, filedDate: row.filedDate, reference: row.reference,
      filedByName: row.filedByName, amountCents: row.kind === "gst_hst" ? lineCents(row.lines as ReturnLine[], "113C") : row.kind === "bc_pst" ? lineCents(row.lines as ReturnLine[], "K") : lineCents(row.lines as ReturnLine[], "409"),
      payment: row.payment ? { direction: row.payment.direction, date: row.payment.date, amountCents: row.payment.amountCents } : undefined,
      claimRecorded: Boolean(row.claimJournalEntryId), reopenedAtISO: row.reopenedAtISO, reopenReason: row.reopenReason,
    })),
    bankAccounts,
    studentLevyGuidance: STUDENT_LEVY_GUIDANCE,
  };
}

export type SalesTaxOverview = Awaited<ReturnType<typeof overviewPortable>>;

type WorksheetArgs = { societyId: string; kind: string; periodStart: string; periodEnd: string; adjustments?: ReturnAdjustment[]; claimCommission?: boolean; excludedRebateKeys?: string[] };

/** Works out a return's lines and the facts behind them. */
async function buildWorksheet(ctx: PortableQueryCtx, args: WorksheetArgs) {
  if (!isReturnKind(args.kind)) throw new Error("Choose a GST/HST return, a PST return or a rebate claim.");
  if (!isCalendarDate(args.periodStart) || !isCalendarDate(args.periodEnd) || args.periodEnd < args.periodStart || args.periodEnd > addDaysToDateOnly(args.periodStart, 370)!) throw new Error("Choose the reporting period.");
  const period = { start: args.periodStart, end: args.periodEnd };
  const settingsRow = await salesTaxSettingsRow(ctx, args.societyId);
  const settings = salesTaxSettingsOf(settingsRow);
  const facts = await collectTaxFacts(ctx, args.societyId, period, settings);
  if (args.kind === "gst_hst") {
    const adjustments = cleanAdjustments(args.adjustments ?? [], GST_ADJUSTABLE_LINES);
    const all = [...facts, ...(await collectRevenueFacts(ctx, args.societyId, period))];
    const used = all.filter((fact) => fact.side === "revenue" || gstHstCents(fact) !== 0);
    return { kind: args.kind, settings, period, adjustments, facts: used, lines: computeGstReturn(used, adjustments, settings.gstMethod), rebate: null as RebateWorksheet | null };
  }
  if (args.kind === "bc_pst") {
    const adjustments = cleanAdjustments(args.adjustments ?? [], PST_ADJUSTABLE_LINES);
    const used = facts.filter((fact) => fact.side === "sale" || fact.selfAssessPstCents !== 0);
    return { kind: args.kind, settings, period, adjustments, facts: used, lines: computePstReturn(used, adjustments, args.claimCommission === true), rebate: null as RebateWorksheet | null };
  }
  const charity = await registeredCharity(ctx, args.societyId);
  const funding = fundingYearsOf(settingsRow);
  const org = await organizationContext(ctx, args.societyId);
  const yearEnd = fiscalYearOf(period.end, org.fiscalStartMonth).end;
  const current = funding.find((year) => year.fiscalYearEnd === yearEnd) ?? null;
  const previousEnds = [-1, -2].map((offset) => {
    const year = Number(yearEnd.slice(0, 4)) + offset;
    return fiscalYearOf(`${year}${yearEnd.slice(4, 7)}-01`, org.fiscalStartMonth).end;
  });
  const firstYearEnd = org.registrationDate ? fiscalYearOf(org.registrationDate, org.fiscalStartMonth).end : null;
  const requiredYears = firstYearEnd === yearEnd ? [] : firstYearEnd === previousEnds[0] ? previousEnds.slice(0, 1) : previousEnds;
  const available = requiredYears.map((end) => funding.find((entry) => entry.fiscalYearEnd === end)).filter((year): year is FundingYear & FundingRow => Boolean(year));
  const fundingInput = { current, previousYears: available.length === requiredYears.length ? available : [] };

  const eligibility = rebateEligibility({ body: settings.publicServiceBody, registeredCharity: charity, funding: fundingInput });
  const used = facts.filter((fact) => fact.side === "purchase" && fact.itcCents === 0 && fact.gstCents !== 0);
  const candidates = new Set(used.map((fact) => fact.key));
  const excludedRebateKeys = [...new Set(args.excludedRebateKeys)].filter((key) => candidates.has(key));
  const rebate = eligibility.body ? computeRebate(used, eligibility.body, new Set(excludedRebateKeys)) : null;
  const lines: ReturnLine[] = (rebate?.lines ?? []).map((line) => ({ ...line, kind: line.factKeys.length ? "computed" : "total" }));
  return { kind: args.kind, settings, period, adjustments: [] as ReturnAdjustment[], facts: used, lines, rebate, eligibility, excludedRebateKeys };
}

export async function worksheetPortable(ctx: PortableQueryCtx, args: WorksheetArgs) {
  await requireSocietyMembership(ctx, args.societyId);
  const returns = await loadReturns(ctx, args.societyId);
  const filed = returns.find((row) => row.kind === args.kind && row.periodStart === args.periodStart && row.periodEnd === args.periodEnd && row.status === "filed") ?? null;
  const sheet = await buildWorksheet(ctx, filed ? { ...args, adjustments: filed.adjustments, claimCommission: filed.claimCommission, excludedRebateKeys: filed.excludedRebateKeys } : args);
  const org = await organizationContext(ctx, args.societyId);
  const period = sheet.kind === "gst_hst"
    ? periodContaining(sheet.period.start, sheet.settings.gstFrequency, org.fiscalStartMonth, "gst")
    : sheet.kind === "bc_pst"
      ? periodContaining(sheet.period.start, sheet.settings.pstFrequency, 1, "pst")
      : rebateClaimPeriod(sheet.period.start, sheet.settings.gstRegistered, sheet.settings.gstFrequency, org.fiscalStartMonth);
  const currentKeys = sheet.facts.map((fact) => fact.key).sort();
  const changedSinceFiling = filed ? JSON.stringify([...(filed.sourceKeys ?? [])].sort()) !== JSON.stringify(currentKeys) || filed.lines.some((line) => lineCents(sheet.lines, line.line) !== line.cents) : false;
  const eligibility = "eligibility" in sheet ? sheet.eligibility : undefined;
  return {
    kind: sheet.kind,
    period: { start: sheet.period.start, end: sheet.period.end, dueDate: period.start === sheet.period.start && period.end === sheet.period.end ? period.dueDate : undefined, label: period.label },
    settings: sheet.settings,
    lines: sheet.lines,
    facts: sheet.facts.map((fact) => ({ ...fact, taxCodeLabel: taxCodeLabel(fact.taxCode) || undefined })),
    adjustments: filed?.adjustments ?? sheet.adjustments,
    filed: filed ? {
      _id: filed._id, filedDate: filed.filedDate, reference: filed.reference, notes: filed.notes, filedByName: filed.filedByName, lines: filed.lines, adjustments: filed.adjustments ?? [],
      payment: filed.payment, claimRecorded: Boolean(filed.claimJournalEntryId),
    } : null,
    changedSinceFiling,
    ...(sheet.kind === "psb_rebate" ? {
      rebate: sheet.rebate ? { body: sheet.rebate.body, federalBaseCents: sheet.rebate.federalBaseCents, federalRebateCents: sheet.rebate.federalRebateCents } : null,
      eligibility, excludedRebateKeys: sheet.excludedRebateKeys,
      claimDeadline: rebateDeadline(period, sheet.settings.gstRegistered),
      needsGst523: needsGst523(eligibility?.body ?? null),
      federalRatePercent: FEDERAL_RATE_PERCENT,
    } : {}),
  };
}

export type SalesTaxWorksheet = Awaited<ReturnType<typeof worksheetPortable>>;

/* --------------------------------------------------------------- writing */

async function actor(ctx: PortableQueryCtx, societyId: string): Promise<{ id?: string; name: string }> {
  const id = await principalUserId(ctx, societyId).catch(() => undefined);
  const row = id && !String(id).startsWith("local-workspace-owner:") ? await ctx.db.get(id, "users").catch(() => null) : null;
  return { ...(row ? { id: String(row._id) } : {}), name: String(row?.displayName ?? row?.name ?? "Workspace owner") };
}

export async function saveSettingsPortable(ctx: PortableMutationCtx, args: {
  societyId: string; gstRegistered?: boolean; gstFrequency?: string; gstMethod?: string; pstRegistered?: boolean; pstFrequency?: string; publicServiceBody?: string;
  fundingYears?: FundingRow[]; actingUserId?: string;
}) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  if (args.gstFrequency !== undefined && !isGstFrequency(args.gstFrequency)) throw new Error("Choose monthly, quarterly or yearly GST/HST returns.");
  if (args.pstFrequency !== undefined && !isPstFrequency(args.pstFrequency)) throw new Error("Choose how often PST returns are due.");
  if (args.gstMethod !== undefined && !(GST_METHODS as readonly string[]).includes(args.gstMethod)) throw new Error("Choose the regular method or the charities' net tax calculation.");
  if (args.publicServiceBody !== undefined && !(PUBLIC_SERVICE_BODIES as readonly string[]).includes(args.publicServiceBody)) throw new Error("Choose what kind of organization this is.");
  if (args.gstMethod === "charity_net_tax" && !(await registeredCharity(ctx, args.societyId))) throw new Error("Only registered charities can use the charities' net tax calculation. Record the charity registration in the organization's tax details first.");
  let fundingYears: FundingRow[] | undefined;
  if (args.fundingYears !== undefined) {
    fundingYears = args.fundingYears.slice(0, 6).map((year) => {
      if (!isCalendarDate(year.fiscalYearEnd)) throw new Error("Choose the fiscal year end for each year of funding.");
      if (!Number.isSafeInteger(year.governmentFundingCents) || !Number.isSafeInteger(year.totalRevenueCents) || year.governmentFundingCents < 0 || year.totalRevenueCents < 0) throw new Error("Enter funding and revenue as amounts of zero or more.");
      if (year.governmentFundingCents > year.totalRevenueCents) throw new Error("Government funding is part of total revenue, so it can't be more than the total.");
      return { fiscalYearEnd: year.fiscalYearEnd, governmentFundingCents: year.governmentFundingCents, totalRevenueCents: year.totalRevenueCents };
    });
    if (new Set(fundingYears.map((year) => year.fiscalYearEnd)).size !== fundingYears.length) throw new Error("Enter each fiscal year once.");
  }
  const existing = await salesTaxSettingsRow(ctx, args.societyId);
  const at = nowISO();
  const patch: Record<string, unknown> = { updatedAtISO: at, updatedByUserId: (await actor(ctx, args.societyId)).id };
  for (const field of ["gstRegistered", "gstFrequency", "gstMethod", "pstRegistered", "pstFrequency", "publicServiceBody"] as const) if (args[field] !== undefined) patch[field] = args[field];
  if (fundingYears) patch.fundingYears = fundingYears;
  if (existing) {
    await ctx.db.patch(existing._id, patch);
    return existing._id;
  }
  return ctx.db.insert("salesTaxSettings", { societyId: args.societyId, ...patch, createdAtISO: at });
}

export async function markFiledPortable(ctx: PortableMutationCtx, args: WorksheetArgs & { filedDate: string; reference?: string; notes?: string; recordClaim?: boolean; actingUserId?: string }) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  if (!isCalendarDate(args.filedDate)) throw new Error("Choose the date you filed.");
  const org = await organizationContext(ctx, args.societyId);
  if (args.filedDate > org.today) throw new Error("The filing date can't be in the future.");
  const sheet = await buildWorksheet(ctx, args);
  const expected = sheet.kind === "psb_rebate"
    ? rebateClaimPeriod(sheet.period.start, sheet.settings.gstRegistered, sheet.settings.gstFrequency, org.fiscalStartMonth)
    : periodContaining(sheet.period.start, sheet.kind === "gst_hst" ? sheet.settings.gstFrequency : sheet.settings.pstFrequency, sheet.kind === "gst_hst" ? org.fiscalStartMonth : 1, sheet.kind === "gst_hst" ? "gst" : "pst");
  if (expected.start !== sheet.period.start || expected.end !== sheet.period.end) throw new Error("Choose a complete reporting period matching your sales tax settings.");
  if (sheet.kind === "gst_hst" && !sheet.settings.gstRegistered) throw new Error("Set up your GST/HST registration before marking a return as filed.");
  if (sheet.kind === "bc_pst" && !sheet.settings.pstRegistered) throw new Error("Set up your B.C. PST registration before marking a return as filed.");
  if (sheet.kind === "bc_pst" && args.claimCommission && args.filedDate > expected.dueDate) throw new Error("Clear the commission option for a return filed after the standard due date.");
  if (sheet.kind === "psb_rebate" && !sheet.rebate) throw new Error("This organization can't claim the rebate yet. Check the eligibility on the rebate tab.");
  if (args.filedDate < sheet.period.end) throw new Error("A return is filed after its period ends. Check the filing date.");
  const returns = await loadReturns(ctx, args.societyId);
  const overlap = returns.find((row) => row.kind === sheet.kind && row.status === "filed" && row.periodStart <= sheet.period.end && row.periodEnd >= sheet.period.start);
  if (overlap) throw new Error(`A ${sheet.kind === "psb_rebate" ? "rebate claim" : "return"} for ${overlap.periodStart} to ${overlap.periodEnd} is already marked as filed.`);
  const who = await actor(ctx, args.societyId);
  const at = nowISO();
  const reference = String(args.reference ?? "").trim().slice(0, 100) || undefined;
  const notes = String(args.notes ?? "").trim().slice(0, 2000) || undefined;
  const id = await ctx.db.insert("salesTaxReturns", {
    societyId: args.societyId,
    kind: sheet.kind,
    periodStart: sheet.period.start,
    periodEnd: sheet.period.end,
    frequency: sheet.kind === "gst_hst" ? sheet.settings.gstFrequency : sheet.kind === "bc_pst" ? sheet.settings.pstFrequency : undefined,
    status: "filed",
    lines: sheet.lines.map((line) => ({ line: line.line, label: line.label, cents: line.cents })),
    adjustments: sheet.adjustments,
    ...(sheet.kind === "bc_pst" ? { claimCommission: args.claimCommission === true, dueDate: expected.dueDate } : {}),
    ...(sheet.kind === "psb_rebate" ? { excludedRebateKeys: sheet.excludedRebateKeys } : {}),
    sourceKeys: sheet.facts.map((fact) => fact.key).sort(),
    ...(sheet.kind !== "psb_rebate" ? { settlementBasis: settlementBasis(sheet.kind, sheet.facts) } : {}),
    filedDate: args.filedDate,
    ...(reference ? { reference } : {}),
    ...(notes ? { notes } : {}),
    ...(who.id ? { filedByUserId: who.id } : {}),
    filedByName: who.name,
    filedAtISO: at,
    createdAtISO: at,
    updatedAtISO: at,
  });
  if (sheet.kind === "psb_rebate" && args.recordClaim && sheet.rebate) {
    const entryId = await postRebateClaim(ctx, args.societyId, id, sheet.rebate, args.filedDate, who.id);
    if (entryId) await ctx.db.patch(id, { claimJournalEntryId: entryId, updatedAtISO: nowISO() });
  }
  return id;
}

export async function reopenPortable(ctx: PortableMutationCtx, args: { id: string; reason: string; actingUserId?: string }) {
  const row = await ctx.db.get<StoredReturn>(args.id, "salesTaxReturns");
  if (!row) throw new Error("Return not found.");
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: row.societyId, required: "Admin" });
  await getOwned(ctx, "salesTaxReturns", args.id, row.societyId);
  if (row.status !== "filed") throw new Error("Only a filed return can be reopened.");
  const reason = String(args.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new Error("Say why the return is being reopened, such as the correction you will send to CRA.");
  if (row.payment) throw new Error("Remove the recorded payment or refund before reopening the return.");
  if (row.claimJournalEntryId) await voidTaxEntry(ctx, row.societyId, row.claimJournalEntryId);
  const who = await actor(ctx, row.societyId);
  await ctx.db.patch(row._id, { claimJournalEntryId: undefined, status: "reopened", reopenedAtISO: nowISO(), reopenedByName: who.name, reopenReason: reason, updatedAtISO: nowISO() });
  return row._id;
}

type PostingLine = { accountId: string; side: "debit" | "credit"; amountCents: number; description: string };

/** Lines netted per account and side, zero lines dropped. */
function netLines(lines: readonly PostingLine[]): PostingLine[] {
  const byAccount = new Map<string, { cents: number; description: string }>();
  for (const line of lines) {
    const row = byAccount.get(line.accountId) ?? { cents: 0, description: line.description };
    row.cents += line.side === "debit" ? line.amountCents : -line.amountCents;
    byAccount.set(line.accountId, row);
  }
  return [...byAccount.entries()].filter(([, row]) => row.cents !== 0).map(([accountId, row]) => ({ accountId, side: row.cents > 0 ? "debit" : "credit", amountCents: Math.abs(row.cents), description: row.description }));
}

async function postEntry(ctx: PortableMutationCtx, args: { societyId: string; date: string; memo: string; sourceExternalId: string; lines: PostingLine[]; createdByUserId?: string }): Promise<string> {
  const lines = netLines(args.lines);
  validateBalancedJournalLines(lines);
  await assertBooksOpen(ctx, args.societyId, [args.date], "posted");
  const period = (await assertPeriodOpen(ctx, { societyId: args.societyId, date: args.date })) as { _id: string; fiscalYear?: string } | null;
  const at = nowISO();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    ...(period ? { fiscalPeriodId: period._id, fiscalYear: period.fiscalYear } : {}),
    date: args.date,
    memo: args.memo,
    source: "sales_tax_return",
    sourceExternalId: args.sourceExternalId,
    basis: "both",
    status: "posted",
    ...(args.createdByUserId ? { createdByUserId: args.createdByUserId } : {}),
    postedAtISO: at,
    createdAtISO: at,
    updatedAtISO: at,
  });
  for (const [index, line] of lines.entries()) {
    await ctx.db.insert("journalLines", { societyId: args.societyId, journalEntryId: entryId, accountId: line.accountId, lineOrder: index, amountCents: line.amountCents, side: line.side, description: line.description, createdAtISO: at, updatedAtISO: at });
  }
  const journal = await loadJournalForLog(ctx, entryId);
  await recordLedgerChange(ctx, args.societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: args.memo,
    action: "posted",
    summary: args.memo,
    ledgerDates: [args.date],
    after: journal ? journalSnapshot(journal.entry, journal.lines) : undefined,
  });
  return entryId;
}

/** Dr GST/HST rebate receivable / Cr the cost accounts the rebated GST sits in (by each purchase's share). */
async function postRebateClaim(ctx: PortableMutationCtx, societyId: string, returnId: string, rebate: RebateWorksheet, date: string, userId?: string): Promise<string | undefined> {
  const total = rebate.shares.reduce((sum, share) => sum + share.cents, 0);
  if (total <= 0) return undefined;
  const receivable = await ensureLedgerAccount(ctx, societyId, "taxRebate");
  const fallback = rebate.shares.some((share) => !share.accountId) ? await ensureLedgerAccount(ctx, societyId, "taxAdjustments") : undefined;
  const lines: PostingLine[] = [
    { accountId: receivable._id, side: "debit", amountCents: total, description: "Public service bodies' rebate claimed" },
    ...rebate.shares.map((share): PostingLine => ({ accountId: share.accountId ?? fallback!._id, side: share.cents < 0 ? "debit" : "credit", amountCents: Math.abs(share.cents), description: "GST recovered by the rebate" })),
  ];
  return postEntry(ctx, { societyId, date, memo: "Public service bodies' rebate (GST66) claimed", sourceExternalId: `salesTaxReturn:${returnId}:claim`, lines, createdByUserId: userId });
}

type SettlementBasisLine = { kind: "gst" | "itc" | "pst" | "self_pst"; accountId?: string; cents: number };

function settlementBasis(kind: string, facts: readonly TaxFact[]): SettlementBasisLine[] {
  const amounts = new Map<string, SettlementBasisLine>();
  const add = (type: SettlementBasisLine["kind"], cents: number, accountId?: string) => {
    if (!cents) return;
    const key = `${type}:${accountId ?? ""}`;
    const row = amounts.get(key) ?? { kind: type, cents: 0, ...(accountId ? { accountId } : {}) };
    row.cents += cents;
    amounts.set(key, row);
  };
  for (const fact of facts) {
    if (kind === "gst_hst") {
      if (fact.side === "sale") add("gst", gstHstCents(fact), fact.gstPostingAccountId);
      if (fact.side === "purchase") add("itc", fact.itcCents, fact.itcAccountId);
    } else {
      if (fact.side === "sale") add("pst", fact.pstCents, fact.pstPostingAccountId);
      if (fact.side === "purchase") add("self_pst", fact.selfAssessPstCents, fact.accountId);
    }
  }
  return [...amounts.values()].filter((row) => row.cents !== 0);
}

async function paymentLines(ctx: PortableMutationCtx, row: StoredReturn, bankAccountId: string): Promise<{ lines: PostingLine[]; amountCents: number }> {
  const gst = row.kind === "gst_hst";
  const amountCents = lineCents(row.lines, gst ? "113C" : "K");
  let basis = row.settlementBasis;
  if (!basis) {
    const settings = salesTaxSettingsOf(await salesTaxSettingsRow(ctx, row.societyId));
    const facts = await collectTaxFacts(ctx, row.societyId, { start: row.periodStart, end: row.periodEnd }, settings);
    const filedKeys = new Set(row.sourceKeys ?? []);
    basis = settlementBasis(row.kind, facts.filter((fact) => filedKeys.has(fact.key)));
  }
  const lines: PostingLine[] = [];
  const pushSigned = (accountId: string, cents: number, description: string) => {
    if (cents) lines.push({ accountId, side: cents > 0 ? "debit" : "credit", amountCents: Math.abs(cents), description });
  };
  const defaults = {
    gst: { account: "taxPayable", label: "GST/HST collected for the period" },
    itc: { account: "taxItc", label: "Input tax credits claimed for the period" },
    pst: { account: "pstPayable", label: "PST collected for the period" },
    self_pst: { account: "taxAdjustments", label: "PST self-assessed on purchases" },
  } as const;
  for (const line of basis) {
    const fallback = defaults[line.kind];
    const account = line.accountId
      ? await getOwned<LedgerAccount>(ctx, "financialAccounts", line.accountId, row.societyId)
      : await ensureLedgerAccount(ctx, row.societyId, fallback.account);
    pushSigned(account._id, line.kind === "itc" ? -line.cents : line.cents, fallback.label);
  }
  const rebate = gst ? lineCents(row.lines, "111") : 0;
  const commission = gst ? 0 : lineCents(row.lines, "C");
  if (rebate > 0) pushSigned((await ensureLedgerAccount(ctx, row.societyId, "taxRebate"))._id, -rebate, "Rebate claimed on the return");
  if (commission > 0) pushSigned((await ensureLedgerAccount(ctx, row.societyId, "pstCommission"))._id, -commission, "PST commission kept");
  pushSigned(bankAccountId, -amountCents, amountCents > 0 ? "Tax return payment" : "Tax return refund");
  const debit = lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
  if (debit !== 0) pushSigned((await ensureLedgerAccount(ctx, row.societyId, "taxAdjustments"))._id, -debit, "Difference between the books and the return");
  return { lines, amountCents };
}

export async function recordPaymentPortable(ctx: PortableMutationCtx, args: { id: string; date: string; accountId: string; reference?: string; actingUserId?: string }) {
  const row = await ctx.db.get<StoredReturn>(args.id, "salesTaxReturns");
  if (!row) throw new Error("Return not found.");
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: row.societyId, required: "Director" });
  await getOwned(ctx, "salesTaxReturns", args.id, row.societyId);
  if (row.kind === "psb_rebate") throw new Error("A rebate claim is paid by CRA; record the deposit on the bank line, against GST/HST rebate receivable.");
  if (row.status !== "filed") throw new Error("Mark the return as filed before recording its payment.");
  if (row.payment) throw new Error("The payment for this return is already recorded.");
  if (!isCalendarDate(args.date) || args.date > (await organizationContext(ctx, row.societyId)).today) throw new Error("Choose a settlement date on or before today.");
  if (row.dueDate && args.date > row.dueDate && lineCents(row.lines as ReturnLine[], "C")) throw new Error("Reopen the return and remove the commission before recording a late settlement.");
  const bank = await getOwned<LedgerAccount & { societyId: string }>(ctx, "financialAccounts", args.accountId, row.societyId);
  if (!(bank.accountType === "Bank" || bank.subtype === "cash" || bank.subtype === "bank")) throw new Error("Choose the bank account the money moved through.");
  const { lines, amountCents } = await paymentLines(ctx, row, bank._id);
  if (!amountCents) throw new Error("Nothing is owed or refunded on this return.");
  const who = await actor(ctx, row.societyId);
  const reference = String(args.reference ?? "").trim().slice(0, 100) || undefined;
  const label = row.kind === "gst_hst" ? "GST/HST" : "PST";
  const entryId = await postEntry(ctx, {
    societyId: row.societyId,
    date: args.date,
    memo: `${label} return ${row.periodStart} to ${row.periodEnd}: ${amountCents > 0 ? "payment" : "refund"}${reference ? ` (${reference})` : ""}`,
    sourceExternalId: `salesTaxReturn:${row._id}:payment`,
    lines,
    createdByUserId: who.id,
  });
  await ctx.db.patch(row._id, {
    payment: { direction: amountCents > 0 ? "payment" : "refund", date: args.date, amountCents: Math.abs(amountCents), accountId: bank._id, ...(reference ? { reference } : {}), journalEntryId: entryId, recordedAtISO: nowISO(), recordedByName: who.name },
    updatedAtISO: nowISO(),
  });
  return entryId;
}

/** Remove a recorded payment: its entry is voided (refused in closed books or a closed period). */
export async function removePaymentPortable(ctx: PortableMutationCtx, args: { id: string; actingUserId?: string }) {
  const row = await ctx.db.get<StoredReturn>(args.id, "salesTaxReturns");
  if (!row) throw new Error("Return not found.");
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: row.societyId, required: "Director" });
  await getOwned(ctx, "salesTaxReturns", args.id, row.societyId);
  if (!row.payment) return row._id;
  if (row.payment.journalEntryId) await voidTaxEntry(ctx, row.societyId, row.payment.journalEntryId);
  await ctx.db.patch(row._id, { payment: undefined, updatedAtISO: nowISO() });
  return row._id;
}


async function voidTaxEntry(ctx: PortableMutationCtx, societyId: string, entryId: string) {
  const entry = await getOwned<EntryRow>(ctx, "journalEntries", entryId, societyId);
  if (entry.status !== "posted") return;
  await assertBooksOpen(ctx, societyId, [entry.date], "voided");
  await assertPeriodOpen(ctx, { societyId, date: entry.date });
  const journal = await loadJournalForLog(ctx, entryId);
  const at = nowISO();
  await ctx.db.patch(entry._id, { status: "void", voidedAtISO: at, updatedAtISO: at });
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: entry.memo,
    action: "voided",
    summary: `Voided sales tax entry: ${entry.memo ?? entry.date}`,
    ledgerDates: [entry.date],
    before: journal ? journalSnapshot(journal.entry, journal.lines) : undefined,
    after: journal ? journalSnapshot({ ...journal.entry, status: "void" }, journal.lines) : undefined,
  });
}
