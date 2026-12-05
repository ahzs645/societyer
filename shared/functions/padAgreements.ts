/**
 * PORTABLE FUNCTIONS: pre-authorized debit agreements and "Debits to check"
 * (shared/padAgreements.ts for the rules, shared/functions/padWatch.ts for
 * the watch over bank lines).
 *
 * workspace (query)    agreements with their approvals, the debits flagged
 *                      for attention (with the dispute window), recently
 *                      covered and resolved ones, vendors and bank accounts.
 * forVendor (query)    one vendor's agreements, for the vendor drawer.
 * save                 record or change an agreement. Recording one, or
 *                      raising its limit (a higher maximum, more frequent,
 *                      a longer term, another account), is a payment release:
 *                      it waits for approval under the approval rules like a
 *                      payment batch, and whoever recorded or changed it
 *                      can't approve it. Lowering terms applies at once.
 * approve              one approval vote; the last one puts the terms in force.
 * discardChange        withdraw a raise waiting for approval.
 * end                  the agreement was cancelled with the vendor.
 * scan                 check recent debits now.
 * resolve              clear a flag: an agreement now on file, a confirmed
 *                      one-off, or disputed with the bank; each with who and a note.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow } from "./access";
import { holdsFinancePermission, requireFinancePermission } from "./financeAccess";
import { actorFor, approverAccessFor, loadApprovalPolicy, ruleFor } from "./expenseReports";
import { organizationDate } from "./ledgerOps";
import { watchDebits } from "./padWatch";
import { approvalProgress, approverEligibility, type ApprovalVote } from "../expenseApprovals";
import {
  disputeWindow,
  isPadFrequency,
  PAD_FREQUENCY_LABEL,
  PAD_REASON_LABEL,
  PAD_RESOLUTION_LABEL,
  raisesTerms,
  type PadFrequency,
  type PadReason,
  type PadResolution,
} from "../padAgreements";
import { isCalendarDate } from "../recurrence";

type Row = PortableDoc & { societyId: string };
type Actor = Awaited<ReturnType<typeof actorFor>>;

const FLAGGED_LIMIT = 200;
const nowISO = () => new Date().toISOString();
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function timelineWith(row: Row, kind: string, label: string, actorName?: string) {
  return [...((row.timeline ?? []) as Array<Record<string, unknown>>), { atISO: nowISO(), kind, label: label.slice(0, 300), ...(actorName ? { actorName } : {}) }].slice(-60);
}

function actorKey(actor: Actor) {
  return String(actor.id ?? actor.user._id);
}

/** Everyone who recorded or changed the agreement; none of them may approve it. */
function preparers(row: Row): string[] {
  return [...new Set([row.makerKey, ...((row.preparerKeys ?? []) as string[])].filter((key): key is string => typeof key === "string" && key.length > 0))];
}

function termsOf(row: Row) {
  const pending = row.pending as Row | undefined;
  return {
    current: { bankAccountId: String(row.bankAccountId), maxAmountCents: Number(row.maxAmountCents), expectedAmountCents: row.expectedAmountCents as number | undefined, frequency: String(row.frequency), startDate: String(row.startDate), endDate: row.endDate as string | undefined },
    pending: pending ? { bankAccountId: String(pending.bankAccountId), maxAmountCents: Number(pending.maxAmountCents), expectedAmountCents: pending.expectedAmountCents as number | undefined, frequency: String(pending.frequency), startDate: String(pending.startDate), endDate: pending.endDate as string | undefined } : undefined,
  };
}

/** The approval a recording or a raise needs: the rules for a payment release of the maximum per debit to this vendor. */
async function approvalFor(ctx: PortableQueryCtx, row: Row, amountCents: number) {
  const policy = await loadApprovalPolicy(ctx, row.societyId);
  const rule = ruleFor(policy.rules, amountCents, { kind: "payment", payeeIds: [String(row.vendorId)], payeeNames: [String(row.vendorName)] });
  return { policy, rule: { ...rule, blockSelfApproval: true } };
}

