/**
 * Journal helpers for online payments, payment batches, recurring entries
 * and depreciation (shared/functions/onlinePayments.ts, paymentBatches.ts,
 * recurringSchedules.ts, depreciation.ts).
 *
 * - `postJournalOnce`: one balanced entry per source and key. A live entry
 *   with the same key is returned instead of posting again, so retried
 *   webhooks, scans and double clicks never post twice. Refused on or before
 *   the books close date and inside a closed fiscal period.
 * - `postingBlock`: why a date can't take an entry (or null), without throwing.
 * - `ensureNamedAccount`: the chart's account of a kind, created on first use.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { assertPeriodOpen } from "./accounting";
import { assertBooksOpen, booksCloseDate } from "./booksLock";
import { loadInvoiceLedgerContext } from "./invoiceLedger";
import { loadJournalForLog, recordLedgerChange } from "./ledgerChangeLog";
import { validateBalancedJournalLines } from "../accountingCore";
import { journalSnapshot } from "../ledgerChanges";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";

export type JournalLineInput = {
  accountId: string;
  side: "debit" | "credit";
  amountCents: number;
  description?: string;
  financialTransactionId?: string;
  counterpartyId?: string;
};

export type JournalBasisValue = "both" | "accrual-only" | "cash-only";

export async function findJournalEntry(ctx: PortableQueryCtx, societyId: string, source: string, key: string): Promise<PortableDoc | null> {
  const rows = await ctx.db
    .query("journalEntries")
    .withIndex("by_society_source_external", (q) => q.eq("societyId", societyId).eq("source", source).eq("sourceExternalId", key))
    .collect();
  return rows.find((row) => row.status !== "void") ?? null;
}

/** Why `date` can't take an entry: the books close date or a closed fiscal period. */
export async function postingBlock(ctx: PortableQueryCtx, societyId: string, date: string): Promise<string | null> {
  const closeDate = await booksCloseDate(ctx, societyId);
  if (closeDate && date <= closeDate) return `The books are closed through ${closeDate}.`;
  const periods = await ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const period = periods.find((row) => row.startDate <= date && row.endDate >= date);
  if (period && period.status !== "open") return `Fiscal period ${period.periodLabel} is ${period.status}.`;
  return null;
}

export async function postJournalOnce(ctx: PortableMutationCtx, args: {
  societyId: string;
  source: string;
  key: string;
  date: string;
  memo: string;
  lines: JournalLineInput[];
  basis?: JournalBasisValue;
  status?: "posted" | "draft";
  createdByUserId?: string;
  counterpartyId?: string;
}): Promise<{ entryId: string; created: boolean }> {
  const existing = await findJournalEntry(ctx, args.societyId, args.source, args.key);
  if (existing) return { entryId: existing._id, created: false };
  validateBalancedJournalLines(args.lines);
  const status = args.status ?? "posted";
  await assertBooksOpen(ctx, args.societyId, [args.date], "posted");
  const period = (await assertPeriodOpen(ctx, { societyId: args.societyId, date: args.date })) as { _id: string; fiscalYear?: string } | null;
  const at = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    ...(period ? { fiscalPeriodId: period._id, fiscalYear: period.fiscalYear } : {}),
    date: args.date,
    memo: args.memo,
    source: args.source,
    sourceExternalId: args.key,
    basis: args.basis ?? "both",
    status,
    ...(args.createdByUserId ? { createdByUserId: args.createdByUserId } : {}),
    ...(status === "posted" ? { postedAtISO: at } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
  for (const [index, line] of args.lines.entries()) {
    await ctx.db.insert("journalLines", {
      societyId: args.societyId,
      journalEntryId: entryId,
      accountId: line.accountId,
      lineOrder: index,
      amountCents: line.amountCents,
      side: line.side,
      ...(line.description ? { description: line.description } : {}),
      ...(line.financialTransactionId ? { financialTransactionId: line.financialTransactionId } : {}),
      ...(line.counterpartyId ?? args.counterpartyId ? { counterpartyId: line.counterpartyId ?? args.counterpartyId } : {}),
      createdAtISO: at,
      updatedAtISO: at,
    });
  }
  const journal = await loadJournalForLog(ctx, entryId);
  await recordLedgerChange(ctx, args.societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: args.memo,
    action: status === "posted" ? "posted" : "created",
    summary: args.memo,
    ledgerDates: status === "posted" ? [args.date] : [],
    after: journal ? journalSnapshot(journal.entry, journal.lines) : undefined,
  });
  return { entryId, created: true };
}

