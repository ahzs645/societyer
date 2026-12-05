/**
 * PORTABLE FUNCTIONS: sending payments in batches.
 *
 * 1. Pick approved bills, approved expense claims, or one finalized payroll's
 *    net pay; each item needs a payee whose bank details are on file.
 * 2. Submit the batch. It is approved under the workspace's approval rules
 *    (shared/expenseApprovals.ts) for its total: the rule decides how many
 *    approvals it needs (two for the default "Dual approval" over $5,000) and
 *    who may give them; the person who made the batch can't approve it where
 *    the rule blocks self-approval.
 * 3. Make the bank file (CPA-005 or CSV). That reads the encrypted bank
 *    details and so runs on the hosted server only (convex/paymentBatches.ts
 *    `generateFile`); this module records that it was made.
 * 4. Confirm it was sent: each bill and claim is marked paid and posted to
 *    "Payments in transit" (Dr Accounts payable or the expense / Cr Payments in
 *    transit). The CPA-005 file number is used up only now, so a file that was
 *    made but never uploaded leaves no gap in the bank's numbering.
 * 5. Match the bank's single debit for the batch: Dr Payments in transit / Cr
 *    bank, the bank line marked matched. A payroll batch is recorded on the
 *    payroll itself (its net-pay settlement) when its debit is matched.
 *
 * A manual payment run (format "manual") pays bills and claims by e-Transfer
 * or cheque instead of a bank file: no bank details are needed, the same
 * approvals apply, and "Confirm sent" records each payment's cheque number or
 * e-Transfer confirmation and posts it from the run's bank account (each
 * payment then matches its own bank line, as a bill payment does).
 *
 * A paid item whose money came back is marked returned: the bill payment is
 * reversed (dated reversal entries) or the claim's reimbursement is reversed
 * and the claim goes back to Approved, so it can be paid again, and the
 * payee's bank details are flagged for checking.
 *
 * Bank details never pass through these functions: payees and settings carry
 * only a masked summary and the vault id.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { actorFor, approverAccessFor, loadApprovalPolicy, ruleFor } from "./expenseReports";
import { recordPaymentPortable as recordBillPayment, removePaymentPortable as reverseBillPayment } from "./bills";
import { setStatusPortable as setExpenseStatus } from "./expenseReports";
import { recordPaymentPortable as recordPayrollPayment } from "./payrollCalculationLifecycle";
import { payrollHydrate } from "./payrollCalculationData";
import { cashLedgerAccountId } from "./bankAccounts";
import { claimDeposit, restoreDepositEntry } from "./invoiceLedger";
import { ensureNamedAccount, organizationDate, postJournalOnce, postingBlock, randomKey, voidJournalEntry, workspaceCurrency } from "./ledgerOps";
import { approvalProgress, approverEligibility, type ApprovalRule, type ApprovalVote, type ApproverAccessContext } from "../expenseApprovals";
import { notifyBatchChange, notifyPaymentReturned } from "./financeNotifications";
import { principalHasPermission, requirePermissionPortable } from "./permissions";
import { billPaidCents, billTotalCents, canPayStatus, deriveBillStatus, isUnpostedImportedBill } from "../bills";
import { isManualPaymentMethod, isPaymentBatchFormat, isPaymentFileFormat, manualReferenceProblem, MANUAL_PAYMENT_METHOD_LABELS, type ManualPaymentMethod, type PaymentBatchFormat, type PaymentFileFormat } from "../paymentFiles";
import { CPA_TRANSACTION_CODES } from "../cpa005";
import { assertChequeNumberFree, billPaymentChequeKey, claimChequeKey, registerCheque, voidChequeForReversal } from "./chequeRecords";
import { offerForBatch } from "./remittanceAdvice";
import { isCalendarDate } from "../recurrence";

type ItemKind = "bill" | "expense_claim" | "payroll";
export type BatchItem = {
  key: string;
  kind: ItemKind;
  billId?: string;
  expenseReportId?: string;
  payrollCalculationId?: string;
  employeeId?: string;
  payeeId?: string;
  payeeName: string;
  approvedBankingVersion?: string;
  approvedBankingMask?: { institution: string; transitMasked: string; accountMasked: string };
  /** Manual runs: the payee's email when the run was submitted ("" for none). */
  approvedEmail?: string;
  amountCents: number;
  reference: string;
  expenseAccountId?: string;
  status: "pending" | "paid" | "removed" | "returned";
  billPaymentKey?: string;
  /** Manual runs: how it is paid, and the cheque number or e-Transfer confirmation once sent. */
  method?: string;
  paymentReference?: string;
  returnedAtISO?: string;
  returnedDate?: string;
  returnReason?: string;
  returnedByName?: string;
};
export type ItemInput = {
  kind: ItemKind;
  billId?: string;
  expenseReportId?: string;
  payrollCalculationId?: string;
  employeeId?: string;
  payeeId?: string;
  amountCents?: number;
  expenseAccountId?: string;
};

const OPEN_STATUSES = new Set(["draft", "awaiting_approval", "approved", "sent"]);
const MATCH_SOURCE = "payment_batch";
const nowISO = () => new Date().toISOString();
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

