/**
 * PORTABLE FUNCTIONS: payables connectors.
 *
 * workspace / createSource / importItems / decideMatch / removeMatch / removeSource.
 *
 * Items arrive from an adapter (shared/payables/registry.ts) already parsed;
 * importItems validates them again and upserts by (source, externalId), so a
 * repeated file changes nothing. Matching and consolidation are computed on
 * read (shared/payables/matching.ts, consolidation.ts); only a person's
 * confirmations and rejections are stored. Nothing here touches bank lines,
 * bills or journal entries. docs/payables-connectors/design.md.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { actorFor } from "./expenseReports";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { PAYABLE_ITEM_LIMITS, payableItemFingerprint, payableItemProblem, type PayableItem, type PayableSourceStatus } from "../payables/contract";
import { payableSourceAdapter } from "../payables/registry";
import { matchDateRange, matchKey, suggestPayableMatches, type MatchItem, type MatchTransaction } from "../payables/matching";
import { allocatePayablePayment, consolidatePayables, payableSettlement, type PayableAllocation } from "../payables/consolidation";

type SourceRow = {
  _id: string; societyId: string; adapterId: string; name: string; status: string;
  baseUrl?: string; lastImportAtISO?: string; lastError?: string; createdAtISO: string; updatedAtISO: string;
};
type ImportRow = {
  _id: string; societyId: string; sourceId: string; fileName?: string; contentHash?: string; batchExternalId?: string;
  itemCount: number; addedCount: number; updatedCount: number; unchangedCount: number; skippedCount: number;
  importedAtISO: string; importedByName?: string;
};
type ItemRow = {
  _id: string; societyId: string; sourceId: string; externalId: string; payeeKey: string; payeeName: string; payeeEmail?: string;
  amountCents: number; currency: string; description: string; group?: string; earnedOn?: string; sourceStatus: string;
  paidOn?: string; paymentReference?: string; paymentGroupId?: string; parts?: Array<{ label: string; amountCents: number }>;
  fingerprint: string; firstImportId?: string; lastImportId?: string; createdAtISO: string; updatedAtISO: string;
};
type MatchRow = {
  _id: string; societyId: string; transactionId: string; itemIds: string[]; decision: string; matchKey: string; kind?: string;
  paidCents: number; itemsCents: number; note?: string; decidedByName?: string; decidedAtISO: string;
  allocations?: PayableAllocation[];
};
type TxnRow = {
  _id: string; societyId: string; accountId: string; date: string; description: string; amountCents: number;
  counterparty?: string; memo?: string; externalId?: string; method?: string; matchedKind?: string;
};
type AccountRow = { _id: string; societyId: string; name: string; currency?: string };

/** Most sources one organization connects. */
export const PAYABLE_SOURCE_LIMIT = 20;
/** Most bank lines one workspace view scores. */
const TRANSACTION_SCAN_LIMIT = 5000;

function nowISO() {
  return new Date().toISOString();
}

