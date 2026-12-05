/**
 * PORTABLE FUNCTIONS: the cheque register (Money out › Cheques).
 *
 * register (query)        every cheque with its status (stale-dated after six
 *                         months), the next number and the gaps per bank
 *                         account, the signing officers to choose from, and
 *                         withdrawals that look like an outstanding cheque
 *                         clearing ("3 cheques look cleared").
 * nextNumber (query)      the next number on an account, for payment forms.
 * forTransaction (query)  the transaction panel: the cheque a withdrawal looks
 *                         like, or the cheque it cleared.
 * outstandingForAccount   issued cheques by their bank-side journal line, so a
 *                         statement's outstanding payments link to the register.
 * create                  a cheque entered by hand: it pays a bill (recorded as
 *                         the bill's payment), an approved claim (its
 *                         reimbursement), or something else or a payout
 *                         (posted Dr the chosen account / Cr the bank).
 * update                  signers and memo.
 * voidCheque / stop       reopens what the cheque paid, like a returned
 *                         payment (bill payment reversed, claim back to
 *                         Approved, the register's own entry reversed), and
 *                         optionally reissues it under a new number.
 * clear / clearMany       the withdrawal that cleared it: its bank-side
 *                         journal lines are linked to the bank line, which is
 *                         reconciled against the payment already in the books.
 *                         Nothing new is posted. A withdrawal for another
 *                         amount is refused.
 * unclear                 undo a clearing made here.
 * backfill                one bounded step bringing in earlier cheque
 *                         payments (payment runs, claims, bills), resumable and
 *                         idempotent: each payment's cheque is keyed by it.
 *
 * Signers are recorded, not enforced: who may sign is the approval rules'
 * and the governance registers' business.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow } from "./access";
import { holdsFinancePermission, requireFinancePermission } from "./financeAccess";
import { actorFor, approverPeople, loadApprovalPolicy, setStatusPortable as setClaimStatus } from "./expenseReports";
import { recordPaymentPortable as recordBillPayment, removePaymentPortable as reverseBillPayment } from "./bills";
import { markItemReturnedPortable, reopenReturnedClaim } from "./paymentBatches";
import { cashLedgerAccountId } from "./bankAccounts";
import { organizationDate, postJournalOnce, randomKey } from "./ledgerOps";
import { recordLedgerChange } from "./ledgerChangeLog";
import { flagChangedPeriods } from "./reconciliation";
import {
  assertChequeNumberFree,
  billPaymentChequeKey,
  chequeForSource,
  chequesByNumber,
  claimChequeKey,
  registerCheque,
  type ChequeApplicationInput,
} from "./chequeRecords";
import {
  CHEQUE_PAYS_LABEL,
  CHEQUE_STATUS_LABEL,
  chequeDisplayStatus,
  chequeGaps,
  chequeNumberFromReference,
  chequeNumberFromText,
  cleanSigners,
  nextChequeNumber,
  parseChequeNumber,
  proposeClearing,
  staleOn,
  voidProblem,
  type ChequePaysKind,
  type ChequeSigner,
} from "../cheques";
import { isCalendarDate } from "../recurrence";
import { billPaidCents, billTotalCents } from "../bills";

type Row = PortableDoc & { societyId: string };
type Application = ChequeApplicationInput;
type Actor = Awaited<ReturnType<typeof actorFor>>;

/** Cheques the register reads, newest first. */
const REGISTER_LIMIT = 1500;
/** Bank lines read to find cheques that look cleared. */
const PROPOSAL_LINE_LIMIT = 3000;
/** Numbers read per account for the next number and gaps. */
const NUMBER_SCAN_LIMIT = 2000;
const BACKFILL_PAGE = { batches: 40, claims: 100, bills: 40 } as const;

const nowISO = () => new Date().toISOString();
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function timelineWith(cheque: Row, kind: string, label: string, actorName?: string) {
  return [...((cheque.timeline ?? []) as Array<Record<string, unknown>>), { atISO: nowISO(), kind, label: label.slice(0, 300), ...(actorName ? { actorName } : {}) }].slice(-60);
}

function chequeLabel(cheque: Readonly<Record<string, unknown>>) {
  return `Cheque ${cheque.number} to ${cheque.payeeName}`;
}

/* ------------------------------------------------------------------ reads */

async function bankAccounts(ctx: PortableQueryCtx, societyId: string) {
  const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1000);
  return accounts.filter((account) => account.accountType === "Bank" && !account.archivedAtISO && !account.mergedIntoAccountId);
}

/** People who may be recorded as signers: officers and approvers under the approval rules, and the signing-authority register. */
async function signerOptions(ctx: PortableQueryCtx, societyId: string): Promise<ChequeSigner[]> {
  const [policy, users, authorities] = await Promise.all([
    loadApprovalPolicy(ctx, societyId),
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500),
    ctx.db.query("signingAuthorities").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(200),
  ]);
  const people = approverPeople(users, policy.officerTitlesByUser);
  const out: ChequeSigner[] = [];
  const seen = new Set<string>();
  for (const person of people) {
    const key = person.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: person.name, userId: person._id, ...(person.officerTitles.length ? { title: person.officerTitles.join(", ") } : {}) });
  }
  const today = await organizationDate(ctx, societyId);
  for (const authority of authorities) {
    if (authority.status && !["Active", "active", "current"].includes(String(authority.status))) continue;
    if (authority.endDate && String(authority.endDate) < today) continue;
    const name = String(authority.personName ?? "").trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, ...(authority.roleTitle ? { title: String(authority.roleTitle) } : {}) });
  }
  return out.sort((a, b) => Number(Boolean(b.title)) - Number(Boolean(a.title)) || a.name.localeCompare(b.name));
}

function paysLabel(cheque: Row): string {
  const apps = (cheque.applications ?? []) as Application[];
  if (!apps.length) return CHEQUE_PAYS_LABEL[cheque.pays as ChequePaysKind] ?? "Payment";
  if (apps.length === 1) return apps[0].label ?? CHEQUE_PAYS_LABEL[apps[0].kind] ?? "Payment";
  return `${apps.length} ${cheque.pays === "claim" ? "claims" : "payments"}: ${apps.map((app) => app.label).filter(Boolean).join(", ")}`.slice(0, 200);
}