async function eligibility(ctx: PortableQueryCtx, row: Row, actor: Actor) {
  const amount = termsOf(row).pending?.maxAmountCents ?? Number(row.maxAmountCents);
  const { policy, rule } = await approvalFor(ctx, row, amount);
  const user = actor.user as { _id: string; role?: string; status?: string };
  const key = actorKey(actor);
  if (preparers(row).includes(key)) return { eligible: false as const, reason: "You recorded or changed this agreement, so someone else has to approve it." };
  const result = approverEligibility({ ...rule, requiredApprovals: Number(row.requiredApprovals ?? rule.requiredApprovals) }, { _id: key, role: user.role, status: user.status }, { amountCents: amount, claimantUserId: String(row.makerKey ?? ""), approvals: row.approvals as ApprovalVote[] }, await approverAccessFor(ctx, row.societyId, policy.approverAccess));
  if (!result.eligible) return { eligible: false as const, reason: result.reason.replace(/your own claim/g, "an agreement you recorded").replace(/claims?/g, "payments") };
  if (preparers(row).includes(key)) return { eligible: false as const, reason: "You recorded or changed this agreement, so someone else has to approve it." };
  return { eligible: true as const, reason: "" };
}

function needsApproval(row: Row) {
  return row.status === "awaiting_approval" || Boolean(row.pending);
}

async function agreementView(ctx: PortableQueryCtx, row: Row, actor: Actor | null, names: { accounts: Map<string, string>; documents: Map<string, string> }) {
  const { current, pending } = termsOf(row);
  const waiting = needsApproval(row);
  const check = waiting && actor ? await eligibility(ctx, row, actor) : { eligible: false as const, reason: "" };
  const progress = approvalProgress({ requiredApprovals: Number(row.requiredApprovals ?? 1) }, { amountCents: pending?.maxAmountCents ?? current.maxAmountCents, approvals: row.approvals as ApprovalVote[] });
  return {
    _id: String(row._id),
    vendorId: String(row.vendorId),
    vendorName: String(row.vendorName),
    statementName: row.statementName as string | undefined,
    bankAccountId: current.bankAccountId,
    bankAccountName: names.accounts.get(current.bankAccountId) ?? "Bank account",
    maxAmountCents: current.maxAmountCents,
    expectedAmountCents: current.expectedAmountCents,
    frequency: current.frequency as PadFrequency,
    frequencyLabel: PAD_FREQUENCY_LABEL[current.frequency as PadFrequency] ?? current.frequency,
    startDate: current.startDate,
    endDate: current.endDate,
    pending: pending ? { ...pending, bankAccountName: names.accounts.get(pending.bankAccountId) ?? "Bank account", frequencyLabel: PAD_FREQUENCY_LABEL[pending.frequency as PadFrequency] ?? pending.frequency } : undefined,
    documentId: row.documentId as string | undefined,
    documentTitle: row.documentId ? names.documents.get(String(row.documentId)) : undefined,
    notes: row.notes as string | undefined,
    status: String(row.status) as "awaiting_approval" | "active" | "canceled",
    approvedAtISO: row.approvedAtISO as string | undefined,
    canceledAtISO: row.canceledAtISO as string | undefined,
    cancelReason: row.cancelReason as string | undefined,
    approvals: (row.approvals ?? []) as ApprovalVote[],
    approvalsRequired: progress.required,
    approvalsRemaining: progress.remaining,
    canApprove: check.eligible,
    cannotApproveReason: check.eligible ? undefined : check.reason || undefined,
    timeline: (row.timeline ?? []) as Array<{ atISO: string; kind: string; label: string; actorName?: string }>,
    createdByName: row.createdByName as string | undefined,
    createdAtISO: String(row.createdAtISO),
  };
}

export type PadAgreementView = Awaited<ReturnType<typeof agreementView>>;

async function nameMaps(ctx: PortableQueryCtx, societyId: string, rows: readonly Row[]) {
  const accounts = new Map<string, string>();
  const documents = new Map<string, string>();
  const ids = new Set<string>();
  for (const row of rows) {
    ids.add(String(row.bankAccountId));
    if (row.pending) ids.add(String((row.pending as Row).bankAccountId));
  }
  for (const id of ids) {
    const account = await ctx.db.get(id, "financialAccounts");
    if (account && account.societyId === societyId) accounts.set(id, String(account.name));
  }
  for (const row of rows.slice(0, 200)) {
    if (!row.documentId) continue;
    const document = await ctx.db.get(String(row.documentId), "documents");
    if (document && document.societyId === societyId) documents.set(String(row.documentId), String(document.title ?? document.fileName ?? "Signed agreement"));
  }
  return { accounts, documents };
}

