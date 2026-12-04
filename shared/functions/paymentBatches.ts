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
 * Bank details never pass through these functions: payees and settings carry
 * only a masked summary and the vault id.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { actorFor, approverAccessFor, loadApprovalPolicy, ruleFor } from "./expenseReports";
import { recordPaymentPortable as recordBillPayment } from "./bills";
import { setStatusPortable as setExpenseStatus } from "./expenseReports";
import { recordPaymentPortable as recordPayrollPayment } from "./payrollCalculationLifecycle";
import { payrollHydrate } from "./payrollCalculationData";
import { cashLedgerAccountId } from "./bankAccounts";
import { claimDeposit, restoreDepositEntry } from "./invoiceLedger";
import { ensureNamedAccount, organizationDate, postJournalOnce, postingBlock, randomKey, voidJournalEntry, workspaceCurrency } from "./ledgerOps";
import { approvalProgress, approverEligibility } from "../expenseApprovals";
import { notifyBatchChange } from "./financeNotifications";
import { principalHasPermission, requirePermissionPortable } from "./permissions";
import { billPaidCents, billTotalCents, canPayStatus, deriveBillStatus, isUnpostedImportedBill } from "../bills";
import { PAYMENT_FILE_FORMATS, type PaymentFileFormat } from "../paymentFiles";
import { CPA_TRANSACTION_CODES } from "../cpa005";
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
  amountCents: number;
  reference: string;
  expenseAccountId?: string;
  status: "pending" | "paid" | "removed";
  billPaymentKey?: string;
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
    status: payee.status as "active" | "archived",
  };
}