function chequeView(cheque: Row, today: string, accountName: Map<string, string>, numberById: Map<string, string>) {
  const display = chequeDisplayStatus({ status: String(cheque.status), date: String(cheque.date) }, today);
  return {
    _id: String(cheque._id),
    number: String(cheque.number),
    numberValue: Number(cheque.numberValue),
    date: String(cheque.date),
    bankAccountId: String(cheque.bankAccountId),
    bankAccountName: accountName.get(String(cheque.bankAccountId)) ?? "Bank account",
    payeeName: String(cheque.payeeName),
    vendorId: cheque.vendorId as string | undefined,
    amountCents: Number(cheque.amountCents),
    currency: String(cheque.currency ?? "CAD"),
    memo: cheque.memo as string | undefined,
    pays: cheque.pays as ChequePaysKind,
    paysLabel: paysLabel(cheque),
    applications: ((cheque.applications ?? []) as Application[]).map((app) => ({ ...app })),
    signers: (cheque.signers ?? []) as ChequeSigner[],
    status: String(cheque.status) as "issued" | "cleared" | "void" | "stopped",
    displayStatus: display,
    statusLabel: CHEQUE_STATUS_LABEL[display],
    staleOn: staleOn(String(cheque.date)),
    clearedDate: cheque.clearedDate as string | undefined,
    clearedTransactionId: cheque.clearedTransactionId as string | undefined,
    clearedByName: cheque.clearedByName as string | undefined,
    voidDate: cheque.voidDate as string | undefined,
    voidReason: cheque.voidReason as string | undefined,
    voidedByName: cheque.voidedByName as string | undefined,
    reissuedAsNumber: cheque.reissuedAsId ? numberById.get(String(cheque.reissuedAsId)) : undefined,
    reissuedAsId: cheque.reissuedAsId as string | undefined,
    reissueOfNumber: cheque.reissueOfId ? numberById.get(String(cheque.reissueOfId)) : undefined,
    reissueOfId: cheque.reissueOfId as string | undefined,
    inBooks: Boolean((cheque.journalLineIds ?? []).length),
    // A hand-entered cheque's own entry, and the entry that reversed a void (a bill's or claim's payment shows on the bill or claim).
    postedEntryId: cheque.postedEntryId ? String(cheque.postedEntryId) : undefined,
    voidEntryId: cheque.voidEntryId ? String(cheque.voidEntryId) : undefined,
    source: String(cheque.source),
    timeline: (cheque.timeline ?? []) as Array<{ atISO: string; kind: string; label: string; actorName?: string }>,
    createdByName: cheque.createdByName as string | undefined,
    createdAtISO: String(cheque.createdAtISO),
  };
}

export type ChequeView = ReturnType<typeof chequeView>;

