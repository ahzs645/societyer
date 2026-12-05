import type { PortableDoc, PortableMutationCtx, PortableQueryCtx, PortableQuery } from "../portable/ctx";
import { parseDateOnly } from "../dateOnly";
import { operatorWaveBusinessId, providerDeploymentEnv } from "../providerWorkspaceBindings";
import { getOwned, requireRolePortable } from "./access";
import { assertNativePayrollBankPatch, nativePayrollBankLink } from "./payrollPaymentGuard";
import { systemAccountKey } from "../providerSystemAccounts";
import { watchDebits } from "./padWatch";

export type ProviderAccountInput = {
  externalId: string; name: string; currency: string; accountType: string;
  balanceCents?: number; isRestricted: boolean; restrictedPurpose?: string;
  /** The provider's subtype; system subtypes merge into one account (shared/providerSystemAccounts). */
  providerSubtype?: string;
};
export type ProviderTransactionInput = {
  externalId: string; accountExternalId: string; date: string; description: string;
  amountCents: number; category?: string; categoryAccountExternalId?: string;
  counterparty?: string; counterpartyExternalId?: string; counterpartyResourceType?: string;
};
type ProviderRows = { accounts: PortableDoc[]; transactions: PortableDoc[] };
const MAX_ACCOUNTS = 1000, MAX_TRANSACTIONS = 3000;

async function bounded(query: PortableQuery, limit: number, label: string) {
  const rows = await query.take(limit + 1);
  if (rows.length > limit) throw new Error(`${label} exceeds this atomic refresh's ${limit.toLocaleString("en-CA")}-record bound. Import a smaller provider batch; existing records were retained.`);
  return rows;
}
function externalId(value: string, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new Error(`${label} needs a nonempty provider ID of at most 2,000 characters.`);
  return value;
}
function uniqueByExternal<T extends { externalId: string }>(rows: T[], limit: number, label: string) {
  if (!Array.isArray(rows) || rows.length > limit) throw new Error(`${label} supports at most ${limit.toLocaleString("en-CA")} records per atomic refresh.`);
  const result = new Map<string, T>();
  for (const row of rows) {
    const key = externalId(row.externalId, label), previous = result.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error(`${label} contains conflicting duplicate provider ID ${key}.`);
    result.set(key, row);
  }
  return result;
}
/** Every provider id an account answers to: its own and any folded into it. */
function accountExternalIds(row: PortableDoc): string[] {
  return [row.externalId, ...(Array.isArray(row.aliasExternalIds) ? row.aliasExternalIds : [])];
}
/** Provider id -> stored account, aliases included. */
function accountsByAnyExternal(rows: PortableDoc[]) {
  const result = new Map<string, PortableDoc>();
  for (const row of rows) for (const id of accountExternalIds(row)) if (!result.has(id) || id === row.externalId) result.set(id, row);
  return result;
}
const ACCOUNT_REFERENCES = [
  ["financialTransactions", "accountId"],
  ["journalLines", "accountId"],
  ["accountingAccountMappings", "financialAccountId"],
  ["reconciliationRuns", "financialAccountId"],
  ["reconciliationPeriods", "accountId"],
  ["bankAccountProfiles", "accountId"],
] as const;
/** Whether anything recorded against the account (so folding it would orphan that record). */
async function accountReferenced(ctx: PortableQueryCtx, account: PortableDoc, siblings: PortableDoc[]) {
  if (siblings.some(row => row.parentAccountId === account._id)) return true;
  for (const [table, field] of ACCOUNT_REFERENCES) {
    const rows = await ctx.db.query(table).withIndex("by_account", q => q.eq(field, account._id)).take(1);
    if (rows.length) return true;
  }
  return false;
}

/**
 * Applies the system-account rule (shared/providerSystemAccounts.ts) to one
 * connection: duplicates of a system account fold into the first stored one,
 * which takes their provider ids as aliases and their balances. A duplicate
 * that anything was recorded against stays its own account. Returns how many
 * rows were folded.
 */