async function settingsRow(ctx: PortableQueryCtx, societyId: string): Promise<PortableDoc | null> {
  return ctx.db.query("paymentBatchSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
}

async function ensureSettings(ctx: PortableMutationCtx, societyId: string): Promise<PortableDoc> {
  const existing = await settingsRow(ctx, societyId);
  if (existing) return existing;
  const doc = { societyId, nextFileCreationNumber: 1, updatedAtISO: nowISO() };
  const id = await ctx.db.insert("paymentBatchSettings", doc);
  return { _id: id, ...doc };
}

function event(kind: string, label: string, actorName?: string) {
  return { atISO: nowISO(), kind, label, ...(actorName ? { actorName } : {}) };
}

/**
 * Who prepared a batch: whoever made it and everyone who changed or submitted
 * it since. None of them may approve it: otherwise a person could take a
 * colleague's draft, point a payment at another payee, submit it and approve
 * it alone.
 */
export function batchPreparers(batch: Readonly<Record<string, unknown>>): string[] {
  const keys = [batch.makerKey, batch.createdByUserId, ...(Array.isArray(batch.preparerKeys) ? batch.preparerKeys : [])];
  return [...new Set(keys.filter((key): key is string => typeof key === "string" && key.length > 0))];
}

function withPreparer(batch: Readonly<Record<string, unknown>>, actor: { id?: string; user: { _id: string } }): string[] {
  return [...new Set([...batchPreparers(batch), String(actor.id ?? actor.user._id)])];
}

/** The approval rules for a batch, plus: nobody who prepared, changed or submitted it approves it. */
function batchEligibility(rule: ApprovalRule, user: { _id: string; role?: unknown; status?: unknown }, batch: PortableDoc, access: ApproverAccessContext) {
  const result = approverEligibility({ ...rule, blockSelfApproval: true }, { _id: String(user._id), role: user.role as string | undefined, status: user.status as string | undefined }, { amountCents: Number(batch.totalCents), claimantUserId: (batch.makerKey ?? batch.createdByUserId) as string | undefined, approvals: batch.approvals as ApprovalVote[] | undefined }, access);
  if (!result.eligible) return result;
  if (batchPreparers(batch).includes(String(user._id))) {
    return { eligible: false as const, reason: "You prepared or changed this batch, so someone else has to approve it." };
  }
  return result;
}

function payeeView(payee: PortableDoc) {
  return {
    _id: payee._id,
    name: String(payee.name),
    kind: payee.kind as "vendor" | "person" | "employee" | "other",
    counterpartyId: payee.counterpartyId as string | undefined,
    userId: payee.userId as string | undefined,
    employeeId: payee.employeeId as string | undefined,
    email: payee.email as string | undefined,
    banking: payee.bankingMasked as { institution: string; transitMasked: string; accountMasked: string } | undefined,
    hasBanking: Boolean(payee.bankingVaultItemId),
    bankingUpdatedAtISO: payee.bankingUpdatedAtISO as string | undefined,
    bankingNeedsCheckAtISO: payee.bankingNeedsCheckAtISO as string | undefined,
    status: payee.status as "active" | "archived",
  };
}

/** Payees by the vendor or person a bill or claim pays, for filling in a batch item's payee. */
function defaultPayeeFor(payees: readonly PortableDoc[], match: (payee: PortableDoc) => boolean): PortableDoc | undefined {
  return payees.find((payee) => payee.status !== "archived" && match(payee));
}

/** Items of open batches (draft to sent), by source record, so nothing is paid twice. */
function itemsInOpenBatches(batches: readonly PortableDoc[], exceptBatchId?: string): Set<string> {
  const keys = new Set<string>();
  for (const batch of batches) {
    if (!OPEN_STATUSES.has(String(batch.status)) || batch._id === exceptBatchId) continue;
    for (const item of (batch.items ?? []) as BatchItem[]) {
      // A returned item's bill or claim is open again and may go in a new batch.
      if (item.status === "removed" || item.status === "returned") continue;
      if (batch.status === "sent" && item.status === "paid") continue;
      keys.add(sourceKey(item));
    }
  }
  return keys;
}

function sourceKey(item: Pick<BatchItem, "kind" | "billId" | "expenseReportId" | "payrollCalculationId" | "employeeId">): string {
  if (item.kind === "bill") return `bill:${item.billId}`;
  if (item.kind === "expense_claim") return `claim:${item.expenseReportId}`;
  return `payroll:${item.payrollCalculationId}:${item.employeeId}`;
}

async function payrollNetPay(ctx: PortableQueryCtx, calculation: PortableDoc): Promise<Array<{ employeeId: string; name: string; netCents: number }>> {
  const result = payrollHydrate(calculation as Parameters<typeof payrollHydrate>[0]).result;
  const rows: Array<{ employeeId: string; name: string; netCents: number }> = [];
  for (const employee of result.employees) {
    const row = await ctx.db.get(String(employee.employeeId), "employees");
    const name = row ? [row.firstName, row.lastName].filter(Boolean).join(" ") || String(row.name ?? row.displayName ?? "Employee") : "Employee";
    rows.push({ employeeId: String(employee.employeeId), name, netCents: Number(employee.deductions?.netCashCents ?? 0) });
  }
  return rows;
}

/** Everything the payments page shows. */
export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const viewer = await requireSocietyMembership(ctx, societyId);
  const [settings, payees, batches, bills, claims, calculations, accounts, policy, currency, today] = await Promise.all([
    settingsRow(ctx, societyId),
    ctx.db.query("paymentPayees").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("bills").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("expenseReports").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("payrollCalculations").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadApprovalPolicy(ctx, societyId),
    workspaceCurrency(ctx, societyId),
    organizationDate(ctx, societyId),
  ]);
  const access = await approverAccessFor(ctx, societyId, policy.approverAccess);
  // Net pay per employee is payroll detail: only people who may see employees get it.
  const seesPayroll = principalHasPermission(ctx, viewer, "employees:read");
  const busy = itemsInOpenBatches(batches);
  const activePayees = payees.filter((payee) => payee.status !== "archived");
  const payeeFor = (match: (payee: PortableDoc) => boolean) => activePayees.find(match)?._id as string | undefined;

  const billCandidates = bills
    .filter((bill) => (bill.currency ?? currency) === currency && !isUnpostedImportedBill({ provider: bill.provider, journalEntryId: bill.journalEntryId }) && !busy.has(`bill:${bill._id}`))
    .map((bill) => {
      const totalCents = billTotalCents(bill.lines);
      const status = deriveBillStatus({ lifecycle: bill.status, dueDate: bill.dueDate, totalCents, payments: bill.payments ?? [] }, today);
      return { bill, status, balanceCents: totalCents - billPaidCents(bill.payments) };
    })
    .filter(({ status, balanceCents }) => canPayStatus(status) && balanceCents > 0)
    .map(({ bill, balanceCents }) => ({
      kind: "bill" as const,
      billId: bill._id,
      label: `${bill.vendorName ?? "Vendor"}${bill.billNumber ? ` · ${bill.billNumber}` : ""}`,
      payeeName: String(bill.vendorName ?? "Vendor"),
      dueDate: String(bill.dueDate),
      amountCents: balanceCents,
      payeeId: bill.vendorId ? payeeFor((payee) => payee.counterpartyId === bill.vendorId) : undefined,
      counterpartyId: bill.vendorId as string | undefined,
    }));

  const claimCandidates = claims
    .filter((claim) => claim.status === "Approved" && (claim.currency ?? currency) === currency && !busy.has(`claim:${claim._id}`))
    .map((claim) => ({
      kind: "expense_claim" as const,
      expenseReportId: claim._id,
      label: `${claim.claimantName} · ${claim.title}`,
      payeeName: String(claim.claimantName),
      dueDate: String(claim.approvedAtISO ?? claim.incurredAtISO ?? "").slice(0, 10),
      amountCents: Math.abs(Number(claim.amountCents ?? 0)),
      payeeId: payeeFor((payee) => Boolean(claim.claimantUserId) && payee.userId === claim.claimantUserId)
        ?? payeeFor((payee) => String(payee.name).trim().toLowerCase() === String(claim.claimantName).trim().toLowerCase()),
      claimantUserId: claim.claimantUserId as string | undefined,
    }));

  const payrollCandidates: Array<{ kind: "payroll"; payrollCalculationId: string; label: string; payDate: string; employees: Array<{ employeeId: string; name: string; amountCents: number; payeeId?: string }>; amountCents: number }> = [];
  for (const calculation of seesPayroll ? calculations : []) {
    if (calculation.status !== "finalized" || (calculation.payments ?? []).length) continue;
    const employees = (await payrollNetPay(ctx, calculation)).filter((row) => row.netCents > 0 && !busy.has(`payroll:${calculation._id}:${row.employeeId}`));
    if (!employees.length) continue;
    payrollCandidates.push({
      kind: "payroll",
      payrollCalculationId: calculation._id,
      label: `Payroll ${calculation.periodStart} to ${calculation.periodEnd}`,
      payDate: String(calculation.payDate),
      employees: employees.map((row) => ({ employeeId: row.employeeId, name: row.name, amountCents: row.netCents, payeeId: payeeFor((payee) => payee.employeeId === row.employeeId) })),
      amountCents: employees.reduce((sum, row) => sum + row.netCents, 0),
    });
  }

  const viewerId = String(viewer._id);
  // When each payee was last paid by a sent batch, to tell approvers whether bank details changed since.
  const paidOn = new Map<string, string[]>();
  for (const batch of batches) {
    if (!batch.sentAtISO) continue;
    for (const item of (batch.items ?? []) as BatchItem[]) {
      if (item.payeeId && item.status === "paid") paidOn.set(item.payeeId, [...(paidOn.get(item.payeeId) ?? []), String(batch.sentAtISO)]);
    }
  }
  const lastPaidBefore = (payeeId: string | undefined, beforeISO: string) => (payeeId ? (paidOn.get(payeeId) ?? []).filter((at) => at < beforeISO).sort().pop() : undefined);
  const accountName = new Map(accounts.map((account) => [String(account._id), String(account.name)]));
  const batchViews = batches
    .sort((a, b) => String(b.createdAtISO).localeCompare(String(a.createdAtISO)))
    .map((batch) => {
      const rule = ruleFor(policy.rules, batch.totalCents, batchApprovalSubject(batch.items));
      const progress = approvalProgress({ requiredApprovals: batch.requiredApprovals ?? rule.requiredApprovals }, { amountCents: batch.totalCents, approvals: batch.approvals });
      const eligibility = batch.status === "awaiting_approval"
        ? batchEligibility(rule, { _id: viewerId, role: viewer.role, status: viewer.status }, batch, access)
        : { eligible: false as const, reason: "" };
      return {
        _id: batch._id,
        number: String(batch.number),
        status: batch.status as "draft" | "awaiting_approval" | "approved" | "sent" | "matched" | "canceled",
        paymentDate: String(batch.paymentDate),
        currency: String(batch.currency),
        format: batch.format as PaymentBatchFormat,
        isManual: batch.format === "manual",
        fundingAccountId: batch.fundingAccountId as string | undefined,
        fundingAccountName: batch.fundingAccountId ? accountName.get(String(batch.fundingAccountId)) : undefined,
        totalCents: Number(batch.totalCents),
        items: ((batch.items ?? []) as BatchItem[]).filter((item) => item.status !== "removed").filter((item) => seesPayroll || item.kind !== "payroll").map((item) => {
          const payee = item.payeeId ? payees.find((row) => row._id === item.payeeId) : undefined;
          const { approvedBankingVersion: _version, approvedBankingMask: _mask, approvedEmail, ...visible } = item;
          const bankingUpdatedAtISO = payee?.bankingUpdatedAtISO as string | undefined;
          const lastPaidAtISO = lastPaidBefore(item.payeeId, String(batch.sentAtISO ?? batch.createdAtISO));
          return {
            ...visible,
            banking: item.approvedBankingMask ?? payee?.bankingMasked as { institution: string; transitMasked: string; accountMasked: string } | undefined,
            hasBanking: Boolean(payee?.bankingVaultItemId),
            payeeEmail: approvedEmail !== undefined ? approvedEmail || undefined : payee?.email as string | undefined,
            bankingUpdatedAtISO,
            lastPaidAtISO,
            // Bank details saved after this payee was last paid (or never paid before): approvers should check them.
            bankingChangedSinceLastPayment: Boolean(bankingUpdatedAtISO && (!lastPaidAtISO || bankingUpdatedAtISO > lastPaidAtISO)),
            bankingNeedsCheck: Boolean(payee?.bankingNeedsCheckAtISO),
          };
        }),
        approvals: batch.approvals ?? [],
        approvalsRequired: progress.required,
        approvalsRemaining: progress.remaining,
        canApprove: eligibility.eligible,
        cannotApproveReason: eligibility.eligible ? undefined : eligibility.reason,
        files: batch.files ?? [],
        sentAtISO: batch.sentAtISO as string | undefined,
        matchedAtISO: batch.matchedAtISO as string | undefined,
        financialTransactionId: batch.financialTransactionId as string | undefined,
        declinedReason: batch.declinedReason as string | undefined,
        timeline: batch.timeline ?? [],
        createdAtISO: String(batch.createdAtISO),
        isPayroll: ((batch.items ?? []) as BatchItem[]).some((item) => item.kind === "payroll"),
        itemCount: ((batch.items ?? []) as BatchItem[]).filter((item) => item.status !== "removed").length,
        returnedCount: ((batch.items ?? []) as BatchItem[]).filter((item) => item.status === "returned").length,
        submittedAtISO: batch.submittedAtISO as string | undefined,
        approvedAtISO: batch.approvedAtISO as string | undefined,
        sentByName: batch.sentByName as string | undefined,
      };
    });

  const sentBatches = batches.filter((batch) => batch.status === "sent");
  const debits = sentBatches.length
    ? (await ctx.db.query("financialTransactions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()).filter((txn) => txn.amountCents < 0 && !txn.matchedKind)
    : [];
  const debitCandidates = Object.fromEntries(sentBatches.map((batch) => [batch._id, debits
    .filter((txn) => -txn.amountCents === batch.totalCents && txn.date >= String(batch.sentAtISO ?? batch.paymentDate).slice(0, 10) && txn.date <= addDays(String(batch.paymentDate), 10))
    .slice(0, 5)
    .map((txn) => ({ _id: txn._id, date: String(txn.date), amountCents: Number(txn.amountCents), description: String(txn.description ?? "") }))]));

  return {
    currency,
    today,
    settings: {
      originatorId: settings?.originatorId as string | undefined,
      destinationDataCentre: settings?.destinationDataCentre as string | undefined,
      originatorShortName: settings?.originatorShortName as string | undefined,
      originatorLongName: settings?.originatorLongName as string | undefined,
      returnBanking: settings?.returnBankingMasked as { institution: string; transitMasked: string; accountMasked: string } | undefined,
      hasReturnBanking: Boolean(settings?.returnBankingVaultItemId),
      fundingAccountId: settings?.fundingAccountId as string | undefined,
      nextFileCreationNumber: Number(settings?.nextFileCreationNumber ?? 1),
      defaultFormat: isPaymentBatchFormat(settings?.defaultFormat) ? (settings!.defaultFormat as PaymentBatchFormat) : "cpa005",
    },
    payees: payees.map(payeeView),
    batches: batchViews,
    candidates: { bills: billCandidates, claims: claimCandidates, payroll: payrollCandidates },
    debitCandidates,
    bankAccounts: accounts.filter((account) => account.accountType === "Bank" && (account.currency ?? "CAD") === currency).map((account) => ({ _id: account._id, name: String(account.name) })),
    expenseAccounts: accounts.filter((account) => account.accountType === "Expense").map((account) => ({ _id: account._id, name: String(account.name), code: account.code as string | undefined })),
    approvalRuleSource: policy.source,
  };
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/* ----------------------------------------------------------------- payees */

export async function savePayeePortable(ctx: PortableMutationCtx, args: { societyId: string; id?: string; name: string; kind: string; counterpartyId?: string; userId?: string; employeeId?: string; email?: string }) {
  const name = args.name.trim();
  if (!name || name.length > 120) throw new Error("Enter the payee's name (up to 120 characters).");
  if (!["vendor", "person", "employee", "other"].includes(args.kind)) throw new Error("Choose what kind of payee this is.");
  const email = args.email?.trim();
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new Error("Enter a valid email, or leave it blank.");
  if (args.counterpartyId) await getOwned(ctx, "accountingCounterparties", args.counterpartyId, args.societyId);
  if (args.userId) await getOwned(ctx, "users", args.userId, args.societyId);
  if (args.employeeId) await getOwned(ctx, "employees", args.employeeId, args.societyId);
  const at = nowISO();
  const fields = { name, kind: args.kind, counterpartyId: args.counterpartyId, userId: args.userId, employeeId: args.employeeId, email: email || undefined, updatedAtISO: at };
  if (args.id) {
    await getOwned(ctx, "paymentPayees", args.id, args.societyId);
    await ctx.db.patch(args.id, fields);
    return args.id;
  }
  return ctx.db.insert("paymentPayees", { societyId: args.societyId, ...fields, status: "active", createdAtISO: at });
}

export async function setPayeeStatusPortable(ctx: PortableMutationCtx, { id, status }: { id: string; status: string }) {
  if (status !== "active" && status !== "archived") throw new Error("Choose active or archived.");
  await requireOwnedRow(ctx, "paymentPayees", id);
  await ctx.db.patch(id, { status, updatedAtISO: nowISO() });
  return null;
}

/* --------------------------------------------------------------- settings */

export async function saveSettingsPortable(ctx: PortableMutationCtx, args: { societyId: string; originatorId?: string; destinationDataCentre?: string; originatorShortName?: string; originatorLongName?: string; fundingAccountId?: string | null; nextFileCreationNumber?: number; defaultFormat?: string }) {
  const settings = await ensureSettings(ctx, args.societyId);
  const originatorId = args.originatorId?.trim().toUpperCase();
  if (originatorId && !/^[A-Z0-9]{1,10}$/.test(originatorId)) throw new Error("The originator ID is up to 10 letters or digits, from your bank.");
  const centre = args.destinationDataCentre?.trim();
  if (centre && !/^\d{5}$/.test(centre)) throw new Error("The destination data centre is a five-digit code from your bank.");
  if (args.originatorShortName !== undefined && args.originatorShortName.trim().length > 15) throw new Error("The short name is at most 15 characters.");
  if (args.originatorLongName !== undefined && args.originatorLongName.trim().length > 30) throw new Error("The long name is at most 30 characters.");
  if (args.nextFileCreationNumber !== undefined && !(Number.isInteger(args.nextFileCreationNumber) && args.nextFileCreationNumber >= 1 && args.nextFileCreationNumber <= 9999)) {
    throw new Error("The next file number is between 1 and 9999.");
  }
  if (args.defaultFormat !== undefined && !isPaymentBatchFormat(args.defaultFormat)) throw new Error("Choose how batches are paid.");
  if (args.fundingAccountId) {
    const account = await getOwned(ctx, "financialAccounts", args.fundingAccountId, args.societyId);
    if (account.accountType !== "Bank") throw new Error("Choose the bank account payments leave from.");
  }
  await ctx.db.patch(settings._id, {
    ...(args.originatorId !== undefined ? { originatorId: originatorId || undefined } : {}),
    ...(args.destinationDataCentre !== undefined ? { destinationDataCentre: centre || undefined } : {}),
    ...(args.originatorShortName !== undefined ? { originatorShortName: args.originatorShortName.trim() || undefined } : {}),
    ...(args.originatorLongName !== undefined ? { originatorLongName: args.originatorLongName.trim() || undefined } : {}),
    ...(args.fundingAccountId !== undefined ? { fundingAccountId: args.fundingAccountId || undefined } : {}),
    ...(args.nextFileCreationNumber !== undefined ? { nextFileCreationNumber: args.nextFileCreationNumber } : {}),
    ...(args.defaultFormat !== undefined ? { defaultFormat: args.defaultFormat } : {}),
    updatedAtISO: nowISO(),
  });
  return null;
}

/* ---------------------------------------------------------------- batches */

async function buildItems(ctx: PortableQueryCtx, societyId: string, inputs: readonly ItemInput[], exceptBatchId?: string, format?: string): Promise<BatchItem[]> {
  if (!inputs.length) throw new Error("Choose at least one payment.");
  if (inputs.length > 500) throw new Error("A batch holds at most 500 payments.");
  if (format === "manual" && inputs.some((input) => input.kind === "payroll")) throw new Error("Payroll is paid with a bank file. Choose a bank file batch for net pay.");
  const [batches, currency, today, payees] = await Promise.all([
    ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    workspaceCurrency(ctx, societyId),
    organizationDate(ctx, societyId),
    ctx.db.query("paymentPayees").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(2000),
  ]);
  const busy = itemsInOpenBatches(batches, exceptBatchId);
  const seen = new Set<string>();
  const items: BatchItem[] = [];
  const kinds = new Set(inputs.map((input) => input.kind));
  if (kinds.has("payroll") && kinds.size > 1) throw new Error("Payroll is paid in its own batch, so its bank debit can be matched to the payroll.");
  const calculationIds = new Set(inputs.filter((input) => input.kind === "payroll").map((input) => input.payrollCalculationId));
  if (calculationIds.size > 1) throw new Error("A payroll batch pays one payroll run.");
  for (const input of inputs) {
    const key = sourceKey(input as BatchItem);
    if (seen.has(key)) throw new Error("A payment is in the batch twice.");
    if (busy.has(key)) throw new Error("A payment is already in another open batch.");
    seen.add(key);
    // No payee chosen: the one linked to the bill's vendor or the claimant, when there is one.
    let payeeId = input.payeeId;
    if (!payeeId && input.kind === "bill" && input.billId) {
      const source = await getOwned(ctx, "bills", String(input.billId), societyId);
      payeeId = source.vendorId ? defaultPayeeFor(payees, (payee) => payee.counterpartyId === source.vendorId)?._id : undefined;
    } else if (!payeeId && input.kind === "expense_claim" && input.expenseReportId) {
      const source = await getOwned(ctx, "expenseReports", String(input.expenseReportId), societyId);
      payeeId = source.claimantUserId ? defaultPayeeFor(payees, (payee) => payee.userId === source.claimantUserId)?._id : undefined;
    }
    const payee = payeeId ? await getOwned(ctx, "paymentPayees", payeeId, societyId) : null;
    if (payee && payee.status === "archived") throw new Error(`${payee.name} is archived.`);
    if (input.kind === "bill") {
      const bill = await getOwned(ctx, "bills", String(input.billId), societyId);
      // A bill is paid only to a payee linked to its vendor. A person's or an
      // employee's own payee, or one linked to nothing ("Other"), would send
      // the vendor's money somewhere else that only a second approver might
      // notice. A bill without a vendor gets one on the bill first.
      if (payee && (!bill.vendorId || payee.counterpartyId !== bill.vendorId)) {
        throw new Error(bill.vendorId ? "Choose a payee linked to this bill’s vendor." : "Choose this bill’s vendor on the bill, then a payee linked to that vendor.");
      }
      const totalCents = billTotalCents(bill.lines);
      const status = deriveBillStatus({ lifecycle: bill.status, dueDate: bill.dueDate, totalCents, payments: bill.payments ?? [] }, today);
      const balance = totalCents - billPaidCents(bill.payments);
      if (!canPayStatus(status) || balance <= 0) throw new Error(`${bill.vendorName ?? "A bill"} isn't approved and unpaid.`);
      if (isUnpostedImportedBill({ provider: bill.provider, journalEntryId: bill.journalEntryId })) throw new Error(`${bill.vendorName ?? "A bill"} was imported without its approval entry; pay it where it came from.`);
      if ((bill.currency ?? currency) !== currency) throw new Error(`Bills in ${bill.currency} can't go in a ${currency} batch.`);
      const amountCents = input.amountCents ?? balance;
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > balance) throw new Error(`Pay between $0.01 and ${money(balance)} on ${bill.vendorName ?? "the bill"}.`);
      items.push({ key: randomKey("item"), kind: "bill", billId: bill._id, ...(payee ? { payeeId: payee._id } : {}), payeeName: String(payee?.name ?? bill.vendorName ?? "Vendor"), amountCents, reference: String(bill.billNumber ?? bill._id).slice(0, 19), status: "pending" });
    } else if (input.kind === "expense_claim") {
      const claim = await getOwned(ctx, "expenseReports", String(input.expenseReportId), societyId);
      if (payee?.userId && payee.userId !== claim.claimantUserId) throw new Error("Choose a payee linked to this claimant.");
      // A vendor's or an employee's payee never takes someone's reimbursement.
      if (payee && !payee.userId && (payee.counterpartyId || payee.employeeId)) throw new Error("Choose a payee linked to this claimant.");
      if (claim.status !== "Approved") throw new Error(`${claim.claimantName}'s claim isn't approved.`);
      if ((claim.currency ?? currency) !== currency) throw new Error(`Claims in ${claim.currency} can't go in a ${currency} batch.`);
      if (!input.expenseAccountId) throw new Error(`Choose the expense account for ${claim.claimantName}'s claim.`);
      const account = await getOwned(ctx, "financialAccounts", input.expenseAccountId, societyId);
      if ((account.currency ?? "CAD") !== currency) throw new Error(`Choose an expense account in ${currency}.`);
      items.push({ key: randomKey("item"), kind: "expense_claim", expenseReportId: claim._id, ...(payee ? { payeeId: payee._id } : {}), payeeName: String(payee?.name ?? claim.claimantName), amountCents: Math.abs(Number(claim.amountCents)), reference: String(claim.title).slice(0, 19), expenseAccountId: account._id, status: "pending" });
    } else if (input.kind === "payroll") {
      await requirePermissionPortable(ctx, societyId, "employees:read");
      const calculation = await getOwned(ctx, "payrollCalculations", String(input.payrollCalculationId), societyId);
      if (calculation.status !== "finalized") throw new Error("Only a finalized payroll can be paid.");
      if ((calculation.payments ?? []).length) throw new Error("This payroll's net pay is already recorded as paid.");
      const employee = (await payrollNetPay(ctx, calculation)).find((row) => row.employeeId === input.employeeId);
      if (payee && payee.employeeId !== input.employeeId) throw new Error("Choose the payee linked to this payroll employee.");
      if (!employee || employee.netCents <= 0) throw new Error("Choose an employee with net pay in this payroll.");
      items.push({ key: randomKey("item"), kind: "payroll", payrollCalculationId: calculation._id, employeeId: employee.employeeId, ...(payee ? { payeeId: payee._id } : {}), payeeName: String(payee?.name ?? employee.name), amountCents: employee.netCents, reference: `PAY ${calculation.payDate}`, status: "pending" });
    } else {
      throw new Error("Unknown payment type.");
    }
  }
  if (calculationIds.size === 1) {
    const calculation = await getOwned(ctx, "payrollCalculations", String([...calculationIds][0]), societyId);
    const everyone = (await payrollNetPay(ctx, calculation)).filter((row) => row.netCents > 0);
    if (everyone.length !== items.length) throw new Error("Include every employee with net pay, so the payroll is settled in one bank debit.");
  }
  return items;
}

async function nextBatchNumber(ctx: PortableQueryCtx, societyId: string): Promise<string> {
  const batches = await ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const highest = batches.reduce((max, batch) => Math.max(max, Number(/^PB-(\d+)$/.exec(String(batch.number))?.[1] ?? 0)), 0);
  return `PB-${String(highest + 1).padStart(4, "0")}`;
}

/** A manual run's bank account: chosen, else the batch settings' funding account; it must be a bank account in the batch currency. */
async function manualFundingAccount(ctx: PortableQueryCtx, societyId: string, chosen: string | undefined, settings: PortableDoc): Promise<string | undefined> {
  const id = chosen || (settings.fundingAccountId as string | undefined);
  if (!id) return undefined;
  const account = await getOwned(ctx, "financialAccounts", id, societyId);
  if (account.accountType !== "Bank") throw new Error("Choose the bank account these payments come out of.");
  return String(account._id);
}

function withMethod(items: BatchItem[], format: string, method: string | undefined, previous: readonly BatchItem[] = []): BatchItem[] {
  if (format !== "manual") return items.map(({ method: _method, ...item }) => item);
  const fallback: ManualPaymentMethod = isManualPaymentMethod(method) ? method : "e_transfer";
  const earlier = new Map(previous.map((item) => [sourceKey(item), item.method]));
  return items.map((item) => ({ ...item, method: isManualPaymentMethod(earlier.get(sourceKey(item))) ? earlier.get(sourceKey(item)) : fallback }));
}

export async function createBatchPortable(ctx: PortableMutationCtx, args: { societyId: string; paymentDate: string; format: string; items: ItemInput[]; paymentMethod?: string; fundingAccountId?: string }) {
  if (!isCalendarDate(args.paymentDate)) throw new Error("Choose the payment date.");
  if (!isPaymentBatchFormat(args.format)) throw new Error("Choose how the batch is paid.");
  if (args.paymentMethod !== undefined && !isManualPaymentMethod(args.paymentMethod)) throw new Error("Choose e-Transfer or cheque.");
  const items = withMethod(await buildItems(ctx, args.societyId, args.items, undefined, args.format), args.format, args.paymentMethod);
  const actor = await actorFor(ctx, args.societyId);
  const settings = await ensureSettings(ctx, args.societyId);
  const fundingAccountId = args.format === "manual" ? await manualFundingAccount(ctx, args.societyId, args.fundingAccountId, settings) : (settings.fundingAccountId as string | undefined);
  const at = nowISO();
  return ctx.db.insert("paymentBatches", {
    societyId: args.societyId,
    number: await nextBatchNumber(ctx, args.societyId),
    status: "draft",
    paymentDate: args.paymentDate,
    currency: await workspaceCurrency(ctx, args.societyId),
    format: args.format,
    items,
    totalCents: items.reduce((sum, item) => sum + item.amountCents, 0),
    ...(fundingAccountId ? { fundingAccountId } : {}),
    approvals: [],
    files: [],
    timeline: [event("created", `Batch created with ${items.length} payment${items.length === 1 ? "" : "s"}`, actor.name)],
    makerKey: String(actor.id ?? actor.user._id),
    preparerKeys: [String(actor.id ?? actor.user._id)],
    ...(actor.id ? { createdByUserId: actor.id } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
}

export async function updateBatchPortable(ctx: PortableMutationCtx, args: { id: string; paymentDate?: string; format?: string; items?: ItemInput[]; paymentMethod?: string; fundingAccountId?: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", args.id);
  if (batch.status !== "draft") throw new Error("Only a draft batch can be changed. Send it back to draft first.");
  if (args.paymentDate !== undefined && !isCalendarDate(args.paymentDate)) throw new Error("Choose the payment date.");
  if (args.format !== undefined && !isPaymentBatchFormat(args.format)) throw new Error("Choose how the batch is paid.");
  if (args.paymentMethod !== undefined && !isManualPaymentMethod(args.paymentMethod)) throw new Error("Choose e-Transfer or cheque.");
  const format = args.format ?? String(batch.format);
  const societyId = String(batch.societyId);
  const current = ((batch.items ?? []) as BatchItem[]).filter((item) => item.status !== "removed");
  const rebuilt = args.items ? await buildItems(ctx, societyId, args.items, batch._id, format) : format !== batch.format ? await buildItems(ctx, societyId, sourceInputs(current), batch._id, format) : undefined;
  const items = rebuilt ? withMethod(rebuilt, format, args.paymentMethod, current) : args.paymentMethod && format === "manual" ? current.map((item) => ({ ...item, method: args.paymentMethod })) : undefined;
  const fundingAccountId = format === "manual" ? await manualFundingAccount(ctx, societyId, args.fundingAccountId ?? (batch.fundingAccountId as string | undefined), await ensureSettings(ctx, societyId)) : undefined;
  const actor = await actorFor(ctx, societyId);
  await ctx.db.patch(batch._id, {
    preparerKeys: withPreparer(batch, actor),
    ...(args.paymentDate ? { paymentDate: args.paymentDate } : {}),
    ...(args.format ? { format: args.format } : {}),
    ...(items ? { items, totalCents: items.reduce((sum, item) => sum + item.amountCents, 0) } : {}),
    ...(fundingAccountId ? { fundingAccountId } : {}),
    updatedAtISO: nowISO(),
  });
  return null;
}

/** Change how one item of a draft manual run is paid (e-Transfer or cheque). */
export async function setItemMethodPortable(ctx: PortableMutationCtx, { id, itemKey, method }: { id: string; itemKey: string; method: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.format !== "manual") throw new Error("Only a manual payment run has a method per payment.");
  if (!["draft", "awaiting_approval", "approved"].includes(String(batch.status))) throw new Error("This run was already sent.");
  if (!isManualPaymentMethod(method)) throw new Error("Choose e-Transfer or cheque.");
  const items = (batch.items ?? []) as BatchItem[];
  if (!items.some((item) => item.key === itemKey)) throw new Error("That payment is no longer in the run.");
  const actor = await actorFor(ctx, String(batch.societyId));
  await ctx.db.patch(batch._id, { items: items.map((item) => (item.key === itemKey ? { ...item, method } : item)), preparerKeys: withPreparer(batch, actor), updatedAtISO: nowISO() });
  return null;
}

function sourceInputs(items: readonly BatchItem[]): ItemInput[] {
  return items.map((item) => ({
    kind: item.kind,
    billId: item.billId,
    expenseReportId: item.expenseReportId,
    payrollCalculationId: item.payrollCalculationId,
    employeeId: item.employeeId,
    payeeId: item.payeeId,
    amountCents: item.kind === "bill" ? item.amountCents : undefined,
    expenseAccountId: item.expenseAccountId,
  }));
}

// Compare exact vault versions without reading or copying the plaintext.
async function bankingVersion(ctx: PortableQueryCtx, societyId: string, vaultItemId?: string): Promise<string | null> {
  if (!vaultItemId) return null;
  const vault = await ctx.db.get(vaultItemId, "secretVaultItems");
  if (!vault || vault.societyId !== societyId || vault.status !== "Active" || !vault.secretEncrypted) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(vault.secretEncrypted)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fileSettingsVersion(ctx: PortableQueryCtx, societyId: string, settings: PortableDoc, format: string): Promise<string> {
  const returnVersion = format === "cpa005" ? await bankingVersion(ctx, societyId, settings.returnBankingVaultItemId) : null;
  return JSON.stringify([settings.fundingAccountId, settings.originatorId, settings.destinationDataCentre, settings.originatorShortName, settings.originatorLongName, returnVersion]);
}

/** What the approval rules see of a batch: a payment release to its payees. */
function batchApprovalSubject(items: unknown) {
  const live = (Array.isArray(items) ? items : []).filter((item): item is { payeeId?: string; payeeName?: string; status?: string } => !!item && typeof item === "object" && (item as { status?: string }).status !== "removed");
  return { kind: "payment" as const, payeeIds: live.map((item) => item.payeeId ?? null), payeeNames: live.map((item) => item.payeeName ?? null) };
}

export async function submitBatchPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status !== "draft") throw new Error("Only a draft batch can be submitted.");
  const societyId = String(batch.societyId);
  // Re-check every item against its source, as they may have changed since the draft.
  const pending = ((batch.items ?? []) as BatchItem[]).filter((item) => item.status !== "removed");
  const manual = batch.format === "manual";
  const items = withMethod(await buildItems(ctx, societyId, sourceInputs(pending), batch._id, String(batch.format)), String(batch.format), undefined, pending);
  const settings = await ensureSettings(ctx, societyId);
  if (batch.format === "cpa005" && (!settings.originatorId || !settings.destinationDataCentre || !settings.originatorShortName || !settings.originatorLongName ||
      !await bankingVersion(ctx, societyId, settings.returnBankingVaultItemId))) {
    throw new Error("Complete the CPA-005 bank file settings and save the return account first.");
  }
  const fundingAccountId = manual ? await manualFundingAccount(ctx, societyId, batch.fundingAccountId as string | undefined, settings) : (settings.fundingAccountId as string | undefined);
  if (manual && !fundingAccountId) throw new Error("Choose the bank account these e-Transfers and cheques come out of.");
  for (const item of items) {
    // A manual run needs no bank details: the payee's email or address is used outside Societyer.
    // The e-Transfer goes to the email the run was approved with, not one edited after approval.
    if (manual) {
      if (item.payeeId) {
        const payee = await getOwned(ctx, "paymentPayees", item.payeeId, societyId);
        item.approvedEmail = typeof payee.email === "string" ? payee.email : "";
      }
      continue;
    }
    if (!item.payeeId) throw new Error(`Choose the payee for ${item.payeeName}.`);
    const payee = await getOwned(ctx, "paymentPayees", item.payeeId, societyId);
    const version = await bankingVersion(ctx, societyId, payee.bankingVaultItemId);
    if (!version) throw new Error(`Add ${payee.name}'s bank details first.`);
    item.approvedBankingVersion = version;
    item.approvedBankingMask = payee.bankingMasked;
  }
  const total = items.reduce((sum, item) => sum + item.amountCents, 0);
  const policy = await loadApprovalPolicy(ctx, societyId);
  const rule = ruleFor(policy.rules, total, batchApprovalSubject(items));
  const actor = await actorFor(ctx, societyId);
  await ctx.db.patch(id, {
    items: items.map((item, index) => ({ ...item, key: pending[index]?.key ?? item.key })),
    totalCents: total,
    status: "awaiting_approval",
    makerKey: batch.makerKey ?? batch.createdByUserId ?? String(actor.id ?? actor.user._id),
    preparerKeys: withPreparer(batch, actor),
    fundingAccountId,
    approvedFileSettings: manual ? undefined : await fileSettingsVersion(ctx, societyId, settings, batch.format),
    approvals: [],
    requiredApprovals: Math.max(1, rule.requiredApprovals),
    submittedAtISO: nowISO(),
    declinedReason: undefined,
    timeline: [...(batch.timeline ?? []), event("submitted", `Submitted for approval (${Math.max(1, rule.requiredApprovals)} needed)`, actor.name)],
    updatedAtISO: nowISO(),
  });
  await notifyBatchChange(ctx, id, String(batch.status));
  return null;
}

export async function approveBatchPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status !== "awaiting_approval") throw new Error("This batch isn't waiting for approval.");
  const societyId = String(batch.societyId);
  const actor = await actorFor(ctx, societyId);
  const policy = await loadApprovalPolicy(ctx, societyId);
  const rule = { ...ruleFor(policy.rules, batch.totalCents, batchApprovalSubject(batch.items)), blockSelfApproval: true, requiredApprovals: Number(batch.requiredApprovals ?? 1) };
  const user = actor.user as { _id: string; role?: string; status?: string };
  const eligibility = batchEligibility(rule, { _id: String(actor.id ?? user._id), role: user.role, status: user.status }, batch, await approverAccessFor(ctx, societyId, policy.approverAccess));
  if (!eligibility.eligible) throw new Error(eligibility.reason.replace(/claim/g, "batch"));
  const approvals = [...(batch.approvals ?? []), { userId: String(actor.id ?? user._id), name: actor.name, ...(actor.role ? { role: actor.role } : {}), atISO: nowISO() }];
  const done = approvalProgress(rule, { amountCents: batch.totalCents, approvals }).complete;
  await ctx.db.patch(id, {
    approvals,
    ...(done ? { status: "approved", approvedAtISO: nowISO() } : {}),
    timeline: [...(batch.timeline ?? []), event("approved", done ? "Approved" : `Approved (${approvals.length} of ${rule.requiredApprovals})`, actor.name)],
    updatedAtISO: nowISO(),
  });
  await notifyBatchChange(ctx, id, String(batch.status));
  return done ? "approved" : "awaiting_approval";
}

export async function declineBatchPortable(ctx: PortableMutationCtx, { id, reason }: { id: string; reason: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status !== "awaiting_approval" && batch.status !== "approved") throw new Error("Only a batch waiting for approval or approved (not yet sent) can go back to draft.");
  const text = reason.trim();
  if (!text) throw new Error("Say why it's going back.");
  const actor = await actorFor(ctx, String(batch.societyId));
  await ctx.db.patch(id, {
    status: "draft",
    approvals: [],
    files: [],
    declinedReason: text.slice(0, 500),
    timeline: [...(batch.timeline ?? []), event("declined", `Sent back to draft: ${text.slice(0, 200)}`, actor.name)],
    updatedAtISO: nowISO(),
  });
  await notifyBatchChange(ctx, id, String(batch.status));
  return null;
}

export async function cancelBatchPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (!["draft", "awaiting_approval", "approved"].includes(String(batch.status))) throw new Error("A batch that was sent can't be canceled. Reverse the payments on the bills and claims instead.");
  const actor = await actorFor(ctx, String(batch.societyId));
  await ctx.db.patch(id, { status: "canceled", canceledAtISO: nowISO(), timeline: [...(batch.timeline ?? []), event("canceled", "Canceled", actor.name)], updatedAtISO: nowISO() });
  return null;
}

/* ------------------------------------------------------------------ files */

export type FileRequest = {
  batch: PortableDoc;
  settings: PortableDoc;
  format: PaymentFileFormat;
  fileCreationNumber?: number;
  transactionCode: string;
  items: Array<BatchItem & { payeeVaultItemId: string; payeeEmail?: string }>;
  today: string;
};

/**
 * What the hosted server needs to make the bank file, checked: an approved
 * batch, every payee with bank details on file, the bank settings complete,
 * and (CPA-005) a file number no other unconfirmed file is using.
 */
export async function fileRequestFor(ctx: PortableQueryCtx, { id, format }: { id: string; format?: string }): Promise<FileRequest> {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.format === "manual") throw new Error("A run of e-Transfers and cheques has no bank file. Send each payment, then confirm the run was sent.");
  if (batch.status !== "approved") throw new Error("Approve the batch before making its bank file.");
  const societyId = String(batch.societyId);
  if (format && format !== batch.format) throw new Error("Use the format the batch was approved for.");
  const chosen = batch.format as PaymentFileFormat;
  if (!isPaymentFileFormat(chosen)) throw new Error("Choose a file format.");
  const settings = await settingsRow(ctx, societyId);
  if (!settings) throw new Error("Fill in the bank file settings first.");
  if (batch.approvedFileSettings !== await fileSettingsVersion(ctx, societyId, settings, chosen)) {
    throw new Error("The bank file settings changed since submission. Return the batch to draft and submit it for a new review.");
  }
  const pending = ((batch.items ?? []) as BatchItem[]).filter((row) => row.status !== "removed");
  const current = await buildItems(ctx, societyId, sourceInputs(pending), batch._id);
  if (current.some((item, index) => item.amountCents !== pending[index]?.amountCents || item.payeeName !== pending[index]?.payeeName)) {
    throw new Error("A payment changed since submission. Return the batch to draft for a new review.");
  }
  const items: FileRequest["items"] = [];
  for (const item of pending) {
    const payee = item.payeeId ? await getOwned(ctx, "paymentPayees", item.payeeId, societyId) : null;
    const version = await bankingVersion(ctx, societyId, payee?.bankingVaultItemId);
    if (!payee?.bankingVaultItemId || payee.status !== "active" || !version || item.approvedBankingVersion !== version) {
      throw new Error(`${item.payeeName}'s bank details changed since submission. Return the batch to draft for a new review.`);
    }
    items.push({ ...item, payeeVaultItemId: String(payee.bankingVaultItemId), ...(payee.email ? { payeeEmail: String(payee.email) } : {}) });
  }
  let fileCreationNumber: number | undefined;
  if (chosen === "cpa005") {
    if (!settings.originatorId || !settings.destinationDataCentre || !settings.originatorShortName || !settings.originatorLongName || !settings.returnBankingVaultItemId) {
      throw new Error("Fill in the CPA-005 settings (originator ID, data centre, names and your own account for returns) first.");
    }
    const previous = ((batch.files ?? []) as Array<{ fileCreationNumber?: number }>).find((file) => file.fileCreationNumber)?.fileCreationNumber;
    fileCreationNumber = previous ?? Number(settings.nextFileCreationNumber ?? 1);
    if (!previous) {
      const others = await ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
      const holder = others.find((other) => other._id !== batch._id && other.status === "approved" && ((other.files ?? []) as Array<{ fileCreationNumber?: number }>).some((file) => file.fileCreationNumber === fileCreationNumber));
      if (holder) throw new Error(`Batch ${holder.number} has a bank file with number ${fileCreationNumber} that isn't confirmed sent. Confirm it was sent, or send it back to draft, before making another CPA-005 file.`);
    }
  }
  const file = (batch.files as Array<{ creationDate?: string }> | undefined)?.[0];
  const today = await organizationDate(ctx, societyId);
  if (chosen === "cpa005" && file?.creationDate && addDays(file.creationDate, 7) < today) {
    throw new Error("This bank file is more than seven days old. If it has not been uploaded, return the batch to draft and submit it again.");
  }
  const isPayroll = items.some((item) => item.kind === "payroll");
  const isClaims = items.every((item) => item.kind === "expense_claim");
  return {
    batch,
    settings,
    format: chosen,
    ...(fileCreationNumber ? { fileCreationNumber } : {}),
    transactionCode: isPayroll ? CPA_TRANSACTION_CODES.payroll : isClaims ? CPA_TRANSACTION_CODES.expensePayment : CPA_TRANSACTION_CODES.accountsPayable,
    items,
    today: file?.creationDate ?? today,
  };
}

/** Note on the batch that its file was made (never the file itself). */
export async function recordFileMade(ctx: PortableMutationCtx, input: { id: string; format: PaymentFileFormat; fileCreationNumber?: number; fileName: string; creationDate: string; sha256: string; totalCents: number; paymentCount: number }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", input.id);
  const previous = (batch.files as Array<{ sha256: string }> | undefined)?.[0];
  if (previous) {
    if (previous.sha256 !== input.sha256) throw new Error("The bank file contents changed. Return the batch to draft for a new review.");
    return false;
  }
  const actor = await actorFor(ctx, String(batch.societyId));
  const file = { creationDate: input.creationDate, format: input.format, ...(input.fileCreationNumber ? { fileCreationNumber: input.fileCreationNumber } : {}), fileName: input.fileName, sha256: input.sha256, totalCents: input.totalCents, paymentCount: input.paymentCount, generatedAtISO: nowISO(), generatedByName: actor.name };
  await ctx.db.patch(batch._id, {
    files: [file],
    timeline: [...(batch.timeline ?? []), event("file", `Bank file made: ${input.fileName}`, actor.name)],
    updatedAtISO: nowISO(),
  });
  return true;
}

/* -------------------------------------------------------- sent & matched */

/**
 * The file was uploaded to the bank: bills and claims are paid (posted to
 * Payments in transit) and the CPA-005 file number is used up.
 */
export async function confirmSentPortable(ctx: PortableMutationCtx, { id, payments }: { id: string; payments?: Array<{ key: string; method?: string; reference: string }> }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status === "sent" || batch.status === "matched") return null;
  if (batch.status !== "approved") throw new Error("Only an approved batch can be marked sent.");
  const manual = batch.format === "manual";
  if (!manual && !(batch.files ?? []).some((file: { format: string }) => file.format === batch.format)) throw new Error("Make the approved bank file first.");
  const societyId = String(batch.societyId);
  const actor = await actorFor(ctx, societyId);
  const today = await organizationDate(ctx, societyId);
  const block = await postingBlock(ctx, societyId, today);
  if (block) throw new Error(block);
  const currency = await workspaceCurrency(ctx, societyId);
  // A bank file's payments sit in "Payments in transit" until the bank's single debit is matched;
  // e-Transfers and cheques leave the run's bank account one by one.
  const paidFrom = manual ? String(batch.fundingAccountId ?? "") : String((await ensureNamedAccount(ctx, societyId, "paymentsClearing", currency))._id);
  if (manual && !paidFrom) throw new Error("Choose the bank account these payments come out of, then submit the run again.");
  const items = (batch.items ?? []) as BatchItem[];
  const sentBy = new Map((payments ?? []).map((row) => [row.key, row]));
  if (manual) {
    for (const item of items) {
      if (item.status !== "pending") continue;
      const row = sentBy.get(item.key);
      const method = row?.method ?? item.method ?? "e_transfer";
      if (!isManualPaymentMethod(method)) throw new Error(`Choose e-Transfer or cheque for ${item.payeeName}.`);
      const problem = manualReferenceProblem(method, row?.reference);
      if (problem) throw new Error(`${item.payeeName}: ${problem}`);
    }
  }
  // Cheques go into the cheque register: one cheque per number, paying one payee, a number not used before on the account.
  const chequeGroups = manual ? chequeGroupsOf(items, sentBy) : new Map<string, BatchItem[]>();
  for (const [number, group] of chequeGroups) {
    if (new Set(group.map((item) => item.payeeId ?? item.payeeName)).size > 1) throw new Error(`Cheque ${number} can pay only one payee. Give each payee's cheque its own number.`);
    await assertChequeNumberFree(ctx, societyId, paidFrom, number);
  }
  const next: BatchItem[] = [];
  for (const item of items) {
    if (item.status !== "pending" || item.kind === "payroll") { next.push(item); continue; }
    const row = sentBy.get(item.key);
    const method = manual ? (row?.method ?? item.method ?? "e_transfer") : "eft";
    const reference = manual ? String(row?.reference ?? "").trim() : String(batch.number);
    const label = manual ? `${MANUAL_PAYMENT_METHOD_LABELS[method as ManualPaymentMethod]} ${reference} (run ${batch.number})` : String(batch.number);
    if (item.kind === "bill") {
      const result = await recordBillPayment(ctx, { id: String(item.billId), date: today, amountCents: item.amountCents, method, reference, note: `Payment batch ${batch.number}`, cashAccountId: paidFrom, registerCheque: false, offerRemittance: false });
      next.push({ ...item, status: "paid", billPaymentKey: result.key, ...(manual ? { method, paymentReference: reference } : {}) });
    } else {
      await setExpenseStatus(ctx, { id: String(item.expenseReportId), status: "Paid", paymentReference: label, expenseAccountId: item.expenseAccountId, bankAccountId: paidFrom, paymentMethod: method, registerCheque: false, offerRemittance: false });
      next.push({ ...item, status: "paid", ...(manual ? { method, paymentReference: reference } : {}) });
    }
  }
  for (const [number, group] of chequeGroups) {
    await registerRunCheque(ctx, { societyId, batch, number, bankAccountId: paidFrom, date: today, items: group.map((item) => next.find((row) => row.key === item.key) ?? item), actor });
  }
  const files = (batch.files ?? []) as Array<{ fileCreationNumber?: number }>;
  const used = files.find((file) => file.fileCreationNumber)?.fileCreationNumber;
  if (used) {
    const settings = await ensureSettings(ctx, societyId);
    if (Number(settings.nextFileCreationNumber ?? 1) === used) await ctx.db.patch(settings._id, { nextFileCreationNumber: used >= 9999 ? 1 : used + 1, updatedAtISO: nowISO() });
  }
  await ctx.db.patch(id, {
    items: next,
    status: "sent",
    sentAtISO: nowISO(),
    sentByName: actor.name,
    timeline: [...(batch.timeline ?? []), event("sent", manual ? "e-Transfers and cheques confirmed sent" : "Confirmed sent to the bank", actor.name)],
    updatedAtISO: nowISO(),
  });
  // The audit log records who confirmed it (stamped with the acting user and channel) and, for a manual run, each payment's reference.
  const paidNow = next.filter((item, index) => item.status === "paid" && items[index]?.status === "pending");
  const references = manual
    ? paidNow.map((item) => `${item.payeeName} ${money(item.amountCents)} by ${MANUAL_PAYMENT_METHOD_LABELS[(item.method ?? "e_transfer") as ManualPaymentMethod] ?? "payment"} ${item.paymentReference ?? ""}`.trim()).join("; ")
    : "";
  await ctx.db.insert("activity", {
    societyId,
    actor: actor.name,
    entityType: "paymentBatches",
    subjectId: String(batch._id),
    entityId: String(batch._id),
    action: manual ? "payment-run-sent" : "payment-batch-sent",
    summary: (manual
      ? `Confirmed payment run ${batch.number} sent (${paidNow.length} payment${paidNow.length === 1 ? "" : "s"}): ${references}`
      : `Confirmed payment batch ${batch.number} sent to the bank (${paidNow.length} payment${paidNow.length === 1 ? "" : "s"}).`).slice(0, 1000),
    createdAtISO: nowISO(),
  });
  await notifyBatchChange(ctx, id, String(batch.status));
  // One remittance advice per payee for what this batch paid (sent, asked or skipped by each payee's setting).
  const remittance = await offerForBatch(ctx, await getOwned(ctx, "paymentBatches", id, societyId), new Set(paidNow.map((item) => item.key)), today);
  return { remittance };
}

