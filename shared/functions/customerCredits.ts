/**
 * PORTABLE FUNCTIONS: customer credits (shared/customerCredits.ts).
 *
 * customerCredits (query) lists a workspace's credits with what each has left
 * and its history. recordCustomerCredit gives a credit by hand (with a reason
 * and the account it is charged to); keepOverpaymentAsCredit keeps an
 * invoice's overpaid balance for the customer instead of refunding it;
 * applyCustomerCredit pays an invoice from the customer's credit (an invoice
 * payment of kind customer_credit, reversed like any settlement);
 * refundCustomerCredit pays credit back; reverseCreditRefund and
 * reverseCustomerCredit take a refund or a credit back.
 *
 * From the transaction panel ("Match to…", shared/functions/bankMatching.ts)
 * a deposit's remainder after its invoices, or a whole deposit with no
 * invoice, becomes a credit (creditFromDeposit); the remainder can instead be
 * recorded to an income account (remainderToIncome); a withdrawal can pay a
 * credit back (refundFromBankLine). Each posts once through the invoice
 * ledger's writer (postLedgerEntry), so the whole bank line is in the books
 * exactly once:
 *   credit received   Dr bank (the line) / Cr Customer credits and deposits
 *   rest as income    Dr bank (the line) / Cr the income account
 *   credit refunded   Dr Customer credits and deposits / Cr bank (the line, or the account paid from)
 *   credit applied    Dr Customer credits and deposits / Cr Accounts receivable, with the invoice's cash-basis recognition
 * A posting that carries a bank line on its own takes the line's own entry
 * over as an invoice payment does (claimBankLine) and gives it back when
 * reversed. Reversals are dated entries; the originals stay for the history.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireOwnedRow, requireSocietyMembership } from "./access";
import { requireFinancePermission } from "./financeAccess";
import { flagChangedPeriods } from "./reconciliation";
import { cashLedgerAccountId } from "./bankAccounts";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { storedAllocations, type MatchAllocation } from "../bankMatching";
import { computeInvoiceTotals, isCalendarDate, isIssuedInvoice, PAYMENT_METHODS, paidCents as sumPaid } from "../invoicing";
import {
  CUSTOMER_CREDIT_METHOD,
  creditApplicable,
  creditBalance,
  creditCustomerKey,
  creditHistory,
  creditReceiptLines,
  creditRefundLines,
  creditTouched,
  invoiceCustomerKey,
  planCreditUse,
  type CreditApplication,
  type CreditRefund,
  type CustomerCreditLike,
  type CustomerCreditSource,
} from "../customerCredits";
import {
  claimBankLine,
  claimableDepositEntries,
  ensureLedgerAccount,
  findLedgerAccount,
  loadInvoiceLedgerContext,
  postLedgerEntry,
  postMirrorEntry,
  postPayment,
  postedEntry,
  prepareBankLineRestore,
  releaseBankLineEntries,
  restoreBankLinePosting,
  withPosting,
  type BankLineClaim,
  type LedgerAccount,
  type StoredInvoice,
  type StoredInvoicePayment,
  type TransactionSnapshot,
} from "./invoiceLedger";
import { removePaymentPortable, snapshotOf } from "./invoices";
import { assertPeriodOpen } from "./accounting";
import { assertBooksOpen } from "./booksLock";

/* ------------------------------------------------------------------ rows */

type StoredRefund = CreditRefund & BankLineClaim & {
  recordedAtISO: string;
  recordedByName?: string;
  transactionBefore?: TransactionSnapshot;
  reversalJournalEntryId?: string;
  restoredTransactionJournalEntryId?: string;
  /** A refund first recorded without its bank line: that entry and its reversal, once the withdrawal was matched. */
  relinkedFromJournalEntryIds?: string[];
};

export type CustomerCreditRow = Omit<CustomerCreditLike, "applications" | "refunds"> & BankLineClaim & {
  societyId: string;
  accountId: string;
  offsetAccountId?: string;
  journalEntryId?: string;
  sourcePaymentKeys?: string[];
  transactionBefore?: TransactionSnapshot;
  applications: CreditApplication[];
  refunds: StoredRefund[];
  reversedAtISO?: string;
  reversalJournalEntryId?: string;
  restoredTransactionJournalEntryId?: string;
  recordedByName?: string;
  createdByUserId?: string;
  createdAtISO: string;
  updatedAtISO: string;
};

type Row = PortableDoc & { _id: string; societyId: string };

export type CreditCustomerInput = { partyKind: string; memberId?: string; counterpartyId?: string; name?: string };

/** Most credits one workspace read returns (newest first). */
export const CREDIT_READ_LIMIT = 2000;
/** Most credits one customer's read considers. */
const CUSTOMER_CREDIT_LIMIT = 200;

const MONEY_ACCOUNT_TYPES = new Set(["Bank", "Credit"]);
const CASH_SUBTYPES = new Set(["cash", "restricted_cash", "undeposited_funds"]);

function nowISO() {
  return new Date().toISOString();
}

function randomKey(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function cleanText(value: unknown, max = 2000): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : undefined;
}