export async function collapseProviderSystemAccounts(ctx: PortableMutationCtx, societyId: string, connectionId: string) {
  const rows = (await bounded(ctx.db.query("financialAccounts").withIndex("by_connection", q => q.eq("connectionId", connectionId)), MAX_ACCOUNTS, "Provider accounts"))
    .filter(row => row.societyId === societyId);
  const groups = new Map<string, PortableDoc[]>();
  for (const row of rows) {
    const key = systemAccountKey({ providerSubtype: row.providerSubtype, name: String(row.name ?? ""), accountType: String(row.accountType ?? ""), currency: String(row.currency ?? "") });
    if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  let folded = 0;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const referenced = new Set<string>();
    for (const row of members) if (await accountReferenced(ctx, row, rows)) referenced.add(row._id);
    // Keep the account that already carries records, else the oldest.
    const ordered = [...members].sort((a, b) => Number(referenced.has(b._id)) - Number(referenced.has(a._id)) || (a._creationTime ?? 0) - (b._creationTime ?? 0));
    const [keep, ...rest] = ordered;
    const aliases = new Set(accountExternalIds(keep).slice(1));
    let balance = Number(keep.balanceCents ?? 0);
    for (const row of rest) {
      if (referenced.has(row._id)) continue;
      for (const id of accountExternalIds(row)) aliases.add(id);
      balance += Number(row.balanceCents ?? 0);
      await ctx.db.delete(row._id);
      folded++;
    }
    aliases.delete(keep.externalId);
    await ctx.db.patch(keep._id, { aliasExternalIds: [...aliases].sort(), balanceCents: balance });
  }
  return folded;
}

function storedByExternal(rows: PortableDoc[], label: string) {
  const result = new Map<string, PortableDoc>();
  for (const row of rows) {
    if (result.has(row.externalId)) throw new Error(`${label} has duplicate stored provider ID ${row.externalId}. Reconcile those records explicitly before refreshing; referenced IDs were retained.`);
    result.set(row.externalId, row);
  }
  return result;
}
async function providerRows(ctx: PortableQueryCtx, societyId: string, connectionId: string): Promise<ProviderRows> {
  await getOwned(ctx, "financialConnections", connectionId, societyId);
  const accounts = await bounded(ctx.db.query("financialAccounts").withIndex("by_connection", q => q.eq("connectionId", connectionId)), MAX_ACCOUNTS, "Provider accounts");
  const transactions: PortableDoc[] = [];
  // The existing by_account index avoids reading unrelated organizations or
  // connections. Missing provider rows are retained, including payment history.
  for (const account of accounts) {
    if (account.societyId !== societyId) throw new Error("Provider account not found.");
    const rows = await bounded(ctx.db.query("financialTransactions").withIndex("by_account", q => q.eq("accountId", account._id)), MAX_TRANSACTIONS - transactions.length, "Existing provider transactions");
    for (const row of rows) {
      // A line another connection's account brought in through an Accounts-page merge belongs to that connection's refresh.
      if (row.societyId === societyId && row.connectionId !== connectionId && row.mergedFromAccountId) continue;
      if (row.societyId !== societyId || row.connectionId !== connectionId) throw new Error("Provider transaction ownership is inconsistent. Reconcile its source account before refreshing.");
      transactions.push(row);
    }
  }
  // An account merged into another on the Accounts page keeps its provider id
  // here, but its lines now live on the survivor (possibly another
  // connection's account). Read this connection's lines there, so a refresh
  // updates them instead of importing them again.
  const seen = new Set(transactions.map(row => String(row._id)));
  const survivors = new Set<string>();
  for (const account of accounts) {
    const survivorId = await mergedSurvivorId(ctx, account);
    if (survivorId !== String(account._id)) survivors.add(survivorId);
  }
  for (const survivorId of survivors) {
    const rows = await bounded(ctx.db.query("financialTransactions").withIndex("by_account", q => q.eq("accountId", survivorId)), MAX_TRANSACTIONS, "Existing provider transactions");
    for (const row of rows) {
      if (row.societyId !== societyId || row.connectionId !== connectionId || seen.has(String(row._id))) continue;
      seen.add(String(row._id));
      transactions.push(row);
    }
  }
  if (transactions.length > MAX_TRANSACTIONS) throw new Error(`Existing provider transactions exceeds this atomic refresh's ${MAX_TRANSACTIONS.toLocaleString("en-CA")}-record bound. Import a smaller provider batch; existing records were retained.`);
  return { accounts, transactions };
}