/** A manual run's pending cheque payments, by cheque number. */
function chequeGroupsOf(items: readonly BatchItem[], sentBy: ReadonlyMap<string, { method?: string; reference: string }>): Map<string, BatchItem[]> {
  const groups = new Map<string, BatchItem[]>();
  for (const item of items) {
    if (item.status !== "pending" || item.kind === "payroll") continue;
    const row = sentBy.get(item.key);
    if ((row?.method ?? item.method) !== "cheque") continue;
    const number = String(row?.reference ?? "").trim();
    if (!number) continue;
    groups.set(number, [...(groups.get(number) ?? []), item]);
  }
  return groups;
}

/** One cheque of a manual run in the cheque register: the payee's bills and claims it paid. */
async function registerRunCheque(ctx: PortableMutationCtx, input: { societyId: string; batch: PortableDoc; number: string; bankAccountId: string; date: string; items: BatchItem[]; actor: { id?: string; name: string } }) {
  const applications: Array<{ kind: "batch_item"; batchId: string; itemKey: string; billId?: string; paymentKey?: string; expenseReportId?: string; accountId?: string; amountCents: number; label: string }> = [];
  const entryIds: string[] = [];
  let sourceKey = "";
  let vendorId: string | undefined;
  let claimantUserId: string | undefined;
  for (const item of input.items) {
    if (item.kind === "bill" && item.billId && item.billPaymentKey) {
      const bill = await getOwned(ctx, "bills", item.billId, input.societyId);
      const payment = ((bill.payments ?? []) as Array<{ key: string; journalEntryId?: string }>).find((row) => row.key === item.billPaymentKey);
      if (payment?.journalEntryId) entryIds.push(payment.journalEntryId);
      vendorId ??= bill.vendorId as string | undefined;
      sourceKey ||= billPaymentChequeKey(item.billId, item.billPaymentKey);
      applications.push({ kind: "batch_item", batchId: String(input.batch._id), itemKey: item.key, billId: item.billId, paymentKey: item.billPaymentKey, amountCents: item.amountCents, label: `${bill.vendorName ?? item.payeeName}${bill.billNumber ? ` · bill ${bill.billNumber}` : ""}` });
    } else if (item.kind === "expense_claim" && item.expenseReportId) {
      const claim = await getOwned(ctx, "expenseReports", item.expenseReportId, input.societyId);
      if (claim.journalEntryId) entryIds.push(String(claim.journalEntryId));
      claimantUserId ??= claim.claimantUserId as string | undefined;
      sourceKey ||= claimChequeKey(item.expenseReportId, String(claim.paidAtISO ?? input.date));
      applications.push({ kind: "batch_item", batchId: String(input.batch._id), itemKey: item.key, expenseReportId: item.expenseReportId, ...(item.expenseAccountId ? { accountId: item.expenseAccountId } : {}), amountCents: item.amountCents, label: `${claim.title} · ${claim.claimantName}` });
    }
  }
  if (!applications.length) return null;
  return registerCheque(ctx, {
    societyId: input.societyId,
    bankAccountId: input.bankAccountId,
    number: input.number,
    date: input.date,
    payeeName: input.items[0].payeeName,
    ...(input.items[0].payeeId ? { payeeId: input.items[0].payeeId } : {}),
    ...(vendorId ? { vendorId } : {}),
    ...(claimantUserId ? { claimantUserId } : {}),
    amountCents: applications.reduce((sum, row) => sum + row.amountCents, 0),
    currency: String(input.batch.currency ?? "CAD"),
    memo: `Payment run ${input.batch.number}`,
    pays: "batch_item",
    applications,
    journalEntryIds: entryIds,
    source: "payment_run",
    sourceKey,
    actor: input.actor,
  });
}

