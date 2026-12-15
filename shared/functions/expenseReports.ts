/**
 * PORTABLE FUNCTIONS: the expense-reports domain
 * (list / upsert / setStatus / remove).
 *
 * Reads/writes the `expenseReports` table over `ctx.db`, and on payment posts a
 * double-entry journal entry to `journalEntries`/`journalLines`. Approval votes
 * follow `expenseApprovalRules` and the workspace's approver-access setting
 * (`expenseApprovalSettings`; by default approving needs finance edit access). Each handler
 * runs unchanged on hosted Convex, the local Dexie runtime, and the convex-test
 * oracle.
 *
 * Submitting a claim checks the workspace's expense-claim policy
 * (`expenseClaimPolicy`: receipt, note and timeliness thresholds; warn or
 * block, with an exception reason). When change control is on, approval-rule
 * edits wait in `approvalPolicyChanges` for a second approver.
 *
 * Mileage claims are priced on the server at the policy's mileage rate
 * (distance × rate) and need no receipt. A claim may be charged to a spend
 * budget its claimant is assigned to (shared/functions/spendBudgets.ts).
 */

import { getPortable as getAccessibleDocument, requireCitableDocument, requireDocumentAccess } from "./documents";
import { claimCitationIds, citedIds, syncCitations } from "./financeCitations";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, isActiveMembership, requireOwnedRow, principalUserId, requireSocietyMembership } from "./access";
import { hasPermission, requirePermissionPortable } from "./permissions";
import { isDateOnly, todayDateOnly } from "../dateOnly";
import { assertBooksOpen } from "./booksLock";
import { assertPeriodOpen } from "./accounting";
import { convertExpense, expenseCurrency, type ExpenseConversion, type OriginalExpense } from "../expenseCurrency";
import { releaseClaimReceipt } from "./receiptInbox";
import { cleanTaxCode, purchaseCostAndItc, splitLineTax } from "../salesTax/taxCodes";
import { assertTaxPeriodsOpen, claimsItc, loadSalesTaxSettings } from "./salesTaxLock";
import { ensureLedgerAccount } from "./invoiceLedger";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { prefAllows, type NotificationPrefRow } from "../notificationCatalog";
import {
  APPROVER_ACCESS_MODES,
  APPROVER_ROLES,
  DEFAULT_APPROVAL_RULES,
  DEFAULT_APPROVER_ACCESS,
  FINANCE_EDIT_REQUIRED_REASON,
  approverEligibility,
  diffApprovalRules,
  financeControlFindings,
  FINANCE_APPROVE_ROLES,
  capacityAmong,
  hasPayeeCondition,
  hasRequiredFrom,
  normalizeAppliesTo,
  normalizeApproverAccess,
  ruleForItem,
  rulesFromSigningAuthorities,
  validateApprovalRules,
  type ApprovalAppliesTo,
  type ApprovalItemKind,
  type ApprovalRule,
  type ApproverPerson,
  type ApproverAccess,
  type ApproverAccessContext,
  type ClaimForApproval,
} from "../expenseApprovals";
import { officerDirectory, resolveRequiredFromUserIds } from "./approvalGroups";
import { notifyApprovalRuleChangePending, notifyClaimStatus } from "./financeNotifications";
// The "needs you" count lives with the notifications that use the same approver logic.
export { waitingForMePortable } from "./financeNotifications";
import {
  CLAIM_POLICY_ENFORCEMENTS,
  claimPartyKey,
  claimPolicyIsActive,
  claimSubmissionDecision,
  describeClaimPolicy,
  evaluateClaimPolicy,
  findLikelyDuplicate,
  MIN_EXCEPTION_REASON_LENGTH,
  nextReminderAt,
  normalizeClaimPolicy,
  validateClaimPolicy,
  isMileageClaim,
  mileageAmountCents,
  validateMileage,
  MAX_MILEAGE_RATE_CENTS,
  type ClaimPolicyEnforcement,
  type ExpenseClaimPolicy,
  type MileageDetails,
} from "../expensePolicy";
import { cycleWindow, claimSpendEntries, type SpendBudgetLike } from "../spendBudgets";
import { loadSpendSources, requireBudgetForClaimant, type SpendBudgetRow } from "./spendBudgets";
import { claimReceiptId, cleanExpenseReportLines, expenseLineSummary, type ExpenseReportLine, type ReimbursementImportEntry } from "../reimbursements";
import { linkReimbursementEntry, releaseReimbursementEntries } from "./reimbursementHistory";
import { assertChequeNumberFree, claimChequeKey, referenceChequeNumber, registerCheque } from "./chequeRecords";
import { offerForClaim } from "./remittanceAdvice";

/** Statuses only the approval workflow may set (never a plain edit). */
const WORKFLOW_ONLY_STATUSES = new Set(["Approved", "Paid", "Rejected"]);

export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const reports = await ctx.db
    .query("expenseReports")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const rows = await Promise.all(
    reports.map(async (report) => ({
      ...report,
      receiptDocument: report.receiptDocumentId
        ? await getAccessibleDocument(ctx, { id: String(report.receiptDocumentId) })
        : null,
      claimantUser: report.claimantUserId
        ? await getOwned(ctx, "users", report.claimantUserId, societyId)
        : null,
      approverUser: report.approverUserId
        ? await getOwned(ctx, "users", report.approverUserId, societyId)
        : null,
    })),
  );
  return rows.sort((a: any, b: any) => String(b.incurredAtISO).localeCompare(String(a.incurredAtISO)));
}

export async function upsertPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    claimantName: string;
    claimantUserId?: string;
    title: string;
    category: string;
    amountCents: number;
    lines?: ExpenseReportLine[];
    currency: string;
    conversion?: ExpenseConversion | null;
    incurredAtISO: string;
    submittedAtISO?: string;
    status: string;
    receiptDocumentId?: string;
    receiptInboxItemId?: string;
    historyEntryId?: string;
    paymentReference?: string;
    notes?: string;
    actingUserId?: string;
    /** Why the claim should go ahead although it misses the claim policy. */
    policyExceptionReason?: string;
    /** "mileage" prices the claim at the policy's mileage rate. */
    claimType?: string;
    mileage?: { distanceKm: number; fromLocation?: string; toLocation?: string; tripDescription?: string; rateCentsPerKm?: number };
    spendBudgetId?: string;
    /** Sales tax on the receipt (shared/salesTax/taxCodes.ts); the amount includes it. "" clears it, undefined keeps it. */
    taxCode?: string;
    noItc?: boolean;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const principalId = await principalUserId(ctx, args.societyId);
  if (args.actingUserId && args.actingUserId !== principalId) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  await Promise.all([
    args.id ? getOwned(ctx, "expenseReports", args.id, args.societyId) : Promise.resolve(),
    args.claimantUserId ? getOwned(ctx, "users", args.claimantUserId, args.societyId) : Promise.resolve(),
    args.receiptDocumentId ? requireDocumentAccess(ctx, args.receiptDocumentId) : Promise.resolve(),
  ]);
  if (!args.title.trim()) throw new Error("Expense title is required.");
  if (!args.claimantName.trim()) throw new Error("Claimant name is required.");
  const existing: any = args.id ? await ctx.db.get(args.id, "expenseReports") : null;
  const previousLines = cleanExpenseReportLines(existing?.lines ?? []);
  const lines = args.lines ? cleanExpenseReportLines(args.lines) : previousLines;
  const linesChanged = JSON.stringify(lines) !== JSON.stringify(previousLines);
  if (lines.length) {
    if (isMileageClaim(args)) throw new Error("Use expense items on an expense claim.");
    const summary = expenseLineSummary(lines, args.incurredAtISO);
    args = { ...args, ...summary, category: summary.category ?? args.category, lines };
  }
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents < 0) throw new Error("Enter a valid expense amount.");
  const existingReceipts = new Set(previousLines.map((line) => line.receiptDocumentId));
  const lineReceipts = new Set(lines.flatMap((line) => line.receiptDocumentId ? [line.receiptDocumentId] : []));
  // A receipt on an expense item is a citation finance seats open documents
  // through (shared/functions/financeCitations.ts): a new one must be a
  // document of this workspace the person may open.
  await Promise.all([...lineReceipts].filter((id) => !existingReceipts.has(id)).map(async (id) => {
    try {
      await requireCitableDocument(ctx, id, args.societyId);
    } catch {
      throw new Error("Choose a receipt from this workspace.");
    }
  }));
  const history = args.historyEntryId
    ? await getOwned<ReimbursementImportEntry & { _creationTime: number }>(ctx, "reimbursementImportEntries", args.historyEntryId, args.societyId)
    : null;
  if (history && (args.id || args.receiptInboxItemId || history.state !== "review" || history.amountCents >= 0)) {
    throw new Error("Choose an unreviewed purchase to start a new claim.");
  }
  const inbox = args.receiptInboxItemId ? await getOwned(ctx, "receiptInboxItems", args.receiptInboxItemId, args.societyId) : null;
  if (inbox && (args.id || inbox.status !== "unmatched" || inbox.documentId !== args.receiptDocumentId)) throw new Error("This receipt is no longer available for a new claim.");
  if (inbox && (!args.amountCents || !isDateOnly(args.incurredAtISO))) throw new Error("Enter the expense amount and incurred date.");
  const pricing = await mileagePricing(ctx, args, existing);
  if (pricing) args = { ...args, amountCents: pricing.amountCents };
  if (pricing && args.conversion) throw new Error("Mileage uses the policy rate and cannot be converted here.");
  const sourceCurrency = expenseCurrency(args.currency);
  const sourceAmountCents = args.amountCents;
  let originalExpense: OriginalExpense | undefined;
  if (args.conversion) {
    const converted = convertExpense(args.amountCents, sourceCurrency, args.conversion);
    args = { ...args, amountCents: converted.amountCents, currency: converted.currency };
    originalExpense = converted.originalExpense;
  } else {
    args = { ...args, currency: sourceCurrency };
    if (args.conversion === undefined && existing?.amountCents === args.amountCents && existing?.currency === args.currency) originalExpense = existing?.originalExpense;
  }
  if (existing?.status === "Paid" && (existing.amountCents !== args.amountCents || existing.currency !== args.currency)) throw new Error("A paid claim's amount and currency cannot be changed.");
  if (existing?.status === "Paid" && linesChanged) throw new Error("A paid claim's expense items cannot be changed.");
  const taxCode = args.taxCode === undefined ? (existing?.taxCode as string | undefined) : cleanTaxCode(args.taxCode, "purchase");
  if (taxCode && pricing) throw new Error("Mileage claims don't carry sales tax.");
  if (taxCode && args.currency !== "CAD") throw new Error("Sales tax codes apply to claims paid in Canadian dollars.");
  const noItc = Boolean(taxCode && (args.noItc ?? existing?.noItc));
  if (existing?.status === "Paid" && existing.taxCode && args.status !== "Paid") throw new Error("A paid claim with sales tax stays closed.");
  if (existing?.status === "Paid" && ((taxCode ?? "") !== String(existing.taxCode ?? "") || noItc !== Boolean(existing.noItc))) throw new Error("A paid claim's tax can't be changed.");
  // Checked when the budget (or who it's charged for) changes, not on every save: an old
  // claim stays editable after its budget is archived or the claimant leaves the committee.
  const budgetChanged = String(args.spendBudgetId ?? "") !== String(existing?.spendBudgetId ?? "") || String(args.claimantUserId ?? "") !== String(existing?.claimantUserId ?? "");
  if (args.spendBudgetId && budgetChanged) await requireBudgetForClaimant(ctx, args.societyId, args.spendBudgetId, args.claimantUserId, args.incurredAtISO);
  let status = args.status;
  if (WORKFLOW_ONLY_STATUSES.has(status) && existing?.status !== status) {
    throw new Error("Approve, decline or pay claims from the approvals queue so the approval rules are applied.");
  }
  const nowISO = new Date().toISOString();
  const actor = await actorFor(ctx, args.societyId);
  const workflow: Record<string, unknown> = {};
  // Who is paid is part of what was approved: changing the claimant counts like changing the amount.
  const claimantChanged = Boolean(existing) && (String(args.claimantUserId ?? "") !== String(existing?.claimantUserId ?? "") || args.claimantName.trim() !== String(existing?.claimantName ?? "").trim());
  const contentChanged = Boolean(existing) && (existing.amountCents !== args.amountCents || existing.currency !== args.currency || linesChanged || claimantChanged);
  if (existing && contentChanged && (existing.approvals?.length || existing.status === "Approved" || existing.status === "Submitted") && existing.status !== "Paid") {
    if (status === "Approved") status = "Submitted";
    workflow.approvals = [];
    workflow.approverUserId = undefined;
    workflow.approvedAtISO = undefined;
    // The trail entry also records who changed it: they can't approve it (claimEligibility).
    workflow.approvalTrail = withTrail(existing, trailEntry(actor, "reset", linesChanged ? "Expense items changed. Approvals cleared." : claimantChanged ? "Claimant changed; approvals cleared." : "Amount changed; approvals cleared."));
  }
  if (status === "Submitted" && existing?.status !== "Submitted") {
    const policy = await loadClaimPolicy(ctx, args.societyId);
    const exception = policyExceptionFor(policy.policy, args, args.policyExceptionReason, actor);
    workflow.approvals = [];
    // A declined claim, or one sent back for changes, starts over: no earlier decision or approvals carry into the new round.
    if (existing) {
      workflow.declinedReason = undefined;
      workflow.declinedByUserId = undefined;
      workflow.declinedAtISO = undefined;
      workflow.changesRequested = undefined;
      workflow.approverUserId = undefined;
      workflow.approvedAtISO = undefined;
    }
    workflow.approvalTrail = withTrail(
      { approvalTrail: (workflow.approvalTrail as any[]) ?? existing?.approvalTrail },
      trailEntry(actor, "submitted", exception ? `Policy exception: ${exception.reason}` : undefined),
    );
    if (exception) workflow.policyException = exception;
  }
  const payload = {
    societyId: args.societyId,
    claimantName: args.claimantName,
    claimantUserId: args.claimantUserId,
    title: args.title,
    category: args.category,
    amountCents: args.amountCents,
    lines: lines.length ? lines : undefined,
    currency: args.currency,
    originalExpense,
    incurredAtISO: args.incurredAtISO,
    submittedAtISO: args.submittedAtISO,
    status,
    receiptDocumentId: args.receiptDocumentId,
    paymentReference: args.paymentReference,
    notes: args.notes,
    claimType: pricing ? "mileage" : undefined,
    mileage: pricing?.mileage,
    spendBudgetId: args.spendBudgetId,
    taxCode,
    noItc: noItc || undefined,
    updatedAtISO: nowISO,
    ...workflow,
    ...(status === "Submitted" && !args.submittedAtISO && !existing?.submittedAtISO ? { submittedAtISO: nowISO } : {}),
  };
  if (args.id) {
    await ctx.db.patch(args.id, payload);
    await syncCitations(ctx.db, { societyId: args.societyId, recordTable: "expenseReports", recordId: args.id,
      before: claimCitationIds(existing ?? {}), after: claimCitationIds({ ...existing, ...payload }) });
    if (existing?.receiptDocumentId && existing.receiptDocumentId !== args.receiptDocumentId) await releaseClaimReceipt(ctx, args.societyId, args.id, existing.receiptDocumentId);
    await notifyClaimStatus(ctx, args.id, existing?.status);
    return args.id;
  }
  const id = await ctx.db.insert("expenseReports", {
    ...payload,
    createdAtISO: nowISO,
  });
  await syncCitations(ctx.db, { societyId: args.societyId, recordTable: "expenseReports", recordId: id, before: [], after: claimCitationIds(payload) });
  if (history) await linkReimbursementEntry(ctx, history, id, nowISO);
  if (inbox) await ctx.db.patch(inbox._id, {
    status: "matched", matchedExpenseReportId: id, matchedAtISO: nowISO, matchedByName: actor.name, updatedAtISO: nowISO,
    ...(sourceAmountCents > 0 ? { amountCents: sourceAmountCents, currency: sourceCurrency } : {}),
    date: args.incurredAtISO.slice(0, 10),
  });
  await notifyClaimStatus(ctx, id, null);
  return id;
}