/** Withdrawals that look like an outstanding cheque clearing (number and account), with or without the same amount. */
async function clearingProposals(ctx: PortableQueryCtx, societyId: string, issued: readonly Row[], today: string) {
  if (!issued.length) return [];
  const earliest = issued.reduce((min, row) => (String(row.date) < min ? String(row.date) : min), today);
  const from = new Date(Date.parse(`${earliest}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const lines = await ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", from)).order("desc").take(PROPOSAL_LINE_LIMIT);
  const byKey = new Map<string, Row[]>();
  for (const cheque of issued) byKey.set(`${cheque.bankAccountId}:${cheque.numberValue}`, [...(byKey.get(`${cheque.bankAccountId}:${cheque.numberValue}`) ?? []), cheque]);
  const ledgerOf = new Map<string, string>();
  const out: Array<{ chequeId: string; transactionId: string; kind: "match" | "amount_differs"; date: string; description: string; bankCents: number }> = [];
  const usedLines = new Set<string>();
  for (const line of lines) {
    if (!(Number(line.amountCents) < 0) || (line.matchedKind && !["manual", ""].includes(String(line.matchedKind)))) continue;
    const found = chequeNumberFromText(line.description, line.method, line.memo);
    if (!found) continue;
    const accountId = String(line.accountId);
    if (!ledgerOf.has(accountId)) ledgerOf.set(accountId, await cashLedgerAccountId(ctx, societyId, accountId));
    for (const cheque of byKey.get(`${ledgerOf.get(accountId)}:${found.value}`) ?? []) {
      const proposal = proposeClearing({ _id: String(cheque._id), number: String(cheque.number), numberValue: Number(cheque.numberValue), amountCents: Number(cheque.amountCents), date: String(cheque.date), status: String(cheque.status) }, { _id: String(line._id), date: String(line.date), amountCents: Number(line.amountCents), description: line.description, method: line.method, memo: line.memo });
      if (!proposal || usedLines.has(String(line._id))) continue;
      usedLines.add(String(line._id));
      out.push({ chequeId: String(cheque._id), transactionId: String(line._id), kind: proposal.kind, date: String(line.date), description: String(line.description ?? ""), bankCents: -Number(line.amountCents) });
    }
  }
  return out;
}

/** Recorded numbers on an account (newest numbers first, bounded). */
async function accountNumbers(ctx: PortableQueryCtx, societyId: string, bankAccountId: string) {
  const rows = await ctx.db.query("cheques").withIndex("by_account_number", (q) => q.eq("bankAccountId", bankAccountId)).order("desc").take(NUMBER_SCAN_LIMIT);
  return rows.filter((row) => row.societyId === societyId).map((row) => ({ number: String(row.number), value: Number(row.numberValue) }));
}

export async function registerPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [today, canWrite, accounts, cheques, signers, state] = await Promise.all([
    organizationDate(ctx, societyId),
    holdsFinancePermission(ctx, societyId, "financials:write"),
    bankAccounts(ctx, societyId),
    ctx.db.query("cheques").withIndex("by_society_date", (q) => q.eq("societyId", societyId)).order("desc").take(REGISTER_LIMIT + 1),
    signerOptions(ctx, societyId),
    ctx.db.query("chequeRegisterState").withIndex("by_society", (q) => q.eq("societyId", societyId)).first(),
  ]);
  const shown = cheques.slice(0, REGISTER_LIMIT) as Row[];
  const accountName = new Map(accounts.map((account) => [String(account._id), String(account.name)]));
  for (const cheque of shown) {
    if (!accountName.has(String(cheque.bankAccountId))) {
      const account = await ctx.db.get(String(cheque.bankAccountId), "financialAccounts");
      if (account && account.societyId === societyId) accountName.set(String(account._id), String(account.name));
    }
  }
  const numberById = new Map(shown.map((row) => [String(row._id), String(row.number)]));
  const issued = (await ctx.db.query("cheques").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "issued")).take(500)) as Row[];
  const proposals = await clearingProposals(ctx, societyId, issued, today);
  const accountIds = [...new Set([...accounts.map((account) => String(account._id)), ...shown.map((row) => String(row.bankAccountId))])];
  const accountSummaries: Array<{ _id: string; name: string; nextNumber: string; numberWidth: number; chequeCount: number; gaps: ReturnType<typeof chequeGaps>["gaps"]; gapTotal: number; outstandingCount: number; outstandingCents: number }> = [];
  for (const accountId of accountIds) {
    const numbers = await accountNumbers(ctx, societyId, accountId);
    const outstanding = issued.filter((row) => String(row.bankAccountId) === accountId);
    if (!numbers.length && !accounts.some((account) => String(account._id) === accountId)) continue;
    const gaps = chequeGaps(numbers.map((row) => row.value));
    const width = numbers[0]?.number.length ?? 0;
    accountSummaries.push({
      _id: accountId,
      name: accountName.get(accountId) ?? "Bank account",
      nextNumber: nextChequeNumber(numbers),
      numberWidth: width,
      chequeCount: numbers.length,
      gaps: gaps.gaps,
      gapTotal: gaps.total,
      outstandingCount: outstanding.length,
      outstandingCents: outstanding.reduce((sum, row) => sum + Number(row.amountCents), 0),
    });
  }
  return {
    today,
    canWrite,
    cheques: shown.map((row) => chequeView(row, today, accountName, numberById)),
    truncated: cheques.length > REGISTER_LIMIT,
    accounts: accountSummaries,
    signerOptions: signers,
    proposals,
    backfill: state ? { phase: String(state.backfillPhase), created: Number(state.backfillCreated), scanned: Number(state.backfillScanned), skipped: Number(state.backfillSkipped), doneAtISO: state.backfillDoneAtISO as string | undefined } : null,
  };
}

/** The next cheque number on an account, and whether a typed one is free. */
export async function nextNumberPortable(ctx: PortableQueryCtx, { societyId, bankAccountId, number }: { societyId: string; bankAccountId: string; number?: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const account = await getOwned(ctx, "financialAccounts", bankAccountId, societyId);
  const numbers = await accountNumbers(ctx, societyId, String(account._id));
  const parsed = number ? parseChequeNumber(number) : null;
  const taken = parsed ? (await chequesByNumber(ctx, societyId, String(account._id), parsed.value))[0] : undefined;
  return {
    nextNumber: nextChequeNumber(numbers),
    taken: taken ? { number: String(taken.number), payeeName: String(taken.payeeName), date: String(taken.date) } : null,
  };
}

/** The transaction panel: the cheque this withdrawal cleared, or the outstanding cheque it looks like. */
export async function forTransactionPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  await requireFinancePermission(ctx, txn.societyId, "financials:read");
  const canWrite = await holdsFinancePermission(ctx, txn.societyId, "financials:write");
  const cleared = await ctx.db.query("cheques").withIndex("by_cleared_transaction", (q) => q.eq("clearedTransactionId", txn._id)).first();
  if (cleared && cleared.societyId === txn.societyId) {
    return { canWrite, cleared: { _id: String(cleared._id), number: String(cleared.number), payeeName: String(cleared.payeeName), amountCents: Number(cleared.amountCents), source: String(cleared.source) }, proposal: null };
  }
  if (!(Number(txn.amountCents) < 0) || (txn.matchedKind && !["manual", ""].includes(String(txn.matchedKind)))) return { canWrite, cleared: null, proposal: null };
  const found = chequeNumberFromText(txn.description, txn.method, txn.memo);
  if (!found) return { canWrite, cleared: null, proposal: null };
  const ledgerId = await cashLedgerAccountId(ctx, txn.societyId, String(txn.accountId));
  for (const cheque of await chequesByNumber(ctx, txn.societyId, ledgerId, found.value)) {
    const proposal = proposeClearing({ _id: String(cheque._id), number: String(cheque.number), numberValue: Number(cheque.numberValue), amountCents: Number(cheque.amountCents), date: String(cheque.date), status: String(cheque.status) }, { _id: String(txn._id), date: String(txn.date), amountCents: Number(txn.amountCents), description: txn.description, method: txn.method, memo: txn.memo });
    if (proposal) return { canWrite, cleared: null, proposal: { kind: proposal.kind, chequeId: String(cheque._id), number: String(cheque.number), payeeName: String(cheque.payeeName), date: String(cheque.date), amountCents: Number(cheque.amountCents) } };
  }
  return { canWrite, cleared: null, proposal: null };
}

/**
 * Issued cheques on one ledger account by their bank-side journal line: a
 * statement's outstanding payments link each cheque to its register row.
 */
export async function outstandingForAccountPortable(ctx: PortableQueryCtx, { societyId, bankAccountId }: { societyId: string; bankAccountId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const account = await getOwned(ctx, "financialAccounts", bankAccountId, societyId);
  const ledgerId = await cashLedgerAccountId(ctx, societyId, String(account._id));
  const issued = await ctx.db.query("cheques").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "issued")).take(1000);
  const out: Array<{ journalLineId: string; chequeId: string; number: string; payeeName: string }> = [];
  for (const cheque of issued) {
    if (String(cheque.bankAccountId) !== ledgerId) continue;
    for (const lineId of (cheque.journalLineIds ?? []) as string[]) out.push({ journalLineId: String(lineId), chequeId: String(cheque._id), number: String(cheque.number), payeeName: String(cheque.payeeName) });
  }
  return out;
}

/**
 * What a cheque entered by hand can pay: approved unpaid bills, approved
 * claims, payouts still owed, and the accounts it can be charged to (bounded
 * reads by status).
 */
export async function payOptionsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [approved, scheduled, claims, payouts, accounts, vendors] = await Promise.all([
    ctx.db.query("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "approved")).order("desc").take(300),
    ctx.db.query("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "scheduled")).order("desc").take(100),
    ctx.db.query("expenseReports").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "Approved")).order("desc").take(200),
    ctx.db.query("payableItems").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(300),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1000),
    ctx.db.query("accountingCounterparties").withIndex("by_society_kind", (q) => q.eq("societyId", societyId).eq("kind", "vendor")).take(500),
  ]);
  const bills = [...approved, ...scheduled]
    .filter((bill) => !(bill.provider && bill.externalId && !bill.journalEntryId))
    .map((bill) => ({ _id: String(bill._id), vendorId: bill.vendorId as string | undefined, vendorName: String(bill.vendorName ?? "Vendor"), billNumber: bill.billNumber as string | undefined, dueDate: String(bill.dueDate), balanceCents: billTotalCents(bill.lines) - billPaidCents(bill.payments), currency: String(bill.currency ?? "CAD") }))
    .filter((bill) => bill.balanceCents > 0);
  return {
    bills,
    claims: claims.filter((claim) => !claim.journalEntryId).map((claim) => ({ _id: String(claim._id), title: String(claim.title), claimantName: String(claim.claimantName), amountCents: Math.abs(Number(claim.amountCents ?? 0)), currency: String(claim.currency ?? "CAD") })),
    payouts: payouts.filter((item) => item.sourceStatus === "owed").map((item) => ({ _id: String(item._id), payeeName: String(item.payeeName), description: String(item.description), amountCents: Number(item.amountCents), currency: String(item.currency ?? "CAD") })),
    // Expense accounts first (what a cheque is usually for), then the balance-sheet accounts.
    expenseAccounts: accounts.filter((account) => !account.archivedAtISO && ["Expense", "Liability", "Asset", "Equity"].includes(String(account.accountType))).sort((a, b) => Number(b.accountType === "Expense") - Number(a.accountType === "Expense") || String(a.code ?? a.name).localeCompare(String(b.code ?? b.name))).map((account) => ({ _id: String(account._id), name: String(account.name), code: account.code as string | undefined, accountType: String(account.accountType) })),
    vendors: vendors.map((vendor) => ({ _id: String(vendor._id), name: String(vendor.name) })),
  };
}

/* -------------------------------------------------------------- hand entry */

export type ChequeTarget =
  | { kind: "bill"; bills: Array<{ billId: string; amountCents: number }> }
  | { kind: "claim"; expenseReportId: string; expenseAccountId: string }
  | { kind: "other"; accountId: string }
  | { kind: "payout"; payableItemId: string; accountId: string };

type IssueInput = {
  societyId: string;
  bankAccountId: string;
  number: string;
  date: string;
  payeeName?: string;
  amountCents?: number;
  memo?: string;
  target: ChequeTarget;
  signers?: ReadonlyArray<Partial<ChequeSigner>>;
  reissueOfId?: string;
  vendorId?: string;
};

/** Write a cheque that pays its target: a bill payment, a claim reimbursement, or the register's own entry. Returns the cheque id. */
async function issueCheque(ctx: PortableMutationCtx, input: IssueInput, actor: Actor): Promise<string> {
  const { societyId } = input;
  const account = await getOwned(ctx, "financialAccounts", input.bankAccountId, societyId);
  if (account.accountType !== "Bank") throw new Error("Choose the bank account the cheque is drawn on.");
  if (!isCalendarDate(input.date)) throw new Error("Choose the cheque's date.");
  const number = (await assertChequeNumberFree(ctx, societyId, String(account._id), input.number)).number;
  const signers = cleanSigners(input.signers);
  const memo = input.memo?.trim().slice(0, 300) || undefined;
  let chequeId: string | null = null;
  if (input.target.kind === "bill") {
    const bills = input.target.bills.slice(0, 20);
    if (!bills.length) throw new Error("Choose the bill this cheque pays.");
    const owned = await Promise.all(bills.map((row) => getOwned(ctx, "bills", row.billId, societyId)));
    if (new Set(owned.map((bill) => String(bill.vendorId ?? bill.vendorName ?? ""))).size > 1) throw new Error("One cheque pays one payee. Choose bills of one vendor.");
    const paid: Array<{ bill: Row; key: string; amountCents: number }> = [];
    for (const [index, row] of bills.entries()) {
      const result = await recordBillPayment(ctx, { id: row.billId, date: input.date, amountCents: row.amountCents, method: "cheque", reference: number, cashAccountId: String(account._id), registerCheque: false, note: memo });
      paid.push({ bill: owned[index] as Row, key: result.key, amountCents: row.amountCents });
    }
    const entryIds: string[] = [];
    for (const row of paid) {
      const fresh = await getOwned(ctx, "bills", row.bill._id, societyId);
      const payment = ((fresh.payments ?? []) as Array<{ key: string; journalEntryId?: string }>).find((entry) => entry.key === row.key);
      if (payment?.journalEntryId) entryIds.push(payment.journalEntryId);
    }
    const first = paid[0].bill;
    chequeId = await registerCheque(ctx, {
      societyId, bankAccountId: String(account._id), number, date: input.date,
      payeeName: input.payeeName?.trim() || String(first.vendorName ?? "Vendor"),
      ...(first.vendorId ? { vendorId: String(first.vendorId) } : {}),
      amountCents: paid.reduce((sum, row) => sum + row.amountCents, 0), currency: String(first.currency ?? account.currency ?? "CAD"), memo,
      pays: "bill",
      applications: paid.map((row) => ({ kind: "bill" as const, billId: row.bill._id, paymentKey: row.key, amountCents: row.amountCents, label: [row.bill.vendorName, row.bill.billNumber ? `bill ${row.bill.billNumber}` : null].filter(Boolean).join(" ") || "Bill" })),
      journalEntryIds: entryIds, source: "manual", sourceKey: billPaymentChequeKey(first._id, paid[0].key), signers, reissueOfId: input.reissueOfId, actor,
    });
  } else if (input.target.kind === "claim") {
    const claim = await getOwned(ctx, "expenseReports", input.target.expenseReportId, societyId);
    if (claim.status !== "Approved") throw new Error(`${claim.claimantName}'s claim isn't approved and unpaid.`);
    await getOwned(ctx, "financialAccounts", input.target.expenseAccountId, societyId);
    await setClaimStatus(ctx, { id: String(claim._id), status: "Paid", paymentReference: number, paymentMethod: "cheque", registerCheque: false, expenseAccountId: input.target.expenseAccountId, bankAccountId: String(account._id) });
    const paidClaim = await getOwned(ctx, "expenseReports", String(claim._id), societyId);
    const amount = Math.abs(Number(claim.amountCents ?? 0));
    chequeId = await registerCheque(ctx, {
      societyId, bankAccountId: String(account._id), number, date: input.date,
      payeeName: String(claim.claimantName), ...(claim.claimantUserId ? { claimantUserId: String(claim.claimantUserId) } : {}),
      amountCents: amount, currency: String(claim.currency ?? "CAD"), memo, pays: "claim",
      applications: [{ kind: "claim", expenseReportId: String(claim._id), accountId: input.target.expenseAccountId, amountCents: amount, label: `${claim.title} · ${claim.claimantName}` }],
      journalEntryIds: paidClaim.journalEntryId ? [String(paidClaim.journalEntryId)] : [],
      source: "manual", sourceKey: claimChequeKey(String(claim._id), String(paidClaim.paidAtISO ?? nowISO())), signers, reissueOfId: input.reissueOfId, actor,
    });
  } else {
    const target = input.target;
    const charged = await getOwned(ctx, "financialAccounts", target.accountId, societyId);
    if (String(charged._id) === String(account._id)) throw new Error("Choose the account the cheque is for, not the bank account it is drawn on.");
    const amountCents = Math.round(Number(input.amountCents));
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("Enter the cheque's amount.");
    const payeeName = input.payeeName?.trim();
    if (!payeeName) throw new Error("Enter who the cheque is payable to.");
    // What it pays reads as the account it is charged to; the memo stays the memo.
    let label = String(charged.name);
    let payableItemId: string | undefined;
    if (target.kind === "payout") {
      const item = await getOwned(ctx, "payableItems", target.payableItemId, societyId);
      payableItemId = String(item._id);
      label = `${item.payeeName} · ${item.description}`.slice(0, 200);
    }
    if (input.vendorId) await getOwned(ctx, "accountingCounterparties", input.vendorId, societyId);
    const key = `manual:${randomKey("chq")}`;
    const { entryId } = await postJournalOnce(ctx, {
      societyId, source: "cheque", key: `cheque:${key}`, date: input.date,
      memo: `Cheque ${number} to ${payeeName}${memo ? `: ${memo}` : ""}`.slice(0, 200),
      lines: [
        { accountId: String(charged._id), side: "debit", amountCents, description: (memo ?? `Cheque ${number} to ${payeeName}`).slice(0, 200) },
        { accountId: String(account._id), side: "credit", amountCents, description: `Cheque ${number}` },
      ],
      ...(input.vendorId ? { counterpartyId: input.vendorId } : {}),
      ...(actor.id ? { createdByUserId: actor.id } : {}),
    });
    chequeId = await registerCheque(ctx, {
      societyId, bankAccountId: String(account._id), number, date: input.date, payeeName,
      ...(input.vendorId ? { vendorId: input.vendorId } : {}),
      amountCents, currency: String(account.currency ?? "CAD"), memo, pays: target.kind,
      applications: [{ kind: target.kind, accountId: String(charged._id), ...(payableItemId ? { payableItemId } : {}), amountCents, label }],
      journalEntryIds: [entryId], postedEntryId: entryId, source: "manual", sourceKey: key, signers, reissueOfId: input.reissueOfId, actor,
    });
  }
  if (!chequeId) throw new Error("The cheque couldn't be recorded.");
  return chequeId;
}

export async function createPortable(ctx: PortableMutationCtx, args: {
  societyId: string;
  bankAccountId: string;
  number: string;
  date: string;
  pays: string;
  billIds?: string[];
  expenseReportId?: string;
  expenseAccountId?: string;
  accountId?: string;
  payableItemId?: string;
  vendorId?: string;
  payeeName?: string;
  amountCents?: number;
  memo?: string;
  signers?: Array<{ name: string; userId?: string; title?: string }>;
}) {
  await requireFinancePermission(ctx, args.societyId, "financials:write");
  const actor = await actorFor(ctx, args.societyId);
  let target: ChequeTarget;
  if (args.pays === "bill") {
    const ids = [...new Set(args.billIds ?? [])].slice(0, 20);
    const bills: Array<{ billId: string; amountCents: number }> = [];
    for (const id of ids) {
      const bill = await getOwned(ctx, "bills", id, args.societyId);
      const balance = billTotalCents(bill.lines) - billPaidCents(bill.payments);
      if (balance <= 0) throw new Error(`${bill.vendorName ?? "A bill"} has nothing left to pay.`);
      bills.push({ billId: String(bill._id), amountCents: balance });
    }
    target = { kind: "bill", bills };
  } else if (args.pays === "claim") {
    if (!args.expenseReportId) throw new Error("Choose the claim this cheque reimburses.");
    if (!args.expenseAccountId) throw new Error("Choose the expense account for the claim.");
    target = { kind: "claim", expenseReportId: args.expenseReportId, expenseAccountId: args.expenseAccountId };
  } else if (args.pays === "payout") {
    if (!args.payableItemId) throw new Error("Choose the payout this cheque pays.");
    if (!args.accountId) throw new Error("Choose the account the payout is charged to.");
    target = { kind: "payout", payableItemId: args.payableItemId, accountId: args.accountId };
  } else if (args.pays === "other") {
    if (!args.accountId) throw new Error("Choose the account the cheque is for.");
    target = { kind: "other", accountId: args.accountId };
  } else {
    throw new Error("Choose what the cheque pays.");
  }
  return issueCheque(ctx, { ...args, target }, actor);
}

export async function updatePortable(ctx: PortableMutationCtx, { id, signers, memo }: { id: string; signers?: Array<{ name: string; userId?: string; title?: string }>; memo?: string }) {
  const cheque = await requireOwnedRow<Row>(ctx, "cheques", id);
  await requireFinancePermission(ctx, cheque.societyId, "financials:write");
  const actor = await actorFor(ctx, cheque.societyId);
  const patch: Record<string, unknown> = { updatedAtISO: nowISO() };
  const labels: string[] = [];
  if (signers !== undefined) {
    const clean = cleanSigners(signers);
    for (const signer of clean) if (signer.userId) await getOwned(ctx, "users", signer.userId, cheque.societyId);
    patch.signers = clean;
    labels.push(clean.length ? `Signed by ${clean.map((row) => row.name).join(" and ")}` : "Signers cleared");
  }
  if (memo !== undefined) {
    patch.memo = memo.trim().slice(0, 300) || undefined;
    labels.push("Memo changed");
  }
  patch.timeline = timelineWith(cheque, "edited", labels.join(" · ") || "Edited", actor.name);
  await ctx.db.patch(cheque._id, patch);
  return null;
}

/* ------------------------------------------------------- void and reissue */

/** Reopen what a cheque paid, like a returned payment, dated `date`. */
async function reopenTargets(ctx: PortableMutationCtx, cheque: Row, date: string, reason: string, actor: Actor) {
  const societyId = cheque.societyId;
  const why = `Cheque ${cheque.number} ${reason}`.slice(0, 500);
  for (const app of (cheque.applications ?? []) as Application[]) {
    if (app.kind === "batch_item" && app.batchId && app.itemKey) {
      const batch = await getOwned(ctx, "paymentBatches", app.batchId, societyId);
      const item = ((batch.items ?? []) as Array<{ key: string; status: string }>).find((row) => row.key === app.itemKey);
      if (item?.status === "paid") await markItemReturnedPortable(ctx, { id: app.batchId, itemKey: app.itemKey, reason: why, date, keepBankDetails: true });
    } else if (app.kind === "bill" && app.billId && app.paymentKey) {
      const bill = await getOwned(ctx, "bills", app.billId, societyId);
      const payment = ((bill.payments ?? []) as Array<{ key: string; reversedDate?: string }>).find((row) => row.key === app.paymentKey);
      if (payment && !payment.reversedDate) await reverseBillPayment(ctx, { id: app.billId, paymentKey: app.paymentKey, date, reason: why });
    } else if (app.kind === "claim" && app.expenseReportId) {
      const claim = await getOwned(ctx, "expenseReports", app.expenseReportId, societyId);
      if (claim.status === "Paid") await reopenReturnedClaim(ctx, societyId, app.expenseReportId, date, why, actor);
    }
  }
  if (cheque.postedEntryId) {
    const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(cheque.postedEntryId))).take(20);
    if (lines.length) {
      const { entryId } = await postJournalOnce(ctx, {
        societyId, source: "cheque_void", key: `cheque:${cheque._id}:void`, date,
        memo: `${chequeLabel(cheque)} ${reason}`.slice(0, 200),
        lines: lines.map((line) => ({ accountId: String(line.accountId), side: line.side === "debit" ? "credit" as const : "debit" as const, amountCents: Number(line.amountCents), description: `Void: ${String(line.description ?? "")}`.slice(0, 200) })),
        ...(actor.id ? { createdByUserId: actor.id } : {}),
      });
      return entryId;
    }
  }
  return undefined;
}

/** What a reissued cheque pays: the same bills, claim or account, now reopened. */
function reissueTarget(cheque: Row): ChequeTarget {
  const apps = (cheque.applications ?? []) as Application[];
  const bills = apps.filter((app) => app.billId).map((app) => ({ billId: String(app.billId), amountCents: app.amountCents }));
  if (bills.length) return { kind: "bill", bills };
  const claim = apps.find((app) => app.expenseReportId);
  if (claim) {
    if (!claim.accountId) throw new Error("This claim's expense account isn't known. Pay the claim again from Approvals.");
    return { kind: "claim", expenseReportId: String(claim.expenseReportId), expenseAccountId: claim.accountId };
  }
  const own = apps[0];
  if (own?.payableItemId && own.accountId) return { kind: "payout", payableItemId: own.payableItemId, accountId: own.accountId };
  if (own?.accountId) return { kind: "other", accountId: own.accountId };
  throw new Error("This cheque can't be reissued here. Record the new payment from the bill or claim.");
}

async function endCheque(ctx: PortableMutationCtx, args: { id: string; reason: string; date?: string; reissue?: { number: string; date: string } }, action: "void" | "stop") {
  const cheque = await requireOwnedRow<Row>(ctx, "cheques", args.id);
  const societyId = cheque.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  const problem = voidProblem({ status: String(cheque.status) }, action);
  if (problem) throw new Error(problem);
  const reason = args.reason.trim().slice(0, 500);
  if (!reason) throw new Error(action === "void" ? "Say why the cheque is void." : "Say why payment was stopped.");
  const today = await organizationDate(ctx, societyId);
  const date = args.date ?? today;
  if (!isCalendarDate(date) || date > today) throw new Error("Choose today or an earlier date.");
  if (date < String(cheque.date)) throw new Error(`Choose a date on or after the cheque's date (${cheque.date}).`);
  const actor = await actorFor(ctx, societyId);
  const at = nowISO();
  const status = action === "void" ? "void" : "stopped";
  // The status is set first, so the payment reversals below don't void it a second time.
  await ctx.db.patch(cheque._id, { status, voidDate: date, voidReason: reason, voidedAtISO: at, voidedByName: actor.name, updatedAtISO: at });
  const voidEntryId = await reopenTargets(ctx, { ...cheque, status }, date, action === "void" ? `void: ${reason}` : `stopped: ${reason}`, actor);
  let reissuedAsId: string | undefined;
  if (args.reissue) {
    reissuedAsId = await issueCheque(ctx, {
      societyId, bankAccountId: String(cheque.bankAccountId), number: args.reissue.number, date: args.reissue.date,
      payeeName: String(cheque.payeeName), amountCents: Number(cheque.amountCents), memo: cheque.memo as string | undefined,
      target: reissueTarget(cheque), reissueOfId: String(cheque._id), ...(cheque.vendorId ? { vendorId: String(cheque.vendorId) } : {}),
    }, actor);
  }
  const fresh = await getOwned<Row>(ctx, "cheques", String(cheque._id), societyId);
  await ctx.db.patch(cheque._id, {
    ...(voidEntryId ? { voidEntryId } : {}),
    ...(reissuedAsId ? { reissuedAsId } : {}),
    timeline: timelineWith(fresh, status, `${action === "void" ? "Void" : "Payment stopped"}: ${reason}${reissuedAsId ? ` · reissued as cheque ${args.reissue?.number}` : ""}`, actor.name),
  });
  await ctx.db.insert("activity", {
    societyId, actor: actor.name, entityType: "cheques", subjectId: String(cheque._id), entityId: String(cheque._id),
    action: action === "void" ? "cheque-voided" : "cheque-stopped",
    summary: `${action === "void" ? "Voided" : "Stopped payment on"} ${chequeLabel(cheque)} for ${money(Number(cheque.amountCents))} (${date}): ${reason}${reissuedAsId ? `. Reissued as cheque ${args.reissue?.number}.` : ""}`.slice(0, 500),
    createdAtISO: at,
  });
  return reissuedAsId ?? null;
}

export async function voidPortable(ctx: PortableMutationCtx, args: { id: string; reason: string; date?: string; reissueNumber?: string; reissueDate?: string }) {
  return endCheque(ctx, { id: args.id, reason: args.reason, date: args.date, ...(args.reissueNumber ? { reissue: { number: args.reissueNumber, date: args.reissueDate ?? args.date ?? "" } } : {}) }, "void");
}

export async function stopPortable(ctx: PortableMutationCtx, args: { id: string; reason: string; date?: string }) {
  return endCheque(ctx, args, "stop");
}

/* ------------------------------------------------------------- clearing */

async function clearOne(ctx: PortableMutationCtx, cheque: Row, transactionId: string, actor: Actor) {
  const societyId = cheque.societyId;
  if (cheque.status === "cleared" && String(cheque.clearedTransactionId) === transactionId) return;
  if (cheque.status !== "issued") throw new Error(`Cheque ${cheque.number} is ${CHEQUE_STATUS_LABEL[chequeDisplayStatus({ status: String(cheque.status), date: String(cheque.date) }, "0000-01-01")].toLowerCase()}, not outstanding.`);
  const txn = await getOwned<Row>(ctx, "financialTransactions", transactionId, societyId);
  if (!(Number(txn.amountCents) < 0)) throw new Error("A cheque clears against a withdrawal.");
  if (-Number(txn.amountCents) !== Number(cheque.amountCents)) {
    throw new Error(`The withdrawal is ${money(-Number(txn.amountCents))} but cheque ${cheque.number} is for ${money(Number(cheque.amountCents))}. Check the cheque and the bank line; they aren't matched automatically.`);
  }
  const ledgerId = await cashLedgerAccountId(ctx, societyId, String(txn.accountId));
  if (ledgerId !== String(cheque.bankAccountId)) throw new Error("That withdrawal is from another bank account than the cheque.");
  if (txn.matchedKind && !["manual", ""].includes(String(txn.matchedKind))) throw new Error("That bank line is already matched to something else.");
  const linked = await ctx.db.query("journalLines").withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", transactionId)).take(20);
  for (const line of linked) {
    const entry = await ctx.db.get(String(line.journalEntryId), "journalEntries");
    if (entry && entry.status === "posted") throw new Error("That bank line is already in the books (it has its own category). Undo its category first, then clear the cheque against it.");
  }
  const lines = ((cheque.journalLineIds ?? []) as string[]).length ? await Promise.all(((cheque.journalLineIds ?? []) as string[]).map((lineId) => getOwned(ctx, "journalLines", lineId, societyId))) : [];
  const at = nowISO();
  const note = `Cheque ${cheque.number} to ${cheque.payeeName}`.slice(0, 200);
  if (lines.length) {
    const entries = new Map<string, Row>();
    for (const line of lines) {
      if (line.financialTransactionId) throw new Error(`Cheque ${cheque.number}'s entry is already matched to a bank line.`);
      const entry = await getOwned<Row>(ctx, "journalEntries", String(line.journalEntryId), societyId);
      if (entry.status !== "posted") throw new Error(`Cheque ${cheque.number}'s payment entry isn't posted any more.`);
      entries.set(String(entry._id), entry);
    }
    // Only the link between the bank line and the cheque's lines changes: never a date, account or amount.
    for (const line of lines) await ctx.db.patch(String(line._id), { financialTransactionId: transactionId, updatedAtISO: at });
    await ctx.db.patch(transactionId, {
      reconciledAtISO: txn.reconciledAtISO ?? at,
      reconciledByName: txn.reconciledByName ?? actor.name,
      matchedKind: "journal",
      matchedId: [...entries.keys()][0],
      reconciliationNote: note,
    });
    for (const entry of entries.values()) {
      await recordLedgerChange(ctx, societyId, {
        recordTable: "journalEntries", recordId: String(entry._id), recordLabel: String(entry.memo ?? note).slice(0, 120), action: "edited",
        summary: `Matched the bank line of ${txn.date} to ${note}`, ledgerDates: [String(entry.date), String(txn.date)],
        before: { journalLineIds: lines.filter((line) => String(line.journalEntryId) === String(entry._id)).map((line) => String(line._id)), financialTransactionId: null },
        after: { journalLineIds: lines.filter((line) => String(line.journalEntryId) === String(entry._id)).map((line) => String(line._id)), financialTransactionId: transactionId },
      });
    }
  } else {
    // A claim reimbursement recorded without posting: the line is matched to the claim, as "Match to…" does.
    const claim = ((cheque.applications ?? []) as Application[]).find((app) => app.expenseReportId);
    if (!claim || ((cheque.applications ?? []) as Application[]).length > 1) throw new Error(`Cheque ${cheque.number}'s payment isn't in the books, so it can't clear here. Match the bank line from its transaction instead.`);
    await ctx.db.patch(transactionId, { matchedKind: "claim", matchedId: String(claim.expenseReportId), matchAllocations: [{ kind: "claim", id: String(claim.expenseReportId), amountCents: Number(cheque.amountCents) }], reconciliationNote: note });
  }
  await flagChangedPeriods(ctx, String(txn.accountId), String(txn.date));
  const fresh = await getOwned<Row>(ctx, "cheques", String(cheque._id), societyId);
  await ctx.db.patch(cheque._id, { status: "cleared", clearedTransactionId: transactionId, clearedDate: String(txn.date), clearedAtISO: at, clearedByName: actor.name, updatedAtISO: at, timeline: timelineWith(fresh, "cleared", `Cleared the bank on ${txn.date}`, actor.name) });
}

export async function clearPortable(ctx: PortableMutationCtx, { id, financialTransactionId }: { id: string; financialTransactionId: string }) {
  const cheque = await requireOwnedRow<Row>(ctx, "cheques", id);
  await requireFinancePermission(ctx, cheque.societyId, "financials:write");
  await clearOne(ctx, cheque, financialTransactionId, await actorFor(ctx, cheque.societyId));
  return null;
}

/** "Clear all": each pair must still match by number, account and amount. */
export async function clearManyPortable(ctx: PortableMutationCtx, { societyId, pairs }: { societyId: string; pairs: Array<{ chequeId: string; financialTransactionId: string }> }) {
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (pairs.length > 50) throw new Error("Clear at most 50 cheques at a time.");
  const actor = await actorFor(ctx, societyId);
  let cleared = 0;
  for (const pair of pairs) {
    const cheque = await getOwned<Row>(ctx, "cheques", pair.chequeId, societyId);
    const txn = await getOwned<Row>(ctx, "financialTransactions", pair.financialTransactionId, societyId);
    const found = chequeNumberFromText(txn.description, txn.method, txn.memo);
    if (!found || found.value !== Number(cheque.numberValue)) throw new Error(`The bank line for cheque ${cheque.number} doesn't carry its number.`);
    await clearOne(ctx, cheque, String(txn._id), actor);
    cleared += 1;
  }
  return { cleared };
}

export async function unclearPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const cheque = await requireOwnedRow<Row>(ctx, "cheques", id);
  const societyId = cheque.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (cheque.status !== "cleared" || !cheque.clearedTransactionId) return null;
  const txn = await getOwned<Row>(ctx, "financialTransactions", String(cheque.clearedTransactionId), societyId);
  const lineIds = new Set(((cheque.journalLineIds ?? []) as string[]).map(String));
  const entryIds = new Set<string>();
  if (txn.matchedKind === "journal") {
    for (const lineId of lineIds) {
      const line = await getOwned(ctx, "journalLines", lineId, societyId);
      entryIds.add(String(line.journalEntryId));
    }
    if (!entryIds.has(String(txn.matchedId))) throw new Error("That bank line was matched again since; unmatch it from reconciliation.");
    for (const lineId of lineIds) await ctx.db.patch(lineId, { financialTransactionId: undefined, updatedAtISO: nowISO() });
    await ctx.db.patch(String(txn._id), { reconciledAtISO: undefined, reconciledByName: undefined, matchedKind: undefined, matchedId: undefined, reconciliationNote: undefined });
  } else if (txn.matchedKind === "claim" && ((cheque.applications ?? []) as Application[]).some((app) => app.expenseReportId === txn.matchedId)) {
    await ctx.db.patch(String(txn._id), { matchedKind: undefined, matchedId: undefined, matchAllocations: undefined, reconciliationNote: undefined });
  } else if (txn.matchedKind) {
    throw new Error("This cheque was recorded from the withdrawal that paid it. Remove the payment on the bill or claim to undo it.");
  }
  await flagChangedPeriods(ctx, String(txn.accountId), String(txn.date));
  const actor = await actorFor(ctx, societyId);
  await ctx.db.patch(cheque._id, { status: "issued", clearedTransactionId: undefined, clearedDate: undefined, clearedAtISO: undefined, clearedByName: undefined, updatedAtISO: nowISO(), timeline: timelineWith(cheque, "uncleared", "Clearing undone: outstanding again", actor.name) });
  return null;
}

/* --------------------------------------------------------------- backfill */

async function stateRow(ctx: PortableMutationCtx, societyId: string): Promise<Row> {
  const existing = await ctx.db.query("chequeRegisterState").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  if (existing) return existing as Row;
  const doc = { societyId, backfillPhase: "batches", backfillScanned: 0, backfillCreated: 0, backfillSkipped: 0, backfillStartedAtISO: nowISO(), updatedAtISO: nowISO() };
  const id = await ctx.db.insert("chequeRegisterState", doc);
  return { _id: id, ...doc };
}

const BACKFILL_ACTOR = { name: "Brought in from earlier payments" };

/**
 * One step of bringing earlier cheque payments into the register: payment
 * runs first (so their cheques know the run), then claims, then bills. Each
 * step reads one page, records each payment's cheque under the payment's key
 * (so a repeated step adds nothing), skips a number already used on the
 * account, and never changes the payment or the books.
 */
export async function backfillStep(ctx: PortableMutationCtx, societyId: string) {
  const state = await stateRow(ctx, societyId);
  const phase = String(state.backfillPhase);
  if (phase === "done") return { phase, done: true, created: Number(state.backfillCreated), scanned: Number(state.backfillScanned), skipped: Number(state.backfillSkipped) };
  let created = 0;
  let skipped = 0;
  let scanned = 0;
  let page: { page: PortableDoc[]; isDone: boolean; continueCursor: string };
  const cursor = (state.backfillCursor as string | undefined) ?? null;
  const record = async (input: Parameters<typeof registerCheque>[1]) => {
    if (await chequeForSource(ctx, societyId, input.sourceKey)) return;
    const id = await registerCheque(ctx, { ...input, skipDuplicate: true, actor: BACKFILL_ACTOR });
    if (id) created += 1;
    else skipped += 1;
  };
  if (phase === "batches") {
    page = await ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).paginate({ numItems: BACKFILL_PAGE.batches, cursor });
    for (const batch of page.page) {
      scanned += 1;
      if (batch.format !== "manual" || !["sent", "matched"].includes(String(batch.status)) || !batch.fundingAccountId) continue;
      const groups = new Map<string, Array<Record<string, any>>>();
      for (const item of (batch.items ?? []) as Array<Record<string, any>>) {
        if (item.method !== "cheque" || !["paid", "returned"].includes(String(item.status)) || !parseChequeNumber(item.paymentReference)) continue;
        groups.set(String(item.paymentReference), [...(groups.get(String(item.paymentReference)) ?? []), item]);
      }
      for (const [number, items] of groups) {
        const apps: Application[] = [];
        const entryIds: string[] = [];
        let sourceKey = "";
        for (const item of items) {
          if (item.kind === "bill" && item.billId && item.billPaymentKey) {
            const bill = await ctx.db.get(String(item.billId), "bills");
            const payment = bill && bill.societyId === societyId ? ((bill.payments ?? []) as Array<Record<string, any>>).find((row) => row.key === item.billPaymentKey) : undefined;
            if (payment?.journalEntryId) entryIds.push(String(payment.journalEntryId));
            sourceKey ||= billPaymentChequeKey(String(item.billId), String(item.billPaymentKey));
            apps.push({ kind: "batch_item", batchId: String(batch._id), itemKey: String(item.key), billId: String(item.billId), paymentKey: String(item.billPaymentKey), amountCents: Number(item.amountCents), label: `${item.payeeName} · ${item.reference}` });
          } else if (item.kind === "expense_claim" && item.expenseReportId) {
            const claim = await ctx.db.get(String(item.expenseReportId), "expenseReports");
            if (claim?.journalEntryId && claim.status === "Paid") entryIds.push(String(claim.journalEntryId));
            sourceKey ||= claimChequeKey(String(item.expenseReportId), String(claim?.paidAtISO ?? batch.sentAtISO ?? ""));
            apps.push({ kind: "batch_item", batchId: String(batch._id), itemKey: String(item.key), expenseReportId: String(item.expenseReportId), ...(item.expenseAccountId ? { accountId: String(item.expenseAccountId) } : {}), amountCents: Number(item.amountCents), label: `${item.payeeName} · ${item.reference}` });
          }
        }
        if (!apps.length || !sourceKey) continue;
        const returned = items.every((item) => item.status === "returned");
        await record({
          societyId, bankAccountId: String(batch.fundingAccountId), number, date: String(batch.sentAtISO ?? batch.paymentDate).slice(0, 10),
          payeeName: String(items[0].payeeName), ...(items[0].payeeId ? { payeeId: String(items[0].payeeId) } : {}),
          amountCents: apps.reduce((sum, app) => sum + app.amountCents, 0), currency: String(batch.currency ?? "CAD"), memo: `Payment run ${batch.number}`,
          pays: "batch_item", applications: apps, journalEntryIds: returned ? [] : entryIds, source: "backfill", sourceKey,
          ...(returned ? { initialVoid: { date: String(items[0].returnedDate ?? batch.paymentDate), reason: String(items[0].returnReason ?? "Payment came back") } } : {}),
        });
      }
    }
  } else if (phase === "claims") {
    page = await ctx.db.query("expenseReports").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "Paid")).paginate({ numItems: BACKFILL_PAGE.claims, cursor });
    for (const claim of page.page) {
      scanned += 1;
      const number = claim.paymentMethod === "cheque" ? chequeNumberFromReference(claim.paymentReference) : chequeNumberFromText(claim.paymentReference);
      if (!number || !claim.journalEntryId) continue;
      const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(claim.journalEntryId))).take(10);
      const bankLine = lines.find((line) => line.side === "credit");
      if (!bankLine) continue;
      const entry = await ctx.db.get(String(claim.journalEntryId), "journalEntries");
      const amount = Math.abs(Number(claim.amountCents ?? 0));
      const expenseLine = lines.find((line) => line.side === "debit");
      await record({
        societyId, bankAccountId: String(bankLine.accountId), number: number.number, date: String(entry?.date ?? String(claim.paidAtISO ?? "").slice(0, 10)),
        payeeName: String(claim.claimantName), ...(claim.claimantUserId ? { claimantUserId: String(claim.claimantUserId) } : {}),
        amountCents: amount, currency: String(claim.currency ?? "CAD"), pays: "claim",
        applications: [{ kind: "claim", expenseReportId: String(claim._id), ...(expenseLine ? { accountId: String(expenseLine.accountId) } : {}), amountCents: amount, label: `${claim.title} · ${claim.claimantName}` }],
        journalEntryIds: [String(claim.journalEntryId)], source: "backfill", sourceKey: claimChequeKey(String(claim._id), String(claim.paidAtISO ?? "")),
      });
    }
  } else {
    page = await ctx.db.query("bills").withIndex("by_society", (q) => q.eq("societyId", societyId)).paginate({ numItems: BACKFILL_PAGE.bills, cursor });
    for (const bill of page.page) {
      for (const payment of (bill.payments ?? []) as Array<Record<string, any>>) {
        if (payment.method !== "cheque" || (payment.kind && payment.kind !== "payment")) continue;
        scanned += 1;
        const number = chequeNumberFromReference(payment.reference);
        if (!number || !payment.cashAccountId) continue;
        await record({
          societyId, bankAccountId: String(payment.cashAccountId), number: number.number, date: String(payment.date),
          payeeName: String(bill.vendorName ?? "Vendor"), ...(bill.vendorId ? { vendorId: String(bill.vendorId) } : {}),
          amountCents: Number(payment.amountCents), currency: String(bill.currency ?? "CAD"), pays: "bill",
          applications: [{ kind: "bill", billId: String(bill._id), paymentKey: String(payment.key), amountCents: Number(payment.amountCents), label: [bill.vendorName, bill.billNumber ? `bill ${bill.billNumber}` : null].filter(Boolean).join(" ") || "Bill" }],
          journalEntryIds: payment.reversedDate || !payment.journalEntryId ? [] : [String(payment.journalEntryId)],
          source: "backfill", sourceKey: billPaymentChequeKey(String(bill._id), String(payment.key)),
          ...(payment.financialTransactionId && !payment.reversedDate ? { clearedTransactionId: String(payment.financialTransactionId), clearedDate: String(payment.date) } : {}),
          ...(payment.reversedDate ? { initialVoid: { date: String(payment.reversedDate), reason: String(payment.reversalReason ?? "Payment reversed") } } : {}),
        });
      }
    }
  }
  const nextPhase = page.isDone ? (phase === "batches" ? "claims" : phase === "claims" ? "bills" : "done") : phase;
  const totals = { backfillScanned: Number(state.backfillScanned) + scanned, backfillCreated: Number(state.backfillCreated) + created, backfillSkipped: Number(state.backfillSkipped) + skipped };
  await ctx.db.patch(state._id, {
    backfillPhase: nextPhase,
    backfillCursor: page.isDone ? undefined : page.continueCursor,
    ...totals,
    ...(nextPhase === "done" ? { backfillDoneAtISO: nowISO() } : {}),
    updatedAtISO: nowISO(),
  });
  return { phase: nextPhase, done: nextPhase === "done", created: totals.backfillCreated, scanned: totals.backfillScanned, skipped: totals.backfillSkipped };
}

/** "Bring in earlier cheques": one step (the screen repeats it on the local runtimes; hosted Convex continues with the scheduler). */
export async function backfillPortable(ctx: PortableMutationCtx, { societyId, restart }: { societyId: string; restart?: boolean }) {
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (restart) {
    const state = await ctx.db.query("chequeRegisterState").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
    if (state) await ctx.db.patch(state._id, { backfillPhase: "batches", backfillCursor: undefined, backfillScanned: 0, backfillCreated: 0, backfillSkipped: 0, backfillDoneAtISO: undefined, backfillStartedAtISO: nowISO(), updatedAtISO: nowISO() });
  }
  return backfillStep(ctx, societyId);
}