/**
 * Where an account's lines belong: itself, or, once it was merged into
 * another account on the Accounts page (financialAccounts.mergedIntoAccountId),
 * the account it was merged into. Follows a short chain defensively.
 */
async function mergedSurvivorId(ctx: PortableQueryCtx, account: PortableDoc): Promise<string> {
  let current = account;
  for (let hop = 0; hop < 5 && current.mergedIntoAccountId; hop++) {
    const next = await ctx.db.get(String(current.mergedIntoAccountId), "financialAccounts");
    if (!next || next.societyId !== account.societyId) break;
    current = next;
  }
  return String(current._id);
}
async function protectedPayment(ctx: PortableQueryCtx, row: PortableDoc) {
  return Boolean(await nativePayrollBankLink(ctx, row)) || ["invoice", "bill"].includes(row.matchedKind) || Boolean(row.billPaymentRelease || row.invoicePaymentRelease);
}
async function postedTransaction(ctx: PortableQueryCtx, row: PortableDoc) {
  const lines = await bounded(ctx.db.query("journalLines").withIndex("by_financial_transaction", q => q.eq("financialTransactionId", row._id)), 100, "Provider transaction journals");
  for (const id of new Set(lines.map(line => line.journalEntryId))) {
    const entry = await getOwned(ctx, "journalEntries", id, String(row.societyId));
    if (entry.status === "posted") return true;
  }
  return false;
}

/** Source refreshes are upserts, never destructive snapshot replacement. Local
 * allocations, receipt links and reconciliation provenance survive unchanged.
 * Removed source rows remain historical records rather than dangling payments. */