function debitView(line: Row, today: string, agreements: Map<string, string>) {
  const check = (line.padCheck ?? {}) as { agreementId?: string; vendorId?: string; vendorName?: string; reasons?: PadReason[]; checkedAtISO?: string; resolution?: { kind: PadResolution; note: string; byName: string; atISO: string } };
  const window = disputeWindow(String(line.date), today);
  return {
    _id: String(line._id),
    date: String(line.date),
    description: String(line.description ?? ""),
    counterparty: line.counterparty as string | undefined,
    amountCents: Number(line.amountCents),
    accountId: String(line.accountId),
    status: String(line.padStatus) as "covered" | "flagged" | "resolved",
    agreementId: check.agreementId,
    agreementLabel: check.agreementId ? agreements.get(check.agreementId) : undefined,
    // The vendor its agreement names, else who the bank says it is.
    vendorName: check.vendorName ?? (line.counterparty as string | undefined),
    reasons: (check.reasons ?? []) as PadReason[],
    reasonLabels: (check.reasons ?? []).map((reason) => PAD_REASON_LABEL[reason] ?? reason),
    resolution: check.resolution ? { ...check.resolution, label: PAD_RESOLUTION_LABEL[check.resolution.kind] ?? check.resolution.kind } : undefined,
    disputeDeadline: window.deadline,
    disputeDaysLeft: window.daysLeft,
    disputeClosing: window.closing,
    disputeClosed: window.closed,
  };
}

export type PadDebitView = ReturnType<typeof debitView>;

export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [today, canWrite, actor, agreements, flagged, covered, resolved, vendors, accounts] = await Promise.all([
    organizationDate(ctx, societyId),
    holdsFinancePermission(ctx, societyId, "financials:write"),
    actorFor(ctx, societyId),
    ctx.db.query("padAgreements").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(300),
    ctx.db.query("financialTransactions").withIndex("by_society_pad_status", (q) => q.eq("societyId", societyId).eq("padStatus", "flagged")).order("desc").take(FLAGGED_LIMIT),
    ctx.db.query("financialTransactions").withIndex("by_society_pad_status", (q) => q.eq("societyId", societyId).eq("padStatus", "covered")).order("desc").take(100),
    ctx.db.query("financialTransactions").withIndex("by_society_pad_status", (q) => q.eq("societyId", societyId).eq("padStatus", "resolved")).order("desc").take(100),
    ctx.db.query("accountingCounterparties").withIndex("by_society_kind", (q) => q.eq("societyId", societyId).eq("kind", "vendor")).take(500),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1000),
  ]);
  const names = await nameMaps(ctx, societyId, agreements as Row[]);
  const labels = new Map((agreements as Row[]).map((row) => [String(row._id), `${row.vendorName} · up to ${money(Number(row.maxAmountCents))}`]));
  const views: PadAgreementView[] = [];
  for (const row of (agreements as Row[]).sort((a, b) => String(a.vendorName).localeCompare(String(b.vendorName)))) views.push(await agreementView(ctx, row, actor, names));
  return {
    today,
    canWrite,
    agreements: views,
    flagged: (flagged as Row[]).map((line) => debitView(line, today, labels)),
    flaggedCapped: flagged.length >= FLAGGED_LIMIT,
    covered: (covered as Row[]).map((line) => debitView(line, today, labels)),
    resolved: (resolved as Row[]).map((line) => debitView(line, today, labels)),
    vendors: vendors.map((vendor) => ({ _id: String(vendor._id), name: String(vendor.name) })),
    bankAccounts: accounts.filter((account) => account.accountType === "Bank" && !account.archivedAtISO && !account.mergedIntoAccountId).map((account) => ({ _id: String(account._id), name: String(account.name) })),
  };
}

export async function forVendorPortable(ctx: PortableQueryCtx, { vendorId }: { vendorId: string }) {
  const vendor = await requireOwnedRow<Row>(ctx, "accountingCounterparties", vendorId);
  await requireFinancePermission(ctx, vendor.societyId, "financials:read");
  const actor = await actorFor(ctx, vendor.societyId);
  const rows = (await ctx.db.query("padAgreements").withIndex("by_vendor", (q) => q.eq("vendorId", vendor._id)).take(20)).filter((row) => row.societyId === vendor.societyId) as Row[];
  const names = await nameMaps(ctx, vendor.societyId, rows);
  const views: PadAgreementView[] = [];
  for (const row of rows) views.push(await agreementView(ctx, row, actor, names));
  return views;
}

