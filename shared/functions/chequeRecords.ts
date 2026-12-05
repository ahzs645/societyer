/**
 * Writing cheques into the register as payments are recorded. Bills,
 * payment runs and claims call these (shared/functions/bills.ts,
 * paymentBatches.ts, expenseReports.ts); the register's own screens and
 * actions live in shared/functions/cheques.ts.
 *
 * A cheque is the payment that already exists: its journal entry credits the
 * bank account, and that bank-side line stays outstanding in reconciliation
 * until the withdrawal clears it. The register keeps the number, payee,
 * signers and status beside it; nothing here posts to the books except a
 * hand-entered cheque for something other than a bill or claim
 * (shared/functions/cheques.ts).
 *
 * Every function here reads and writes rows of the one workspace it is given;
 * callers have already checked who is acting.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { cleanSigners, parseChequeNumber, chequeNumberFromReference, type ChequePaysKind, type ChequeSigner } from "../cheques";

export type ChequeApplicationInput = {
  kind: ChequePaysKind;
  billId?: string;
  paymentKey?: string;
  expenseReportId?: string;
  batchId?: string;
  itemKey?: string;
  payableItemId?: string;
  accountId?: string;
  amountCents: number;
  label?: string;
};

export type RegisterChequeInput = {
  societyId: string;
  bankAccountId: string;
  number: string;
  date: string;
  payeeName: string;
  vendorId?: string;
  payeeId?: string;
  claimantUserId?: string;
  amountCents: number;
  currency?: string;
  memo?: string;
  pays: ChequePaysKind;
  applications: ChequeApplicationInput[];
  /** Entries whose bank-side line is this cheque in the books. */
  journalEntryIds?: string[];
  postedEntryId?: string;
  source: "bill_payment" | "payment_run" | "claim" | "manual" | "backfill";
  sourceKey: string;
  signers?: ReadonlyArray<Partial<ChequeSigner>>;
  /** The withdrawal that already paid it (a payment recorded from the bank line). */
  clearedTransactionId?: string;
  clearedDate?: string;
  reissueOfId?: string;
  actor?: { id?: string; name: string };
  /**
   * Bring-in of earlier payments: a number already used on the account is
   * skipped (returns null) instead of refused.
   */
  skipDuplicate?: boolean;
  /** Bring-in of a cheque payment that was later reversed: recorded void, so its number is not a gap. */
  initialVoid?: { date: string; reason: string };
};

const nowISO = () => new Date().toISOString();

/** The cheque recorded for a payment, by its key. */
export async function chequeForSource(ctx: PortableQueryCtx, societyId: string, sourceKey: string): Promise<PortableDoc | null> {
  return ctx.db.query("cheques").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("sourceKey", sourceKey)).first();
}

/** Cheques on an account with a number (any status), at most a few. */
export async function chequesByNumber(ctx: PortableQueryCtx, societyId: string, bankAccountId: string, numberValue: number): Promise<PortableDoc[]> {
  const rows = await ctx.db.query("cheques").withIndex("by_account_number", (q) => q.eq("bankAccountId", bankAccountId).eq("numberValue", numberValue)).take(10);
  return rows.filter((row) => row.societyId === societyId);
}

/** Refuses a number already in the register on that account. */
export async function assertChequeNumberFree(ctx: PortableQueryCtx, societyId: string, bankAccountId: string, number: string, exceptId?: string) {
  const parsed = parseChequeNumber(number);
  if (!parsed) throw new Error("A cheque number is digits only.");
  const taken = (await chequesByNumber(ctx, societyId, bankAccountId, parsed.value)).find((row) => row._id !== exceptId);
  if (taken) throw new Error(`Cheque ${taken.number} is already in the register on this account (${taken.payeeName}, ${taken.date}). Use the next number, or void the earlier cheque first.`);
  return parsed;
}

/** The credit lines on the bank account in these entries: the cheque in the books. */
export async function bankSideLines(ctx: PortableQueryCtx, societyId: string, bankAccountId: string, entryIds: readonly string[]): Promise<PortableDoc[]> {
  const out: PortableDoc[] = [];
  for (const entryId of [...new Set(entryIds.filter(Boolean))].slice(0, 20)) {
    const entry = await ctx.db.get(entryId, "journalEntries");
    if (!entry || entry.societyId !== societyId || entry.status === "void") continue;
    const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).take(50);
    for (const line of lines) if (String(line.accountId) === bankAccountId && line.side === "credit") out.push(line);
  }
  return out;
}