/**
 * A paid item's money came back (a returned EFT, a cancelled cheque, a
 * bounced e-Transfer). The bill payment gets dated reversal entries (the
 * bill is owed again), or the claim's reimbursement is reversed and the claim
 * goes back to Approved, ready to pay again. The payee's bank details are
 * flagged for checking until they are saved again. A returned EFT lands back
 * in the bank as a deposit; categorise it to Payments in transit.
 */
export async function markItemReturnedPortable(ctx: PortableMutationCtx, args: { id: string; itemKey: string; reason: string; date?: string; /** A voided or stopped cheque never reached the payee's bank: their bank details are not in question. */ keepBankDetails?: boolean }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", args.id);
  if (batch.status !== "sent" && batch.status !== "matched") throw new Error("Only a payment from a sent batch can come back.");
  const societyId = String(batch.societyId);
  const reason = args.reason.trim().slice(0, 500);
  if (!reason) throw new Error("Say why the payment came back.");
  const items = (batch.items ?? []) as BatchItem[];
  const item = items.find((row) => row.key === args.itemKey);
  if (!item) throw new Error("That payment is no longer in the batch.");
  if (item.status === "returned") return null;
  if (item.status !== "paid") throw new Error("Only a paid item can be marked returned.");
  if (item.kind === "payroll") throw new Error("Net pay that came back is corrected on the payroll itself.");
  const today = await organizationDate(ctx, societyId);
  const date = args.date ?? today;
  if (!isCalendarDate(date) || date > today) throw new Error("Choose the date the payment came back, today or earlier.");
  const actor = await actorFor(ctx, societyId);
  if (item.kind === "bill") {
    if (!item.billPaymentKey) throw new Error("This bill payment can't be found on the bill.");
    await reverseBillPayment(ctx, { id: String(item.billId), paymentKey: item.billPaymentKey, date, reason: `Payment came back: ${reason}` });
  } else {
    await reopenReturnedClaim(ctx, societyId, String(item.expenseReportId), date, reason, actor);
  }
  const at = nowISO();
  let bankDetailsFlagged = false;
  if (item.payeeId && !args.keepBankDetails) {
    const payee = await ctx.db.get(item.payeeId, "paymentPayees");
    if (payee && String(payee.societyId) === societyId) {
      await ctx.db.patch(payee._id, { bankingNeedsCheckAtISO: at, updatedAtISO: at });
      bankDetailsFlagged = Boolean(payee.bankingVaultItemId);
    }
  }
  await ctx.db.patch(batch._id, {
    items: items.map((row) => (row.key === item.key ? { ...row, status: "returned" as const, returnedAtISO: at, returnedDate: date, returnReason: reason, returnedByName: actor.name } : row)),
    timeline: [...(batch.timeline ?? []), event("returned", `${item.payeeName}'s ${money(item.amountCents)} came back: ${reason.slice(0, 200)}`, actor.name)],
    updatedAtISO: at,
  });
  // The audit log records who marked it (stamped with the acting user and channel), and that the payee's bank details were flagged.
  await ctx.db.insert("activity", {
    societyId,
    actor: actor.name,
    entityType: "paymentBatches",
    subjectId: String(batch._id),
    entityId: String(batch._id),
    action: "payment-returned",
    summary: `Marked ${item.payeeName}'s ${money(item.amountCents)} from ${batch.format === "manual" ? "payment run" : "payment batch"} ${batch.number} as returned (${date}): ${reason.slice(0, 200)}${bankDetailsFlagged ? `. ${item.payeeName}'s bank details are flagged for checking.` : ""}`.slice(0, 500),
    createdAtISO: at,
  });
  await notifyPaymentReturned(ctx, {
    societyId,
    batch: { _id: String(batch._id), number: batch.number as string | number | undefined, format: batch.format as string | undefined },
    item: { kind: item.kind, billId: item.billId, expenseReportId: item.expenseReportId, payeeName: item.payeeName, amountCents: item.amountCents },
    reason,
    bankDetailsFlagged,
  });
  return null;
}

