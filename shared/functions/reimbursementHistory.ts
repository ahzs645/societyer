import { isDateOnly } from "../dateOnly";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { REIMBURSEMENT_HISTORY_STATES, type ReimbursementHistoryState, type ReimbursementImportEntry } from "../reimbursements";
import { getOwned, requireOwnedRow } from "./access";
import { getPortable as accessibleDocument } from "./documents";
import { requirePermissionPortable } from "./permissions";

type HistoryRow = PortableDoc & ReimbursementImportEntry;
const MAX_HISTORY_LINKS_PER_CLAIM = 150;

export async function reimbursementHistoryPortable(
  ctx: PortableQueryCtx,
  { societyId, state, cursor }: { societyId: string; state: ReimbursementHistoryState; cursor?: string | null },
) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  if (!REIMBURSEMENT_HISTORY_STATES.includes(state)) throw new Error("Choose a reimbursement history view.");
  const history = await ctx.db.query<HistoryRow>("reimbursementImportEntries")
    .withIndex("by_society_state_date", (q) => q.eq("societyId", societyId).eq("state", state))
    .order("desc")
    .paginate({ cursor: cursor ?? null, numItems: 40 });
  const entries = await Promise.all(history.page.map(async (row) => {
    const receipt = row.receiptDocumentId ? await accessibleDocument(ctx, { id: row.receiptDocumentId }) : null;
    return { ...row, receiptDocumentId: receipt?._id ? String(receipt._id) : undefined };
  }));
  return { entries, nextCursor: history.isDone ? null : history.continueCursor };
}

export async function importReimbursementHistoryPortable(ctx: PortableMutationCtx, args: {
  societyId: string;
  accountId: string;
  claimantName: string;
  claimantUserId?: string;
  dismissBefore?: string;
  cursor?: string | null;
}) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  const account = await getOwned(ctx, "financialAccounts", args.accountId, args.societyId);
  const user = args.claimantUserId ? await getOwned(ctx, "users", args.claimantUserId, args.societyId) : null;
  const claimantName = String(user?.displayName || args.claimantName).trim();
  if (!claimantName) throw new Error("Enter the person who paid from this account.");
  if (args.dismissBefore && !isDateOnly(args.dismissBefore)) throw new Error("Choose a valid cutoff date.");

  const batch = await ctx.db.query("financialTransactions")
    .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
    .paginate({ cursor: args.cursor ?? null, numItems: 120 });
  const now = new Date().toISOString();
  let added = 0;
  let dismissed = 0;
  let existing = 0;
  let skipped = 0;
  for (const transaction of batch.page) {
    const date = String(transaction.date ?? "").slice(0, 10);
    if (transaction.societyId !== args.societyId || !isDateOnly(date) || !Number.isSafeInteger(transaction.amountCents) || !transaction.amountCents) {
      skipped += 1;
      continue;
    }
    const prior = await ctx.db.query("reimbursementImportEntries")
      .withIndex("by_society_source_transaction", (q) => q.eq("societyId", args.societyId).eq("sourceTransactionId", transaction._id))
      .first();
    if (prior) {
      existing += 1;
      continue;
    }
    const state = args.dismissBefore && date < args.dismissBefore ? "dismissed" : "review";
    await ctx.db.insert("reimbursementImportEntries", {
      societyId: args.societyId,
      sourceTransactionId: transaction._id,
      accountName: String(account.name),
      claimantName: claimantName.slice(0, 160),
      claimantUserId: user?._id,
      date,
      description: String(transaction.description || "Imported transaction").slice(0, 500),
      merchant: transaction.counterparty ? String(transaction.counterparty).slice(0, 160) : undefined,
      category: transaction.category ? String(transaction.category).slice(0, 120) : undefined,
      amountCents: transaction.amountCents,
      currency: String(account.currency || "CAD").toUpperCase(),
      receiptDocumentId: transaction.receiptDocumentId,
      state,
      createdAtISO: now,
      updatedAtISO: now,
    });
    added += 1;
    if (state === "dismissed") dismissed += 1;
  }
  return { added, dismissed, existing, skipped, nextCursor: batch.isDone ? null : batch.continueCursor };
}

export async function dismissReimbursementHistoryBeforePortable(ctx: PortableMutationCtx, { societyId, date }: { societyId: string; date: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  if (!isDateOnly(date)) throw new Error("Choose a valid cutoff date.");
  const limit = 150;
  const entries = await ctx.db.query("reimbursementImportEntries")
    .withIndex("by_society_state_date", (q) => q.eq("societyId", societyId).eq("state", "review").lt("date", date))
    .take(limit + 1);
  const now = new Date().toISOString();
  for (const row of entries.slice(0, limit)) await ctx.db.patch(row._id, { state: "dismissed", updatedAtISO: now });
  return { count: Math.min(entries.length, limit), hasMore: entries.length > limit };
}

export async function updateReimbursementHistoryPortable(ctx: PortableMutationCtx, args: { id: string; action: "dismiss" | "restore" | "link" | "unlink"; claimId?: string }) {
  const entry = await requireOwnedRow<HistoryRow>(ctx, "reimbursementImportEntries", args.id);
  await requirePermissionPortable(ctx, entry.societyId, "financials:write");
  const updatedAtISO = new Date().toISOString();
  if (args.action === "link") {
    if (!args.claimId) throw new Error("Choose an expense report.");
    const claim = await getOwned(ctx, "expenseReports", args.claimId, entry.societyId);
    if (entry.state === "linked" && entry.claimId === claim._id) return null;
    await linkReimbursementEntry(ctx, entry, claim._id, updatedAtISO);
  } else if (args.action === "restore" && entry.state === "dismissed") {
    await ctx.db.patch(entry._id, { state: "review", updatedAtISO });
  } else if (args.action === "unlink" && entry.state === "linked") {
    await ctx.db.patch(entry._id, { state: "review", claimId: undefined, updatedAtISO });
  } else if (args.action === "dismiss" && entry.state === "review") {
    await ctx.db.patch(entry._id, { state: "dismissed", updatedAtISO });
  }
  return null;
}

export async function linkReimbursementEntry(ctx: PortableMutationCtx, entry: ReimbursementImportEntry, claimId: string, updatedAtISO: string) {
  if (entry.state !== "review") throw new Error("This entry has already been handled. Refresh the review list.");
  const linked = await ctx.db.query("reimbursementImportEntries").withIndex("by_claim", (q) => q.eq("claimId", claimId)).take(MAX_HISTORY_LINKS_PER_CLAIM);
  if (linked.length >= MAX_HISTORY_LINKS_PER_CLAIM) throw new Error("This claim already has the maximum number of linked transactions.");
  await ctx.db.patch(entry._id, { state: "linked", claimId, updatedAtISO });
}

export async function releaseReimbursementEntries(ctx: PortableMutationCtx, societyId: string, claimId: string) {
  const linked = await ctx.db.query("reimbursementImportEntries").withIndex("by_claim", (q) => q.eq("claimId", claimId)).take(MAX_HISTORY_LINKS_PER_CLAIM);
  const updatedAtISO = new Date().toISOString();
  for (const row of linked) {
    if (row.societyId === societyId) await ctx.db.patch(row._id, { state: "review", claimId: undefined, updatedAtISO });
  }
}