export async function refreshFinancialProviderDataPortable(ctx: PortableMutationCtx, args: { societyId: string; connectionId: string; accounts: ProviderAccountInput[]; transactions: ProviderTransactionInput[] }) {
  const incomingAccounts = uniqueByExternal(args.accounts, MAX_ACCOUNTS, "Provider accounts"), incomingTransactions = uniqueByExternal(args.transactions, MAX_TRANSACTIONS, "Provider transactions");
  const rows = await providerRows(ctx, args.societyId, args.connectionId), transactions = storedByExternal(rows.transactions, "Provider transactions");
  storedByExternal(rows.accounts, "Provider accounts");
  // Folded system accounts answer to their aliases too (shared/providerSystemAccounts.ts).
  const accounts = accountsByAnyExternal(rows.accounts);
  // Merged-away accounts route their lines to the account they were merged into.
  const routes = new Map<string, string>();
  for (const row of rows.accounts) if (row.mergedIntoAccountId) routes.set(String(row._id), await mergedSurvivorId(ctx, row));
  const route = (accountId: string | undefined) => (accountId ? routes.get(String(accountId)) ?? accountId : accountId);
  if (new Set([...accounts.keys(), ...incomingAccounts.keys()]).size > MAX_ACCOUNTS || new Set([...transactions.keys(), ...incomingTransactions.keys()]).size > MAX_TRANSACTIONS) throw new Error("The retained provider history exceeds this atomic refresh bound. Split the connection/history before importing more records; no existing records were removed.");
  const protectedIds = new Set<string>(), postedIds = new Set<string>(), frozenAccounts = new Set<string>();
  for (const row of rows.transactions) {
    if (await protectedPayment(ctx, row)) { protectedIds.add(row._id); frozenAccounts.add(row.accountId); }
    // Only changed source facts need a journal lookup. All metadata on existing
    // rows remains intact regardless of whether a journal has been posted.
    const incoming = incomingTransactions.get(row.externalId);
    if (incoming && !protectedIds.has(row._id) && (incoming.date !== row.date || incoming.amountCents !== row.amountCents || route(accounts.get(incoming.accountExternalId)?._id) !== row.accountId) && await postedTransaction(ctx, row)) postedIds.add(row._id);
  }
  for (const [id, input] of incomingAccounts) {
    if (typeof input.name !== "string" || !input.name.trim() || typeof input.currency !== "string" || !input.currency.trim() || typeof input.accountType !== "string" || !input.accountType.trim() || typeof input.isRestricted !== "boolean" || input.balanceCents !== undefined && !Number.isSafeInteger(input.balanceCents)) throw new Error(`Provider account ${id} has invalid name, currency, type or integer-cent balance.`);
    const old = accounts.get(id);
    if (old && frozenAccounts.has(old._id) && (old.currency !== input.currency || old.accountType !== input.accountType)) throw new Error(`Provider account ${id} holds a recorded payment. Its currency and account type cannot change during refresh; reconcile the provider correction explicitly.`);
  }
  for (const [id, input] of incomingTransactions) {
    externalId(input.accountExternalId, "Transaction account");
    if (!parseDateOnly(input.date) || !Number.isSafeInteger(input.amountCents) || typeof input.description !== "string") throw new Error(`Provider transaction ${id} requires an actual calendar date, description and integer cents.`);
    if (!accounts.has(input.accountExternalId) && !incomingAccounts.has(input.accountExternalId)) throw new Error(`Provider transaction ${id} references an account missing from the source. Include its actual account facts; no currency or account type is assumed.`);
    const old = transactions.get(id), nextAccountId = route(accounts.get(input.accountExternalId)?._id);
    if (old && (protectedIds.has(old._id) || postedIds.has(old._id)) && (old.date !== input.date || old.amountCents !== input.amountCents || old.accountId !== nextAccountId)) throw new Error(`Provider transaction ${id} is linked to a recorded payment or posted journal. Its amount, date and source account cannot change during refresh; use an explicit dated correction. Existing payment history was retained.`);
    if (old) await assertNativePayrollBankPatch(ctx, old, { date: input.date, amountCents: input.amountCents, accountId: nextAccountId ?? `new:${input.accountExternalId}` });
  }
  let insertedAccounts = 0, insertedTransactions = 0, updatedTransactions = 0;
  // A folded account's balance is the sum of every provider account it stands for.
  const aliasBalances = new Map<string, number>();
  for (const [id, input] of incomingAccounts) {
    const old = accounts.get(id);
    // A merged-away account stays a tombstone: the survivor keeps its own name and balance.
    if (old?.mergedIntoAccountId) continue;
    if (old && old.externalId !== id) {
      aliasBalances.set(old._id, (aliasBalances.get(old._id) ?? 0) + (input.balanceCents ?? 0));
      continue;
    }
    const patch = { societyId: args.societyId, connectionId: args.connectionId, externalId: id, name: input.name, currency: input.currency, accountType: input.accountType, balanceCents: input.balanceCents ?? old?.balanceCents ?? 0, isRestricted: input.isRestricted, ...(input.restrictedPurpose === undefined ? {} : { restrictedPurpose: input.restrictedPurpose }), ...(input.providerSubtype === undefined ? {} : { providerSubtype: input.providerSubtype }) };
    if (old) await ctx.db.patch(old._id, patch);
    else { await ctx.db.insert("financialAccounts", patch); insertedAccounts++; }
  }
  for (const [accountId, extra] of aliasBalances) {
    const row = await ctx.db.get(accountId, "financialAccounts");
    const own = row ? incomingAccounts.get(row.externalId)?.balanceCents ?? (incomingAccounts.has(row.externalId) ? 0 : null) : null;
    if (row) await ctx.db.patch(accountId, { balanceCents: (own ?? 0) + extra });
  }
  const foldedAccounts = await collapseProviderSystemAccounts(ctx, args.societyId, args.connectionId);
  const finalAccounts = await bounded(ctx.db.query("financialAccounts").withIndex("by_connection", q => q.eq("connectionId", args.connectionId)), MAX_ACCOUNTS, "Provider accounts");
  const ids = new Map<string, string>();
  for (const row of finalAccounts) for (const id of accountExternalIds(row)) if (!ids.has(id) || id === row.externalId) ids.set(id, row._id);
  for (const [id, input] of incomingTransactions) {
    const old = transactions.get(id), feedAccountId = ids.get(input.accountExternalId)!, accountId = route(feedAccountId)!;
    const patch: Record<string, unknown> = { societyId: args.societyId, connectionId: args.connectionId, externalId: id, accountId, date: input.date, amountCents: input.amountCents, description: input.description };
    // A line routed to a merge survivor remembers its own account, so undoing the merge moves it back.
    if (accountId !== feedAccountId) patch.mergedFromAccountId = feedAccountId;
    for (const key of ["counterparty", "counterpartyExternalId", "counterpartyResourceType"] as const) if (input[key] !== undefined) patch[key] = input[key];
    const locallyCoded = old && (old.categorizedBy || old.accountingAccountId || old.lines?.length || old.reconciledAtISO || old.matchedKind || old.billPaymentRelease || old.invoicePaymentRelease);
    if (!locallyCoded) for (const key of ["category", "categoryAccountExternalId"] as const) if (input[key] !== undefined && (!old || old[key] === undefined)) patch[key] = input[key];
    if (old) { await assertNativePayrollBankPatch(ctx, old, patch); await ctx.db.patch(old._id, patch); updatedTransactions++; }
    else { await ctx.db.insert("financialTransactions", patch); insertedTransactions++; }
  }
  // New withdrawals from the feed are checked against the vendors' pre-authorized debit agreements.
  if (insertedTransactions) {
    const earliest = [...incomingTransactions.values()].map((input) => String(input.date)).sort()[0];
    if (earliest) await watchDebits(ctx, args.societyId, { from: earliest });
  }
  return { accounts: finalAccounts.length, foldedAccounts, importedAccounts: incomingAccounts.size, transactions: incomingTransactions.size, insertedAccounts, insertedTransactions, updatedTransactions, skippedTransactions: args.transactions.length - incomingTransactions.size, retainedAccounts: rows.accounts.filter(row => !incomingAccounts.has(row.externalId)).length, retainedTransactions: rows.transactions.filter(row => !incomingTransactions.has(row.externalId)).length };
}