/**
 * A mileage claim's details and amount (distance × rate). New or changed
 * trips use the policy's current rate; an unchanged distance keeps the rate it
 * was claimed at, so a later rate change doesn't reprice old claims.
 */
async function mileagePricing(
  ctx: PortableQueryCtx,
  args: { societyId: string; claimType?: string; mileage?: { distanceKm: number; fromLocation?: string; toLocation?: string; tripDescription?: string } },
  existing: { mileage?: MileageDetails } | null,
): Promise<{ amountCents: number; mileage: MileageDetails } | null> {
  if (!isMileageClaim(args)) return null;
  const { policy } = await loadClaimPolicy(ctx, args.societyId);
  const keepRate = existing?.mileage && existing.mileage.distanceKm === args.mileage?.distanceKm ? existing.mileage.rateCentsPerKm : null;
  const rate = keepRate ?? policy.mileageRateCentsPerKm ?? null;
  const errors = validateMileage(args.mileage, rate);
  if (errors.length) throw new Error(errors[0]);
  const trim = (value: string | undefined) => (value?.trim() ? value.trim().slice(0, 200) : undefined);
  const mileage: MileageDetails = {
    distanceKm: args.mileage!.distanceKm,
    rateCentsPerKm: rate!,
    fromLocation: trim(args.mileage!.fromLocation),
    toLocation: trim(args.mileage!.toLocation),
    tripDescription: trim(args.mileage!.tripDescription),
  };
  return { amountCents: mileageAmountCents(mileage.distanceKm, mileage.rateCentsPerKm), mileage };
}