function money(cents: number) {
  return `$${(cents / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function organizationToday(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const iso = nowISO();
  return resolutionCalendarDate(iso, resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? iso.slice(0, 10);
}

async function actorName(ctx: PortableQueryCtx, societyId: string): Promise<string | undefined> {
  try {
    const user = await requireSocietyMembership(ctx, societyId);
    const name = user.displayName ?? user.name;
    return typeof name === "string" && name ? name : undefined;
  } catch {
    return undefined;
  }
}

async function actingUser(ctx: PortableQueryCtx, societyId: string): Promise<string | undefined> {
  return principalUserId(ctx, societyId).catch(() => undefined);
}

function creditKeyOf(creditId: string) {
  return `customer-credit:${creditId}`;
}

/**
 * The credits of one workspace, newest first (bounded). The customer key is
 * worked out again from the credit's member, customer or name, so it always
 * agrees with the invoices' party key (even after a workspace moved to new ids).
 */
export async function loadCustomerCredits(ctx: PortableQueryCtx, societyId: string, limit = CREDIT_READ_LIMIT): Promise<CustomerCreditRow[]> {
  const rows = await ctx.db.query<CustomerCreditRow>("customerCredits").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(limit);
  return rows.map((row) => ({ ...row, customerKey: creditCustomerKey({ partyKind: row.partyKind, memberId: row.memberId, counterpartyId: row.counterpartyId, name: row.customerName }) }));
}

/** One customer's credits, from the workspace's newest credits (bounded). */
export async function customerCreditsOf(ctx: PortableQueryCtx, societyId: string, customerKey: string): Promise<CustomerCreditRow[]> {
  return (await loadCustomerCredits(ctx, societyId)).filter((credit) => credit.customerKey === customerKey).slice(0, CUSTOMER_CREDIT_LIMIT);
}

async function invoiceSettingsRow(ctx: PortableQueryCtx, societyId: string): Promise<Row | null> {
  return ctx.db.query<Row>("invoiceSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
}

/** The liability credits post to: the one chosen in invoice settings, else "Customer credits and deposits" (created on first use). */
export async function customerCreditAccount(ctx: PortableMutationCtx, societyId: string, workspaceCurrency: string): Promise<LedgerAccount> {
  const settings = await invoiceSettingsRow(ctx, societyId);
  const chosen = settings?.customerCreditAccountId ? await ctx.db.get<LedgerAccount>(String(settings.customerCreditAccountId), "financialAccounts") : null;
  if (chosen && chosen.societyId === societyId && chosen.accountType === "Liability" && !chosen.archivedAtISO) return chosen;
  return ensureLedgerAccount(ctx, societyId, "customerCredits", workspaceCurrency);
}

/** The customer a credit belongs to: a member, a saved customer, or a name. */
async function resolveCustomer(ctx: PortableQueryCtx, societyId: string, input: CreditCustomerInput) {
  if (input.partyKind === "member") {
    if (!input.memberId) throw new Error("Choose the customer.");
    const member = await getOwned<Row>(ctx, "members", input.memberId, societyId);
    const name = member.memberKind === "organization" && member.organizationName ? String(member.organizationName) : `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim();
    const customerName = name || cleanText(input.name, 200) || "Member";
    return { partyKind: "member", memberId: member._id, customerName, customerKey: creditCustomerKey({ partyKind: "member", memberId: member._id, name: customerName }) };
  }
  if (input.partyKind === "organization") {
    if (!input.counterpartyId) throw new Error("Choose the customer.");
    const party = await getOwned<Row>(ctx, "accountingCounterparties", input.counterpartyId, societyId);
    const customerName = String(party.name ?? "").trim() || cleanText(input.name, 200) || "Customer";
    return { partyKind: "organization", counterpartyId: party._id, customerName, customerKey: creditCustomerKey({ partyKind: "organization", counterpartyId: party._id, name: customerName }) };
  }
  const customerName = cleanText(input.name, 200);
  if (!customerName) throw new Error("Choose the customer, or type their name.");
  return { partyKind: "custom", customerName, customerKey: creditCustomerKey({ partyKind: "custom", name: customerName }) };
}

/* --------------------------------------------------------------- reading */

/** A credit as the screens show it: what it has left and its history, without the bank-claim internals. */
function creditView(credit: CustomerCreditRow) {
  const balance = creditBalance(credit);
  return {
    _id: credit._id,
    customerKey: credit.customerKey,
    partyKind: credit.partyKind,
    memberId: credit.memberId,
    counterpartyId: credit.counterpartyId,
    customerName: credit.customerName,
    source: credit.source,
    currency: credit.currency,
    date: credit.date,
    amountCents: credit.amountCents,
    reason: credit.reason,
    reference: credit.reference,
    financialTransactionId: credit.financialTransactionId,
    sourceInvoiceId: credit.sourceInvoiceId,
    sourceInvoiceNumber: credit.sourceInvoiceNumber,
    accountId: credit.accountId,
    journalEntryId: credit.journalEntryId,
    reversedDate: credit.reversedDate,
    reversalReason: credit.reversalReason,
    applications: credit.applications,
    refunds: credit.refunds.map(({ transactionBefore: _before, voidedTransactionEntryId: _voided, replacedTransactionEntryId: _replaced, bankTransferJournalEntryId: _transfer, ...refund }) => refund),
    createdAtISO: credit.createdAtISO,
    recordedByName: credit.recordedByName,
    ...balance,
    touched: creditTouched(credit),
    history: creditHistory(credit),
  };
}

export type CustomerCreditView = ReturnType<typeof creditView>;

/** Credits as the screens show them. */
export function creditViews(credits: ReadonlyArray<CustomerCreditRow>): CustomerCreditView[] {
  return credits.map(creditView);
}

/** Every credit in the workspace (newest first, bounded), with the settings that govern them. */
export async function customerCreditsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [credits, settings, lctx] = await Promise.all([loadCustomerCredits(ctx, societyId), invoiceSettingsRow(ctx, societyId), loadInvoiceLedgerContext(ctx, societyId)]);
  const chosen = settings?.customerCreditAccountId ? lctx.accountsById.get(String(settings.customerCreditAccountId)) : undefined;
  const account = chosen ?? findLedgerAccount("customerCredits", lctx.accounts);
  return {
    credits: credits.map(creditView),
    truncated: credits.length >= CREDIT_READ_LIMIT,
    workspaceCurrency: lctx.workspaceCurrency,
    autoApplyCredit: settings?.autoApplyCredit === true,
    account: account ? { _id: account._id, label: `${account.code ? `${account.code} ` : ""}${account.name}` } : null,
  };
}

/** Refuse up front a date in closed books or a closed fiscal period, so nothing is half-written. */
async function assertDateOpen(ctx: PortableQueryCtx, societyId: string, date: string) {
  await assertBooksOpen(ctx, societyId, [date], "posted");
  await assertPeriodOpen(ctx, { societyId, date });
}

/**
 * Everything keeping the rest of a deposit would refuse (the currency, the
 * customer, the account, a closed date, a line another entry holds), checked
 * before matchBankLine records anything.
 */
export async function assertDepositRemainderPossible(ctx: PortableQueryCtx, args: { txn: Row; kind: "credit" | "income"; customer?: CreditCustomerInput; accountId?: string; date: string; holdsLine: boolean }) {
  const societyId = args.txn.societyId;
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  const currency = String(args.txn.currency ?? (args.txn.accountId ? lctx.accountsById.get(String(args.txn.accountId))?.currency : undefined) ?? lctx.workspaceCurrency).toUpperCase();
  if (currency !== lctx.workspaceCurrency) throw new Error(`Customer credits are kept in the books currency, ${lctx.workspaceCurrency}. This deposit is in ${currency}.`);
  await bankLedgerAccount(ctx, societyId, args.txn, lctx.workspaceCurrency);
  if (args.kind === "credit") await resolveCustomer(ctx, societyId, args.customer ?? { partyKind: "custom" });
  if (args.kind === "income" && args.accountId) {
    const account = await getOwned<LedgerAccount>(ctx, "financialAccounts", args.accountId, societyId);
    if (account.accountType !== "Income" || account.archivedAtISO) throw new Error(`${account.name} isn't an income account in use; choose another.`);
  }
  await assertDateOpen(ctx, societyId, args.date);
  if (args.holdsLine) await assertLineClaimable(ctx, args.txn._id, args.date);
}

/** A bank line's own posting can be taken over on `date` (read-only; claimBankLine does it). */
async function assertLineClaimable(ctx: PortableQueryCtx, transactionId: string, date: string) {
  const entries = await claimableDepositEntries(ctx, transactionId);
  if (entries.length > 1) throw new Error("This bank transaction has more than one current journal entry. Review them before matching it.");
  for (const entry of entries) {
    if (entry.date > date) throw new Error("The date must be on or after the bank transaction's current posting date.");
    if (entry.date === date) await assertDateOpen(ctx, entry.societyId, entry.date);
  }
}

/* --------------------------------------------------------- bank lines */

