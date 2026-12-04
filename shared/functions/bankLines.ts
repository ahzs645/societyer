/**
 * PORTABLE FUNCTIONS: removing bank lines and learned category suggestions.
 *
 * - `deleteLine`: removes one line that was imported from a statement file or
 *   entered by hand, with an entry in the books change log. A line from a
 *   connected bank feed can't be deleted (the next sync would bring it back).
 *   Lines that are reconciled, matched to a payment or another record, in
 *   closed books, or whose journal entry was changed after posting stay.
 *   Undo import (shared/functions/transactionJobs.ts) uses the same checks.
 * - `acceptSuggestions` / `dismissSuggestions`: the category suggestions
 *   computed on import and by a "suggest" job (shared/categorySuggestions.ts).
 *   Accepting codes the line to the suggested ledger account through the
 *   journal sync and records who accepted it.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned } from "./access";
import { requirePermissionPortable } from "./permissions";
import { booksCloseDate } from "./booksLock";
import {
  createPostedJournalReader,
  createTransactionBooksLock,
  createTransactionJournalSync,
  patchTransactionWithJournal,
  TRANSACTION_BACKFILL_SOURCE,
  type PostedJournalReader,
} from "./accounting";
import { createLedgerChangeRecorder, recordTransactionChange } from "./ledgerChangeLog";
import { releaseInboxMatches } from "./receiptInbox";
import { snapshotBulkFields } from "./financialHub";
import { isSplitTransaction, type TransactionLine } from "../transactionLines";
import { isPaymentLinkKind } from "../reconciliationPeriods";
import { invalidRuleIds, isUncategorized, ruleReferenceIndex, findApplicableRule, normalizeRuleText, type TransactionRuleLike } from "../transactionRules";
import { buildPayeeHistory, canSuggestFor, suggestFromHistory, SUGGESTION_HISTORY_LINES, type CodedLine, type PayeeHistory } from "../categorySuggestions";

export type BankLineRow = TxnRow;
type TxnRow = PortableDoc & {
  societyId: string;
  accountId: string;
  externalId: string;
  date: string;
  description: string;
  amountCents: number;
  category?: string;
  accountingAccountId?: string;
  importId?: string;
  reconciledAtISO?: string;
  matchedKind?: string;
  matchedId?: string;
  counterparty?: string;
  lines?: TransactionLine[];
  suggestion?: { accountingAccountId: string; category: string; uses: number; of: number; computedAtISO: string };
};

/** Most lines one accept or dismiss call takes (each may repost a journal entry). */
export const SUGGESTION_BATCH_LIMIT = 150;

/* ------------------------------------------------ removing lines */

/** Where a line came from, for deciding whether it can be deleted. */
export function lineSource(row: Pick<TxnRow, "externalId" | "importId">): "statement" | "manual" | "feed" {
  const externalId = String(row.externalId ?? "");
  if (row.importId || /^(ofx|file|csv):/.test(externalId)) return "statement";
  if (externalId.startsWith("manual-")) return "manual";
  return "feed";
}

export const FEED_LINE_REFUSAL =
  "This line came from a connected bank feed, so it can't be deleted: the next sync would bring it back. Leave it uncategorised or mark it reviewed instead.";

/** What the removal checks read once per call (the close date and fiscal periods). */
export type RemovalContext = {
  closeDate: string | null;
  periods: PortableDoc[];
  journal: PostedJournalReader;
};