type ClaimRow = PortableDoc & { societyId: string; status: string; title?: string; claimantName?: string; journalEntryId?: string; approvalTrail?: unknown[] };

/** Reverse a paid claim's reimbursement entry on `date` and put the claim back to Approved. */
export async function reopenReturnedClaim(ctx: PortableMutationCtx, societyId: string, claimId: string, date: string, reason: string, actor: { id?: string; name: string; role?: string }) {
  const claim = await getOwned<ClaimRow>(ctx, "expenseReports", claimId, societyId);
  if (claim.status !== "Paid") throw new Error(`${claim.claimantName ?? "The"} claim isn't marked paid any more.`);
  if (claim.journalEntryId) {
    const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", claim.journalEntryId)).take(200);
    if (lines.length) {
      await postJournalOnce(ctx, {
        societyId,
        source: "expense_report_return",
        key: `claim:${claim._id}:return:${claim.journalEntryId}`,
        date,
        memo: `Reimbursement came back: ${claim.title ?? "claim"} (${claim.claimantName ?? "claimant"})`,
        lines: lines.map((line) => ({
          accountId: String(line.accountId),
          side: line.side === "debit" ? "credit" as const : "debit" as const,
          amountCents: Number(line.amountCents),
          description: `Returned: ${String(line.description ?? claim.title ?? "reimbursement")}`.slice(0, 200),
        })),
        ...(actor.id ? { createdByUserId: actor.id } : {}),
      });
    }
  }
  const at = nowISO();
  await ctx.db.patch(claim._id, {
    status: "Approved",
    journalEntryId: undefined,
    paidAtISO: undefined,
    paymentReference: undefined,
    approvalTrail: [...(Array.isArray(claim.approvalTrail) ? claim.approvalTrail : []), { action: "payment_returned", atISO: at, actorName: actor.name, ...(actor.id ? { actorUserId: actor.id } : {}), note: reason.slice(0, 300) }].slice(-100),
    updatedAtISO: at,
  });
  // A cheque that paid this reimbursement is void in the register now.
  await voidChequeForReversal(ctx, societyId, { sourcePrefix: `claim:${claim._id}:` }, reason, actor.name);
}