async function organizationToday(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const iso = nowISO();
  return resolutionCalendarDate(iso, resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? iso.slice(0, 10);
}

function sourceStatus(value: string): PayableSourceStatus {
  return value === "paid" || value === "void" ? value : "owed";
}

function matchItemOf(item: ItemRow, amountCents = item.amountCents): MatchItem {
  return {
    id: item._id, payeeKey: `${item.sourceId}|${item.payeeKey}`, payeeName: item.payeeName, payeeEmail: item.payeeEmail,
    amountCents, currency: item.currency, date: item.earnedOn ?? item.paidOn, paidOn: item.paidOn,
    paymentReference: item.paymentReference, paymentGroupId: item.paymentGroupId,
  };
}

function settlementOf(items: readonly ItemRow[], matches: readonly MatchRow[]) {
  return payableSettlement(items.map((item) => ({ id: item._id, amountCents: item.amountCents, earnedOn: item.earnedOn })),
    matches.map((row) => ({ ...row, id: row._id })));
}

function transactionView(txn: TxnRow, accounts: Map<string, AccountRow>) {
  const account = accounts.get(txn.accountId);
  return {
    _id: txn._id, date: txn.date, description: txn.description, counterparty: txn.counterparty, method: txn.method,
    amountCents: txn.amountCents, matchedKind: txn.matchedKind,
    accountLabel: account?.name,
  };
}

async function loadAll<T extends PortableDoc>(ctx: PortableQueryCtx, table: string, societyId: string): Promise<T[]> {
  return ctx.db.query<T>(table).withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const today = await organizationToday(ctx, societyId);
  const [sources, imports, items, decisions] = await Promise.all([
    loadAll<SourceRow>(ctx, "payableSources", societyId),
    loadAll<ImportRow>(ctx, "payableImports", societyId),
    loadAll<ItemRow>(ctx, "payableItems", societyId),
    loadAll<MatchRow>(ctx, "payableMatches", societyId),
  ]);
  const confirmed = decisions.filter((row) => row.decision === "confirmed");
  const rejected = new Set(decisions.filter((row) => row.decision === "rejected").map((row) => row.matchKey));
  const confirmedTxnIds = new Set(confirmed.map((row) => row.transactionId));
  const { paidByItem, allocationsByMatch } = settlementOf(items, confirmed);
  const openCentsOf = (item: ItemRow) => Math.max(0, item.amountCents - (paidByItem.get(item._id) ?? 0));

  // Bank lines: the window the open items allow, plus every line already confirmed.
  const open = items.filter((item) => item.sourceStatus !== "void" && openCentsOf(item) > 0)
    .map((item) => matchItemOf(item, openCentsOf(item)));
  const range = matchDateRange(open, today);
  const windowed = range
    ? await ctx.db
      .query<TxnRow>("financialTransactions")
      .withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", range.from).lte("date", range.to))
      .take(TRANSACTION_SCAN_LIMIT)
    : [];
  const txnsById = new Map(windowed.map((txn) => [txn._id, txn]));
  for (const id of confirmedTxnIds) {
    if (txnsById.has(id)) continue;
    const txn = await ctx.db.get<TxnRow>(id, "financialTransactions");
    if (txn && txn.societyId === societyId) txnsById.set(id, txn);
  }
  const accounts = new Map<string, AccountRow>();
  for (const accountId of new Set([...txnsById.values()].map((txn) => txn.accountId))) {
    const account = await ctx.db.get<AccountRow>(accountId, "financialAccounts");
    if (account?.societyId === societyId) accounts.set(accountId, account);
  }

  const candidates: MatchTransaction[] = [...txnsById.values()]
    .filter((txn) => txn.amountCents < 0 && !confirmedTxnIds.has(txn._id))
    .map((txn) => ({ id: txn._id, date: txn.date, amountCents: txn.amountCents, currency: accounts.get(txn.accountId)?.currency, description: txn.description, counterparty: txn.counterparty, memo: txn.memo, externalId: txn.externalId }));
  const suggestions = suggestPayableMatches(open, candidates, rejected);

  const sourceNames = new Map(sources.map((source) => [source._id, source.name]));
  const consolidation = consolidatePayables(
    items.map((item) => ({
      id: item._id, payeeKey: `${item.sourceId}|${item.payeeKey}`, payeeName: item.payeeName, amountCents: item.amountCents,
      earnedOn: item.earnedOn, paidOn: item.paidOn, sourceStatus: sourceStatus(item.sourceStatus),
    })),
    confirmed.map((row) => ({
      id: row._id, transactionId: row.transactionId, transactionDate: txnsById.get(row.transactionId)?.date ?? "",
      itemIds: row.itemIds, paidCents: row.paidCents, itemsCents: row.itemsCents, allocations: allocationsByMatch.get(row._id),
    })),
    today,
    sources.length === 1 ? sources[0].name : "the other app",
  );
  const matchIdOfItem = new Map<string, string>();
  for (const row of confirmed) for (const id of row.itemIds) matchIdOfItem.set(id, row._id);

  return {
    today,
    sources: sources
      .map((source) => {
        const own = items.filter((item) => item.sourceId === source._id);
        return {
          _id: source._id,
          adapterId: source.adapterId,
          adapterLabel: payableSourceAdapter(source.adapterId)?.label ?? source.adapterId,
          name: source.name,
          status: source.status,
          lastImportAtISO: source.lastImportAtISO,
          itemCount: own.length,
          imports: imports
            .filter((row) => row.sourceId === source._id)
            .sort((a, b) => b.importedAtISO.localeCompare(a.importedAtISO))
            .slice(0, 5)
            .map((row) => ({
              _id: row._id, fileName: row.fileName, contentHash: row.contentHash, itemCount: row.itemCount, addedCount: row.addedCount,
              updatedCount: row.updatedCount, unchangedCount: row.unchangedCount, skippedCount: row.skippedCount,
              importedAtISO: row.importedAtISO, importedByName: row.importedByName,
            })),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    items: items
      .map((item) => ({
        _id: item._id, sourceId: item.sourceId, sourceName: sourceNames.get(item.sourceId) ?? "", payeeKey: `${item.sourceId}|${item.payeeKey}`,
        payeeName: item.payeeName, amountCents: item.amountCents, currency: item.currency, description: item.description, group: item.group,
        openCents: openCentsOf(item),
        earnedOn: item.earnedOn, sourceStatus: sourceStatus(item.sourceStatus), paidOn: item.paidOn, paymentReference: item.paymentReference,
        parts: item.parts, matchId: matchIdOfItem.get(item._id),
      }))
      .sort((a, b) => (b.earnedOn ?? "").localeCompare(a.earnedOn ?? "") || a.payeeName.localeCompare(b.payeeName)),
    suggestions: suggestions.flatMap((suggestion) => {
      const txn = txnsById.get(suggestion.transactionId);
      return txn ? [{ ...suggestion, key: matchKey(suggestion.transactionId, suggestion.itemIds), transaction: transactionView(txn, accounts) }] : [];
    }),
    confirmed: confirmed
      .map((row) => {
        const txn = txnsById.get(row.transactionId);
        return {
          _id: row._id, transactionId: row.transactionId, transaction: txn ? transactionView(txn, accounts) : null, itemIds: row.itemIds,
          kind: row.kind, paidCents: row.paidCents, itemsCents: row.itemsCents, allocations: allocationsByMatch.get(row._id) ?? [], note: row.note,
          decidedByName: row.decidedByName, decidedAtISO: row.decidedAtISO,
        };
      })
      .sort((a, b) => (b.transaction?.date ?? "").localeCompare(a.transaction?.date ?? "")),
    rejectedCount: rejected.size,
    rows: consolidation.rows,
    issues: consolidation.issues,
    totals: consolidation.totals,
  };
}

export async function createSourcePortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; adapterId: string; name: string },
) {
  const actor = await actorFor(ctx, args.societyId);
  const adapter = payableSourceAdapter(args.adapterId);
  if (!adapter) throw new Error("That kind of source isn't available.");
  const name = args.name.replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) throw new Error("Give the source a name of up to 80 characters.");
  const existing = await loadAll<SourceRow>(ctx, "payableSources", args.societyId);
  if (existing.length >= PAYABLE_SOURCE_LIMIT) throw new Error(`Keep at most ${PAYABLE_SOURCE_LIMIT} sources.`);
  if (existing.some((row) => row.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already a source called “${name}”.`);
  const at = nowISO();
  return ctx.db.insert("payableSources", {
    societyId: args.societyId, adapterId: adapter.id, name, status: "active",
    createdByUserId: actor.id, createdAtISO: at, updatedAtISO: at,
  });
}

type ImportArgs = {
  societyId: string;
  sourceId: string;
  fileName?: string;
  contentHash?: string;
  batchExternalId?: string;
  skippedCount: number;
  items: PayableItem[];
};

/** Upserts items by (source, externalId). Returns what changed, in counts. */
export async function importItemsPortable(ctx: PortableMutationCtx, args: ImportArgs) {
  const actor = await actorFor(ctx, args.societyId);
  const source = await getOwned<SourceRow>(ctx, "payableSources", args.sourceId, args.societyId);
  if (!args.items.length) throw new Error("The file has nothing to import.");
  if (args.items.length > PAYABLE_ITEM_LIMITS.perImport) throw new Error(`Import at most ${PAYABLE_ITEM_LIMITS.perImport} items at a time.`);
  const seen = new Set<string>();
  for (const item of args.items) {
    const problem = payableItemProblem(item);
    if (problem) throw new Error(problem);
    if (seen.has(item.externalId)) throw new Error(`Item ${item.externalId} appears twice in the file.`);
    seen.add(item.externalId);
  }
  const at = nowISO();
  const importId = await ctx.db.insert("payableImports", {
    societyId: args.societyId, sourceId: source._id, fileName: args.fileName?.slice(0, 200), contentHash: args.contentHash?.slice(0, 128),
    batchExternalId: args.batchExternalId?.slice(0, 200), itemCount: args.items.length, addedCount: 0, updatedCount: 0, unchangedCount: 0,
    skippedCount: Math.max(0, Math.floor(args.skippedCount)), importedAtISO: at, importedByName: actor.name,
  });
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const item of args.items) {
    const fingerprint = payableItemFingerprint(item);
    const fields = {
      payeeKey: item.payeeKey, payeeName: item.payeeName, payeeEmail: item.payeeEmail, amountCents: item.amountCents, currency: item.currency,
      description: item.description, group: item.group, earnedOn: item.earnedOn, sourceStatus: item.status, paidOn: item.paidOn,
      paymentReference: item.paymentReference, paymentGroupId: item.paymentGroupId, parts: item.parts, fingerprint,
    };
    const existing = await ctx.db
      .query<ItemRow>("payableItems")
      .withIndex("by_source_external", (q) => q.eq("sourceId", source._id).eq("externalId", item.externalId))
      .first();
    if (!existing) {
      await ctx.db.insert("payableItems", { societyId: args.societyId, sourceId: source._id, externalId: item.externalId, ...fields, firstImportId: importId, lastImportId: importId, createdAtISO: at, updatedAtISO: at });
      added += 1;
    } else if (source.adapterId === "ote-manager" && args.batchExternalId && item.status === "owed" && existing.sourceStatus !== "owed") {
      // An old payment preparation file cannot overwrite newer payment history.
      unchanged += 1;
    } else if (existing.fingerprint !== fingerprint) {
      await ctx.db.patch(existing._id, { ...fields, lastImportId: importId, updatedAtISO: at });
      updated += 1;
    } else {
      unchanged += 1;
    }
  }
  await ctx.db.patch(importId, { addedCount: added, updatedCount: updated, unchangedCount: unchanged });
  await ctx.db.patch(source._id, { lastImportAtISO: at, lastError: undefined, updatedAtISO: at });
  return { importId, added, updated, unchanged };
}

export async function decideMatchPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; transactionId: string; itemIds: string[]; decision: string; kind?: string; note?: string },
) {
  const actor = await actorFor(ctx, args.societyId);
  if (args.decision !== "confirmed" && args.decision !== "rejected") throw new Error("Choose to confirm or reject the match.");
  // Ownership of every referenced row first, so a foreign id reads as "not found" before any other check.
  const txn = await getOwned<TxnRow>(ctx, "financialTransactions", args.transactionId, args.societyId);
  const ids = [...new Set(args.itemIds)];
  if (!ids.length || ids.length > 200) throw new Error("Choose the items this payment covers.");
  const items: ItemRow[] = [];
  for (const id of ids) items.push(await getOwned<ItemRow>(ctx, "payableItems", id, args.societyId));
  if (!(txn.amountCents < 0)) throw new Error("Only money leaving an account can pay these items.");
  const key = matchKey(txn._id, ids);
  const decisions = await loadAll<MatchRow>(ctx, "payableMatches", args.societyId);
  const existing = decisions.find((row) => row.matchKey === key);
  let allocations: PayableAllocation[] | undefined;
  let itemsCents = items.reduce((sum, item) => sum + item.amountCents, 0);
  if (args.decision === "confirmed") {
    if (existing?.decision === "confirmed") return existing._id;
    const others = decisions.filter((row) => row.decision === "confirmed" && row.matchKey !== key);
    if (others.some((row) => row.transactionId === txn._id)) throw new Error("This bank payment is already linked to other items. Undo that link first.");
    const account = await getOwned<AccountRow>(ctx, "financialAccounts", txn.accountId, args.societyId);
    if (account.currency && items.some((item) => item.currency !== account.currency)) throw new Error("The items and bank payment must use the same currency.");
    const selected = new Set(ids);
    const relevant = others.filter((row) => row.allocations || row.itemIds.some((id) => selected.has(id)));
    const legacyIds = new Set(relevant.filter((row) => !row.allocations).flatMap((row) => row.itemIds).filter((id) => !selected.has(id)));
    const legacyItems = await Promise.all([...legacyIds].map((id) => ctx.db.get<ItemRow>(id, "payableItems")));
    const { paidByItem } = settlementOf([...items, ...legacyItems.filter((item): item is ItemRow => item?.societyId === args.societyId)], relevant);
    const outstanding = items.map((item) => ({ id: item._id, earnedOn: item.earnedOn, amountCents: Math.max(0, item.amountCents - (paidByItem.get(item._id) ?? 0)) }));
    if (outstanding.some((item) => item.amountCents <= 0)) throw new Error("An item is already fully paid. Refresh the suggestions and try again.");
    allocations = allocatePayablePayment(outstanding, -txn.amountCents);
    itemsCents = outstanding.reduce((sum, item) => sum + item.amountCents, 0);
  }
  const fields = {
    decision: args.decision, kind: args.kind?.slice(0, 40), paidCents: -txn.amountCents,
    itemsCents, allocations, note: args.note?.trim().slice(0, 500) || undefined,
    decidedByUserId: actor.id, decidedByName: actor.name, decidedAtISO: nowISO(),
  };
  if (existing) {
    await ctx.db.patch(existing._id, fields);
    return existing._id;
  }
  return ctx.db.insert("payableMatches", { societyId: args.societyId, transactionId: txn._id, itemIds: ids, matchKey: key, ...fields });
}

/** Undoes a confirmation or a rejection; the pairing can be suggested again. */
export async function removeMatchPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow<MatchRow>(ctx, "payableMatches", id);
  await requireSocietyMembership(ctx, row.societyId);
  await ctx.db.delete(id);
  return { decision: row.decision };
}

/** Removes a source with its items, import history and the decisions about its items. Bank lines are untouched. */
export async function removeSourcePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const source = await requireOwnedRow<SourceRow>(ctx, "payableSources", id);
  await requireSocietyMembership(ctx, source.societyId);
  const items = (await loadAll<ItemRow>(ctx, "payableItems", source.societyId)).filter((item) => item.sourceId === source._id);
  const itemIds = new Set(items.map((item) => item._id));
  const decisions = await loadAll<MatchRow>(ctx, "payableMatches", source.societyId);
  for (const row of decisions) if (row.itemIds.some((itemId) => itemIds.has(itemId))) await ctx.db.delete(row._id);
  for (const item of items) await ctx.db.delete(item._id);
  const imports = await ctx.db.query<ImportRow>("payableImports").withIndex("by_source", (q) => q.eq("sourceId", source._id)).collect();
  for (const row of imports) await ctx.db.delete(row._id);
  await ctx.db.delete(source._id);
  return { name: source.name, itemCount: items.length };
}