export async function loadRemovalContext(ctx: PortableQueryCtx, societyId: string): Promise<RemovalContext> {
  const [closeDate, periods] = await Promise.all([
    booksCloseDate(ctx, societyId),
    ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return { closeDate, periods, journal: createPostedJournalReader(ctx) };
}

const MATCH_LABELS: Record<string, string> = {
  bill: "a bill payment",
  invoice: "an invoice payment",
  payroll: "a pay run",
  receipt: "a receipt",
  filing: "a filing",
  claim: "an expense claim",
  expense: "an expense claim",
  manual: "a record by hand",
};

/**
 * Why this line can't be removed, in words for the person, or null when it
 * can. Uses the existing guards: a reconciled line (as the transactions table
 * locks it), a bill or invoice payment link, the books close date, a closed
 * fiscal period, and a journal entry from another record or edited after
 * posting.
 */
export async function lineRemovalBlocker(ctx: PortableQueryCtx, row: TxnRow, context: RemovalContext): Promise<string | null> {
  if (row.reconciledAtISO) return "It is reconciled. Unmatch it on the Reconciliation page first.";
  if (row.matchedKind) {
    if (isPaymentLinkKind(row.matchedKind)) return `It is linked to ${MATCH_LABELS[row.matchedKind]}. Remove the payment on the ${row.matchedKind} first.`;
    return `It is matched to ${MATCH_LABELS[row.matchedKind] ?? "another record"}. Unmatch it first.`;
  }
  if (context.closeDate && row.date <= context.closeDate) return `The books are closed through ${context.closeDate}.`;
  const period = context.periods.find((p) => p.startDate <= row.date && p.endDate >= row.date && p.status !== "open");
  if (period) return `It is in ${period.periodLabel ?? "a fiscal period"}, which is ${period.status}.`;
  const { entries } = await context.journal.read(String(row._id));
  if (entries.some((entry) => entry.source !== TRANSACTION_BACKFILL_SOURCE)) return "It is part of a journal entry from another record. Remove it there first.";
  const own = entries.find((entry) => entry.source === TRANSACTION_BACKFILL_SOURCE);
  if (own) {
    if (context.closeDate && String(own.date) <= context.closeDate) return `Its journal entry is inside the books close date (${context.closeDate}).`;
    if (own.updatedAtISO && own.createdAtISO && own.updatedAtISO !== own.createdAtISO) return "Its journal entry was changed after it was posted.";
  }
  return null;
}

/** Remove a line, the journal entry that posted it (unchanged since, per lineRemovalBlocker), and its receipt-inbox match. */
export async function removeLine(ctx: PortableMutationCtx, row: TxnRow, context: RemovalContext) {
  const { entries } = await context.journal.read(String(row._id));
  for (const entry of entries) {
    if (entry.source !== TRANSACTION_BACKFILL_SOURCE) continue;
    // A bank line's own entry: the bank line plus one line per line item.
    const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).take(100);
    for (const line of lines) await ctx.db.delete(String(line._id));
    await ctx.db.delete(String(entry._id));
  }
  context.journal.forget(String(row._id));
  await releaseInboxMatches(ctx, String(row._id), undefined);
  await ctx.db.delete(String(row._id));
}

/** The books change-log entry for a removed line. */
export async function logRemovedLine(log: ReturnType<typeof createLedgerChangeRecorder>, row: TxnRow, reason: string) {
  const label = String(row.description ?? "Bank transaction").slice(0, 120);
  await log({
    recordTable: "financialTransactions",
    recordId: String(row._id),
    recordLabel: label,
    action: "deleted",
    summary: `Deleted ${label}`,
    reason,
    ledgerDates: [row.date],
    before: { date: row.date, description: row.description, amountCents: row.amountCents, category: row.category, accountId: row.accountId },
  });
}

/**
 * Delete one bank line that was imported from a statement or entered by
 * hand. Refused, with the reason, for a connected feed's line and for a line
 * that is reconciled, matched, in closed books or posted in an entry that has
 * changed.
 */
export async function deleteLinePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const found = await ctx.db.get<TxnRow>(id, "financialTransactions");
  if (!found) throw new Error("This transaction was already removed.");
  const row = await getOwned<TxnRow>(ctx, "financialTransactions", id, String(found.societyId));
  await requirePermissionPortable(ctx, row.societyId, "financials:write");
  if (lineSource(row) === "feed") throw new Error(FEED_LINE_REFUSAL);
  const context = await loadRemovalContext(ctx, row.societyId);
  const blocker = await lineRemovalBlocker(ctx, row, context);
  if (blocker) throw new Error(`This transaction can't be deleted. ${blocker}`);
  await removeLine(ctx, row, context);
  await logRemovedLine(createLedgerChangeRecorder(ctx, row.societyId), row, lineSource(row) === "manual" ? "Deleted a line entered by hand" : "Deleted an imported line");
  // An import that loses its last line reads as removed in the import history.
  if (row.importId) {
    const left = await ctx.db.query("financialTransactions").withIndex("by_import", (q) => q.eq("importId", String(row.importId))).first();
    const record = await ctx.db.get(String(row.importId), "bankStatementImports");
    if (record) await ctx.db.patch(String(record._id), { removed: Number(record.removed ?? 0) + 1, ...(left ? {} : { undoneAtISO: new Date().toISOString() }) });
  }
  return { deleted: id };
}