/** Match the bank's single debit for the batch. */
export async function matchBankDebitPortable(ctx: PortableMutationCtx, { id, financialTransactionId }: { id: string; financialTransactionId: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.format === "manual") throw new Error("Each e-Transfer and cheque in a manual run matches its own bank line, from the bill or the transaction.");
  if (batch.status !== "sent") throw new Error("Only a sent batch can be matched to its bank debit.");
  const societyId = String(batch.societyId);
  const txn = await getOwned(ctx, "financialTransactions", financialTransactionId, societyId);
  if (-Number(txn.amountCents) !== Number(batch.totalCents)) throw new Error(`Match a bank withdrawal of exactly ${money(batch.totalCents)}.`);
  if (txn.matchedKind) throw new Error("That bank line is already matched to something else.");
  const bankAccountId = await cashLedgerAccountId(ctx, societyId, String(txn.accountId));
  const bankAccount = await getOwned(ctx, "financialAccounts", bankAccountId, societyId);
  if (bankAccount.currency !== batch.currency) throw new Error("Match a debit in the batch currency.");
  if (batch.fundingAccountId && batch.fundingAccountId !== txn.accountId && batch.fundingAccountId !== bankAccountId) {
    throw new Error("Match a debit from the funding bank account selected for the batch.");
  }
  const actor = await actorFor(ctx, societyId);
  const items = (batch.items ?? []) as BatchItem[];
  const payroll = items.filter((item) => item.kind === "payroll" && item.status === "pending");
  const at = nowISO();
  if (payroll.length) {
    // The payroll records its own net-pay settlement against the bank line
    // (posted to the ledger when the payroll accrual was posted).
    const calculation = await getOwned(ctx, "payrollCalculations", String(payroll[0].payrollCalculationId), societyId);
    await recordPayrollPayment(ctx, {
      societyId,
      id: String(payroll[0].payrollCalculationId),
      transactionId: txn._id,
      date: String(txn.date),
      reference: String(batch.number),
      idempotencyKey: `batch:${batch._id}`,
      method: "direct_deposit",
      postToLedger: Boolean(calculation.journalEntryIds?.length),
    });
    await ctx.db.patch(id, {
      items: items.map((item) => (item.kind === "payroll" ? { ...item, status: "paid" as const } : item)),
      status: "matched",
      financialTransactionId: txn._id,
      matchedAtISO: at,
      timeline: [...(batch.timeline ?? []), event("matched", `Matched to the bank debit of ${txn.date}; payroll net pay recorded`, actor.name)],
      updatedAtISO: at,
    });
    return null;
  }
  const currency = await workspaceCurrency(ctx, societyId);
  const clearing = await ensureNamedAccount(ctx, societyId, "paymentsClearing", currency);
  const block = await postingBlock(ctx, societyId, String(txn.date));
  if (block) throw new Error(block);
  const voidedTransactionEntryId = await claimDeposit(ctx, societyId, txn._id);
  const { entryId } = await postJournalOnce(ctx, {
    societyId,
    source: MATCH_SOURCE,
    key: `batch:${batch._id}:${txn._id}`,
    date: String(txn.date),
    memo: `Payment batch ${batch.number} left the bank`,
    lines: [
      { accountId: String(clearing._id), side: "debit", amountCents: batch.totalCents, description: `Payment batch ${batch.number}` },
      { accountId: bankAccountId, side: "credit", amountCents: batch.totalCents, description: `Payment batch ${batch.number}`, financialTransactionId: txn._id },
    ],
    ...(actor.id ? { createdByUserId: actor.id } : {}),
  });
  await ctx.db.patch(txn._id, {
    matchedKind: "payment_batch",
    matchedId: batch._id,
    category: String(clearing.name),
    accountingAccountId: clearing._id,
    reconciledAtISO: txn.reconciledAtISO ?? at,
    reconciledByName: txn.reconciledByName ?? actor.name,
    reconciliationNote: `Payment batch ${batch.number}`,
  });
  await ctx.db.patch(id, {
    status: "matched",
    financialTransactionId: txn._id,
    clearingJournalEntryId: entryId,
    ...(voidedTransactionEntryId ? { voidedTransactionEntryId } : {}),
    matchedAtISO: at,
    timeline: [...(batch.timeline ?? []), event("matched", `Matched to the bank debit of ${txn.date}`, actor.name)],
    updatedAtISO: at,
  });
  return entryId;
}