/** Void a live entry this module posted (refused in closed books or periods). */
export async function voidJournalEntry(ctx: PortableMutationCtx, societyId: string, entryId: string | undefined): Promise<void> {
  if (!entryId) return;
  const entry = await ctx.db.get(entryId, "journalEntries");
  if (!entry || entry.societyId !== societyId || entry.status === "void") return;
  await assertBooksOpen(ctx, societyId, [entry.date], "voided");
  await assertPeriodOpen(ctx, { societyId, date: entry.date, fiscalPeriodId: entry.fiscalPeriodId });
  const before = await loadJournalForLog(ctx, entryId);
  const at = new Date().toISOString();
  await ctx.db.patch(entry._id, { status: "void", voidedAtISO: at, updatedAtISO: at });
  for (const line of await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id)).collect()) {
    if (line.financialTransactionId) await ctx.db.patch(line._id, { financialTransactionId: undefined, updatedAtISO: at });
  }
  const after = await loadJournalForLog(ctx, entryId);
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: entry.memo,
    action: "voided",
    summary: `Voided journal entry: ${entry.memo ?? entry.date}`,
    ledgerDates: entry.status === "posted" ? [entry.date] : [],
    before: before ? journalSnapshot(before.entry, before.lines) : undefined,
    after: after ? journalSnapshot(after.entry, after.lines) : undefined,
  });
}

export type NamedAccountKind = "stripeClearing" | "processingFees" | "paymentsClearing" | "accumulatedDepreciation" | "depreciationExpense" | "disposalGainLoss" | "prepaidExpenses" | "accruedLiabilities";

const TEMPLATES: Record<NamedAccountKind, { codes: string[]; name: string; accountType: string; subtype: string; normalBalance: "debit" | "credit" }> = {
  stripeClearing: { codes: ["1080", "1081", "1082"], name: "Stripe clearing", accountType: "Asset", subtype: "stripe_clearing", normalBalance: "debit" },
  processingFees: { codes: ["6810", "6811", "6812"], name: "Payment processing fees", accountType: "Expense", subtype: "payment_processing_fees", normalBalance: "debit" },
  paymentsClearing: { codes: ["2090", "2091", "2092"], name: "Payments in transit", accountType: "Liability", subtype: "payments_clearing", normalBalance: "credit" },
  accumulatedDepreciation: { codes: ["1590", "1591", "1592"], name: "Accumulated depreciation", accountType: "Asset", subtype: "accumulated_depreciation", normalBalance: "credit" },
  depreciationExpense: { codes: ["6600", "6601", "6602"], name: "Depreciation expense", accountType: "Expense", subtype: "depreciation", normalBalance: "debit" },
  disposalGainLoss: { codes: ["4970", "4971", "4972"], name: "Gain or loss on disposal of assets", accountType: "Income", subtype: "disposal_gain_loss", normalBalance: "credit" },
  prepaidExpenses: { codes: ["1300", "1301", "1302"], name: "Prepaid expenses", accountType: "Asset", subtype: "prepaid", normalBalance: "debit" },
  accruedLiabilities: { codes: ["2100", "2101", "2102"], name: "Accrued liabilities", accountType: "Liability", subtype: "accrued_liabilities", normalBalance: "credit" },
};

export async function findNamedAccount(ctx: PortableQueryCtx, societyId: string, kind: NamedAccountKind): Promise<PortableDoc | null> {
  const template = TEMPLATES[kind];
  const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return accounts.find((account) => account.subtype === template.subtype)
    ?? accounts.find((account) => account.accountType === template.accountType && account.name.toLowerCase() === template.name.toLowerCase())
    ?? null;
}

/** The chart's account of this kind, created (in the internal ledger) on first use. */
export async function ensureNamedAccount(ctx: PortableMutationCtx, societyId: string, kind: NamedAccountKind, currency = "CAD"): Promise<PortableDoc> {
  const existing = await findNamedAccount(ctx, societyId, kind);
  if (existing) return existing;
  const template = TEMPLATES[kind];
  const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const connections = await ctx.db.query("financialConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const connectionId = connections.find((row) => row.provider === "societyer")?._id ?? await ctx.db.insert("financialConnections", {
    societyId,
    provider: "societyer",
    status: "connected",
    accountLabel: "Societyer internal ledger",
    syncMode: "internal",
    connectedAtISO: new Date().toISOString(),
    demo: false,
  });
  const used = new Set(accounts.map((account) => account.code).filter(Boolean));
  const code = template.codes.find((candidate) => !used.has(candidate));
  const doc = {
    societyId,
    connectionId,
    externalId: `societyer:${template.subtype}`,
    ...(code ? { code } : {}),
    name: template.name,
    currency,
    accountType: template.accountType,
    subtype: template.subtype,
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: template.normalBalance,
  };
  const id = await ctx.db.insert("financialAccounts", doc);
  return { _id: id, ...doc };
}

/** The organization's local calendar date for an instant (today when omitted). */
export async function organizationDate(ctx: PortableQueryCtx, societyId: string, iso = new Date().toISOString()): Promise<string> {
  const society = await ctx.db.get(societyId, "societies");
  return resolutionCalendarDate(iso, resolutionTimeZone(society as Parameters<typeof resolutionTimeZone>[0])) ?? iso.slice(0, 10);
}

/** The books' currency, as invoices settle in it (shared/functions/invoiceLedger.ts). */
export async function workspaceCurrency(ctx: PortableQueryCtx, societyId: string): Promise<string> {
  return (await loadInvoiceLedgerContext(ctx, societyId)).workspaceCurrency;
}

export function randomKey(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