/** Whether a line could be deleted, and why not (for the panel's menu). Reads one line's journal. */
export async function lineDeletionPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const found = await ctx.db.get<TxnRow>(id, "financialTransactions");
  if (!found) return { canDelete: false, reason: "This transaction was removed." };
  const row = await getOwned<TxnRow>(ctx, "financialTransactions", id, String(found.societyId));
  await requirePermissionPortable(ctx, row.societyId, "financials:read");
  if (lineSource(row) === "feed") return { canDelete: false, source: "feed", reason: FEED_LINE_REFUSAL };
  const blocker = await lineRemovalBlocker(ctx, row, await loadRemovalContext(ctx, row.societyId));
  return { canDelete: !blocker, source: lineSource(row), ...(blocker ? { reason: blocker } : {}) };
}

/* ------------------------------------------------ learned suggestions */

type AccountRow = PortableDoc & { name: string; code?: string; accountType?: string };

/** Payee history from the workspace's most recent lines, and the ledger accounts by id. */
export async function loadSuggestionContext(ctx: PortableQueryCtx, societyId: string) {
  const [recent, accounts] = await Promise.all([
    ctx.db.query<TxnRow>("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId)).order("desc").take(SUGGESTION_HISTORY_LINES),
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const ledger = accounts.filter((account) => !/^(bank|credit)$/i.test(String(account.accountType ?? "")));
  const byName = new Map(ledger.map((account) => [normalizeRuleText(account.name), String(account._id)]));
  const accountById = new Map(ledger.map((account) => [String(account._id), account]));
  const history: PayeeHistory = buildPayeeHistory(recent as CodedLine[], (name) => byName.get(name));
  return { history, accountById };
}

export type SuggestionContext = Awaited<ReturnType<typeof loadSuggestionContext>>;

/** The stored suggestion for a line, or undefined when there is none to make. */
export function suggestionFor(context: SuggestionContext, txn: Pick<TxnRow, "counterparty" | "description" | "category" | "lines">, nowISO: string) {
  if (!canSuggestFor(txn)) return undefined;
  const found = suggestFromHistory(context.history, txn);
  const account = found ? context.accountById.get(found.accountingAccountId) : undefined;
  if (!found || !account) return undefined;
  return { accountingAccountId: found.accountingAccountId, category: String(account.name), uses: found.uses, of: found.of, computedAtISO: nowISO };
}

/** Rules as the suggestion pass sees them: a line a rule takes never gets a suggestion. */
export async function loadActiveRules(ctx: PortableQueryCtx, societyId: string) {
  const [rules, accounts, funds] = await Promise.all([
    ctx.db.query<PortableDoc & TransactionRuleLike & { _id: string }>("transactionRules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const skip = invalidRuleIds(rules, ruleReferenceIndex(accounts, funds));
  return { rules, skip, takes: (txn: TxnRow) => Boolean(findApplicableRule(rules, txn, skip)) };
}

type ActorRow = { _id: string; displayName?: string; name?: string; email?: string };

/**
 * Accept the suggested ledger account on these lines: the category becomes
 * the account (as choosing it in the table does), provenance "suggestion",
 * and who accepted it is recorded. Lines that no longer carry a suggestion,
 * got a category meanwhile, are split, or are in closed books are skipped and
 * counted. Returns each changed line's previous values for Undo
 * (`financialHub.restoreTransactions`), and the accepted lines for the
 * "create a rule?" offer.
 */
export async function acceptSuggestionsPortable(ctx: PortableMutationCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as ActorRow;
  const unique = [...new Set(ids.map(String))];
  if (unique.length === 0) throw new Error("Select at least one transaction.");
  if (unique.length > SUGGESTION_BATCH_LIMIT) throw new Error(`Accept at most ${SUGGESTION_BATCH_LIMIT} suggestions at once.`);
  const nowISO = new Date().toISOString();
  const actorName = String(user.displayName ?? user.name ?? user.email ?? "Workspace member");
  const actorId = String(user._id).startsWith("local-workspace-owner:") ? undefined : String(user._id);
  const journal = createPostedJournalReader(ctx);
  const sync = createTransactionJournalSync(ctx, societyId, journal);
  const lockedByBooks = createTransactionBooksLock(ctx, societyId, journal);
  const log = createLedgerChangeRecorder(ctx, societyId);
  const previous: Array<{ id: string; values: Record<string, unknown> }> = [];
  const accepted: Array<{ _id: string; description?: string; counterparty?: string; amountCents: number; category: string; accountingAccountId: string }> = [];
  let skipped = 0;
  let skippedLocked = 0;
  for (const id of unique) {
    const row = await ctx.db.get<TxnRow>(id, "financialTransactions");
    if (!row || String(row.societyId) !== societyId || !row.suggestion || !isUncategorized(row) || isSplitTransaction(row)) {
      skipped += 1;
      continue;
    }
    const account = await ctx.db.get<AccountRow>(String(row.suggestion.accountingAccountId), "financialAccounts");
    if (!account || String(account.societyId) !== societyId) {
      skipped += 1;
      continue;
    }
    if (await lockedByBooks(id)) {
      skippedLocked += 1;
      continue;
    }
    // The same snapshot bulk edits keep, so `financialHub.restoreTransactions` undoes it exactly.
    const values = snapshotBulkFields(row);
    const patch = {
      category: String(account.name),
      accountingAccountId: String(account._id),
      categorizedBy: "suggestion",
      ruleId: undefined,
      ruleApplication: undefined,
      suggestion: undefined,
      suggestionAcceptedAtISO: nowISO,
      suggestionAcceptedByUserId: actorId,
      suggestionAcceptedByName: actorName,
    };
    if (!(await patchTransactionWithJournal(ctx, sync, row, patch))) {
      skippedLocked += 1;
      continue;
    }
    await recordTransactionChange(log, row, await ctx.db.get(id, "financialTransactions"), { action: "categorized", reason: "Accepted a suggested category" });
    previous.push({ id, values });
    accepted.push({ _id: id, description: row.description, counterparty: row.counterparty, amountCents: row.amountCents, category: String(account.name), accountingAccountId: String(account._id) });
  }
  return { accepted: accepted.length, skipped, skippedLocked, previous, lines: accepted };
}

/** Clear the suggestion on these lines ("Not this"); the lines stay uncategorised. */
export async function dismissSuggestionsPortable(ctx: PortableMutationCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const unique = [...new Set(ids.map(String))];
  if (unique.length > SUGGESTION_BATCH_LIMIT) throw new Error(`Dismiss at most ${SUGGESTION_BATCH_LIMIT} suggestions at once.`);
  let dismissed = 0;
  for (const id of unique) {
    const row = await ctx.db.get<TxnRow>(id, "financialTransactions");
    if (!row || String(row.societyId) !== societyId || !row.suggestion) continue;
    await ctx.db.patch(id, { suggestion: undefined });
    dismissed += 1;
  }
  return { dismissed };
}