/** Point a bank line at the posting that now carries it on its own (a credit, or a credit refund). */
async function takeBankLine(ctx: PortableMutationCtx, txn: Row, liability: LedgerAccount, match: { kind: string; id: string; paymentKey?: string; amountCents: number; note: string }, actor?: string): Promise<TransactionSnapshot> {
  const snapshot = snapshotOf(txn);
  await ctx.db.patch(txn._id, {
    category: liability.name,
    accountingAccountId: liability._id,
    categorizedBy: "manual",
    ruleId: undefined,
    ruleApplication: undefined,
    lines: undefined,
    reconciledAtISO: txn.reconciledAtISO ?? nowISO(),
    reconciledByName: txn.reconciledByName ?? actor,
    matchedKind: match.kind,
    matchedId: match.id,
    matchAllocations: [{ kind: match.kind, id: match.id, ...(match.paymentKey ? { paymentKey: match.paymentKey } : {}), amountCents: match.amountCents }],
    reconciliationNote: match.note,
  });
  await flagChangedPeriods(ctx, txn.accountId, txn.date);
  return snapshot;
}

/** Put a bank line back as it was before a credit or refund took it. */
async function giveBankLineBack(ctx: PortableMutationCtx, txnId: string, societyId: string, before: TransactionSnapshot | undefined) {
  const txn = await getOwned<Row>(ctx, "financialTransactions", txnId, societyId);
  const previous = before ?? {};
  await ctx.db.patch(txn._id, {
    category: previous.category,
    accountingAccountId: previous.accountingAccountId,
    categorizedBy: previous.categorizedBy,
    ruleId: previous.ruleId,
    ruleApplication: previous.ruleApplication,
    reconciledAtISO: previous.reconciledAtISO,
    reconciledByName: previous.reconciledByName,
    matchedKind: previous.matchedKind,
    matchedId: previous.matchedId,
    matchAllocations: undefined,
    reconciliationNote: previous.reconciliationNote,
    lines: previous.lines,
  });
  await flagChangedPeriods(ctx, txn.accountId, txn.date);
}

/** Add an application to a line another record holds (invoices), keeping the others. */
async function addLineAllocation(ctx: PortableMutationCtx, txn: Row, allocation: MatchAllocation) {
  const current = storedAllocations({ amountCents: Number(txn.amountCents), matchedKind: txn.matchedKind, matchedId: txn.matchedId, matchAllocations: txn.matchAllocations });
  await ctx.db.patch(txn._id, { matchAllocations: [...current, allocation] });
  await flagChangedPeriods(ctx, txn.accountId, txn.date);
}

/** Take one application off a line, keeping the others. */
async function dropLineAllocation(ctx: PortableMutationCtx, txnId: string, societyId: string, kind: string, id: string) {
  const txn = await getOwned<Row>(ctx, "financialTransactions", txnId, societyId);
  const current = storedAllocations({ amountCents: Number(txn.amountCents), matchedKind: txn.matchedKind, matchedId: txn.matchedId, matchAllocations: txn.matchAllocations });
  await ctx.db.patch(txn._id, { matchAllocations: current.filter((row) => !(row.kind === kind && row.id === id)) });
  await flagChangedPeriods(ctx, txn.accountId, txn.date);
}

/** The bank line's ledger account, in the books currency. */
async function bankLedgerAccount(ctx: PortableQueryCtx, societyId: string, txn: Row, workspaceCurrency: string): Promise<string> {
  if (!txn.accountId) throw new Error("This bank transaction has no account.");
  const id = await cashLedgerAccountId(ctx, societyId, String(txn.accountId));
  const account = await getOwned<LedgerAccount>(ctx, "financialAccounts", id, societyId);
  if ((account.currency ?? "CAD") !== workspaceCurrency) throw new Error(`Customer credits are kept in the books currency, ${workspaceCurrency}. This bank account is in ${account.currency}.`);
  return id;
}

/**
 * Keep `amountCents` of a deposit as a customer's credit. `holdsLine` when the
 * credit is the whole deposit (no invoice took the line's own posting); it
 * then takes the line over. Otherwise the credit joins the invoices sharing
 * the line. Called from matchBankLine, which checks the amounts.
 */