type SaveArgs = {
  societyId: string;
  id?: string;
  vendorId: string;
  bankAccountId: string;
  maxAmountCents: number;
  expectedAmountCents?: number;
  frequency: string;
  startDate: string;
  endDate?: string;
  statementName?: string;
  documentId?: string;
  notes?: string;
};

function cleanTerms(args: SaveArgs) {
  if (!Number.isSafeInteger(args.maxAmountCents) || args.maxAmountCents <= 0) throw new Error("Enter the most the vendor may take in one debit.");
  if (args.expectedAmountCents !== undefined && (!Number.isSafeInteger(args.expectedAmountCents) || args.expectedAmountCents <= 0)) throw new Error("Enter the usual amount, or leave it blank.");
  if (args.expectedAmountCents !== undefined && args.expectedAmountCents > args.maxAmountCents) throw new Error("The usual amount can't be more than the maximum per debit.");
  if (!isPadFrequency(args.frequency)) throw new Error("Choose how often the vendor may debit the account.");
  if (!isCalendarDate(args.startDate)) throw new Error("Choose the date the agreement starts.");
  if (args.endDate && (!isCalendarDate(args.endDate) || args.endDate < args.startDate)) throw new Error("The end date is on or after the start date.");
  return { bankAccountId: args.bankAccountId, maxAmountCents: args.maxAmountCents, ...(args.expectedAmountCents ? { expectedAmountCents: args.expectedAmountCents } : {}), frequency: args.frequency, startDate: args.startDate, ...(args.endDate ? { endDate: args.endDate } : {}) };
}

export async function savePortable(ctx: PortableMutationCtx, args: SaveArgs) {
  await requireFinancePermission(ctx, args.societyId, "financials:write");
  const vendor = await getOwned<Row>(ctx, "accountingCounterparties", args.vendorId, args.societyId);
  const account = await getOwned<Row>(ctx, "financialAccounts", args.bankAccountId, args.societyId);
  if (account.accountType !== "Bank") throw new Error("Choose the bank account the vendor debits.");
  if (args.documentId) await getOwned(ctx, "documents", args.documentId, args.societyId);
  const terms = cleanTerms(args);
  const actor = await actorFor(ctx, args.societyId);
  const at = nowISO();
  const extras = {
    statementName: args.statementName?.trim().slice(0, 120) || undefined,
    documentId: args.documentId || undefined,
    notes: args.notes?.trim().slice(0, 1000) || undefined,
  };
  const key = actorKey(actor);
  if (!args.id) {
    const draft: Row = { _id: "", societyId: args.societyId, vendorId: String(vendor._id), vendorName: String(vendor.name) };
    const { rule } = await approvalFor(ctx, draft, terms.maxAmountCents);
    const id = await ctx.db.insert("padAgreements", {
      societyId: args.societyId,
      vendorId: String(vendor._id),
      vendorName: String(vendor.name),
      ...terms,
      ...extras,
      status: "awaiting_approval",
      approvals: [],
      requiredApprovals: Math.max(1, rule.requiredApprovals),
      makerKey: key,
      preparerKeys: [key],
      timeline: [{ atISO: at, kind: "created", label: `Recorded: up to ${money(terms.maxAmountCents)} ${PAD_FREQUENCY_LABEL[terms.frequency as PadFrequency].toLowerCase()} from ${account.name}; waiting for approval`, actorName: actor.name }],
      createdByName: actor.name,
      createdAtISO: at,
      updatedAtISO: at,
    });
    await watchDebits(ctx, args.societyId);
    return id;
  }
  const row = await getOwned<Row>(ctx, "padAgreements", args.id, args.societyId);
  if (row.status === "canceled") throw new Error("This agreement was ended. Record a new one instead.");
  if (String(row.vendorId) !== String(vendor._id)) throw new Error("An agreement stays with its vendor. Record a new one for another vendor.");
  const { current } = termsOf(row);
  const preparerKeys = [...new Set([...preparers(row), key])];
  if (row.status === "awaiting_approval") {
    // Not yet in force: the new terms replace the old and approvals start again.
    const { rule } = await approvalFor(ctx, row, terms.maxAmountCents);
    await ctx.db.patch(row._id, { ...terms, endDate: terms.endDate, expectedAmountCents: terms.expectedAmountCents, ...extras, pending: undefined, approvals: [], requiredApprovals: Math.max(1, rule.requiredApprovals), preparerKeys, updatedAtISO: at, timeline: timelineWith(row, "edited", "Changed before approval; approvals start again", actor.name) });
  } else if (raisesTerms(current, terms)) {
    // A raise waits for approval; the current terms stay in force meanwhile.
    const { rule } = await approvalFor(ctx, row, terms.maxAmountCents);
    await ctx.db.patch(row._id, { pending: terms, ...extras, approvals: [], requiredApprovals: Math.max(1, rule.requiredApprovals), preparerKeys, updatedAtISO: at, timeline: timelineWith(row, "raise", `Raised to up to ${money(terms.maxAmountCents)} ${PAD_FREQUENCY_LABEL[terms.frequency as PadFrequency].toLowerCase()}${terms.endDate ? ` until ${terms.endDate}` : ""}; waiting for approval`, actor.name) });
  } else {
    await ctx.db.patch(row._id, { ...terms, endDate: terms.endDate, expectedAmountCents: terms.expectedAmountCents, ...extras, updatedAtISO: at, timeline: timelineWith(row, "edited", `Changed: up to ${money(terms.maxAmountCents)} ${PAD_FREQUENCY_LABEL[terms.frequency as PadFrequency].toLowerCase()}${terms.endDate ? ` until ${terms.endDate}` : ""}`, actor.name) });
    await watchDebits(ctx, args.societyId);
  }
  return row._id;
}