export async function setStatusPortable(
  ctx: PortableMutationCtx,
  {
    id,
    status,
    actingUserId,
    paymentReference,
    expenseAccountId,
    bankAccountId,
    policyExceptionReason,
    paymentMethod,
    registerCheque: registerChequeArg,
    chequeSigners,
    offerRemittance,
  }: {
    id: string;
    status: string;
    actingUserId?: string;
    paymentReference?: string;
    expenseAccountId?: string;
    bankAccountId?: string;
    /** Why a claim that misses the claim policy should be submitted anyway. */
    policyExceptionReason?: string;
    /** How the reimbursement was paid (e_transfer | cheque | eft | cash | other). */
    paymentMethod?: string;
    /** Set false by callers that record the cheque themselves (a payment run, a hand-entered cheque). */
    registerCheque?: boolean;
    /** A cheque's signing officers, recorded in the cheque register. */
    chequeSigners?: Array<{ name: string; userId?: string; title?: string }>;
    /** Set false by a payment run, which offers one remittance advice per payee itself. */
    offerRemittance?: boolean;
  },
) {
  const report = await requireOwnedRow(ctx, "expenseReports", id);
  const societyId = String(report.societyId);
  const principalId = await principalUserId(ctx, societyId);
  if (actingUserId && actingUserId !== principalId) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  await Promise.all([
    expenseAccountId
      ? getOwned(ctx, "financialAccounts", expenseAccountId, societyId)
      : Promise.resolve(),
    bankAccountId
      ? getOwned(ctx, "financialAccounts", bankAccountId, societyId)
      : Promise.resolve(),
  ]);
  const actor = await actorFor(ctx, societyId);
  if (status === "Approved") {
    // An approval is a vote under the approval rules, not a status edit.
    const policy = await loadApprovalPolicy(ctx, societyId);
    await approveOne(ctx, report, actor, policy.rules, await approverAccessFor(ctx, societyId, policy.approverAccess));
    return;
  }
  if (status === "Rejected") throw new Error("Decline claims from the approvals queue so a reason is recorded.");
  if (status === "Paid" && report.status !== "Approved") throw new Error("Only approved claims can be marked paid.");
  if (status === "Recalled" && !["Submitted", "Approved"].includes(report.status)) throw new Error("Only submitted or approved claims can be recalled.");
  if (status === "Submitted" && !["Draft", "Recalled", "Rejected", "Submitted"].includes(report.status)) throw new Error("This claim can't be resubmitted.");
  const nowISO = new Date().toISOString();
  const patch: any = {
    status,
    updatedAtISO: nowISO,
  };
  let exception: ReturnType<typeof policyExceptionFor> = null;
  if (status === "Submitted" && report.status !== "Submitted") {
    const { policy } = await loadClaimPolicy(ctx, societyId);
    exception = policyExceptionFor(policy, report as any, policyExceptionReason, actor);
    if (exception) patch.policyException = exception;
  }
  if (status !== report.status) {
    const action = status === "Submitted" ? "submitted" : status === "Paid" ? "paid" : status === "Recalled" ? "recalled" : status.toLowerCase();
    const note = status === "Paid" ? paymentReference ?? report.paymentReference : exception ? `Policy exception: ${exception.reason}` : undefined;
    patch.approvalTrail = withTrail(report, trailEntry(actor, action, note));
  }
  if (status === "Submitted") {
    if (!report.submittedAtISO || report.status !== "Submitted") patch.submittedAtISO = nowISO;
    patch.approvals = [];
    patch.declinedReason = undefined;
    patch.declinedByUserId = undefined;
    patch.declinedAtISO = undefined;
    patch.changesRequested = undefined;
  }
  if (status === "Recalled" || status === "Draft") {
    patch.approvals = [];
    patch.approverUserId = undefined;
    patch.approvedAtISO = undefined;
  }
  // A reimbursement by cheque goes into the cheque register: it needs its number and both accounts, so it sits in the books until it clears.
  let chequeNumber: string | null = null;
  if (status === "Paid" && paymentMethod === "cheque" && registerChequeArg !== false) {
    chequeNumber = referenceChequeNumber(paymentReference);
    if (!chequeNumber) throw new Error("Enter the cheque number as the payment reference.");
    if (!expenseAccountId || !bankAccountId) throw new Error("Choose the expense account and the bank account the cheque is drawn on.");
    await assertChequeNumberFree(ctx, societyId, bankAccountId, chequeNumber);
  }
  // The organization's local date the reimbursement is paid (and posted) on.
  let paidOn = "";
  if (status === "Paid") {
    patch.paidAtISO = nowISO;
    patch.paymentReference = paymentReference ?? report.paymentReference;
    if (paymentMethod && PAYMENT_METHODS.has(paymentMethod)) patch.paymentMethod = paymentMethod;

    const organization = await ctx.db.get(societyId, "societies");
    const postingDate = resolutionCalendarDate(nowISO, resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? nowISO.slice(0, 10);
    paidOn = postingDate;
    if (report.taxCode) {
      if (!expenseAccountId || !bankAccountId) throw new Error("Choose the expense and bank accounts to record a reimbursement with sales tax.");
      await assertTaxPeriodsOpen(ctx, societyId, [postingDate], "pay a claim with sales tax");
    }

    // Post to the ledger once, only when both accounts are explicitly chosen
    // (never guess accounts for a money posting).
    if (expenseAccountId && bankAccountId && !report.journalEntryId) {
      const [expenseAccount, bankAccount] = await Promise.all([
        getOwned(ctx, "financialAccounts", expenseAccountId, societyId),
        getOwned(ctx, "financialAccounts", bankAccountId, societyId),
      ]);
      if (expenseAccount.currency !== report.currency || bankAccount.currency !== report.currency) {
        throw new Error("Choose reimbursement accounts in the claim currency, or enter a conversion before recording payment.");
      }
      if (
        expenseAccount?.societyId === report.societyId &&
        bankAccount?.societyId === report.societyId
      ) {
        const amount = Math.abs(report.amountCents ?? 0);
        if (amount > 0) {
          // Dated the organization's local today (not the UTC date), in open books and an open period.
          await assertBooksOpen(ctx, societyId, [postingDate], "posted");
          const period = (await assertPeriodOpen(ctx, { societyId, date: postingDate })) as { _id: string; fiscalYear?: string } | null;
          // A taxed claim counts on the sales tax return for the day it is paid (ETA s. 175: the
          // reimbursed GST/HST is treated as paid by the organization then). GST/HST claimed back
          // goes to the input tax credit account (RC4022); PST stays in the cost.
          const { costCents, itcCents } = report.taxCode
            ? purchaseCostAndItc(splitLineTax(amount, report.taxCode, true), !report.noItc && claimsItc(await loadSalesTaxSettings(ctx, societyId)))
            : { costCents: amount, itcCents: 0 };
          const itcAccountId = itcCents > 0 ? (await ensureLedgerAccount(ctx, societyId, "taxItc"))._id : undefined;
          const documents = new Set<string>();
          if (report.receiptDocumentId) documents.add(String(report.receiptDocumentId));
          for (const documentId of claimCitationIds(report)) documents.add(documentId);
          const entryId = await ctx.db.insert("journalEntries", {
            societyId: report.societyId,
            ...(period ? { fiscalPeriodId: period._id, fiscalYear: period.fiscalYear } : {}),
            date: postingDate,
            memo: `Reimbursement: ${report.title} (${report.claimantName})`,
            source: "expenseReport",
            status: "posted",
            createdByUserId: await principalUserId(ctx, societyId),
            postedAtISO: nowISO,
            sourceDocumentIds: documents.size ? [...documents] : undefined,
            createdAtISO: nowISO,
            updatedAtISO: nowISO,
          });
          const common = { societyId: report.societyId, journalEntryId: entryId, amountCents: amount, createdAtISO: nowISO, updatedAtISO: nowISO };
          await ctx.db.insert("journalLines", { ...common, amountCents: costCents, accountId: expenseAccountId, lineOrder: 0, side: "debit", description: report.title });
          await ctx.db.insert("journalLines", { ...common, accountId: bankAccountId, lineOrder: 1, side: "credit", description: report.paymentReference ?? "Reimbursement payment" });
          if (itcAccountId) {
            await ctx.db.insert("journalLines", { ...common, amountCents: itcCents, accountId: itcAccountId, lineOrder: 2, side: "debit", description: `GST/HST paid: ${report.title}` });
            patch.taxItcAccountId = itcAccountId;
          }
          patch.journalEntryId = entryId;
        }
      }
    }
  }
  await ctx.db.patch(id, patch);
  let chequeId: string | null = null;
  if (chequeNumber && bankAccountId) {
    chequeId = await registerCheque(ctx, {
      societyId,
      bankAccountId,
      number: chequeNumber,
      date: paidOn,
      payeeName: String(report.claimantName),
      ...(report.claimantUserId ? { claimantUserId: String(report.claimantUserId) } : {}),
      amountCents: Math.abs(Number(report.amountCents ?? 0)),
      currency: String(report.currency ?? "CAD"),
      pays: "claim",
      applications: [{ kind: "claim", expenseReportId: String(report._id), ...(expenseAccountId ? { accountId: expenseAccountId } : {}), amountCents: Math.abs(Number(report.amountCents ?? 0)), label: `${report.title} · ${report.claimantName}` }],
      journalEntryIds: patch.journalEntryId ? [String(patch.journalEntryId)] : [],
      source: "claim",
      sourceKey: claimChequeKey(String(report._id), nowISO),
      signers: chequeSigners,
      actor,
    });
  }
  await notifyClaimStatus(ctx, id, report.status);
  // The claimant is offered a remittance advice for the reimbursement (sent, asked or skipped by the workspace's setting).
  if (status === "Paid" && report.status !== "Paid" && offerRemittance !== false) {
    const remittance = await offerForClaim(ctx, id, { method: patch.paymentMethod ?? paymentMethod, reference: patch.paymentReference, date: paidOn, ...(chequeId ? { chequeId } : {}) });
    return remittance ? { remittance } : undefined;
  }
  return undefined;
}

const PAYMENT_METHODS = new Set(["e_transfer", "cheque", "eft", "cash", "card", "other"]);

export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow(ctx, "expenseReports", id);
  if (row.status === "Paid" && row.taxCode) throw new Error("A paid claim with sales tax must stay with its journal entry.");
  if (row.receiptDocumentId) await releaseClaimReceipt(ctx, String(row.societyId), id, String(row.receiptDocumentId));
  await releaseReimbursementEntries(ctx, String(row.societyId), id);
  await ctx.db.delete(id);
  await syncCitations(ctx.db, { societyId: String(row.societyId), recordTable: "expenseReports", recordId: id, before: claimCitationIds(row), after: [] });
}

/* ------------------------------ approvals ------------------------------ */

type ApprovalRuleRow = ApprovalRule & { _id: string; societyId: string; order: number };

const TRAIL_LIMIT = 50;

export async function actorFor(ctx: PortableQueryCtx, societyId: string) {
  const user: any = await requireSocietyMembership(ctx, societyId);
  const row: any = typeof user?._id === "string" && !String(user._id).startsWith("local-workspace-owner:")
    ? await ctx.db.get(user._id, "users").catch(() => null)
    : null;
  return {
    user,
    id: row ? String(row._id) : undefined,
    name: String(row?.displayName ?? row?.name ?? "Workspace owner"),
    role: String(user?.role ?? ""),
  };
}