/** Items of open batches (draft to sent), by source record, so nothing is paid twice. */
function itemsInOpenBatches(batches: readonly PortableDoc[], exceptBatchId?: string): Set<string> {
  const keys = new Set<string>();
  for (const batch of batches) {
    if (!OPEN_STATUSES.has(String(batch.status)) || batch._id === exceptBatchId) continue;
    for (const item of (batch.items ?? []) as BatchItem[]) {
      if (item.status === "removed") continue;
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
  const batchViews = batches
    .sort((a, b) => String(b.createdAtISO).localeCompare(String(a.createdAtISO)))
    .map((batch) => {
      const rule = ruleFor(policy.rules, batch.totalCents, batchApprovalSubject(batch.items));
      const progress = approvalProgress({ requiredApprovals: batch.requiredApprovals ?? rule.requiredApprovals }, { amountCents: batch.totalCents, approvals: batch.approvals });
      const eligibility = batch.status === "awaiting_approval"
        ? approverEligibility({ ...rule, blockSelfApproval: true }, { _id: viewerId, role: viewer.role, status: viewer.status }, { amountCents: batch.totalCents, claimantUserId: batch.makerKey ?? batch.createdByUserId, approvals: batch.approvals }, access)
        : { eligible: false as const, reason: "" };
      return {
        _id: batch._id,
        number: String(batch.number),
        status: batch.status as "draft" | "awaiting_approval" | "approved" | "sent" | "matched" | "canceled",
        paymentDate: String(batch.paymentDate),
        currency: String(batch.currency),
        format: batch.format as PaymentFileFormat,
        totalCents: Number(batch.totalCents),
        items: ((batch.items ?? []) as BatchItem[]).filter((item) => item.status !== "removed").filter((item) => seesPayroll || item.kind !== "payroll").map((item) => {
          const payee = item.payeeId ? payees.find((row) => row._id === item.payeeId) : undefined;
          const { approvedBankingVersion: _version, approvedBankingMask: _mask, ...visible } = item;
          return { ...visible, banking: item.approvedBankingMask ?? payee?.bankingMasked as { institution: string; transitMasked: string; accountMasked: string } | undefined, hasBanking: Boolean(payee?.bankingVaultItemId) };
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
      defaultFormat: (PAYMENT_FILE_FORMATS as readonly string[]).includes(String(settings?.defaultFormat)) ? (settings!.defaultFormat as PaymentFileFormat) : "cpa005",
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
  if (args.defaultFormat !== undefined && !(PAYMENT_FILE_FORMATS as readonly string[]).includes(args.defaultFormat)) throw new Error("Choose a file format.");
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

async function buildItems(ctx: PortableQueryCtx, societyId: string, inputs: readonly ItemInput[], exceptBatchId?: string): Promise<BatchItem[]> {
  if (!inputs.length) throw new Error("Choose at least one payment.");
  if (inputs.length > 500) throw new Error("A batch holds at most 500 payments.");
  const [batches, currency, today] = await Promise.all([
    ctx.db.query("paymentBatches").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    workspaceCurrency(ctx, societyId),
    organizationDate(ctx, societyId),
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
    const payee = input.payeeId ? await getOwned(ctx, "paymentPayees", input.payeeId, societyId) : null;
    if (payee && payee.status === "archived") throw new Error(`${payee.name} is archived.`);
    if (input.kind === "bill") {
      const bill = await getOwned(ctx, "bills", String(input.billId), societyId);
      if (payee?.counterpartyId && payee.counterpartyId !== bill.vendorId) throw new Error("Choose a payee linked to this bill’s vendor.");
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

export async function createBatchPortable(ctx: PortableMutationCtx, args: { societyId: string; paymentDate: string; format: string; items: ItemInput[] }) {
  if (!isCalendarDate(args.paymentDate)) throw new Error("Choose the payment date.");
  if (!(PAYMENT_FILE_FORMATS as readonly string[]).includes(args.format)) throw new Error("Choose a file format.");
  const items = await buildItems(ctx, args.societyId, args.items);
  const actor = await actorFor(ctx, args.societyId);
  const settings = await ensureSettings(ctx, args.societyId);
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
    ...(settings.fundingAccountId ? { fundingAccountId: settings.fundingAccountId } : {}),
    approvals: [],
    files: [],
    timeline: [event("created", `Batch created with ${items.length} payment${items.length === 1 ? "" : "s"}`, actor.name)],
    makerKey: String(actor.id ?? actor.user._id),
    ...(actor.id ? { createdByUserId: actor.id } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
}

export async function updateBatchPortable(ctx: PortableMutationCtx, args: { id: string; paymentDate?: string; format?: string; items?: ItemInput[] }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", args.id);
  if (batch.status !== "draft") throw new Error("Only a draft batch can be changed. Send it back to draft first.");
  if (args.paymentDate !== undefined && !isCalendarDate(args.paymentDate)) throw new Error("Choose the payment date.");
  if (args.format !== undefined && !(PAYMENT_FILE_FORMATS as readonly string[]).includes(args.format)) throw new Error("Choose a file format.");
  const items = args.items ? await buildItems(ctx, String(batch.societyId), args.items, batch._id) : undefined;
  await ctx.db.patch(batch._id, {
    ...(args.paymentDate ? { paymentDate: args.paymentDate } : {}),
    ...(args.format ? { format: args.format } : {}),
    ...(items ? { items, totalCents: items.reduce((sum, item) => sum + item.amountCents, 0) } : {}),
    updatedAtISO: nowISO(),
  });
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
  const items = await buildItems(ctx, societyId, sourceInputs(pending), batch._id);
  const settings = await ensureSettings(ctx, societyId);
  if (batch.format === "cpa005" && (!settings.originatorId || !settings.destinationDataCentre || !settings.originatorShortName || !settings.originatorLongName ||
      !await bankingVersion(ctx, societyId, settings.returnBankingVaultItemId))) {
    throw new Error("Complete the CPA-005 bank file settings and save the return account first.");
  }
  for (const item of items) {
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
    fundingAccountId: settings.fundingAccountId,
    approvedFileSettings: await fileSettingsVersion(ctx, societyId, settings, batch.format),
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
  const eligibility = approverEligibility(rule, { _id: String(actor.id ?? user._id), role: user.role, status: user.status }, { amountCents: batch.totalCents, claimantUserId: batch.makerKey ?? batch.createdByUserId, approvals: batch.approvals }, await approverAccessFor(ctx, societyId, policy.approverAccess));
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
  if (batch.status !== "approved") throw new Error("Approve the batch before making its bank file.");
  const societyId = String(batch.societyId);
  if (format && format !== batch.format) throw new Error("Use the format the batch was approved for.");
  const chosen = batch.format as PaymentFileFormat;
  if (!(PAYMENT_FILE_FORMATS as readonly string[]).includes(chosen)) throw new Error("Choose a file format.");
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
export async function confirmSentPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
  if (batch.status === "sent" || batch.status === "matched") return null;
  if (batch.status !== "approved") throw new Error("Only an approved batch can be marked sent.");
  if (!(batch.files ?? []).some((file: { format: string }) => file.format === batch.format)) throw new Error("Make the approved bank file first.");
  const societyId = String(batch.societyId);
  const actor = await actorFor(ctx, societyId);
  const today = await organizationDate(ctx, societyId);
  const block = await postingBlock(ctx, societyId, today);
  if (block) throw new Error(block);
  const currency = await workspaceCurrency(ctx, societyId);
  const clearing = await ensureNamedAccount(ctx, societyId, "paymentsClearing", currency);
  const items = (batch.items ?? []) as BatchItem[];
  const next: BatchItem[] = [];
  for (const item of items) {
    if (item.status !== "pending" || item.kind === "payroll") { next.push(item); continue; }
    if (item.kind === "bill") {
      const result = await recordBillPayment(ctx, { id: String(item.billId), date: today, amountCents: item.amountCents, method: "eft", reference: String(batch.number), note: `Payment batch ${batch.number}`, cashAccountId: String(clearing._id) });
      next.push({ ...item, status: "paid", billPaymentKey: result.key });
    } else {
      await setExpenseStatus(ctx, { id: String(item.expenseReportId), status: "Paid", paymentReference: String(batch.number), expenseAccountId: item.expenseAccountId, bankAccountId: String(clearing._id) });
      next.push({ ...item, status: "paid" });
    }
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
    timeline: [...(batch.timeline ?? []), event("sent", "Confirmed sent to the bank", actor.name)],
    updatedAtISO: nowISO(),
  });
  await notifyBatchChange(ctx, id, String(batch.status));
  return null;
}

/** Match the bank's single debit for the batch. */
export async function matchBankDebitPortable(ctx: PortableMutationCtx, { id, financialTransactionId }: { id: string; financialTransactionId: string }) {
  const batch = await requireOwnedRow(ctx, "paymentBatches", id);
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