export async function approvePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow<Row>(ctx, "padAgreements", id);
  await requireFinancePermission(ctx, row.societyId, "financials:read");
  if (!needsApproval(row)) throw new Error("This agreement isn't waiting for approval.");
  const actor = await actorFor(ctx, row.societyId);
  const check = await eligibility(ctx, row, actor);
  if (!check.eligible) throw new Error(check.reason);
  const approvals = [...((row.approvals ?? []) as ApprovalVote[]), { userId: actorKey(actor), name: actor.name, ...(actor.role ? { role: actor.role } : {}), atISO: nowISO() }];
  const pending = row.pending as Row | undefined;
  const { rule } = await approvalFor(ctx, row, Number(pending?.maxAmountCents ?? row.maxAmountCents));
  const done = approvalProgress({ ...rule, requiredApprovals: Number(row.requiredApprovals ?? 1) }, { amountCents: 0, approvals }).complete;
  await ctx.db.patch(row._id, {
    approvals,
    ...(done ? { status: "active", approvedAtISO: nowISO(), ...(pending ? { ...pending, endDate: pending.endDate, expectedAmountCents: pending.expectedAmountCents, pending: undefined } : {}) } : {}),
    updatedAtISO: nowISO(),
    timeline: timelineWith(row, "approved", done ? (pending ? "Raise approved: the new terms are in force" : "Approved: the agreement is in force") : `Approved (${approvals.length} of ${row.requiredApprovals})`, actor.name),
  });
  if (done) {
    await ctx.db.insert("activity", { societyId: row.societyId, actor: actor.name, entityType: "padAgreements", subjectId: String(row._id), entityId: String(row._id), action: "pad-agreement-approved", summary: `Approved the pre-authorized debit agreement with ${row.vendorName} (up to ${money(Number(pending?.maxAmountCents ?? row.maxAmountCents))} per debit).`, createdAtISO: nowISO() });
    await watchDebits(ctx, row.societyId);
  }
  return done ? "active" : "awaiting_approval";
}

export async function discardChangePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow<Row>(ctx, "padAgreements", id);
  await requireFinancePermission(ctx, row.societyId, "financials:write");
  if (!row.pending) return null;
  const actor = await actorFor(ctx, row.societyId);
  await ctx.db.patch(row._id, { pending: undefined, approvals: [], updatedAtISO: nowISO(), timeline: timelineWith(row, "edited", "Raise withdrawn; the current terms stay", actor.name) });
  return null;
}

export async function endPortable(ctx: PortableMutationCtx, { id, endDate, reason }: { id: string; endDate: string; reason: string }) {
  const row = await requireOwnedRow<Row>(ctx, "padAgreements", id);
  await requireFinancePermission(ctx, row.societyId, "financials:write");
  if (row.status === "canceled") return null;
  if (!isCalendarDate(endDate)) throw new Error("Choose the date the agreement ended.");
  const text = reason.trim().slice(0, 500);
  if (!text) throw new Error("Say why the agreement ended (cancelled with the vendor, service ended…).");
  const actor = await actorFor(ctx, row.societyId);
  await ctx.db.patch(row._id, { status: "canceled", endDate, pending: undefined, canceledAtISO: nowISO(), cancelReason: text, updatedAtISO: nowISO(), timeline: timelineWith(row, "ended", `Ended ${endDate}: ${text}`, actor.name) });
  await watchDebits(ctx, row.societyId);
  return null;
}