/** Demo cleanup must not remove real source evidence attached to a payment. */
export async function assertProviderConnectionRemovable(ctx: PortableQueryCtx, societyId: string, connectionId: string) {
  const rows = await providerRows(ctx, societyId, connectionId);
  for (const row of rows.transactions) if (await protectedPayment(ctx, row) || await postedTransaction(ctx, row)) throw new Error("This connection contains a recorded payment or posted bank journal. Keep its source records; reconcile those references before removing demo data.");
}

export async function importBrowserWaveTransactionsPortable(ctx: PortableMutationCtx, args: { societyId: string; businessId: string; profileKey?: string; profileSocietyId?: string; accounts: ProviderAccountInput[]; transactions: ProviderTransactionInput[]; actingUserId?: string }) {
  operatorWaveBusinessId(args.societyId, args.businessId, providerDeploymentEnv("SOCIETYER_WAVE_WORKSPACE_BINDINGS_JSON"));
  await requireRolePortable(ctx, { societyId: args.societyId, actingUserId: args.actingUserId, required: "Admin" });
  if (args.profileKey && args.profileSocietyId !== args.societyId) throw new Error("Browser profile reference is missing or belongs to another society.");
  const connections = await bounded(ctx.db.query("financialConnections").withIndex("by_society", q => q.eq("societyId", args.societyId)), 100, "Provider connections");
  const matches = connections.filter(row => row.provider === "wave" && row.externalBusinessId === args.businessId && (!args.profileKey || row.browserProfileKey === args.profileKey && row.browserProfileSocietyId === args.societyId));
  if (matches.length > 1) throw new Error("Multiple connections represent this Wave source. Reconcile the duplicate connection before importing; payment identities were retained.");
  const connection = matches[0], now = new Date().toISOString();
  const payload = { societyId: args.societyId, provider: "wave", status: "connected", accountLabel: args.profileKey ? `Wave browser profile ${args.profileKey}` : "Wave browser connector", externalBusinessId: args.businessId, syncMode: "browser", ...(args.profileKey ? { browserProfileKey: args.profileKey, browserProfileSocietyId: args.societyId } : {}), connectedAtISO: connection?.connectedAtISO ?? now, lastSyncAtISO: now, demo: false };
  const connectionId = connection?._id ?? await ctx.db.insert("financialConnections", payload);
  const result = await refreshFinancialProviderDataPortable(ctx, { ...args, connectionId });
  await ctx.db.patch(connectionId, { ...payload, lastError: undefined });
  return { connectionId, ...result, syncedAtISO: now };
}