export async function creditFromDeposit(ctx: PortableMutationCtx, args: { txn: Row; amountCents: number; date: string; customer: CreditCustomerInput; holdsLine: boolean; invoiceNumbers: string[]; reference?: string }) {
  const { txn } = args;
  const societyId = txn.societyId;
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  const currency = String(txn.currency ?? (txn.accountId ? lctx.accountsById.get(String(txn.accountId))?.currency : undefined) ?? lctx.workspaceCurrency).toUpperCase();
  if (currency !== lctx.workspaceCurrency) throw new Error(`Customer credits are kept in the books currency, ${lctx.workspaceCurrency}. This deposit is in ${currency}.`);
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("There is nothing left on this deposit to keep as credit.");
  await assertDepositRemainderPossible(ctx, { txn, kind: "credit", customer: args.customer, date: args.date, holdsLine: args.holdsLine });
  const customer = await resolveCustomer(ctx, societyId, args.customer);
  const bankAccountId = await bankLedgerAccount(ctx, societyId, txn, lctx.workspaceCurrency);
  const liability = await customerCreditAccount(ctx, societyId, lctx.workspaceCurrency);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  const source: CustomerCreditSource = args.invoiceNumbers.length ? "overpayment" : "advance_deposit";
  const creditId = await ctx.db.insert("customerCredits", {
    societyId,
    customerKey: customer.customerKey,
    partyKind: customer.partyKind,
    ...(customer.memberId ? { memberId: customer.memberId } : {}),
    ...(customer.counterpartyId ? { counterpartyId: customer.counterpartyId } : {}),
    customerName: customer.customerName,
    source,
    currency,
    date: args.date,
    amountCents: args.amountCents,
    ...(args.invoiceNumbers.length ? { reason: `Paid more than invoice${args.invoiceNumbers.length > 1 ? "s" : ""} ${args.invoiceNumbers.join(", ")}` } : {}),
    ...(cleanText(args.reference, 100) ? { reference: cleanText(args.reference, 100) } : {}),
    financialTransactionId: txn._id,
    accountId: liability._id,
    applications: [],
    refunds: [],
    ...(actor ? { recordedByName: actor } : {}),
    ...(userId ? { createdByUserId: userId } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
  const key = creditKeyOf(creditId);
  let claim: BankLineClaim = {};
  let transactionBefore: TransactionSnapshot | undefined;
  if (args.holdsLine) {
    claim = await claimBankLine(ctx, { societyId, transactionId: txn._id, date: args.date, key, memo: `Reclassify earlier bank transaction to customer credit: ${customer.customerName}`, createdByUserId: userId });
    transactionBefore = await takeBankLine(ctx, txn, liability, { kind: "customer_credit", id: creditId, amountCents: args.amountCents, note: `Deposit kept as credit for ${customer.customerName}` }, actor);
  } else {
    await addLineAllocation(ctx, txn, { kind: "customer_credit", id: creditId, amountCents: args.amountCents });
  }
  const description = `Customer credit: ${customer.customerName}`;
  const journalEntryId = await postLedgerEntry(ctx, {
    societyId,
    kind: "customerCredit",
    key,
    date: args.date,
    memo: source === "overpayment" ? `Overpayment kept as credit: ${customer.customerName}` : `Deposit received in advance: ${customer.customerName}`,
    lines: creditReceiptLines({ debitAccountId: bankAccountId, liabilityAccountId: liability._id, amountCents: args.amountCents, financialTransactionId: txn._id, description }),
    counterpartyId: customer.counterpartyId,
    createdByUserId: userId,
  });
  await ctx.db.patch(creditId, { journalEntryId, ...(transactionBefore ? { transactionBefore } : {}), ...claim });
  return creditId;
}

/**
 * Record what is left of a deposit after its invoices to an income account
 * (Dr the bank line / Cr the account). The invoices keep the line's own
 * posting; this joins them on the line.
 */
export async function remainderToIncome(ctx: PortableMutationCtx, args: { txn: Row; amountCents: number; date: string; accountId?: string }) {
  const { txn } = args;
  const societyId = txn.societyId;
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("There is nothing left on this deposit to record.");
  await assertDepositRemainderPossible(ctx, { txn, kind: "income", accountId: args.accountId, date: args.date, holdsLine: false });
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  const account = args.accountId ? await getOwned<LedgerAccount>(ctx, "financialAccounts", args.accountId, societyId) : await ensureLedgerAccount(ctx, societyId, "otherIncome", lctx.workspaceCurrency);
  if (account.accountType !== "Income" || account.archivedAtISO) throw new Error(`${account.name} isn't an income account in use; choose another.`);
  if ((account.currency ?? lctx.workspaceCurrency) !== lctx.workspaceCurrency) throw new Error(`${account.name} must use the books currency, ${lctx.workspaceCurrency}.`);
  const bankAccountId = await bankLedgerAccount(ctx, societyId, txn, lctx.workspaceCurrency);
  const userId = await actingUser(ctx, societyId);
  const description = String(txn.description ?? "").trim().slice(0, 200) || "Rest of the deposit";
  const entryId = await postLedgerEntry(ctx, {
    societyId,
    kind: "bankRemainder",
    key: `bank-remainder:${txn._id}:${randomKey("rest")}`,
    date: args.date,
    memo: `Rest of the deposit: ${account.name}`,
    lines: [
      { accountId: bankAccountId, side: "debit", amountCents: args.amountCents, description, financialTransactionId: txn._id },
      { accountId: account._id, side: "credit", amountCents: args.amountCents, description, financialTransactionId: txn._id },
    ],
    createdByUserId: userId,
  });
  await addLineAllocation(ctx, txn, { kind: "other_income", id: entryId, amountCents: args.amountCents });
  return entryId;
}

/** Take the "rest as other income" back off a line: its entry reversed today, the amount left to match again. */
export async function reverseRemainder(ctx: PortableMutationCtx, args: { txn: Row; entryId: string }) {
  const { txn } = args;
  const societyId = txn.societyId;
  const entry = await postedEntry(ctx, societyId, args.entryId);
  if (!entry || entry.source !== "bank_remainder") throw new Error("That part of the deposit is no longer recorded to an account.");
  const today = await organizationToday(ctx, societyId);
  const date = today > entry.date ? today : entry.date;
  await assertDateOpen(ctx, societyId, date);
  await postMirrorEntry(ctx, { societyId, entryId: entry._id, kind: "bankRemainderReversal", key: `${entry.sourceExternalId}:reversal`, date, memo: "Reversal: rest of the deposit unmatched", createdByUserId: await actingUser(ctx, societyId) });
  await releaseBankLineEntries(ctx, societyId, txn._id, date, [entry._id]);
  await dropLineAllocation(ctx, txn._id, societyId, "other_income", entry._id);
}

/** The income account a "rest as other income" entry posted to, for the panel's label. */
export async function remainderAccountLabel(ctx: PortableQueryCtx, societyId: string, entryId: string): Promise<string | undefined> {
  const entry = await postedEntry(ctx, societyId, entryId);
  if (!entry) return undefined;
  const lines = await ctx.db.query<Row>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id)).take(4);
  const credit = lines.find((line) => line.side === "credit");
  const account = credit ? await ctx.db.get<LedgerAccount>(String(credit.accountId), "financialAccounts") : null;
  return account && account.societyId === societyId ? account.name : undefined;
}

/* --------------------------------------------------- credit by hand */

/**
 * Give a customer credit by hand: Dr the account it is charged to (an income
 * account such as sales returns, or an expense) / Cr the customer credits
 * liability, on both bases, with the reason kept.
 */
export async function recordCustomerCreditPortable(ctx: PortableMutationCtx, args: { societyId: string; customer: CreditCustomerInput; amountCents: number; date: string; reason: string; reference?: string; offsetAccountId: string }) {
  await requireFinancePermission(ctx, args.societyId, "financials:write");
  const societyId = args.societyId;
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("Enter an amount above zero.");
  const today = await organizationToday(ctx, societyId);
  if (!isCalendarDate(args.date) || args.date > today) throw new Error("Choose a date on or before today.");
  const reason = cleanText(args.reason, 1000);
  if (!reason) throw new Error("Say why the customer is getting this credit.");
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  const offset = await getOwned<LedgerAccount>(ctx, "financialAccounts", args.offsetAccountId, societyId);
  if (!["Income", "Expense"].includes(offset.accountType) || offset.archivedAtISO) throw new Error(`${offset.name} can't be charged with a credit; choose an income or expense account.`);
  if ((offset.currency ?? lctx.workspaceCurrency) !== lctx.workspaceCurrency) throw new Error(`${offset.name} must use the books currency, ${lctx.workspaceCurrency}.`);
  const customer = await resolveCustomer(ctx, societyId, args.customer);
  await assertDateOpen(ctx, societyId, args.date);
  const liability = await customerCreditAccount(ctx, societyId, lctx.workspaceCurrency);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  const creditId = await ctx.db.insert("customerCredits", {
    societyId,
    customerKey: customer.customerKey,
    partyKind: customer.partyKind,
    ...(customer.memberId ? { memberId: customer.memberId } : {}),
    ...(customer.counterpartyId ? { counterpartyId: customer.counterpartyId } : {}),
    customerName: customer.customerName,
    source: "manual",
    currency: lctx.workspaceCurrency,
    date: args.date,
    amountCents: args.amountCents,
    reason,
    ...(cleanText(args.reference, 100) ? { reference: cleanText(args.reference, 100) } : {}),
    accountId: liability._id,
    offsetAccountId: offset._id,
    applications: [],
    refunds: [],
    ...(actor ? { recordedByName: actor } : {}),
    ...(userId ? { createdByUserId: userId } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
  const journalEntryId = await postLedgerEntry(ctx, {
    societyId,
    kind: "customerCredit",
    key: creditKeyOf(creditId),
    date: args.date,
    memo: `Credit given: ${customer.customerName}`,
    lines: creditReceiptLines({ debitAccountId: offset._id, liabilityAccountId: liability._id, amountCents: args.amountCents, description: `Credit given: ${reason}`.slice(0, 300) }),
    counterpartyId: customer.counterpartyId,
    createdByUserId: userId,
  });
  await ctx.db.patch(creditId, { journalEntryId });
  return creditId;
}

/* ------------------------------------------- an invoice's overpayment */

/**
 * Keep an invoice's overpaid balance (paid past its total, for instance after
 * a credit note on a paid invoice) as the customer's credit instead of a cash
 * refund. Recorded on the invoice as a refund of its latest cash payment into
 * the customer credits liability, so the books move exactly as a refund
 * would, with the liability in place of the bank: accrual Dr receivable / Cr
 * liability, and on the cash basis the refunded share of revenue and tax
 * comes back out (it is now owed to the customer, not earned).
 */
export async function keepOverpaymentAsCreditPortable(ctx: PortableMutationCtx, args: { id: string; date: string; amountCents?: number }) {
  const row = await requireOwnedRow<Row>(ctx, "invoices", args.id);
  const societyId = row.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (!isIssuedInvoice(String(row.status))) throw new Error("Only an issued invoice can keep an overpayment as credit.");
  const today = await organizationToday(ctx, societyId);
  if (!isCalendarDate(args.date) || args.date > today) throw new Error("Choose a date on or before today.");
  const payments = (row.payments ?? []) as StoredInvoicePayment[];
  const total = computeInvoiceTotals(row.lines ?? [], row.discount, row.money).totalCents;
  const over = sumPaid(payments) - total;
  if (over <= 0) throw new Error("Nothing is overpaid on this invoice.");
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  if (String(row.currency).toUpperCase() !== lctx.workspaceCurrency) throw new Error(`Customer credits are kept in the books currency, ${lctx.workspaceCurrency}. Refund this ${row.currency} invoice instead.`);
  const active = payments.filter((payment) => !payment.reversedDate);
  const sources = active
    .filter((payment) => (payment.kind ?? "payment") === "payment" && payment.amountCents > 0 && payment.date <= args.date)
    .map((payment) => ({ payment, refundable: payment.amountCents + active.filter((refund) => refund.kind === "refund" && refund.sourcePaymentKey === payment.key).reduce((sum, refund) => sum + refund.amountCents, 0) }))
    .filter((row) => row.refundable > 0)
    .sort((a, b) => b.payment.date.localeCompare(a.payment.date));
  const source = sources[0];
  if (!source) throw new Error("There is no cash payment on or before that date to keep as credit.");
  const amountCents = Math.min(args.amountCents ?? over, over, source.refundable);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("Enter an amount above zero.");
  if (!row.journalEntryId || !(await postedEntry(ctx, societyId, String(row.journalEntryId)))) throw new Error("Post the invoice to the books before keeping its overpayment as credit.");
  await assertDateOpen(ctx, societyId, args.date);
  const customer = { partyKind: String(row.partyKind ?? "custom"), memberId: row.memberId as string | undefined, counterpartyId: row.counterpartyId as string | undefined, customerName: String(row.billToName) };
  const liability = await customerCreditAccount(ctx, societyId, lctx.workspaceCurrency);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  const hasCreditNote = active.some((payment) => payment.kind === "credit");
  const paymentKey = randomKey("settlement");
  const creditId = await ctx.db.insert("customerCredits", {
    societyId,
    customerKey: invoiceCustomerKey(row),
    partyKind: customer.partyKind,
    ...(customer.memberId ? { memberId: customer.memberId } : {}),
    ...(customer.counterpartyId ? { counterpartyId: customer.counterpartyId } : {}),
    customerName: customer.customerName,
    source: hasCreditNote ? "credit_note" : "overpayment",
    currency: lctx.workspaceCurrency,
    date: args.date,
    amountCents,
    reason: hasCreditNote ? `Credit note on ${row.number} after it was paid` : `Overpaid ${row.number}`,
    sourceInvoiceId: row._id,
    sourceInvoiceNumber: String(row.number),
    sourcePaymentKeys: [paymentKey],
    accountId: liability._id,
    applications: [],
    refunds: [],
    ...(actor ? { recordedByName: actor } : {}),
    ...(userId ? { createdByUserId: userId } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
  let payment: StoredInvoicePayment = { key: paymentKey, kind: "refund", date: args.date, amountCents: -amountCents, method: CUSTOMER_CREDIT_METHOD, sourcePaymentKey: source.payment.key, depositAccountId: liability._id, customerCreditId: creditId, note: "Kept as customer credit", recordedAtISO: at, ...(actor ? { recordedByName: actor } : {}) };
  const stored = { ...row, payments: [...payments, payment] } as unknown as StoredInvoice;
  payment = withPosting(payment, await postPayment(ctx, stored, payment, lctx, userId));
  if (!payment.journalEntryId) throw new Error("Post the invoice to the books before keeping its overpayment as credit.");
  const next = [...payments, payment];
  await ctx.db.patch(row._id, { payments: next, paidCents: sumPaid(next), updatedAtISO: at, timeline: [...(row.timeline ?? []), { atISO: at, kind: "refund", label: "Overpayment kept as customer credit", amountCents: -amountCents, ...(actor ? { actorName: actor } : {}) }] });
  await ctx.db.patch(creditId, { journalEntryId: payment.journalEntryId });
  return creditId;
}

/* ------------------------------------------------------- applying credit */

type ApplyResult = { paymentKeys: string[]; appliedCents: number };

/**
 * Pay `amountCents` of an invoice from its customer's credit, oldest credit
 * first, each credit an invoice payment of kind customer_credit dated `date`
 * (Dr the credit's liability / Cr receivable, and the invoice's cash-basis
 * recognition). The invoice must be in the books, in the books currency.
 */
async function applyCredit(ctx: PortableMutationCtx, row: Row, amountCents: number, date: string, note?: string): Promise<ApplyResult> {
  const societyId = row.societyId;
  if (!isIssuedInvoice(String(row.status))) throw new Error("Finalize the invoice before applying credit.");
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  const currency = String(row.currency).toUpperCase();
  if (currency !== lctx.workspaceCurrency) throw new Error(`Customer credit is kept in ${lctx.workspaceCurrency} and can't pay a ${currency} invoice.`);
  if (!row.journalEntryId || !(await postedEntry(ctx, societyId, String(row.journalEntryId)))) throw new Error("This invoice isn't in the books yet. Post it before applying credit.");
  const payments = (row.payments ?? []) as StoredInvoicePayment[];
  const total = computeInvoiceTotals(row.lines ?? [], row.discount, row.money).totalCents;
  const balance = total - sumPaid(payments);
  if (amountCents > balance) throw new Error(`That's more than the ${money(Math.max(0, balance))} balance.`);
  // Settled amounts on and after `date` must never pass the total (as recordPayment checks).
  const dates = new Set<string>([date, ...payments.flatMap((payment) => [payment.date, ...(payment.reversedDate ? [payment.reversedDate] : [])]).filter((day) => day >= date)]);
  if ([...dates].some((day) => payments.filter((payment) => payment.date <= day && (!payment.reversedDate || payment.reversedDate > day)).reduce((sum, payment) => sum + payment.amountCents, 0) + amountCents > total)) throw new Error("That date overlaps earlier settled amounts. Choose a later date, or a smaller amount.");
  const customerKey = invoiceCustomerKey(row);
  const credits = (await customerCreditsOf(ctx, societyId, customerKey)).filter((credit) => credit.currency === currency);
  const plan = planCreditUse(credits, amountCents, date);
  if (plan.some((step) => !lctx.accountIds.has(credits.find((candidate) => candidate._id === step.creditId)!.accountId))) throw new Error("The account this credit is held in is missing from the chart of accounts.");
  await assertDateOpen(ctx, societyId, date);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  let next = [...payments];
  const keys: string[] = [];
  for (const step of plan) {
    const credit = credits.find((candidate) => candidate._id === step.creditId)!;
    if (!lctx.accountIds.has(credit.accountId)) throw new Error("The account this credit is held in is missing from the chart of accounts.");
    let payment: StoredInvoicePayment = {
      key: randomKey("settlement"),
      kind: "customer_credit",
      date,
      amountCents: step.amountCents,
      method: CUSTOMER_CREDIT_METHOD,
      customerCreditId: credit._id,
      depositAccountId: credit.accountId,
      note: cleanText(note, 1000) ?? `Paid from credit received ${credit.date}`,
      recordedAtISO: at,
      ...(actor ? { recordedByName: actor } : {}),
    };
    const stored = { ...row, payments: [...next, payment] } as unknown as StoredInvoice;
    payment = withPosting(payment, await postPayment(ctx, stored, payment, lctx, userId));
    if (!payment.journalEntryId) throw new Error("This invoice isn't in the books yet. Post it before applying credit.");
    next = [...next, payment];
    keys.push(payment.key);
    await ctx.db.patch(credit._id, {
      applications: [...credit.applications, { key: randomKey("applied"), invoiceId: row._id, invoiceNumber: String(row.number), paymentKey: payment.key, date, amountCents: step.amountCents }],
      updatedAtISO: at,
    });
  }
  await ctx.db.patch(row._id, { payments: next, paidCents: sumPaid(next), updatedAtISO: at, timeline: [...(row.timeline ?? []), { atISO: at, kind: "payment", label: "Paid by credit", amountCents, ...(actor ? { actorName: actor } : {}) }] });
  return { paymentKeys: keys, appliedCents: amountCents };
}

/** "Apply credit" on an invoice: up to the lower of its balance and the customer's available credit. */
export async function applyCustomerCreditPortable(ctx: PortableMutationCtx, args: { id: string; amountCents: number; date: string; note?: string }) {
  const row = await requireOwnedRow<Row>(ctx, "invoices", args.id);
  await requireFinancePermission(ctx, row.societyId, "financials:write");
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("Enter an amount above zero.");
  const today = await organizationToday(ctx, row.societyId);
  if (!isCalendarDate(args.date) || args.date > today) throw new Error("Choose a date on or before today.");
  return applyCredit(ctx, row, args.amountCents, args.date, args.note);
}

/**
 * When invoice settings say so, a newly finalized invoice takes its
 * customer's available credit (up to its balance), dated the later of its
 * issue date and the newest credit used. Skipped quietly when the invoice
 * isn't in the books, is in another currency, is dated after today, or the
 * customer has no credit.
 */
export async function autoApplyCreditOnIssue(ctx: PortableMutationCtx, invoiceId: string, societyId: string): Promise<number> {
  const settings = await invoiceSettingsRow(ctx, societyId);
  if (settings?.autoApplyCredit !== true) return 0;
  const row = await getOwned<Row>(ctx, "invoices", invoiceId, societyId);
  if (!isIssuedInvoice(String(row.status)) || !row.journalEntryId) return 0;
  const today = await organizationToday(ctx, societyId);
  if (String(row.issueDate) > today) return 0;
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  if (String(row.currency).toUpperCase() !== lctx.workspaceCurrency) return 0;
  const credits = (await customerCreditsOf(ctx, societyId, invoiceCustomerKey(row))).filter((credit) => credit.currency === lctx.workspaceCurrency && credit.date <= today);
  const available = credits.reduce((sum, credit) => sum + Math.max(0, creditBalance(credit).availableCents), 0);
  const balance = computeInvoiceTotals(row.lines ?? [], row.discount, row.money).totalCents - sumPaid(row.payments ?? []);
  const amount = creditApplicable({ balanceCents: balance, availableCents: available });
  if (amount <= 0) return 0;
  const used = planCreditUse(credits, amount);
  const newest = used.map((step) => credits.find((credit) => credit._id === step.creditId)!.date).sort().at(-1)!;
  const date = newest > String(row.issueDate) ? newest : String(row.issueDate);
  return (await applyCredit(ctx, row, amount, date, "Applied automatically when the invoice was finalized")).appliedCents;
}

/**
 * Keep a customer credit in step when one of its invoice settlements is
 * reversed (from the invoice's own "Reverse settlement" or Unmatch): a use
 * goes back to the credit; a refund kept as credit takes the credit back,
 * refused before anything is written if the credit was used or refunded since.
 */
export async function assertCreditSettlementReversible(ctx: PortableQueryCtx, societyId: string, payment: StoredInvoicePayment) {
  if (payment.kind !== "refund" || !payment.customerCreditId) return;
  const credit = await getOwned<CustomerCreditRow>(ctx, "customerCredits", payment.customerCreditId, societyId);
  if (!credit.reversedDate && creditTouched(credit)) throw new Error(`The credit this settlement kept for ${credit.customerName} has been used or refunded since. Take those back first.`);
}

export async function syncCreditOnSettlementReversed(ctx: PortableMutationCtx, societyId: string, payment: StoredInvoicePayment, date: string, reason: string) {
  if (!payment.customerCreditId) return;
  const credit = await ctx.db.get<CustomerCreditRow>(payment.customerCreditId, "customerCredits");
  if (!credit || credit.societyId !== societyId) return;
  const at = nowISO();
  if (payment.kind === "customer_credit") {
    await ctx.db.patch(credit._id, { applications: credit.applications.map((row) => row.paymentKey === payment.key && !row.reversedDate ? { ...row, reversedDate: date } : row), updatedAtISO: at });
  } else if (payment.kind === "refund" && !credit.reversedDate) {
    await ctx.db.patch(credit._id, { reversedDate: date, reversedAtISO: at, reversalReason: reason, updatedAtISO: at });
  }
}

/* --------------------------------------------------------------- refunds */

async function assertCashAccount(ctx: PortableQueryCtx, societyId: string, accountId: string, currency: string) {
  const account = await getOwned<LedgerAccount>(ctx, "financialAccounts", accountId, societyId);
  if (!MONEY_ACCOUNT_TYPES.has(account.accountType) && !(account.accountType === "Asset" && CASH_SUBTYPES.has(String(account.subtype)))) throw new Error(`${account.name} isn't a bank or cash account.`);
  if ((account.currency ?? "CAD") !== currency) throw new Error(`The refund must be paid from a ${currency} account.`);
  return account;
}

/**
 * Pay credit back to the customer (a cheque, an e-Transfer) from a bank or
 * cash account: Dr the liability / Cr that account. When the withdrawal is
 * already in the bank feed, match it from the bank line instead, so it isn't
 * counted twice; a refund recorded here is linked when its withdrawal is
 * matched later.
 */
export async function refundCustomerCreditPortable(ctx: PortableMutationCtx, args: { id: string; amountCents: number; date: string; method: string; reference?: string; note?: string; cashAccountId: string }) {
  const credit = await requireOwnedRow<CustomerCreditRow>(ctx, "customerCredits", args.id);
  const societyId = credit.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (credit.reversedDate) throw new Error("This credit was reversed.");
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("Enter an amount above zero.");
  const available = creditBalance(credit).availableCents;
  if (args.amountCents > available) throw new Error(`Only ${money(available)} of this credit is left to refund.`);
  const today = await organizationToday(ctx, societyId);
  if (!isCalendarDate(args.date) || args.date > today || args.date < credit.date) throw new Error("Choose a refund date between the credit's date and today.");
  const method = (PAYMENT_METHODS as readonly string[]).includes(args.method) ? args.method : "other";
  const cash = await assertCashAccount(ctx, societyId, args.cashAccountId, credit.currency);
  await assertDateOpen(ctx, societyId, args.date);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  const key = randomKey("refund");
  const journalEntryId = await postLedgerEntry(ctx, {
    societyId,
    kind: "customerCreditRefund",
    key: `${creditKeyOf(credit._id)}:refund:${key}`,
    date: args.date,
    memo: `Credit refunded: ${credit.customerName}`,
    lines: creditRefundLines({ liabilityAccountId: credit.accountId, cashAccountId: cash._id, amountCents: args.amountCents, description: `Credit refunded: ${credit.customerName}` }),
    counterpartyId: credit.counterpartyId,
    createdByUserId: userId,
  });
  const refund: StoredRefund = { key, date: args.date, amountCents: args.amountCents, method, cashAccountId: cash._id, journalEntryId, recordedAtISO: at, ...(cleanText(args.reference, 100) ? { reference: cleanText(args.reference, 100) } : {}), ...(cleanText(args.note, 1000) ? { note: cleanText(args.note, 1000) } : {}), ...(actor ? { recordedByName: actor } : {}) };
  await ctx.db.patch(credit._id, { refunds: [...credit.refunds, refund], updatedAtISO: at });
  return key;
}

/**
 * A withdrawal pays credit back (from "Match to…"): it takes the line's own
 * posting over and posts Dr the liability / Cr the bank line. When the credit
 * already has a refund of exactly this amount recorded without a bank line,
 * that refund is linked: its first posting is reversed and the linked one
 * takes its place, so the refund is in the books once.
 */
export async function refundFromBankLine(ctx: PortableMutationCtx, args: { creditId: string; txn: Row; date: string; method: string; reference?: string }) {
  const { txn } = args;
  const societyId = txn.societyId;
  const credit = await getOwned<CustomerCreditRow>(ctx, "customerCredits", args.creditId, societyId);
  if (credit.reversedDate) throw new Error("This credit was reversed.");
  const amountCents = -Number(txn.amountCents);
  if (!(amountCents > 0)) throw new Error("Only a withdrawal can pay a credit back.");
  if (args.date < credit.date) throw new Error("The withdrawal is dated before the credit was received.");
  const lctx = await loadInvoiceLedgerContext(ctx, societyId);
  if (credit.currency !== lctx.workspaceCurrency) throw new Error(`Customer credits are kept in ${lctx.workspaceCurrency}.`);
  const bankAccountId = await bankLedgerAccount(ctx, societyId, txn, lctx.workspaceCurrency);
  const unlinked = credit.refunds.find((refund) => !refund.reversedDate && !refund.financialTransactionId && refund.amountCents === amountCents);
  const available = creditBalance(credit).availableCents + (unlinked ? unlinked.amountCents : 0);
  if (amountCents > available) throw new Error(`Only ${money(available)} of ${credit.customerName}'s credit is left to refund.`);
  const liability = await getOwned<LedgerAccount>(ctx, "financialAccounts", credit.accountId, societyId);
  await assertDateOpen(ctx, societyId, args.date);
  if (unlinked && unlinked.date > args.date) await assertDateOpen(ctx, societyId, unlinked.date);
  await assertLineClaimable(ctx, txn._id, args.date);
  const actor = await actorName(ctx, societyId), userId = await actingUser(ctx, societyId), at = nowISO();
  const key = unlinked?.key ?? randomKey("refund");
  const postingKey = `${creditKeyOf(credit._id)}:refund:${key}${unlinked ? ":linked" : ""}`;
  let unlinkedReversal: string | undefined;
  if (unlinked?.journalEntryId) {
    unlinkedReversal = await postMirrorEntry(ctx, { societyId, entryId: unlinked.journalEntryId, kind: "customerCreditReversal", key: `${creditKeyOf(credit._id)}:refund:${key}:relinked`, date: args.date > unlinked.date ? args.date : unlinked.date, memo: `Refund linked to its bank withdrawal: ${credit.customerName}`, counterpartyId: credit.counterpartyId, createdByUserId: userId });
  }
  const claim = await claimBankLine(ctx, { societyId, transactionId: txn._id, date: args.date, key: postingKey, memo: `Reclassify earlier bank transaction to a credit refund: ${credit.customerName}`, createdByUserId: userId });
  const transactionBefore = await takeBankLine(ctx, txn, liability, { kind: "credit_refund", id: credit._id, paymentKey: key, amountCents, note: `Credit refunded to ${credit.customerName}` }, actor);
  const journalEntryId = await postLedgerEntry(ctx, {
    societyId,
    kind: "customerCreditRefund",
    key: postingKey,
    date: args.date,
    memo: `Credit refunded: ${credit.customerName}`,
    lines: creditRefundLines({ liabilityAccountId: credit.accountId, cashAccountId: bankAccountId, amountCents, financialTransactionId: txn._id, description: `Credit refunded: ${credit.customerName}` }),
    counterpartyId: credit.counterpartyId,
    createdByUserId: userId,
  });
  const linked: StoredRefund = {
    ...(unlinked ?? { key, recordedAtISO: at, method: (PAYMENT_METHODS as readonly string[]).includes(args.method) ? args.method : "other", ...(actor ? { recordedByName: actor } : {}), ...(cleanText(args.reference, 100) ? { reference: cleanText(args.reference, 100) } : {}) }),
    key,
    date: args.date,
    amountCents,
    method: unlinked?.method ?? ((PAYMENT_METHODS as readonly string[]).includes(args.method) ? args.method : "other"),
    financialTransactionId: txn._id,
    cashAccountId: bankAccountId,
    journalEntryId,
    transactionBefore,
    ...claim,
    ...(unlinked?.journalEntryId && unlinkedReversal ? { relinkedFromJournalEntryIds: [unlinked.journalEntryId, unlinkedReversal], note: [unlinked.note, `First recorded ${unlinked.date} without its bank line; that entry was reversed when the withdrawal was matched.`].filter(Boolean).join(" ") } : {}),
  };
  const refunds = unlinked ? credit.refunds.map((refund) => refund.key === key ? linked : refund) : [...credit.refunds, linked];
  await ctx.db.patch(credit._id, { refunds, updatedAtISO: at });
  return key;
}

/** Take a refund back: its entry reversed today, a linked withdrawal given back its own posting. The credit is available again. */
export async function reverseCreditRefundPortable(ctx: PortableMutationCtx, args: { id: string; refundKey: string; reason?: string }) {
  const credit = await requireOwnedRow<CustomerCreditRow>(ctx, "customerCredits", args.id);
  const societyId = credit.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  const refund = credit.refunds.find((row) => row.key === args.refundKey);
  if (!refund) throw new Error("That refund is no longer on this credit.");
  if (refund.reversedDate) return refund.key;
  const today = await organizationToday(ctx, societyId);
  const date = today > refund.date ? today : refund.date;
  const userId = await actingUser(ctx, societyId);
  const txnId = refund.financialTransactionId;
  const restore = txnId ? await prepareBankLineRestore(ctx, societyId, txnId, refund) : undefined;
  if (txnId) {
    const txn = await getOwned<Row>(ctx, "financialTransactions", txnId, societyId);
    if (txn.matchedKind !== "credit_refund" || txn.matchedId !== credit._id) throw new Error("The bank line's match changed; review it before reversing this refund.");
  }
  const reversalJournalEntryId = refund.journalEntryId ? await postMirrorEntry(ctx, { societyId, entryId: refund.journalEntryId, kind: "customerCreditReversal", key: `${creditKeyOf(credit._id)}:refund:${refund.key}:reversal`, date, memo: `Reversal: credit refund to ${credit.customerName}`, counterpartyId: credit.counterpartyId, createdByUserId: userId }) : undefined;
  let restoredTransactionJournalEntryId: string | undefined;
  if (txnId) {
    if (refund.journalEntryId) await releaseBankLineEntries(ctx, societyId, txnId, date, [refund.journalEntryId]);
    restoredTransactionJournalEntryId = await restoreBankLinePosting(ctx, { societyId, key: `${creditKeyOf(credit._id)}:refund:${refund.key}`, date, memo: `Restore bank transaction after a credit refund was reversed: ${credit.customerName}`, restore, createdByUserId: userId });
    await giveBankLineBack(ctx, txnId, societyId, refund.transactionBefore);
  }
  const at = nowISO();
  await ctx.db.patch(credit._id, {
    refunds: credit.refunds.map((row) => row.key === refund.key ? { ...row, reversedDate: date, ...(reversalJournalEntryId ? { reversalJournalEntryId } : {}), ...(restoredTransactionJournalEntryId ? { restoredTransactionJournalEntryId } : {}), ...(cleanText(args.reason, 300) ? { note: [row.note, `Reversed: ${cleanText(args.reason, 300)}`].filter(Boolean).join(" ") } : {}) } : row),
    updatedAtISO: at,
  });
  return refund.key;
}

/* -------------------------------------------------------------- reversal */

/**
 * Take a credit back (its deposit unmatched, or recorded in error). Refused,
 * with the reason, once any of it was used on an invoice or refunded: take
 * those back first. A deposit credit's entry is reversed today and its bank
 * line gets back what it had (its own posting when the credit held it, or
 * the amount to match again beside its invoices); a kept overpayment is
 * reversed on its invoice; a manual credit's entry is reversed.
 */
export async function reverseCustomerCreditPortable(ctx: PortableMutationCtx, args: { id: string; reason?: string }) {
  const credit = await requireOwnedRow<CustomerCreditRow>(ctx, "customerCredits", args.id);
  const societyId = credit.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (credit.reversedDate) return credit._id;
  if (creditTouched(credit)) {
    const used = creditBalance(credit);
    throw new Error(`${money(used.usedCents + used.refundedCents)} of this credit has been ${used.usedCents && used.refundedCents ? "used and refunded" : used.usedCents ? "used on invoices" : "refunded"}. Take ${used.usedCents && used.refundedCents ? "those" : "that"} back first, then try again.`);
  }
  const reason = cleanText(args.reason, 300) ?? (credit.financialTransactionId ? "Deposit unmatched" : "Recorded in error");
  const today = await organizationToday(ctx, societyId);
  const date = today > credit.date ? today : credit.date;
  if (credit.source === "credit_note" || (credit.sourceInvoiceId && credit.sourcePaymentKeys?.length)) {
    // Kept from an invoice's overpayment: reversing that settlement takes the credit back (syncCreditOnSettlementReversed).
    for (const paymentKey of credit.sourcePaymentKeys ?? []) await removePaymentPortable(ctx, { id: String(credit.sourceInvoiceId), paymentKey, date, reason });
    return credit._id;
  }
  const userId = await actingUser(ctx, societyId);
  const txnId = credit.financialTransactionId;
  const holdsLine = Boolean(credit.transactionBefore);
  const restore = txnId && holdsLine ? await prepareBankLineRestore(ctx, societyId, txnId, credit) : undefined;
  if (txnId) {
    const txn = await getOwned<Row>(ctx, "financialTransactions", txnId, societyId);
    const allocations = storedAllocations({ amountCents: Number(txn.amountCents), matchedKind: txn.matchedKind, matchedId: txn.matchedId, matchAllocations: txn.matchAllocations });
    if (!allocations.some((row) => row.kind === "customer_credit" && row.id === credit._id)) throw new Error("The bank line's match changed; review it before reversing this credit.");
  }
  const reversalJournalEntryId = credit.journalEntryId ? await postMirrorEntry(ctx, { societyId, entryId: credit.journalEntryId, kind: "customerCreditReversal", key: `${creditKeyOf(credit._id)}:reversal`, date, memo: `Reversal: customer credit for ${credit.customerName}`, counterpartyId: credit.counterpartyId, createdByUserId: userId }) : undefined;
  let restoredTransactionJournalEntryId: string | undefined;
  if (txnId) {
    if (credit.journalEntryId) await releaseBankLineEntries(ctx, societyId, txnId, date, [credit.journalEntryId]);
    if (holdsLine) {
      restoredTransactionJournalEntryId = await restoreBankLinePosting(ctx, { societyId, key: creditKeyOf(credit._id), date, memo: `Restore bank transaction after a customer credit was reversed: ${credit.customerName}`, restore, createdByUserId: userId });
      await giveBankLineBack(ctx, txnId, societyId, credit.transactionBefore);
    } else await dropLineAllocation(ctx, txnId, societyId, "customer_credit", credit._id);
  }
  const at = nowISO();
  await ctx.db.patch(credit._id, { reversedDate: date, reversedAtISO: at, reversalReason: reason, ...(reversalJournalEntryId ? { reversalJournalEntryId } : {}), ...(restoredTransactionJournalEntryId ? { restoredTransactionJournalEntryId } : {}), updatedAtISO: at });
  return credit._id;
}