export async function scanPortable(ctx: PortableMutationCtx, { societyId, from }: { societyId: string; from?: string }) {
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (from !== undefined && !isCalendarDate(from)) throw new Error("Choose a date to check from.");
  return watchDebits(ctx, societyId, { ...(from ? { from } : {}) });
}

/** Clear a flagged debit: an agreement now on file, an authorized one-off, or disputed with the bank. */
export async function resolvePortable(ctx: PortableMutationCtx, { id, kind, note, agreementId }: { id: string; kind: string; note: string; agreementId?: string }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  await requireFinancePermission(ctx, txn.societyId, "financials:write");
  if (txn.padStatus !== "flagged") throw new Error("This debit isn't flagged.");
  if (!["agreement", "one_off", "disputed"].includes(kind)) throw new Error("Choose how the debit is resolved.");
  const text = note.trim().slice(0, 500);
  if (!text) throw new Error(kind === "disputed" ? "Note when and how you disputed it with the bank." : "Add a note for the record.");
  const actor = await actorFor(ctx, txn.societyId);
  let agreement: Row | null = null;
  if (kind === "agreement") {
    if (!agreementId) throw new Error("Choose the agreement that covers it.");
    agreement = await getOwned<Row>(ctx, "padAgreements", agreementId, txn.societyId);
    if (agreement.status !== "active") throw new Error("Choose an approved agreement, or record and approve one first.");
  }
  const previous = (txn.padCheck ?? {}) as Row;
  await ctx.db.patch(txn._id, {
    padStatus: "resolved",
    padCheck: {
      ...(agreement ? { agreementId: String(agreement._id), vendorId: String(agreement.vendorId), vendorName: String(agreement.vendorName) } : previous.agreementId ? { agreementId: previous.agreementId, ...(previous.vendorId ? { vendorId: previous.vendorId } : {}), ...(previous.vendorName ? { vendorName: previous.vendorName } : {}) } : {}),
      reasons: (previous.reasons ?? []) as string[],
      checkedAtISO: String(previous.checkedAtISO ?? nowISO()),
      resolution: { kind, note: text, byName: actor.name, ...(actor.id ? { byUserId: actor.id } : {}), atISO: nowISO() },
    },
  });
  await ctx.db.insert("activity", { societyId: txn.societyId, actor: actor.name, entityType: "financialTransactions", subjectId: String(txn._id), entityId: String(txn._id), action: "pad-debit-resolved", summary: `${PAD_RESOLUTION_LABEL[kind as PadResolution]}: the debit of ${money(-Number(txn.amountCents))} on ${txn.date} (${String(txn.description ?? "").slice(0, 80)}). ${text}`.slice(0, 500), createdAtISO: nowISO() });
  return null;
}

/** The transaction panel: whether this debit is covered, flagged (why, and the dispute window) or resolved. */
export async function forTransactionPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const txn = await requireOwnedRow<Row>(ctx, "financialTransactions", id);
  await requireFinancePermission(ctx, txn.societyId, "financials:read");
  if (!txn.padStatus) return null;
  const [today, canWrite] = await Promise.all([organizationDate(ctx, txn.societyId), holdsFinancePermission(ctx, txn.societyId, "financials:write")]);
  const check = (txn.padCheck ?? {}) as { agreementId?: string };
  const agreement = check.agreementId ? await ctx.db.get(check.agreementId, "padAgreements") : null;
  const label = agreement && agreement.societyId === txn.societyId ? `${agreement.vendorName} · up to ${money(Number(agreement.maxAmountCents))}` : undefined;
  const options = txn.padStatus === "flagged" ? (await ctx.db.query("padAgreements").withIndex("by_society_status", (q) => q.eq("societyId", txn.societyId).eq("status", "active")).take(100)).map((row) => ({ _id: String(row._id), label: `${row.vendorName} · up to ${money(Number(row.maxAmountCents))}` })) : [];
  return { canWrite, debit: debitView(txn, today, new Map(label && check.agreementId ? [[check.agreementId, label]] : [])), agreementOptions: options };
}