/**
 * Record a cheque for a payment. Idempotent by `sourceKey`: the payment's
 * cheque is returned if it is already in the register. A number already used
 * on the account is refused (or skipped for the bring-in).
 */
export async function registerCheque(ctx: PortableMutationCtx, input: RegisterChequeInput): Promise<string | null> {
  const existing = await chequeForSource(ctx, input.societyId, input.sourceKey);
  if (existing) return existing._id;
  const parsed = parseChequeNumber(input.number);
  if (!parsed) {
    if (input.skipDuplicate) return null;
    throw new Error("A cheque number is digits only.");
  }
  const taken = await chequesByNumber(ctx, input.societyId, input.bankAccountId, parsed.value);
  if (taken.length) {
    if (input.skipDuplicate) return null;
    throw new Error(`Cheque ${taken[0].number} is already in the register on this account (${taken[0].payeeName}, ${taken[0].date}). Use the next number, or void the earlier cheque first.`);
  }
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Error("A cheque is for an amount above zero.");
  const account = await ctx.db.get(input.bankAccountId, "financialAccounts");
  if (!account || account.societyId !== input.societyId) throw new Error("Choose the bank account the cheque is drawn on.");
  const lines = input.journalEntryIds?.length ? await bankSideLines(ctx, input.societyId, input.bankAccountId, input.journalEntryIds) : [];
  const at = nowISO();
  const signers = cleanSigners(input.signers);
  const cleared = Boolean(input.clearedTransactionId);
  return ctx.db.insert("cheques", {
    societyId: input.societyId,
    bankAccountId: input.bankAccountId,
    number: parsed.number,
    numberValue: parsed.value,
    date: input.date,
    payeeName: input.payeeName.trim().slice(0, 160) || "Payee",
    ...(input.vendorId ? { vendorId: input.vendorId } : {}),
    ...(input.payeeId ? { payeeId: input.payeeId } : {}),
    ...(input.claimantUserId ? { claimantUserId: input.claimantUserId } : {}),
    amountCents: input.amountCents,
    currency: String(input.currency ?? account.currency ?? "CAD"),
    ...(input.memo?.trim() ? { memo: input.memo.trim().slice(0, 300) } : {}),
    pays: input.pays,
    applications: input.applications.slice(0, 50).map((row) => ({
      kind: row.kind,
      ...(row.billId ? { billId: row.billId } : {}),
      ...(row.paymentKey ? { paymentKey: row.paymentKey } : {}),
      ...(row.expenseReportId ? { expenseReportId: row.expenseReportId } : {}),
      ...(row.batchId ? { batchId: row.batchId } : {}),
      ...(row.itemKey ? { itemKey: row.itemKey } : {}),
      ...(row.payableItemId ? { payableItemId: row.payableItemId } : {}),
      ...(row.accountId ? { accountId: row.accountId } : {}),
      amountCents: row.amountCents,
      ...(row.label ? { label: row.label.slice(0, 200) } : {}),
    })),
    ...(lines.length ? { journalLineIds: lines.map((line) => line._id) } : {}),
    ...(input.postedEntryId ? { postedEntryId: input.postedEntryId } : {}),
    ...(signers.length ? { signers } : {}),
    status: input.initialVoid ? "void" : cleared ? "cleared" : "issued",
    ...(input.initialVoid ? { voidDate: input.initialVoid.date, voidReason: input.initialVoid.reason.slice(0, 500), voidedAtISO: at } : {}),
    ...(cleared && !input.initialVoid ? { clearedTransactionId: input.clearedTransactionId, clearedDate: input.clearedDate ?? input.date, clearedAtISO: at, clearedByName: input.actor?.name ?? "Societyer" } : {}),
    ...(input.reissueOfId ? { reissueOfId: input.reissueOfId } : {}),
    source: input.source,
    sourceKey: input.sourceKey,
    timeline: [{ atISO: at, kind: "issued", label: input.source === "backfill" ? "Brought in from an earlier cheque payment" : cleared ? "Recorded from the bank withdrawal that paid it" : "Issued", ...(input.actor?.name ? { actorName: input.actor.name } : {}) }],
    ...(input.actor?.name ? { createdByName: input.actor.name } : {}),
    ...(input.actor?.id ? { createdByUserId: input.actor.id } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
}

/** The cheque a withdrawal already cleared (one withdrawal shared among several bills is one cheque). */
export async function chequeClearedBy(ctx: PortableQueryCtx, societyId: string, transactionId: string): Promise<PortableDoc | null> {
  const row = await ctx.db.query("cheques").withIndex("by_cleared_transaction", (q) => q.eq("clearedTransactionId", transactionId)).first();
  return row && row.societyId === societyId ? row : null;
}

/** Another bill paid from the same cleared withdrawal joins its cheque. */
export async function addToCheque(ctx: PortableMutationCtx, chequeId: string, applications: ChequeApplicationInput[], entryIds: string[]) {
  const cheque = await ctx.db.get(chequeId, "cheques");
  if (!cheque) return;
  const lines = await bankSideLines(ctx, String(cheque.societyId), String(cheque.bankAccountId), entryIds);
  await ctx.db.patch(chequeId, {
    applications: [...(cheque.applications ?? []), ...applications.map((row) => ({ ...row }))].slice(0, 50),
    amountCents: Number(cheque.amountCents) + applications.reduce((sum, row) => sum + row.amountCents, 0),
    journalLineIds: [...new Set([...((cheque.journalLineIds ?? []) as string[]), ...lines.map((line) => line._id)])],
    updatedAtISO: nowISO(),
  });
}

/** The key of a bill payment's cheque. */
export function billPaymentChequeKey(billId: string, paymentKey: string): string {
  return `billpay:${billId}:${paymentKey}`;
}

/** The key of a claim reimbursement's cheque (paid again after a return gives a new key). */
export function claimChequeKey(claimId: string, paidAtISO: string): string {
  return `claim:${claimId}:${paidAtISO}`;
}

/** The number a payment's reference carries, when it is a cheque. */
export function referenceChequeNumber(reference: unknown): string | null {
  return chequeNumberFromReference(reference)?.number ?? null;
}

/**
 * A payment that was a cheque was reversed somewhere else (the bill's own
 * "Remove payment", a payment run item marked returned, a claim reopened):
 * an outstanding cheque paying only that is void now. A cheque that also
 * pays other bills stays outstanding with a note; a cleared, void or stopped
 * cheque is left as it is.
 */
export async function voidChequeForReversal(ctx: PortableMutationCtx, societyId: string, match: { sourceKey?: string; sourcePrefix?: string; billId?: string; paymentKey?: string; bankAccountId?: string; reference?: string }, reason: string, actorName?: string) {
  let cheque: PortableDoc | null = null;
  if (match.sourceKey) cheque = await chequeForSource(ctx, societyId, match.sourceKey);
  if (!cheque && match.sourcePrefix) {
    const prefix = match.sourcePrefix;
    const rows = await ctx.db.query("cheques").withIndex("by_society_source", (q) => q.eq("societyId", societyId).gte("sourceKey", prefix).lt("sourceKey", `${prefix}￿`)).take(20);
    cheque = rows.find((row) => row.status === "issued") ?? null;
  }
  if (!cheque && match.bankAccountId && match.reference && match.billId) {
    const number = parseChequeNumber(match.reference) ?? chequeNumberFromReference(match.reference);
    if (number) {
      cheque = (await chequesByNumber(ctx, societyId, match.bankAccountId, number.value))
        .find((row) => ((row.applications ?? []) as Array<{ billId?: string; paymentKey?: string }>).some((app) => app.billId === match.billId && (!match.paymentKey || app.paymentKey === match.paymentKey))) ?? null;
    }
  }
  if (!cheque || cheque.status !== "issued") return;
  const at = nowISO();
  const applications = (cheque.applications ?? []) as Array<{ billId?: string; expenseReportId?: string }>;
  const timeline = (cheque.timeline ?? []) as Array<Record<string, unknown>>;
  if (applications.length > 1) {
    await ctx.db.patch(cheque._id, { updatedAtISO: at, timeline: [...timeline, { atISO: at, kind: "note", label: `One of the payments on this cheque was reversed: ${reason}`.slice(0, 300), ...(actorName ? { actorName } : {}) }].slice(-60) });
    return;
  }
  await ctx.db.patch(cheque._id, {
    status: "void",
    voidedAtISO: at,
    voidReason: `Payment reversed: ${reason}`.slice(0, 500),
    ...(actorName ? { voidedByName: actorName } : {}),
    updatedAtISO: at,
    timeline: [...timeline, { atISO: at, kind: "void", label: `Void: the payment was reversed (${reason})`.slice(0, 300), ...(actorName ? { actorName } : {}) }].slice(-60),
  });
}

export { cleanSigners };