export async function unmatchBankDebitPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status !== "matched") return null;
  if (((batch.items ?? []) as BatchItem[]).some((item) => item.kind === "payroll")) throw new Error("A payroll batch's payment is recorded on the payroll; correct it there.");
  const societyId = String(batch.societyId);
  await voidJournalEntry(ctx, societyId, batch.clearingJournalEntryId);
  await restoreDepositEntry(ctx, societyId, batch.voidedTransactionEntryId);
  const txn = batch.financialTransactionId ? await ctx.db.get(String(batch.financialTransactionId), "financialTransactions") : null;
  if (txn && txn.societyId === societyId && txn.matchedKind === "payment_batch") {
    await ctx.db.patch(txn._id, { matchedKind: undefined, matchedId: undefined, reconciledAtISO: undefined, reconciledByName: undefined, reconciliationNote: undefined, category: undefined, accountingAccountId: undefined });
  }
  const actor = await actorFor(ctx, societyId);
  await ctx.db.patch(id, {
    status: "sent",
    financialTransactionId: undefined,
    clearingJournalEntryId: undefined,
    voidedTransactionEntryId: undefined,
    matchedAtISO: undefined,
    timeline: [...(batch.timeline ?? []), event("unmatched", "Bank debit unmatched", actor.name)],
    updatedAtISO: nowISO(),
  });
  return null;
}