function trailEntry(actor: { id?: string; name: string }, action: string, note?: string) {
  return {
    atISO: new Date().toISOString(),
    action,
    actorName: actor.name,
    ...(actor.id ? { actorUserId: actor.id } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * People who sent this claim for approval or changed what it pays (its
 * amount, items or claimant) once it was sent: under a rule that blocks
 * self-approval none of them may approve it, whoever the claimant is.
 */
export function claimAuthorIds(report: { approvalTrail?: unknown }): string[] {
  const trail = Array.isArray(report.approvalTrail) ? (report.approvalTrail as Array<{ action?: unknown; actorUserId?: unknown }>) : [];
  return [...new Set(trail.filter((entry) => entry && (entry.action === "submitted" || entry.action === "reset") && entry.actorUserId).map((entry) => String(entry.actorUserId)))];
}

/** The approval rules for a claim, plus: whoever sent it or changed what it pays doesn't approve it. */
export function claimEligibility(rule: ApprovalRule, me: { _id: string; role?: string | null; status?: string | null }, report: ClaimForApproval & { approvalTrail?: unknown }, access?: ApproverAccessContext) {
  const result = approverEligibility(rule, me, report, access);
  if (!result.eligible) return result;
  if (rule.blockSelfApproval && claimAuthorIds(report).includes(String(me._id))) {
    return { eligible: false as const, reason: "You sent or changed this claim, so someone else has to approve it." };
  }
  return result;
}

const CLAIM_SETUP_MS = 24 * 60 * 60 * 1000;
type SetupApproval = { untilISO: string; updatedAtISO: string; amountCents: number };

function activeSetupUntil(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const remaining = Date.parse(value) - Date.now();
  return remaining > 0 && remaining <= CLAIM_SETUP_MS ? value : undefined;
}

function directSetupSession(ctx: PortableQueryCtx, actor: Awaited<ReturnType<typeof actorFor>>) {
  const p = ctx.principal;
  return p.kind === "user" && !p.gatewayService && !p.actingAsFromUserId && !p.sessionChecksDeferred &&
    !!actor.id && isActiveMembership(actor.user) && (!p.userId || p.userId === actor.id) &&
    (!p.societyId || p.societyId === String(actor.user.societyId));
}

function isSetupAdmin(ctx: PortableQueryCtx, actor: Awaited<ReturnType<typeof actorFor>>) {
  return directSetupSession(ctx, actor) && (actor.role === "Owner" || actor.role === "Admin");
}

// Only the conflict with the claimant/submitter can be waived. Named approvers,
// required groups, active membership and the one-vote limit still apply.
function setupVoteAllowed(
  rule: ApprovalRule, me: Parameters<typeof claimEligibility>[1],
  report: ClaimForApproval & { approvalTrail?: unknown }, access: ApproverAccessContext,
) {
  return rule.blockSelfApproval && access.hasFinanceWrite &&
    (String(report.claimantUserId) === me._id || claimAuthorIds(report).includes(me._id)) &&
    claimEligibility({ ...rule, blockSelfApproval: false }, me, report, access).eligible;
}

function withTrail(report: any, entry: ReturnType<typeof trailEntry>) {
  return [...(report.approvalTrail ?? []), entry].slice(-TRAIL_LIMIT);
}

/** The effective approval rules: configured rows, else rules derived from the
 * recorded signing-authority tiers, else the built-in defaults. */
export async function loadApprovalPolicy(ctx: PortableQueryCtx, societyId: string) {
  const [configured, authorities, settings, users] = await Promise.all([
    ctx.db.query<ApprovalRuleRow>("expenseApprovalRules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("signingAuthorities").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadApprovalSettings(ctx, societyId),
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const officers = await officerDirectory(ctx, societyId, users, todayDateOnly());
  const ordered = [...configured].sort((a, b) => a.order - b.order || a.minAmountCents - b.minAmountCents);
  const fromSigning = rulesFromSigningAuthorities(authorities as any[], todayDateOnly());
  const source: "configured" | "signing_authority" | "default" = ordered.length ? "configured" : fromSigning ? "signing_authority" : "default";
  const rules: ApprovalRule[] = ordered.length
    ? ordered.map((row) => ({
        _id: String(row._id),
        minAmountCents: row.minAmountCents,
        requiredApprovals: row.requiredApprovals,
        approverRoles: row.approverRoles ?? [],
        approverUserIds: (row.approverUserIds ?? []).map(String),
        blockSelfApproval: row.blockSelfApproval !== false,
        enabled: row.enabled !== false,
        label: row.label,
        // Older rows have none of these and apply to everything, as before.
        ...(row.appliesTo ? { appliesTo: normalizeAppliesTo(row.appliesTo) } : {}),
        ...(row.requiredFrom ? { requiredFrom: { roles: [...(row.requiredFrom.roles ?? [])], officerTitles: [...(row.requiredFrom.officerTitles ?? [])], userIds: (row.requiredFrom.userIds ?? []).map(String) } } : {}),
        ...(row.payee ? { payee: { ids: (row.payee.ids ?? []).map(String), names: [...(row.payee.names ?? [])] } } : {}),
      }))
    : fromSigning ?? DEFAULT_APPROVAL_RULES;
  // Who satisfies each rule's "at least one from" group, resolved now from roles, people and officer positions.
  for (const rule of rules) {
    const resolved = resolveRequiredFromUserIds(rule, users, officers);
    if (resolved) rule.requiredFromUserIds = resolved;
  }
  return {
    rules,
    officerTitles: officers.titles,
    officerTitlesByUser: Object.fromEntries(officers.byUser),
    source,
    suggested: fromSigning ?? DEFAULT_APPROVAL_RULES,
    signingAuthorityCount: authorities.length,
    approverAccess: normalizeApproverAccess(settings?.approverAccess),
    approverAccessUpdatedAtISO: settings?.updatedAtISO as string | undefined,
    approverAccessUpdatedByName: settings?.updatedByName as string | undefined,
    rulesChangeControl: settings?.rulesChangeControl === true,
    claimSetupUntilISO: activeSetupUntil(settings?.claimSetupUntilISO),
  };
}

/**
 * Finance-control findings for the compliance checks (single approval for
 * large claims, self-approval, rules weaker than signing authority). The
 * caller decides who may see them.
 */
export async function financeControlFindingsFor(ctx: PortableQueryCtx, societyId: string) {
  const [policy, authorities] = await Promise.all([
    loadApprovalPolicy(ctx, societyId),
    ctx.db.query("signingAuthorities").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return financeControlFindings(policy.rules, { signingAuthorities: authorities as any[], asOf: todayDateOnly(), rulesAreConfigured: policy.source === "configured", claimSetupUntilISO: policy.claimSetupUntilISO });
}

/* ---------------------------------------------------------- claim policy */

async function loadClaimPolicy(ctx: PortableQueryCtx, societyId: string) {
  const rows = await ctx.db.query("expenseClaimPolicy").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const row: any = [...rows].sort((a: any, b: any) => String(b.updatedAtISO).localeCompare(String(a.updatedAtISO)))[0] ?? null;
  return { row, policy: normalizeClaimPolicy(row ?? null) };
}

/**
 * Checks a claim against the policy as it is submitted. Throws when the policy
 * blocks it and no exception reason is given; returns the exception to store
 * when the claim misses the policy and a reason was given (or null).
 */
function policyExceptionFor(
  policy: ExpenseClaimPolicy,
  claim: { amountCents: number; receiptDocumentId?: string | null; lines?: ExpenseReportLine[]; notes?: string | null; incurredAtISO?: string | null },
  reason: string | undefined,
  actor: { id?: string; name: string },
) {
  const issues = evaluateClaimPolicy(policy, { ...claim, receiptDocumentId: claimReceiptId(claim) }, todayDateOnly());
  const decision = claimSubmissionDecision(policy, issues, reason);
  if (!decision.allowed) throw new Error(decision.reason);
  const text = String(reason ?? "").trim();
  if (!issues.length || !text) return null;
  if (text.length < MIN_EXCEPTION_REASON_LENGTH) throw new Error("Give a reason for the exception.");
  return { reason: text.slice(0, 500), at: new Date().toISOString(), by: actor.name, ...(actor.id ? { byUserId: actor.id } : {}) };
}

async function loadApprovalSettings(ctx: PortableQueryCtx, societyId: string): Promise<any | null> {
  const rows = await ctx.db.query("expenseApprovalSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  // At most one row is written; prefer the latest if an import ever left two.
  return [...rows].sort((a: any, b: any) => String(b.updatedAtISO).localeCompare(String(a.updatedAtISO)))[0] ?? null;
}

/** Finance edit access of the current principal, judged as the action policy would (role and service scopes). */
async function holdsFinanceWrite(ctx: PortableQueryCtx, societyId: string): Promise<boolean> {
  try {
    await requirePermissionPortable(ctx, societyId, "financials:write");
    return true;
  } catch {
    return false;
  }
}

/**
 * Approval authority under the "finance_writers" setting: approving needs
 * financials:approve (Owners, Admins, Treasurers). A Bookkeeper edits the
 * books but never approves (shared/financeRoles.ts).
 */
async function holdsFinanceApprove(ctx: PortableQueryCtx, societyId: string): Promise<boolean> {
  try {
    await requirePermissionPortable(ctx, societyId, "financials:approve");
    return true;
  } catch {
    return false;
  }
}

/** Finance settings access (approval rules, who approves, claim policy). */
async function holdsFinanceManage(ctx: PortableQueryCtx, societyId: string): Promise<boolean> {
  try {
    await requirePermissionPortable(ctx, societyId, "financials:manage");
    return true;
  } catch {
    return false;
  }
}

export async function approverAccessFor(ctx: PortableQueryCtx, societyId: string, approverAccess: ApproverAccess): Promise<ApproverAccessContext> {
  return { approverAccess, hasFinanceWrite: await holdsFinanceApprove(ctx, societyId) };
}

/**
 * The rule for an item. `subject` says what is being approved (a claim, a
 * bill or a payment release) and for whom; without it the item is treated as
 * an expense claim with no payee.
 */
export function ruleFor(
  rules: readonly ApprovalRule[],
  amountCents: number,
  subject: { kind: ApprovalItemKind; payeeIds?: readonly (string | null | undefined)[]; payeeNames?: readonly (string | null | undefined)[] } = { kind: "claim" },
): ApprovalRule {
  return ruleForItem(rules, { ...subject, amountCents }) ?? DEFAULT_APPROVAL_RULES[0];
}

/** What the rules see of an expense claim: a claim for its claimant. */
export function claimApprovalSubject(report: { claimantUserId?: unknown; claimantName?: unknown }) {
  return { kind: "claim" as const, payeeIds: [report.claimantUserId ? String(report.claimantUserId) : null], payeeNames: [report.claimantName ? String(report.claimantName) : null] };
}

const QUEUE_TABS = {
  awaiting: ["Submitted"],
  approved: ["Approved"],
  paid: ["Paid"],
  closed: ["Rejected", "Recalled"],
} as const;

/** Active people who could hold an approval vote, with the officer positions they hold. */
export function approverPeople(users: readonly PortableDoc[], officerTitlesByUser: Readonly<Record<string, string[]>>): ApproverPerson[] {
  return users
    .filter((u) => APPROVER_ROLES.includes(String(u.role) as (typeof APPROVER_ROLES)[number]) && (!u.status || u.status === "Active"))
    .map((u) => ({
      _id: String(u._id),
      name: String(u.displayName ?? u.name ?? u.email ?? "Member"),
      role: String(u.role),
      status: u.status ? String(u.status) : "Active",
      officerTitles: officerTitlesByUser[String(u._id)] ?? [],
      canApproveFinance: (FINANCE_APPROVE_ROLES as readonly string[]).includes(String(u.role)),
    }));
}

const PAYEE_SUGGESTION_LIMIT = 200;

/** Vendor and payee names for the rule editor's payee condition (bounded). */
async function payeeSuggestions(ctx: PortableQueryCtx, societyId: string): Promise<string[]> {
  const [vendors, payees] = await Promise.all([
    ctx.db.query("accountingCounterparties").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(PAYEE_SUGGESTION_LIMIT),
    ctx.db.query("paymentPayees").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(PAYEE_SUGGESTION_LIMIT),
  ]);
  const names = new Map<string, string>();
  for (const row of [...vendors, ...payees]) {
    const name = String(row.name ?? row.displayName ?? "").trim();
    if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b)).slice(0, PAYEE_SUGGESTION_LIMIT);
}

/**
 * The approval rules with the people they depend on, for the Users page:
 * who is named in a rule and who is the last person able to meet one.
 */
export async function approvalRulePeoplePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [policy, users] = await Promise.all([
    loadApprovalPolicy(ctx, societyId),
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return {
    rules: policy.rules,
    approverAccess: policy.approverAccess,
    people: approverPeople(users, policy.officerTitlesByUser),
    names: Object.fromEntries(users.map((u) => [String(u._id), String(u.displayName ?? u.email ?? "Member")])),
  };
}

/**
 * The approvals queue: every claim with the rule that applies, approval
 * progress and whether the current person may approve it (and why not).
 */
export async function approvalQueuePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const actor = await actorFor(ctx, societyId);
  const [reports, users, policy, hasFinanceWrite, canApproveFinance, canManageFinance, claimPolicy, pendingChange, budgets, spendSources] = await Promise.all([
    ctx.db.query("expenseReports").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadApprovalPolicy(ctx, societyId),
    holdsFinanceWrite(ctx, societyId),
    holdsFinanceApprove(ctx, societyId),
    holdsFinanceManage(ctx, societyId),
    loadClaimPolicy(ctx, societyId),
    loadPendingPolicyChange(ctx, societyId),
    ctx.db.query<SpendBudgetRow>("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadSpendSources(ctx, societyId),
  ]);
  const budgetById = new Map(budgets.map((budget) => [String(budget._id), budget]));
  const spendEntries = spendSources.sources.flatMap((source) => source());
  const access: ApproverAccessContext = { approverAccess: policy.approverAccess, hasFinanceWrite: canApproveFinance };
  const canManageSetup = isSetupAdmin(ctx, actor) && canManageFinance && canApproveFinance;
  const me = { _id: String(actor.user._id), role: actor.role, status: actor.user.status };
  const today = todayDateOnly();
  // Duplicate hints compare open and settled claims, never declined or recalled ones.
  const duplicateCandidates = reports
    .filter((report: any) => !["Rejected", "Recalled"].includes(report.status))
    .map((report: any) => ({ _id: String(report._id), partyKey: claimPartyKey(report), amountCents: report.amountCents ?? 0, date: String(report.incurredAtISO ?? ""), title: String(report.title ?? "") }));
  const rows = await Promise.all(
    reports.map(async (report: any) => {
      const rule = ruleFor(policy.rules, report.amountCents ?? 0, claimApprovalSubject(report));
      const required = report.status === "Submitted" ? rule.requiredApprovals : report.requiredApprovals ?? rule.requiredApprovals;
      const approvals = report.approvals ?? [];
      const eligibility = report.status === "Submitted" ? claimEligibility(rule, me, report, access) : { eligible: false as const, reason: "Only submitted claims can be approved." };
      const setupEligible = canManageSetup && report.status === "Submitted" && setupVoteAllowed(rule, me, report, access);
      const open = report.status === "Submitted" || report.status === "Draft";
      const policyIssues = open
        ? evaluateClaimPolicy(claimPolicy.policy, { ...report, receiptDocumentId: claimReceiptId(report) }, report.status === "Submitted" && report.submittedAtISO ? String(report.submittedAtISO).slice(0, 10) : today)
        : [];
      const duplicate = open
        ? findLikelyDuplicate({ _id: String(report._id), partyKey: claimPartyKey(report), amountCents: report.amountCents ?? 0, date: String(report.incurredAtISO ?? "") }, duplicateCandidates)
        : null;
      const isMine = Boolean(report.claimantUserId && String(report.claimantUserId) === me._id);
      const nextReminder = report.status === "Submitted" ? nextReminderAt(report.lastReminderAtISO) : null;
      return {
        _id: String(report._id),
        title: report.title,
        claimantName: report.claimantName,
        claimantUserId: report.claimantUserId ? String(report.claimantUserId) : undefined,
        category: report.category,
        amountCents: report.amountCents,
        currency: report.currency ?? "CAD",
        originalExpense: report.originalExpense,
        lines: report.lines,
        status: report.status,
        incurredAtISO: report.incurredAtISO,
        submittedAtISO: report.submittedAtISO,
        approvedAtISO: report.approvedAtISO,
        paidAtISO: report.paidAtISO,
        paymentReference: report.paymentReference,
        taxCode: report.taxCode,
        notes: report.notes,
        declinedReason: report.declinedReason,
        declinedAtISO: report.declinedAtISO,
        // Sent back for changes rather than declined: the claimant fixes it and resubmits.
        changesRequested: report.changesRequested === true,
        journalEntryId: report.journalEntryId,
        receiptDocument: report.receiptDocumentId ? await getAccessibleDocument(ctx, { id: String(report.receiptDocumentId) }) : null,
        supportingDocuments: (await Promise.all(citedIds(report.supportingDocumentIds).map(async id => {
          const document = await getAccessibleDocument(ctx, { id });
          return document ? { _id: String(document._id), title: String(document.title) } : null;
        }))).filter(document => document !== null),
        approvals,
        requiredApprovals: required,
        approvalsRemaining: Math.max(0, required - approvals.length),
        ruleThresholdCents: rule.minAmountCents,
        ruleLabel: rule.label,
        ruleBlocksSelfApproval: rule.blockSelfApproval,
        canApprove: eligibility.eligible,
        setupEligible,
        setupApproval: setupEligible && policy.claimSetupUntilISO
          ? { untilISO: policy.claimSetupUntilISO, updatedAtISO: report.updatedAtISO, amountCents: report.amountCents }
          : undefined,
        cannotApproveReason: eligibility.eligible ? undefined : eligibility.reason,
        isMine,
        trail: report.approvalTrail ?? [],
        policyIssues,
        claimType: report.claimType === "mileage" ? "mileage" : "expense",
        mileage: report.mileage ?? null,
        spendBudget: report.spendBudgetId && budgetById.has(String(report.spendBudgetId))
          ? budgetStandingForClaim(budgetById.get(String(report.spendBudgetId))!, spendEntries, report)
          : null,
        policyException: report.policyException ?? null,
        possibleDuplicate: duplicate ? { _id: duplicate._id, title: duplicate.title, date: duplicate.date } : null,
        lastReminderAtISO: report.lastReminderAtISO,
        nextReminderAtISO: nextReminder ?? undefined,
        canRemind: report.status === "Submitted" && !nextReminder && (isMine || hasFinanceWrite),
      };
    }),
  );
  rows.sort((a, b) => String(b.submittedAtISO ?? b.incurredAtISO).localeCompare(String(a.submittedAtISO ?? a.incurredAtISO)));
  const counts = {
    awaiting: rows.filter((r) => (QUEUE_TABS.awaiting as readonly string[]).includes(r.status)).length,
    awaitingMe: rows.filter((r) => r.status === "Submitted" && r.canApprove).length,
    approved: rows.filter((r) => (QUEUE_TABS.approved as readonly string[]).includes(r.status)).length,
    paid: rows.filter((r) => (QUEUE_TABS.paid as readonly string[]).includes(r.status)).length,
    closed: rows.filter((r) => (QUEUE_TABS.closed as readonly string[]).includes(r.status)).length,
    drafts: rows.filter((r) => r.status === "Draft" && (r.isMine || !r.claimantUserId)).length,
  };
  return {
    rows,
    counts,
    policy,
    currentUser: { _id: me._id, role: me.role, name: actor.name, hasFinanceWrite },
    canManageSetup,
    approverAccess: {
      value: policy.approverAccess,
      isDefault: policy.approverAccess === DEFAULT_APPROVER_ACCESS,
      canChange: canManageFinance,
      updatedAtISO: policy.approverAccessUpdatedAtISO,
      updatedByName: policy.approverAccessUpdatedByName,
    },
    approvers: approverPeople(users, policy.officerTitlesByUser),
    // Whether the people in the workspace can meet each rule now (a rule nobody can satisfy blocks every item it covers).
    ruleCapacity: policy.rules.map((rule) => capacityAmong(rule, approverPeople(users, policy.officerTitlesByUser), policy.approverAccess)),
    payeeSuggestions: await payeeSuggestions(ctx, societyId),
    claimPolicy: {
      ...claimPolicy.policy,
      isActive: claimPolicyIsActive(claimPolicy.policy),
      isSaved: Boolean(claimPolicy.row),
      canChange: canManageFinance,
      updatedAtISO: claimPolicy.row?.updatedAtISO as string | undefined,
      updatedByName: claimPolicy.row?.updatedByName as string | undefined,
    },
    changeControl: {
      enabled: policy.rulesChangeControl,
      canChange: canManageFinance,
      pending: pendingChange ? describePendingChange(ctx, pendingChange, actor, users) : null,
    },
  };
}

/**
 * The claim's budget in the cycle containing its date: spend from other
 * entries, what this claim leaves, and whether it goes over the limit.
 */
function budgetStandingForClaim(
  budget: SpendBudgetLike & { name: string },
  entries: ReturnType<typeof claimSpendEntries>,
  claim: { _id: string; amountCents?: number; incurredAtISO?: string },
) {
  const window = cycleWindow(budget, String(claim.incurredAtISO ?? "").slice(0, 10) || todayDateOnly());
  const others = entries
    .filter((entry) => entry.budgetId === String(budget._id) && entry.sourceId !== String(claim._id))
    .filter((entry) => entry.date >= window.start && entry.date <= window.end)
    .reduce((sum, entry) => sum + entry.amountCents, 0);
  const remainingAfterCents = budget.limitCents - others - Math.abs(claim.amountCents ?? 0);
  return { _id: String(budget._id), name: budget.name, limitCents: budget.limitCents, window, otherSpendCents: others, remainingAfterCents, exceeds: remainingAfterCents < 0 };
}

/* --------------------------------------------------- claim policy writes */

/**
 * Save the workspace's expense-claim policy. Thresholds left out are switched
 * off. Needs finance edit access and is recorded in the activity log.
 */
export async function saveClaimPolicyPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; receiptOverCents?: number; noteOverCents?: number; maxAgeDays?: number; enforcement: string; mileageRateCentsPerKm?: number },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:manage");
  if (!CLAIM_POLICY_ENFORCEMENTS.includes(args.enforcement as ClaimPolicyEnforcement)) throw new Error("Choose whether the policy warns or blocks.");
  const next: ExpenseClaimPolicy = {
    receiptOverCents: args.receiptOverCents === undefined ? null : Math.round(Number(args.receiptOverCents)),
    noteOverCents: args.noteOverCents === undefined ? null : Math.round(Number(args.noteOverCents)),
    maxAgeDays: args.maxAgeDays === undefined ? null : Math.round(Number(args.maxAgeDays)),
    enforcement: args.enforcement as ClaimPolicyEnforcement,
    mileageRateCentsPerKm: args.mileageRateCentsPerKm === undefined ? null : Math.round(Number(args.mileageRateCentsPerKm)),
  };
  if ((next.mileageRateCentsPerKm ?? 0) > MAX_MILEAGE_RATE_CENTS) throw new Error("Enter a mileage rate between $0.01 and $5.00 per kilometre.");
  const errors = validateClaimPolicy(next);
  if (errors.length) throw new Error(errors[0]);
  const actor = await actorFor(ctx, args.societyId);
  const { row, policy: previous } = await loadClaimPolicy(ctx, args.societyId);
  const nowISO = new Date().toISOString();
  const stored = {
    receiptOverCents: next.receiptOverCents ?? undefined,
    noteOverCents: next.noteOverCents ?? undefined,
    maxAgeDays: next.maxAgeDays ?? undefined,
    enforcement: next.enforcement,
    mileageRateCentsPerKm: next.mileageRateCentsPerKm ?? undefined,
    updatedByName: actor.name,
    updatedAtISO: nowISO,
    ...(actor.id ? { updatedByUserId: actor.id } : {}),
  };
  if (row) await ctx.db.patch(row._id, stored);
  else await ctx.db.insert("expenseClaimPolicy", { societyId: args.societyId, ...stored, createdAtISO: nowISO });
  const changed = describeClaimPolicy(previous) !== describeClaimPolicy(next);
  if (changed) {
    await ctx.db.insert("activity", {
      societyId: args.societyId,
      actor: actor.name,
      entityType: "expenseClaimPolicy",
      action: "claim-policy-changed",
      summary: `Changed the expense-claim policy from ${describeClaimPolicy(previous)} to ${describeClaimPolicy(next)}.`,
      createdAtISO: nowISO,
    });
  }
  return { changed };
}

/** Link an uploaded receipt to a claim without touching its approvals. */
export async function attachReceiptPortable(ctx: PortableMutationCtx, { id, receiptDocumentId }: { id: string; receiptDocumentId: string }) {
  const report: any = await requireOwnedRow(ctx, "expenseReports", id);
  const societyId = String(report.societyId);
  await requireDocumentAccess(ctx, receiptDocumentId);
  const document: any = await getOwned(ctx, "documents", receiptDocumentId, societyId);
  if (report.status === "Paid") throw new Error("Paid claims are closed; attach the receipt to the journal entry instead.");
  const actor = await actorFor(ctx, societyId);
  if (report.receiptDocumentId && report.receiptDocumentId !== receiptDocumentId) await releaseClaimReceipt(ctx, societyId, id, String(report.receiptDocumentId));
  await ctx.db.patch(id, {
    receiptDocumentId,
    approvalTrail: withTrail(report, trailEntry(actor, "receipt", String(document?.title ?? "Receipt"))),
    updatedAtISO: new Date().toISOString(),
  });
  return { receiptDocumentId };
}

/** Supporting evidence is independent of the receipt and of the approval decision. */
export async function setSupportingDocumentPortable(ctx: PortableMutationCtx, { id, documentId, attached }: { id: string; documentId: string; attached: boolean }) {
  const report = await requireOwnedRow(ctx, "expenseReports", id);
  const societyId = String(report.societyId);
  await requirePermissionPortable(ctx, societyId, "financials:write");
  if (report.status === "Paid") throw new Error("Paid claims are closed. Add supporting documents to the journal entry.");
  const before = citedIds(report.supportingDocumentIds);
  if (before.includes(documentId) === attached) return null;
  if (attached && (String(report.receiptDocumentId ?? "") === documentId || claimCitationIds({ lines: report.lines }).includes(documentId))) {
    throw new Error("This document is already a receipt on the claim.");
  }
  if (attached && before.length >= 20) throw new Error("A claim can have up to 20 supporting documents.");
  const document = attached ? await requireCitableDocument(ctx, documentId, societyId) : null;
  const supportingDocumentIds = attached ? [...before, documentId] : before.filter(value => value !== documentId);
  const actor = await actorFor(ctx, societyId);
  await ctx.db.patch(id, {
    supportingDocumentIds,
    approvalTrail: withTrail(report, trailEntry(actor, "edited", attached ? `Added supporting document: ${document?.title ?? "Document"}` : "Removed supporting document.")),
    updatedAtISO: new Date().toISOString(),
  });
  await syncCitations(ctx.db, { societyId, recordTable: "expenseReports", recordId: id,
    before: claimCitationIds(report), after: claimCitationIds({ ...report, supportingDocumentIds }) });
  return null;
}

/* -------------------------------------------------------------- reminders */

/**
 * Remind the people who can still approve a submitted claim: an in-app
 * notification each and one Outbox email draft. At most once per claim per
 * 24 hours. The requester or anyone with finance edit access can send it.
 */
export async function remindApproversPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const report: any = await requireOwnedRow(ctx, "expenseReports", id);
  const societyId = String(report.societyId);
  const actor = await actorFor(ctx, societyId);
  if (report.status !== "Submitted") throw new Error("Only claims awaiting approval can be reminded.");
  const isRequester = Boolean(report.claimantUserId && actor.id && String(report.claimantUserId) === actor.id);
  if (!isRequester && !(await holdsFinanceWrite(ctx, societyId))) {
    throw new Error("Only the requester or someone with finance edit access can remind approvers.");
  }
  const next = nextReminderAt(report.lastReminderAtISO);
  if (next) throw new Error(`Approvers were already reminded in the last 24 hours. You can remind them again after ${next.slice(0, 16).replace("T", " ")} UTC.`);
  const [users, policy, organization] = await Promise.all([
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadApprovalPolicy(ctx, societyId),
    ctx.db.get(societyId, "societies"),
  ]);
  const rule = ruleFor(policy.rules, report.amountCents ?? 0, claimApprovalSubject(report));
  const recipients = users.filter((user: any) => {
    if (report.claimantUserId && String(user._id) === String(report.claimantUserId)) return false;
    // No reminding yourself.
    if (actor.id && String(user._id) === actor.id) return false;
    const candidate = { _id: String(user._id), role: user.role, status: user.status ?? "Active" };
    return claimEligibility(rule, candidate, report, {
      approverAccess: policy.approverAccess,
      hasFinanceWrite: hasPermission(String(user.role), "financials:approve"),
    }).eligible;
  });
  if (!recipients.length) throw new Error("No one else can approve this claim under the current rules. Check the approval rules.");
  const nowISO = new Date().toISOString();
  const amount = `$${((report.amountCents ?? 0) / 100).toFixed(2)}`;
  const link = `/app/approvals?claim=${id}`;
  for (const user of recipients) {
    await ctx.db.insert("notifications", {
      societyId,
      userId: user._id,
      kind: "approval",
      severity: "info",
      title: `Claim waiting for your approval: ${report.title}`,
      body: `${report.claimantName} is waiting on approval for ${amount}. ${actor.name} sent this reminder.`,
      linkHref: link,
      createdAtISO: nowISO,
    });
  }
  // Email only approvers who haven't turned approval emails off.
  const emailRecipients: any[] = [];
  for (const user of recipients) {
    const prefs: NotificationPrefRow[] = (
      await ctx.db.query("notificationPrefs").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()
    ).map((row: any) => ({ channel: String(row.channel), kind: String(row.kind), enabled: row.enabled === true }));
    if (prefAllows(prefs, "email", "approval")) emailRecipients.push(user);
  }
  const emails = emailRecipients.map((user: any) => String(user.email ?? "").trim()).filter(Boolean);
  if (emails.length) {
    const organizationName = String((organization as any)?.name ?? "our organization");
    await ctx.db.insert("pendingEmails", {
      societyId,
      fromName: organizationName,
      to: emails.join(", "),
      subject: `Reminder: expense claim waiting for approval (${report.title})`,
      body: [
        "Hello,",
        "",
        `${report.claimantName}'s expense claim "${report.title}" for ${amount} is waiting for approval.`,
        `Open it in Societyer: ${link}`,
        "",
        "Thank you,",
        actor.name,
      ].join("\n"),
      attachments: [],
      status: "draft",
      createdAtISO: nowISO,
      ...(actor.id ? { createdByUserId: actor.id } : {}),
      notes: `Approval reminder for an expense claim. Review the recipients before sending.`,
    });
  }
  await ctx.db.patch(id, {
    lastReminderAtISO: nowISO,
    approvalTrail: withTrail(report, trailEntry(actor, "reminded", `${recipients.length} approver${recipients.length === 1 ? "" : "s"} reminded`)),
    updatedAtISO: nowISO,
  });
  return { notified: recipients.length, emailDrafted: emails.length > 0, nextReminderAtISO: nextReminderAt(nowISO) };
}

/* -------------------------------------------- approval-rule change control */

type RuleSnapshot = {
  minAmountCents: number;
  requiredApprovals: number;
  approverRoles: string[];
  approverUserIds: string[];
  blockSelfApproval: boolean;
  enabled: boolean;
  label?: string;
  appliesTo?: ApprovalAppliesTo;
  requiredFrom?: { roles: string[]; officerTitles: string[]; userIds: string[] };
  payee?: { ids: string[]; names: string[] };
};

const snapshot = (rule: ApprovalRule): RuleSnapshot => ({
  minAmountCents: rule.minAmountCents,
  requiredApprovals: rule.requiredApprovals,
  approverRoles: [...(rule.approverRoles ?? [])],
  approverUserIds: (rule.approverUserIds ?? []).map(String),
  blockSelfApproval: rule.blockSelfApproval !== false,
  enabled: rule.enabled !== false,
  ...(rule.label ? { label: rule.label } : {}),
  ...(rule.appliesTo && rule.appliesTo !== "all" ? { appliesTo: rule.appliesTo } : {}),
  ...(hasRequiredFrom(rule) ? { requiredFrom: { roles: [...rule.requiredFrom!.roles], officerTitles: [...rule.requiredFrom!.officerTitles], userIds: rule.requiredFrom!.userIds.map(String) } } : {}),
  ...(hasPayeeCondition(rule) ? { payee: { ids: rule.payee!.ids.map(String), names: [...rule.payee!.names] } } : {}),
});

async function loadPendingPolicyChange(ctx: PortableQueryCtx, societyId: string): Promise<any | null> {
  const rows = await ctx.db
    .query("approvalPolicyChanges")
    .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "pending"))
    .collect();
  return [...rows].sort((a: any, b: any) => String(a.createdAtISO).localeCompare(String(b.createdAtISO)))[0] ?? null;
}

const PENDING_CHANGE_MESSAGE = "This rule has a pending change. Approve, decline or withdraw it before editing the rules.";

/** Who may decide a pending change: another active owner, admin or director. */
function policyChangeEligibility(ctx: PortableQueryCtx, change: any, actor: Awaited<ReturnType<typeof actorFor>>): { eligible: true } | { eligible: false; reason: string } {
  if (change.kind === "claim_setup" && !directSetupSession(ctx, actor)) {
    return { eligible: false, reason: "Sign in as yourself to review a setup exception." };
  }
  if (actor.user.status && actor.user.status !== "Active") return { eligible: false, reason: "Your membership is not active." };
  if (!APPROVER_ROLES.includes(actor.role as any)) return { eligible: false, reason: "Only owners, admins and directors can approve changes to approval rules." };
  if (!actor.id || !change.proposedByUserId || String(change.proposedByUserId) === actor.id) {
    return { eligible: false, reason: "You proposed this change, so another owner, admin or director must approve it." };
  }
  return { eligible: true };
}

function describePendingChange(ctx: PortableQueryCtx, change: any, actor: Awaited<ReturnType<typeof actorFor>>, users: any[]) {
  const names = Object.fromEntries(users.map((user: any) => [String(user._id), String(user.displayName ?? user.name ?? "Member")]));
  const eligibility = policyChangeEligibility(ctx, change, actor);
  const isMine = Boolean(actor.id && change.proposedByUserId && String(change.proposedByUserId) === actor.id);
  const proposed: ApprovalRule[] = change.kind === "rules"
    ? ((change.proposedRules ?? []).length ? change.proposedRules : DEFAULT_APPROVAL_RULES)
    : [];
  return {
    _id: String(change._id),
    kind: change.kind as "rules" | "change_control_off" | "claim_setup",
    proposedByName: String(change.proposedByName),
    createdAtISO: String(change.createdAtISO),
    restoresDefaults: change.kind === "rules" && !(change.proposedRules ?? []).length,
    diff: change.kind === "rules" ? diffApprovalRules(change.previousRules ?? [], proposed, names) : [],
    isMine,
    canDecide: eligibility.eligible,
    cannotDecideReason: eligibility.eligible ? undefined : eligibility.reason,
  };
}

/** Replace the stored rules (an empty list restores the defaults). */
async function applyApprovalRules(ctx: PortableMutationCtx, societyId: string, rules: readonly ApprovalRule[]) {
  const existing = await ctx.db.query("expenseApprovalRules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  for (const row of existing) await ctx.db.delete(row._id);
  const nowISO = new Date().toISOString();
  const sorted = [...rules].sort((a, b) => a.minAmountCents - b.minAmountCents);
  for (const [order, rule] of sorted.entries()) {
    await ctx.db.insert("expenseApprovalRules", { societyId, order, ...snapshot(rule), createdAtISO: nowISO, updatedAtISO: nowISO });
  }
  return sorted.length;
}

/**
 * Turn change control on (immediately) or off. Turning it off is itself a
 * change that needs a second approver while it is on.
 */
export async function setRulesChangeControlPortable(ctx: PortableMutationCtx, { societyId, enabled }: { societyId: string; enabled: boolean }) {
  await requirePermissionPortable(ctx, societyId, "financials:manage");
  const actor = await actorFor(ctx, societyId);
  const [settings, pending] = await Promise.all([loadApprovalSettings(ctx, societyId), loadPendingPolicyChange(ctx, societyId)]);
  const current = settings?.rulesChangeControl === true;
  if (current === enabled) return { enabled, pending: false };
  if (pending) throw new Error(PENDING_CHANGE_MESSAGE);
  const nowISO = new Date().toISOString();
  if (!enabled) {
    const changeId = await ctx.db.insert("approvalPolicyChanges", {
      societyId,
      kind: "change_control_off",
      status: "pending",
      proposedByName: actor.name,
      ...(actor.id ? { proposedByUserId: actor.id } : {}),
      createdAtISO: nowISO,
      updatedAtISO: nowISO,
    });
    await logPolicyActivity(ctx, societyId, actor.name, "approval-change-proposed", "Proposed turning off second-approver review of approval-rule changes.");
    await notifyApprovalRuleChangePending(ctx, { societyId, proposedByName: actor.name, proposedByUserId: actor.id, turningOffChangeControl: true });
    return { enabled: true, pending: true, changeId };
  }
  // The "last changed by" stamp belongs to the approver-access choice; this
  // setting is audited in the activity log instead.
  if (settings) await ctx.db.patch(settings._id, { rulesChangeControl: true });
  else await ctx.db.insert("expenseApprovalSettings", { societyId, approverAccess: DEFAULT_APPROVER_ACCESS, rulesChangeControl: true, createdAtISO: nowISO, updatedAtISO: nowISO });
  await logPolicyActivity(ctx, societyId, actor.name, "approval-change-control-on", "Changes to approval rules now need a second approver.");
  return { enabled: true, pending: false };
}

async function applyClaimSetup(ctx: PortableMutationCtx, societyId: string, enabled: boolean, actorName: string) {
  const settings = await loadApprovalSettings(ctx, societyId);
  const nowISO = new Date().toISOString();
  const claimSetupUntilISO = enabled ? new Date(Date.now() + CLAIM_SETUP_MS).toISOString() : undefined;
  if (settings) await ctx.db.patch(settings._id, { claimSetupUntilISO });
  else if (enabled) await ctx.db.insert("expenseApprovalSettings", {
    societyId, approverAccess: DEFAULT_APPROVER_ACCESS, claimSetupUntilISO, createdAtISO: nowISO, updatedAtISO: nowISO,
  });
  await logPolicyActivity(ctx, societyId, actorName, enabled ? "claim-setup-enabled" : "claim-setup-disabled",
    enabled ? `Allowed owner and admin claim self-approval during setup until ${claimSetupUntilISO}.` : "Ended setup self-approval for claims.");
}

/** This switch never replaces the standing rules or changes approval counts. */
export async function setClaimSetupApprovalsPortable(ctx: PortableMutationCtx, { societyId, enabled }: { societyId: string; enabled: boolean }) {
  await requirePermissionPortable(ctx, societyId, "financials:manage");
  await requirePermissionPortable(ctx, societyId, "financials:approve");
  const actor = await actorFor(ctx, societyId);
  if (!isSetupAdmin(ctx, actor)) throw new Error("Only a signed-in owner or admin can change setup approvals.");
  if (typeof enabled !== "boolean") throw new Error("Choose whether to allow setup approvals.");
  const settings = await loadApprovalSettings(ctx, societyId);
  // Retrying an enable must never extend an existing window.
  if (Boolean(activeSetupUntil(settings?.claimSetupUntilISO)) === enabled) return { pending: false };
  if (enabled && await loadPendingPolicyChange(ctx, societyId)) throw new Error(PENDING_CHANGE_MESSAGE);
  if (enabled && settings?.rulesChangeControl === true) {
    const nowISO = new Date().toISOString();
    const changeId = await ctx.db.insert("approvalPolicyChanges", {
      societyId, kind: "claim_setup", status: "pending", proposedByName: actor.name,
      proposedByUserId: actor.id, createdAtISO: nowISO, updatedAtISO: nowISO,
    });
    await logPolicyActivity(ctx, societyId, actor.name, "approval-change-proposed", "Proposed allowing owner and admin claim self-approval for 24 hours during setup.");
    await notifyApprovalRuleChangePending(ctx, { societyId, proposedByName: actor.name, proposedByUserId: actor.id, claimSetup: true });
    return { pending: true, changeId };
  }
  await applyClaimSetup(ctx, societyId, enabled, actor.name);
  return { pending: false };
}

/** Approve or decline a pending approval-policy change, or withdraw your own. */
export async function decidePolicyChangePortable(
  ctx: PortableMutationCtx,
  { id, decision, reason }: { id: string; decision: string; reason?: string },
) {
  const change: any = await requireOwnedRow(ctx, "approvalPolicyChanges", id);
  const societyId = String(change.societyId);
  const actor = await actorFor(ctx, societyId);
  if (change.status !== "pending") throw new Error("This change has already been decided.");
  const nowISO = new Date().toISOString();
  const decided = { decidedByName: actor.name, decidedAtISO: nowISO, updatedAtISO: nowISO, ...(actor.id ? { decidedByUserId: actor.id } : {}) };
  const what = change.kind === "rules" ? "approval-rule change"
    : change.kind === "claim_setup" ? "24-hour setup exception for claim self-approval" : "turning off second-approver review";
  if (decision === "withdraw") {
    if (!actor.id || String(change.proposedByUserId ?? "") !== actor.id) throw new Error("Only the person who proposed this change can withdraw it.");
    await ctx.db.patch(id, { status: "withdrawn", ...decided });
    await logPolicyActivity(ctx, societyId, actor.name, "approval-change-withdrawn", `Withdrew the proposed ${what}.`);
    return { status: "withdrawn" };
  }
  if (decision !== "approve" && decision !== "decline") throw new Error("Choose approve, decline or withdraw.");
  const eligibility = policyChangeEligibility(ctx, change, actor);
  if (!eligibility.eligible) throw new Error(eligibility.reason);
  if (decision === "decline") {
    const text = String(reason ?? "").trim();
    await ctx.db.patch(id, { status: "declined", ...(text ? { declineReason: text.slice(0, 500) } : {}), ...decided });
    await logPolicyActivity(ctx, societyId, actor.name, "approval-change-declined", `Declined ${change.proposedByName}'s proposed ${what}${text ? `: ${text}` : "."}`);
    return { status: "declined" };
  }
  if (change.kind === "rules") {
    await applyApprovalRules(ctx, societyId, change.proposedRules ?? []);
  } else if (change.kind === "claim_setup") {
    await applyClaimSetup(ctx, societyId, true, actor.name);
  } else if (change.kind === "change_control_off") {
    const settings = await loadApprovalSettings(ctx, societyId);
    if (settings) await ctx.db.patch(settings._id, { rulesChangeControl: false });
  } else {
    throw new Error("Unknown change.");
  }
  await ctx.db.patch(id, { status: "approved", ...decided });
  await logPolicyActivity(ctx, societyId, actor.name, "approval-change-approved", `Approved ${change.proposedByName}'s proposed ${what}.`);
  return { status: "approved" };
}

async function logPolicyActivity(ctx: PortableMutationCtx, societyId: string, actorName: string, action: string, summary: string) {
  await ctx.db.insert("activity", { societyId, actor: actorName, entityType: "approvalPolicyChanges", action, summary, createdAtISO: new Date().toISOString() });
}

/** Records one approval vote. Every path that approves (decide, bulk approve, setStatus "Approved") goes through here. */
async function approveOne(
  ctx: PortableMutationCtx,
  report: any,
  actor: Awaited<ReturnType<typeof actorFor>>,
  rules: readonly ApprovalRule[],
  access: ApproverAccessContext,
  setup?: { confirmation: SetupApproval; untilISO?: string; reason?: string },
) {
  if (report.status !== "Submitted") throw new Error("Only submitted claims can be approved.");
  const rule = ruleFor(rules, report.amountCents ?? 0, claimApprovalSubject(report));
  const me = { _id: String(actor.user._id), role: actor.role, status: actor.user.status };
  const eligibility = claimEligibility(rule, me, report, access);
  let setupReason = "";
  if (setup) {
    if (!isSetupAdmin(ctx, actor) || !setupVoteAllowed(rule, me, report, access)) {
      throw new Error("You cannot use setup approval for this claim.");
    }
    await requirePermissionPortable(ctx, String(report.societyId), "financials:manage");
    if (!activeSetupUntil(setup.untilISO) || setup.untilISO !== setup.confirmation.untilISO) {
      throw new Error("Setup approval is off or expired. Check Approval rules.");
    }
    if (setup.confirmation.updatedAtISO !== report.updatedAtISO || setup.confirmation.amountCents !== report.amountCents) {
      throw new Error("This claim changed. Review it again before approving.");
    }
    setupReason = typeof setup.reason === "string" ? setup.reason.trim() : "";
    if (setupReason.length < MIN_EXCEPTION_REASON_LENGTH || setupReason.length > 500) {
      throw new Error(`Give a reason for setup approval (${MIN_EXCEPTION_REASON_LENGTH} to 500 characters).`);
    }
  } else if (!eligibility.eligible) throw new Error(eligibility.reason);
  const nowISO = new Date().toISOString();
  const approvals = [...(report.approvals ?? []), { userId: me._id, name: actor.name, role: actor.role || undefined, atISO: nowISO }];
  const complete = approvals.length >= rule.requiredApprovals;
  const progress = `${approvals.length} of ${rule.requiredApprovals} approval${rule.requiredApprovals === 1 ? "" : "s"}`;
  const note = setup ? `Setup self-approval (${actor.role}) · ${progress} · ${setupReason}` : progress;
  await ctx.db.patch(report._id, {
    approvals,
    requiredApprovals: rule.requiredApprovals,
    approvalTrail: withTrail(report, trailEntry(actor, "approved", note)),
    updatedAtISO: nowISO,
    ...(complete ? { status: "Approved", approverUserId: actor.id, approvedAtISO: nowISO } : {}),
  });
  if (setup) {
    await ctx.db.insert("activity", {
      societyId: report.societyId, actor: actor.name, actorUserId: actor.id, entityType: "expenseReports",
      entityId: String(report._id), action: "claim-setup-self-approval", createdAtISO: nowISO,
      summary: `${actor.role} recorded a setup self-approval for ${report.currency ?? "CAD"} ${(report.amountCents / 100).toFixed(2)} (${progress}). Reason recorded on the claim.`,
    });
  }
  await notifyClaimStatus(ctx, String(report._id), report.status);
  return { status: complete ? "Approved" : "Submitted", approvals: approvals.length, required: rule.requiredApprovals };
}

/** Approve or decline a submitted claim. Enforces the approval rules. */
export async function decidePortable(
  ctx: PortableMutationCtx,
  { id, decision, reason, setupApproval }: { id: string; decision: string; reason?: string; setupApproval?: SetupApproval },
) {
  const report: any = await requireOwnedRow(ctx, "expenseReports", id);
  const societyId = String(report.societyId);
  const actor = await actorFor(ctx, societyId);
  const policy = await loadApprovalPolicy(ctx, societyId);
  const access = await approverAccessFor(ctx, societyId, policy.approverAccess);
  if (setupApproval && decision !== "approve") throw new Error("Setup approval is only for approving a submitted claim.");
  if (decision === "approve") return approveOne(ctx, report, actor, policy.rules, access,
    setupApproval ? { confirmation: setupApproval, untilISO: policy.claimSetupUntilISO, reason } : undefined);
  if (decision !== "decline" && decision !== "request_changes") throw new Error("Choose approve, decline or ask for changes.");
  const changes = decision === "request_changes";
  if (report.status !== "Submitted" && report.status !== "Approved") throw new Error(changes ? "Only submitted or approved claims can be sent back for changes." : "Only submitted or approved claims can be declined.");
  const rule = ruleFor(policy.rules, report.amountCents ?? 0, claimApprovalSubject(report));
  // Anyone who could approve this claim may decline it.
  const eligibility = claimEligibility(rule, { _id: String(actor.user._id), role: actor.role, status: actor.user.status }, { ...report, approvals: [] }, access);
  if (!eligibility.eligible) throw new Error(eligibility.reason.replace("approve", "decline").replace("Approving", "Declining"));
  const text = String(reason ?? "").trim();
  if (text.length < 3) throw new Error(changes ? "Say what needs to change." : "Give a reason for declining.");
  const nowISO = new Date().toISOString();
  // Asking for changes uses the declined state (the claimant edits and resubmits), marked so it reads as a request.
  await ctx.db.patch(id, {
    status: "Rejected",
    declinedReason: text,
    declinedByUserId: actor.id,
    declinedAtISO: nowISO,
    changesRequested: changes ? true : undefined,
    approvalTrail: withTrail(report, trailEntry(actor, changes ? "changes_requested" : "declined", text)),
    updatedAtISO: nowISO,
  });
  await notifyClaimStatus(ctx, id, report.status);
  return { status: "Rejected", changesRequested: changes };
}

/** Approve several claims at once. Claims the current person may not approve are skipped with a reason. */
export async function bulkApprovePortable(ctx: PortableMutationCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  const actor = await actorFor(ctx, societyId);
  const policy = await loadApprovalPolicy(ctx, societyId);
  const access = await approverAccessFor(ctx, societyId, policy.approverAccess);
  // Refuse before looking up any claim, so the outcome never depends on (or
  // reveals) which of the requested ids exist.
  if (access.approverAccess === "finance_writers" && !access.hasFinanceWrite) throw new Error(FINANCE_EDIT_REQUIRED_REASON);
  const results: { id: string; status?: string; error?: string }[] = [];
  let notFound = 0;
  for (const id of [...new Set(ids)].slice(0, 200)) {
    let report: any;
    try {
      report = await getOwned(ctx, "expenseReports", id, societyId);
    } catch {
      // Never echo ids that don't belong to this workspace back to the caller.
      notFound += 1;
      continue;
    }
    try {
      const outcome = await approveOne(ctx, report, actor, policy.rules, access);
      results.push({ id, status: outcome.status });
    } catch (error: any) {
      results.push({ id, error: String(error?.message ?? error) });
    }
  }
  return {
    approved: results.filter((r) => r.status === "Approved").length,
    recorded: results.filter((r) => r.status === "Submitted").length,
    skipped: results.filter((r) => r.error),
    notFound,
  };
}

type ApprovalRuleInput = {
  minAmountCents: number;
  requiredApprovals: number;
  approverRoles?: string[];
  approverUserIds?: string[];
  blockSelfApproval?: boolean;
  enabled?: boolean;
  label?: string;
  appliesTo?: string;
  requiredFrom?: { roles?: string[]; officerTitles?: string[]; userIds?: string[] } | null;
  payee?: { ids?: string[]; names?: string[] } | null;
};

const uniqueTrimmed = (values: readonly unknown[] | undefined, limit = 20) =>
  [...new Set((values ?? []).map((value) => String(value ?? "").trim()).filter(Boolean))].slice(0, limit);

/**
 * Replace the workspace's approval rules (an empty list restores the
 * defaults). With change control on, the change waits for a second approver
 * instead; while a change is pending the rules can't be edited.
 */
export async function saveApprovalRulesPortable(ctx: PortableMutationCtx, { societyId, rules }: { societyId: string; rules: ApprovalRuleInput[] }) {
  await requirePermissionPortable(ctx, societyId, "financials:manage");
  const cleaned: ApprovalRule[] = rules.map((rule) => ({
    minAmountCents: Math.round(Number(rule.minAmountCents)),
    requiredApprovals: Math.round(Number(rule.requiredApprovals)),
    approverRoles: [...new Set((rule.approverRoles ?? []).map(String))],
    approverUserIds: [...new Set((rule.approverUserIds ?? []).map(String))],
    blockSelfApproval: rule.blockSelfApproval !== false,
    enabled: rule.enabled !== false,
    label: rule.label?.trim() || undefined,
    ...(rule.appliesTo && rule.appliesTo !== "all" ? { appliesTo: rule.appliesTo as ApprovalAppliesTo } : {}),
    ...(rule.requiredFrom ? { requiredFrom: { roles: uniqueTrimmed(rule.requiredFrom.roles), officerTitles: uniqueTrimmed(rule.requiredFrom.officerTitles), userIds: uniqueTrimmed(rule.requiredFrom.userIds) } } : {}),
    ...(rule.payee ? { payee: { ids: uniqueTrimmed(rule.payee.ids, 50), names: uniqueTrimmed(rule.payee.names, 50) } } : {}),
  })).map((rule) => ({
    ...rule,
    ...(rule.requiredFrom && !hasRequiredFrom(rule) ? { requiredFrom: undefined } : {}),
    ...(rule.payee && !hasPayeeCondition(rule) ? { payee: undefined } : {}),
  }));
  const errors = validateApprovalRules(cleaned);
  if (errors.length) throw new Error(errors[0]);
  for (const rule of cleaned) {
    for (const userId of rule.approverUserIds) await getOwned(ctx, "users", userId, societyId);
    for (const userId of rule.requiredFrom?.userIds ?? []) await getOwned(ctx, "users", userId, societyId);
  }
  const [policy, pending] = await Promise.all([loadApprovalPolicy(ctx, societyId), loadPendingPolicyChange(ctx, societyId)]);
  if (pending) throw new Error(PENDING_CHANGE_MESSAGE);
  if (policy.rulesChangeControl) {
    const actor = await actorFor(ctx, societyId);
    const nowISO = new Date().toISOString();
    const sorted = [...cleaned].sort((a, b) => a.minAmountCents - b.minAmountCents);
    const changeId = await ctx.db.insert("approvalPolicyChanges", {
      societyId,
      kind: "rules",
      status: "pending",
      proposedRules: sorted.map(snapshot),
      previousRules: policy.rules.map(snapshot),
      proposedByName: actor.name,
      ...(actor.id ? { proposedByUserId: actor.id } : {}),
      createdAtISO: nowISO,
      updatedAtISO: nowISO,
    });
    await logPolicyActivity(ctx, societyId, actor.name, "approval-change-proposed", sorted.length ? "Proposed a change to the expense approval rules." : "Proposed restoring the default expense approval rules.");
    await notifyApprovalRuleChangePending(ctx, { societyId, proposedByName: actor.name, proposedByUserId: actor.id });
    return { saved: 0, pending: true, changeId };
  }
  const saved = await applyApprovalRules(ctx, societyId, cleaned);
  // Without second-approver review the change takes effect at once, so it is always in the audit log:
  // someone could otherwise turn off self-approval blocking, approve their own item and turn it back on unseen.
  const changes = diffApprovalRules(policy.rules, cleaned.length ? cleaned : DEFAULT_APPROVAL_RULES);
  if (changes.length) {
    const actor = await actorFor(ctx, societyId);
    const money = (cents: number) => `$${(cents / 100).toLocaleString("en-CA", { maximumFractionDigits: 2 })}`;
    const detail = changes.slice(0, 6).map((line) => `${money(line.thresholdCents)}: ${line.kind === "added" ? `added (${line.after})` : line.kind === "removed" ? `removed (${line.before})` : `${line.before} → ${line.after}`}`).join("; ");
    await logPolicyActivity(ctx, societyId, actor.name, "approval-rules-changed", `Changed the expense approval rules. ${detail}`.slice(0, 1000));
  }
  return { saved, pending: false };
}

const APPROVER_ACCESS_LABEL: Record<ApproverAccess, string> = {
  finance_writers: "people with finance edit access",
  rule_roles: "anyone named in an approval rule",
};

/**
 * Choose who may approve claims in this workspace: people with finance edit
 * access (the default) or anyone named in the matching approval rule,
 * including directors with read-only finance access. Needs finance edit
 * access and is recorded in the workspace activity log.
 */
export async function saveApproverAccessPortable(ctx: PortableMutationCtx, { societyId, approverAccess }: { societyId: string; approverAccess: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:manage");
  if (!APPROVER_ACCESS_MODES.includes(approverAccess as ApproverAccess)) throw new Error("Choose who can approve claims.");
  const next = approverAccess as ApproverAccess;
  const actor = await actorFor(ctx, societyId);
  const existing = await loadApprovalSettings(ctx, societyId);
  const previous = normalizeApproverAccess(existing?.approverAccess);
  const nowISO = new Date().toISOString();
  const stamp = { approverAccess: next, updatedByName: actor.name, updatedAtISO: nowISO, ...(actor.id ? { updatedByUserId: actor.id } : {}) };
  if (existing) await ctx.db.patch(existing._id, stamp);
  else await ctx.db.insert("expenseApprovalSettings", { societyId, ...stamp, createdAtISO: nowISO });
  if (previous !== next) {
    await ctx.db.insert("activity", {
      societyId,
      actor: actor.name,
      entityType: "expenseApprovalSettings",
      action: "approver-access-changed",
      summary: `Changed who can approve expense claims from ${APPROVER_ACCESS_LABEL[previous]} to ${APPROVER_ACCESS_LABEL[next]}.`,
      createdAtISO: nowISO,
    });
  }
  return { approverAccess: next, changed: previous !== next };
}
