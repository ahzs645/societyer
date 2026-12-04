/**
 * PORTABLE FUNCTIONS: the Accounts page (money accounts: bank, credit card,
 * payment processor, cash).
 *
 * Reads `financialAccounts`, `financialConnections`, `financialTransactions`
 * and the reconciliation periods; writes account names and the per-account
 * details kept in `bankAccountProfiles` (institution, last four, opening
 * balance, linked ledger account, archived). "Add account" creates a manual
 * money account that is its own ledger account, with the next free chart code
 * for its type (shared/bankAccounts.ts). Each handler runs unchanged on hosted
 * Convex, the local Dexie runtime, and the convex-test oracle.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { periodsPortable } from "./reconciliation";
import { assertBooksOpen } from "./booksLock";
import { takeInIndexOrder } from "./indexOrder";
import { accountParentError } from "../accountHierarchy";
import {
  BANK_ACCOUNT_KIND_LABELS,
  BANK_ACCOUNT_TABS,
  bankAccountBalanceCents,
  bankAccountFeed,
  bankAccountHealth,
  bankAccountKind,
  bankAccountMatchesTab,
  bankAccountMergeError,
  bankAccountSource,
  bankAccountSourceLabel,
  isMoneyAccount,
  nextLedgerCode,
  validateNewBankAccount,
  type BankAccountKind,
  type BankAccountTab,
} from "../bankAccounts";

type AccountRow = PortableDoc & {
  societyId: string;
  connectionId: string;
  externalId: string;
  name: string;
  code?: string;
  currency?: string;
  accountType: string;
  subtype?: string;
  balanceCents?: number;
  isRestricted?: boolean;
  sourceSystem?: string;
  parentAccountId?: string;
  aliasExternalIds?: string[];
  mergedIntoAccountId?: string;
};

type ProfileRow = PortableDoc & {
  societyId: string;
  accountId: string;
  origin?: string;
  institution?: string;
  lastFour?: string;
  openingBalanceCents?: number;
  openingDate?: string;
  ledgerAccountId?: string;
  groupName?: string;
  archivedAtISO?: string;
  archivedByName?: string;
  paidByName?: string;
};

type ConnectionRow = PortableDoc & { provider: string; status: string; syncMode?: string; lastSyncAtISO?: string; lastError?: string; demo?: boolean; accountLabel?: string };
type TxnRow = PortableDoc & { accountId: string; connectionId?: string; date: string; amountCents: number; externalId?: string; mergedFromAccountId?: string };
type MergeRow = PortableDoc & {
  societyId: string;
  survivorId: string;
  sourceId: string;
  survivorName: string;
  sourceName: string;
  sourceBefore: MergeSourceBefore;
  moves: MergeMove[];
  transactionCount: number;
  status: "applying" | "applied" | "blocked" | "undoing" | "undone";
  createdAtISO: string;
  createdByName: string;
  undoneAtISO?: string;
  undoneByName?: string;
};
/** One reference a merge repointed, and the value it held before. */
type MergeMove = { table: string; id: string; field: string; previous: string | null };
/** What the merged-away account looked like, so Undo can put it back. */
type MergeSourceBefore = { balanceCents: number; parentAccountId: string | null; profileId: string | null; archivedAtISO: string | null; archivedByName: string | null };

const LEDGER_LINK_TYPES = new Set(["bank", "credit", "asset", "liability"]);

async function profileFor(ctx: PortableQueryCtx, accountId: string): Promise<ProfileRow | null> {
  const rows = await ctx.db.query<ProfileRow>("bankAccountProfiles").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect();
  return rows[0] ?? null;
}

async function actorName(ctx: PortableQueryCtx, societyId: string): Promise<string> {
  const user = await requireSocietyMembership(ctx, societyId);
  return String(user.displayName ?? user.name ?? "Workspace owner");
}

async function upsertProfile(ctx: PortableMutationCtx, account: AccountRow, patch: Partial<ProfileRow>, profile?: ProfileRow | null) {
  const nowISO = new Date().toISOString();
  const existing = profile === undefined ? await profileFor(ctx, String(account._id)) : profile;
  if (existing) {
    await ctx.db.patch(existing._id, { ...patch, updatedAtISO: nowISO });
    return existing._id;
  }
  return ctx.db.insert("bankAccountProfiles", { societyId: account.societyId, accountId: account._id, ...patch, createdAtISO: nowISO, updatedAtISO: nowISO });
}

async function requireMoneyAccount(ctx: PortableMutationCtx, id: string): Promise<AccountRow> {
  const row = await ctx.db.get<AccountRow>(id, "financialAccounts");
  if (!row || typeof row.societyId !== "string") throw new Error("financialAccounts not found.");
  await requirePermissionPortable(ctx, row.societyId, "financials:write");
  if (!isMoneyAccount(row)) throw new Error("Only bank, credit card and cash accounts are managed on the Accounts page.");
  return row;
}

const ledgerLabel = (account: Pick<AccountRow, "code" | "name">) => (account.code ? `${account.code} · ${account.name}` : account.name);

/**
 * The ledger account each linked money account posts its cash side to: feed
 * account id → `bankAccountProfiles.ledgerAccountId`. Accounts that are their
 * own ledger account are absent. Posting (Backfill imports, re-posting after
 * an edit, bill and invoice payments linked to a bank line) resolves the cash
 * account through this, so linking a feed actually moves its postings.
 */
export async function cashLedgerAccounts(ctx: PortableQueryCtx, societyId: string): Promise<Map<string, string>> {
  const [profiles, accounts] = await Promise.all([
    ctx.db.query<ProfileRow>("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const map = new Map(profiles.filter((row) => row.ledgerAccountId).map((row) => [String(row.accountId), String(row.ledgerAccountId)]));
  // A merged-away account posts where the account it was merged into posts.
  const ids = new Set(accounts.map((row) => String(row._id)));
  for (const row of accounts) {
    const survivor = row.mergedIntoAccountId ? String(row.mergedIntoAccountId) : "";
    if (survivor && ids.has(survivor)) map.set(String(row._id), map.get(survivor) ?? survivor);
  }
  return map;
}

/**
 * The account one money account's transactions post to: its linked ledger
 * account, else itself. A merged-away account resolves through the account
 * it was merged into, so bills and invoices still pointing at it post there.
 */
export async function cashLedgerAccountId(ctx: PortableQueryCtx, societyId: string, accountId: string): Promise<string> {
  const account = await ctx.db.get<AccountRow>(accountId, "financialAccounts");
  const survivor = account?.mergedIntoAccountId ? await ctx.db.get<AccountRow>(String(account.mergedIntoAccountId), "financialAccounts") : null;
  const postingId = survivor && survivor.societyId === societyId ? String(survivor._id) : accountId;
  const linked = (await profileFor(ctx, postingId))?.ledgerAccountId;
  if (!linked) return postingId;
  const ledger = await ctx.db.get<AccountRow>(String(linked), "financialAccounts");
  return ledger && ledger.societyId === societyId ? String(ledger._id) : postingId;
}

/**
 * Reorder sorted rows in place so each sub-account follows its parent (and
 * its parent's earlier sub-accounts), keeping the sort among siblings. A
 * sub-account whose parent isn't listed stays where the sort put it.
 */
function nestSubAccounts<T extends { _id: string; parentAccountId?: string }>(rows: T[]) {
  const listed = new Set(rows.map((row) => row._id));
  const children = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.parentAccountId || !listed.has(row.parentAccountId) || row.parentAccountId === row._id) continue;
    children.set(row.parentAccountId, [...(children.get(row.parentAccountId) ?? []), row]);
  }
  if (!children.size) return;
  const ordered: T[] = [];
  const placed = new Set<string>();
  const place = (row: T) => {
    if (placed.has(row._id)) return;
    placed.add(row._id);
    ordered.push(row);
    for (const child of children.get(row._id) ?? []) place(child);
  };
  for (const row of rows) if (!row.parentAccountId || !listed.has(row.parentAccountId)) place(row);
  for (const row of rows) place(row); // a parent cycle: keep every row
  rows.splice(0, rows.length, ...ordered);
}

/**
 * Money accounts for the Accounts page: source, feed health, last activity,
 * current balance and linked ledger account, plus the ledger accounts an
 * account can be linked to and counts per tab.
 */
export async function overviewPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [accounts, connections, profiles, txns, recon, merges] = await Promise.all([
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<ConnectionRow>("financialConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<ProfileRow>("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<TxnRow>("financialTransactions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    periodsPortable(ctx, { societyId }),
    ctx.db.query<MergeRow>("bankAccountMerges").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const appliedMerges = merges.filter((row) => row.status === "applied");
  const mergeBySource = new Map(appliedMerges.map((row) => [String(row.sourceId), row]));
  const accountById = new Map(accounts.map((row) => [String(row._id), row]));
  const connectionById = new Map(connections.map((row) => [String(row._id), row]));
  const profileByAccount = new Map(profiles.map((row) => [String(row.accountId), row]));
  const reconByAccount = new Map(recon.accounts.map((row) => [String(row._id), row]));
  const linesByAccount = new Map<string, TxnRow[]>();
  for (const txn of txns) {
    const list = linesByAccount.get(String(txn.accountId)) ?? [];
    list.push(txn);
    linesByAccount.set(String(txn.accountId), list);
  }

  const rows = accounts.filter(isMoneyAccount).map((account) => {
    const id = String(account._id);
    const profile = profileByAccount.get(id) ?? null;
    const connection = connectionById.get(String(account.connectionId)) ?? null;
    const lines = linesByAccount.get(id) ?? [];
    const kind = bankAccountKind(account);
    const source = bankAccountSource({
      profileOrigin: profile?.origin,
      connectionProvider: connection?.provider,
      sourceSystem: account.sourceSystem,
      hasCsvLines: lines.some((line) => /^(csv|ofx:|file:)/.test(String(line.externalId ?? ""))),
    });
    const feed = bankAccountFeed({ source, connectionSyncMode: connection?.syncMode, connectionAccountLabel: connection?.accountLabel });
    const reconAccount = reconByAccount.get(id);
    const health = bankAccountHealth({ source, feed, connectionStatus: connection?.status, connectionError: connection?.lastError, outOfBalanceCount: reconAccount?.outOfBalanceCount ?? 0 });
    const mergedInto = account.mergedIntoAccountId ? accountById.get(String(account.mergedIntoAccountId)) : undefined;
    const merge = mergeBySource.get(id);
    const linked = profile?.ledgerAccountId ? accountById.get(String(profile.ledgerAccountId)) : undefined;
    const ledgerAccount = linked
      ? { _id: String(linked._id), label: ledgerLabel(linked), isSelf: false }
      : account.code
        ? { _id: id, label: ledgerLabel(account), isSelf: true }
        : null;
    const lastActivityDate = lines.reduce<string | undefined>((max, line) => (!max || line.date > max ? line.date : max), undefined);
    const parent = account.parentAccountId ? accountById.get(String(account.parentAccountId)) : undefined;
    return {
      _id: id,
      name: account.name,
      // A sub-account (e.g. a Vancity savings account under "Vancity Account") lists under its parent.
      ...(parent ? { parentAccountId: String(parent._id), parentName: parent.name } : {}),
      groupName: profile?.groupName,
      code: account.code,
      accountType: account.accountType,
      kind,
      kindLabel: BANK_ACCOUNT_KIND_LABELS[kind],
      currency: account.currency ?? "CAD",
      isRestricted: account.isRestricted === true,
      institution: profile?.institution,
      lastFour: profile?.lastFour,
      source,
      sourceLabel: bankAccountSourceLabel(source, connection?.provider),
      feed,
      status: health.status,
      statusLabel: health.label,
      statusReasons: health.reasons,
      statusNote: health.note,
      connectionId: connection ? String(connection._id) : undefined,
      connectionStatus: connection?.status,
      // Only a live Wave connection can be synced from here; a browser pull is refreshed from Plugin connections.
      canSync: source === "wave" && feed === "live" && Boolean(connection),
      lastSyncAtISO: feed === "live" ? connection?.lastSyncAtISO : undefined,
      // When an imported copy was taken (the import's own date, not a sync).
      importedAtISO: feed === "snapshot" && source !== "csv" ? connection?.lastSyncAtISO ?? connection?.connectedAtISO : undefined,
      lastActivityDate,
      paidByName: profile?.paidByName,
      ...(mergedInto ? { mergedInto: { _id: String(mergedInto._id), name: mergedInto.name, mergeId: merge ? String(merge._id) : undefined, mergedAtISO: merge?.createdAtISO } } : {}),
      mergedFrom: appliedMerges
        .filter((row) => String(row.survivorId) === id)
        .map((row) => ({ mergeId: String(row._id), name: row.sourceName, mergedAtISO: row.createdAtISO, mergedByName: row.createdByName, transactionCount: row.transactionCount })),
      transactionCount: lines.length,
      balanceCents: bankAccountBalanceCents(account, profile, lines),
      openingBalanceCents: profile?.openingBalanceCents,
      openingDate: profile?.openingDate,
      ledgerAccount,
      reconciledThrough: reconAccount?.lastReconciledThrough,
      archived: Boolean(profile?.archivedAtISO),
      archivedAtISO: profile?.archivedAtISO,
    };
  });
  rows.sort((a, b) => Number(a.archived) - Number(b.archived) || String(a.code ?? "9999").localeCompare(String(b.code ?? "9999")) || a.name.localeCompare(b.name));
  nestSubAccounts(rows);

  const active = rows.filter((row) => !row.archived);
  const counts = Object.fromEntries(BANK_ACCOUNT_TABS.map((tab) => [tab.id, active.filter((row) => bankAccountMatchesTab(row, tab.id)).length])) as Record<BankAccountTab, number>;
  const linkedLedgerIds = new Set(profiles.map((row) => String(row.ledgerAccountId ?? "")).filter(Boolean));
  const ledgerOptions = accounts
    .filter((row) => row.code && !row.mergedIntoAccountId && LEDGER_LINK_TYPES.has(String(row.accountType).toLowerCase()))
    .map((row) => ({ _id: String(row._id), label: ledgerLabel(row), accountType: row.accountType, inUse: linkedLedgerIds.has(String(row._id)) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const wave = connections.find((row) => row.provider === "wave");
  return {
    rows,
    counts,
    archivedCount: rows.length - active.length,
    totalBalanceCents: active.filter((row) => row.currency === "CAD").reduce((sum, row) => sum + row.balanceCents, 0),
    ledgerOptions,
    // Chart codes in use, so "Add account" can preview the code it will take.
    usedCodes: accounts.map((row) => row.code).filter((code): code is string => Boolean(code)),
    waveConnection: wave
      ? {
          _id: String(wave._id),
          status: wave.status,
          lastSyncAtISO: wave.lastSyncAtISO,
          lastError: wave.lastError,
          demo: wave.demo === true,
          accountLabel: wave.accountLabel,
          // A browser-backed pull is a one-time copy; only a live connection can fall out of sync.
          live: bankAccountFeed({ source: "wave", connectionSyncMode: wave.syncMode, connectionAccountLabel: wave.accountLabel }) === "live",
        }
      : null,
  };
}

async function ensureManualConnection(ctx: PortableMutationCtx, societyId: string): Promise<string> {
  const connections = await ctx.db.query<ConnectionRow>("financialConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const existing = connections.find((row) => row.provider === "manual");
  if (existing) return existing._id;
  return ctx.db.insert("financialConnections", {
    societyId,
    provider: "manual",
    status: "connected",
    accountLabel: "Manual entries",
    syncMode: "manual",
    connectedAtISO: new Date().toISOString(),
    demo: false,
  });
}

const ACCOUNT_TYPE_FOR_KIND: Record<BankAccountKind, { accountType: string; subtype: string; normalBalance: "debit" | "credit" }> = {
  bank: { accountType: "Bank", subtype: "chequing", normalBalance: "debit" },
  cash: { accountType: "Bank", subtype: "cash", normalBalance: "debit" },
  payments: { accountType: "Bank", subtype: "payments", normalBalance: "debit" },
  credit: { accountType: "Credit", subtype: "credit_card", normalBalance: "credit" },
};

/**
 * Add a manual money account. It becomes its own ledger account under the
 * next free chart code for its type, starting at its opening balance on the
 * opening date (the first reconciliation's beginning balance).
 */
export async function createManualAccountPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; name: string; kind: string; openingBalanceCents: number; openingDate: string; institution?: string; lastFour?: string; currency?: string },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  const errors = validateNewBankAccount(args);
  if (errors.length) throw new Error(errors[0]);
  const kind = args.kind as BankAccountKind;
  const existing = await ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  const name = args.name.trim();
  if (existing.some((row) => isMoneyAccount(row) && row.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new Error(`An account named “${name}” already exists.`);
  }
  const code = nextLedgerCode(existing.map((row) => row.code), kind);
  const connectionId = await ensureManualConnection(ctx, args.societyId);
  const type = ACCOUNT_TYPE_FOR_KIND[kind];
  const accountId = await ctx.db.insert("financialAccounts", {
    societyId: args.societyId,
    connectionId,
    externalId: `manual:${code}`,
    code,
    name,
    currency: (args.currency || "CAD").toUpperCase(),
    accountType: type.accountType,
    subtype: type.subtype,
    balanceCents: args.openingBalanceCents,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: type.normalBalance,
  });
  const nowISO = new Date().toISOString();
  await ctx.db.insert("bankAccountProfiles", {
    societyId: args.societyId,
    accountId,
    origin: "manual",
    institution: args.institution?.trim() || undefined,
    lastFour: args.lastFour?.trim() || undefined,
    openingBalanceCents: args.openingBalanceCents,
    openingDate: args.openingDate,
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
  await ctx.db.insert("activity", {
    societyId: args.societyId,
    actor: await actorName(ctx, args.societyId),
    entityType: "financialAccount",
    action: "bank-account-added",
    summary: `Added ${BANK_ACCOUNT_KIND_LABELS[kind].toLowerCase()} “${name}” (ledger account ${code}).`,
    createdAtISO: nowISO,
  });
  return { accountId, code };
}

/** Rename an account, or change its institution and last four digits. */
export async function updateAccountPortable(
  ctx: PortableMutationCtx,
  args: { id: string; name?: string; institution?: string; lastFour?: string; paidByName?: string },
) {
  const account = await requireMoneyAccount(ctx, args.id);
  if (args.paidByName !== undefined) {
    const paidByName = args.paidByName.trim();
    if (paidByName.length > 120) throw new Error("Keep the name under 120 characters.");
    await upsertProfile(ctx, account, { paidByName: paidByName || undefined });
  }
  if (args.name !== undefined) {
    const name = args.name.trim();
    if (!name) throw new Error("Name the account.");
    if (name.length > 120) throw new Error("Keep the name under 120 characters.");
    await ctx.db.patch(account._id, { name });
  }
  if (args.lastFour !== undefined && args.lastFour.trim() && !/^\d{4}$/.test(args.lastFour.trim())) {
    throw new Error("Enter the last four digits of the account number.");
  }
  if (args.institution !== undefined || args.lastFour !== undefined) {
    await upsertProfile(ctx, account, {
      ...(args.institution !== undefined ? { institution: args.institution.trim() || undefined } : {}),
      ...(args.lastFour !== undefined ? { lastFour: args.lastFour.trim() || undefined } : {}),
    });
  }
  return args.id;
}

/**
 * Link an account to its ledger account: an existing chart account (bank,
 * credit, asset or liability), or a new chart code on the account itself.
 * `unlink` returns an account with its own code to being its own ledger account.
 * A linked account's transactions post their cash side to the ledger account
 * from then on (entries already posted move when they are next re-posted).
 * A ledger account serves one feed, and links don't chain.
 */
export async function linkLedgerAccountPortable(
  ctx: PortableMutationCtx,
  args: { id: string; ledgerAccountId?: string; createLedgerAccount?: boolean; unlink?: boolean },
) {
  const account = await requireMoneyAccount(ctx, args.id);
  if (args.createLedgerAccount) {
    if (account.code) throw new Error(`This account is already ledger account ${account.code}.`);
    const existing = await ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", account.societyId)).collect();
    const code = nextLedgerCode(existing.map((row) => row.code), bankAccountKind(account));
    await ctx.db.patch(account._id, { code });
    await upsertProfile(ctx, account, { ledgerAccountId: undefined });
    return { code };
  }
  if (args.unlink) {
    await upsertProfile(ctx, account, { ledgerAccountId: undefined });
    return { code: account.code };
  }
  if (!args.ledgerAccountId) throw new Error("Choose a ledger account.");
  if (String(args.ledgerAccountId) === String(account._id)) throw new Error("Choose a different ledger account.");
  const ledger = await getOwned<AccountRow>(ctx, "financialAccounts", args.ledgerAccountId, account.societyId);
  if (!ledger.code || !LEDGER_LINK_TYPES.has(String(ledger.accountType).toLowerCase())) {
    throw new Error("Link to a bank, credit, asset or liability account in the chart of accounts.");
  }
  if ((ledger.currency ?? "CAD") !== (account.currency ?? "CAD")) throw new Error("The ledger account must use the same currency.");
  // One feed per ledger account, and no chains: postings resolve one link only.
  const profiles = await ctx.db.query<ProfileRow>("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", account.societyId)).collect();
  const accountName = async (id: string) => String((await ctx.db.get<AccountRow>(id, "financialAccounts"))?.name ?? "another account");
  const sharing = profiles.find((row) => String(row.accountId) !== String(account._id) && String(row.ledgerAccountId ?? "") === String(ledger._id));
  if (sharing) throw new Error(`${ledgerLabel(ledger)} is already the ledger account for ${await accountName(String(sharing.accountId))}. Unlink it there first.`);
  if (profiles.some((row) => String(row.accountId) === String(ledger._id) && row.ledgerAccountId)) {
    throw new Error(`${ledgerLabel(ledger)} is itself linked to another ledger account. Choose the account it posts to.`);
  }
  const linkedHere = profiles.find((row) => String(row.ledgerAccountId ?? "") === String(account._id));
  if (linkedHere) throw new Error(`${await accountName(String(linkedHere.accountId))} posts to this account. Unlink it there first.`);
  await upsertProfile(ctx, account, { ledgerAccountId: String(ledger._id) });
  return { code: ledger.code };
}

/** Archive (hide from the Accounts page and pickers) or restore an account. Its history stays. */
export async function setArchivedPortable(ctx: PortableMutationCtx, { id, archived }: { id: string; archived: boolean }) {
  const account = await requireMoneyAccount(ctx, id);
  if (!archived && account.mergedIntoAccountId) throw new Error("This account was merged into another one. Undo the merge to bring it back.");
  const profile = await profileFor(ctx, id);
  if (Boolean(profile?.archivedAtISO) === archived) return id;
  const name = await actorName(ctx, account.societyId);
  if (archived) {
    const periods = await ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", id)).collect();
    if (periods.some((row) => row.status === "in_progress")) throw new Error("Finish or discard the open reconciliation for this account first.");
  }
  await upsertProfile(ctx, account, archived ? { archivedAtISO: new Date().toISOString(), archivedByName: name } : { archivedAtISO: undefined, archivedByName: undefined }, profile);
  await ctx.db.insert("activity", {
    societyId: account.societyId,
    actor: name,
    entityType: "financialAccount",
    action: archived ? "bank-account-archived" : "bank-account-restored",
    summary: `${archived ? "Archived" : "Restored"} account “${account.name}”.`,
    createdAtISO: new Date().toISOString(),
  });
  return id;
}

/* ------------------------------------------------------------------ */
/* Side panel: one account's bank lines                                */
/* ------------------------------------------------------------------ */

type LineRow = TxnRow & {
  description?: string;
  counterparty?: string;
  category?: string;
  status?: string;
  reconciledAtISO?: string;
  receiptDocumentId?: string;
  matchedKind?: string;
};

/** The most lines one account's panel reads; beyond it the panel points to Transactions. */
const ACCOUNT_LINES_BOUND = 5000;

/**
 * One account's bank lines for its side panel, newest first, a page at a
 * time (`offset`, `limit` up to 200). Lines a merge brought in name the
 * account they came from.
 */
export async function accountTransactionsPortable(ctx: PortableQueryCtx, args: { id: string; offset?: number; limit?: number }) {
  const account = await ctx.db.get<AccountRow>(args.id, "financialAccounts");
  if (!account || typeof account.societyId !== "string") throw new Error("financialAccounts not found.");
  await requireSocietyMembership(ctx, account.societyId);
  const read = await ctx.db.query<LineRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", args.id)).take(ACCOUNT_LINES_BOUND + 1);
  const truncated = read.length > ACCOUNT_LINES_BOUND;
  const lines = read
    .filter((line) => line.societyId === account.societyId)
    .slice(0, ACCOUNT_LINES_BOUND)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b._creationTime ?? 0) - Number(a._creationTime ?? 0) || String(b._id).localeCompare(String(a._id)));
  const offset = Math.max(0, Math.floor(Number(args.offset ?? 0)) || 0);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(args.limit ?? 50)) || 50));
  const page = lines.slice(offset, offset + limit);
  const fromIds = [...new Set(page.map((line) => String(line.mergedFromAccountId ?? "")).filter(Boolean))];
  const fromNames = new Map<string, string>();
  for (const id of fromIds) fromNames.set(id, String((await ctx.db.get<AccountRow>(id, "financialAccounts"))?.name ?? "another account"));
  return {
    accountId: String(account._id),
    total: lines.length,
    truncated,
    offset,
    nextOffset: offset + limit < lines.length ? offset + limit : null,
    moneyInCents: lines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0),
    moneyOutCents: lines.reduce((sum, line) => sum + Math.min(0, line.amountCents), 0),
    rows: page.map((line) => ({
      _id: String(line._id),
      date: line.date,
      description: line.description ?? "",
      counterparty: line.counterparty,
      category: line.category,
      amountCents: line.amountCents,
      reconciled: Boolean(line.reconciledAtISO),
      hasReceipt: Boolean(line.receiptDocumentId),
      matchedKind: line.matchedKind,
      mergedFromName: line.mergedFromAccountId ? fromNames.get(String(line.mergedFromAccountId)) : undefined,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Group under another account                                         */
/* ------------------------------------------------------------------ */

/** Put accounts, including bank accounts and cards, in a named Accounts page group. */
export async function setGroupPortable(ctx: PortableMutationCtx, args: { societyId: string; accountIds: string[]; groupName: string | null }) {
  const { societyId, groupName } = args;
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const ids = [...new Set(args.accountIds)];
  if (!ids.length || ids.length > 100) throw new Error("Select between 1 and 100 accounts.");
  const name = groupName?.trim().replace(/\s+/g, " ");
  if (groupName !== null && (!name || name.length > 80)) throw new Error("Enter a group name between 1 and 80 characters.");

  const accounts = await Promise.all(ids.map(async (id) => {
    const account = await getOwned<AccountRow>(ctx, "financialAccounts", id, societyId);
    if (!isMoneyAccount(account)) throw new Error("Only bank, credit card, cash, and payment accounts can join an account group.");
    const profile = await profileFor(ctx, id);
    if (profile?.archivedAtISO || account.mergedIntoAccountId) throw new Error(`${account.name} is archived or merged.`);
    return { account, profile };
  }));
  const changed = accounts.filter(({ profile }) => profile?.groupName !== name);
  if (!changed.length) return null;

  await Promise.all(changed.map(({ account, profile }) => upsertProfile(ctx, account, { groupName: name }, profile)));
  const count = changed.length === 1 ? "1 account" : `${changed.length} accounts`;
  await ctx.db.insert("activity", {
    societyId,
    actor: await actorName(ctx, societyId),
    entityType: "financialAccount",
    action: name ? "bank-account-grouped" : "bank-account-ungrouped",
    summary: name ? `Grouped ${count} under “${name}”.` : `Removed ${count} from their account groups.`,
    createdAtISO: new Date().toISOString(),
  });
  return null;
}

/**
 * Put a money account under another one as a sub-account (TD Bank BIA under
 * TD Bank CPP, say), or back on its own when `parentAccountId` is omitted.
 * The accounts stay separate; statements roll the sub-account into its
 * parent. Same rules as the chart of accounts: same statement section and
 * currency, no cycles, at most three levels.
 */
export async function setParentPortable(ctx: PortableMutationCtx, args: { id: string; parentAccountId?: string }) {
  const account = await requireMoneyAccount(ctx, args.id);
  if (account.mergedIntoAccountId) throw new Error("This account was merged into another one.");
  if (args.parentAccountId) {
    const parent = await getOwned<AccountRow>(ctx, "financialAccounts", args.parentAccountId, account.societyId);
    if (!isMoneyAccount(parent)) throw new Error("Choose a bank, credit card or cash account to group under.");
    if (parent.mergedIntoAccountId) throw new Error(`${parent.name} was merged into another account.`);
  }
  const accounts = await ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", account.societyId)).collect();
  const error = accountParentError(
    accounts.map((row) => ({ _id: String(row._id), code: row.code ?? null, name: row.name, accountType: row.accountType, currency: row.currency ?? null, parentAccountId: row.parentAccountId ? String(row.parentAccountId) : null })),
    String(account._id),
    args.parentAccountId ? String(args.parentAccountId) : null,
  );
  if (error) throw new Error(error);
  await ctx.db.patch(account._id, { parentAccountId: args.parentAccountId || undefined });
  const parentName = args.parentAccountId ? accounts.find((row) => String(row._id) === String(args.parentAccountId))?.name : undefined;
  await ctx.db.insert("activity", {
    societyId: account.societyId,
    actor: await actorName(ctx, account.societyId),
    entityType: "financialAccount",
    action: parentName ? "bank-account-grouped" : "bank-account-ungrouped",
    summary: parentName ? `Grouped “${account.name}” under “${parentName}”.` : `Moved “${account.name}” back to the top level.`,
    createdAtISO: new Date().toISOString(),
  });
  return String(account._id);
}

/* ------------------------------------------------------------------ */
/* Merge duplicate accounts                                            */
/* ------------------------------------------------------------------ */

/**
 * References a merge repoints from the merged-away account to the survivor,
 * each recorded in bankAccountMerges.moves. Bank lines move separately (they
 * carry mergedFromAccountId). Anything else that still names the old account
 * (a bill payment's cash account, an invoice deposit) keeps working: the
 * account stays as a tombstone and posting resolves it to the survivor
 * (cashLedgerAccountId).
 */
const MERGE_INDEXED_REFERENCES = [
  { table: "journalLines", field: "accountId" },
  { table: "reconciliationPeriods", field: "accountId" },
  { table: "reconciliationRuns", field: "financialAccountId" },
  { table: "accountingAccountMappings", field: "financialAccountId" },
] as const;
const MERGE_SOCIETY_REFERENCES = [
  { table: "financialAccounts", field: "parentAccountId" },
  { table: "bankAccountProfiles", field: "ledgerAccountId" },
  { table: "corporateCards", field: "financialAccountId" },
] as const;

type MergeContext = {
  source: AccountRow;
  target: AccountRow;
  sourceProfile: ProfileRow | null;
  sourceLines: TxnRow[];
  targetLines: TxnRow[];
  journalLines: PortableDoc[];
  sourcePeriods: PortableDoc[];
  children: AccountRow[];
  error: string | null;
};

/** The merge's refusals and the two accounts, without reading their lines (the merge itself reads them in steps). */
async function loadMergeChecks(ctx: PortableQueryCtx, sourceId: string, targetId: string) {
  return loadMerge(ctx, sourceId, targetId, false);
}

async function loadMerge(ctx: PortableQueryCtx, sourceId: string, targetId: string, withLines = true): Promise<MergeContext> {
  const source = await ctx.db.get<AccountRow>(sourceId, "financialAccounts");
  if (!source || typeof source.societyId !== "string") throw new Error("financialAccounts not found.");
  await requireSocietyMembership(ctx, source.societyId);
  const target = await getOwned<AccountRow>(ctx, "financialAccounts", targetId, source.societyId);
  const [sourceProfile, targetProfile, sourceLines, targetLines, journalLines, sourcePeriods, targetPeriods, accounts, mergesIn] = await Promise.all([
    profileFor(ctx, String(source._id)),
    profileFor(ctx, String(target._id)),
    withLines ? ctx.db.query<TxnRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", source._id)).collect() : Promise.resolve([] as TxnRow[]),
    withLines ? ctx.db.query<TxnRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", target._id)).collect() : Promise.resolve([] as TxnRow[]),
    withLines ? ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", source._id)).collect() : Promise.resolve([] as PortableDoc[]),
    ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", source._id)).collect(),
    ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", target._id)).collect(),
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", source.societyId)).collect(),
    ctx.db.query<MergeRow>("bankAccountMerges").withIndex("by_survivor", (q) => q.eq("survivorId", source._id)).collect(),
  ]);
  const children = accounts.filter((row) => String(row.parentAccountId ?? "") === String(source._id));
  const blockers = (): string | null => {
    const basic = bankAccountMergeError(source, target);
    if (basic) return basic;
    if (mergesIn.some((row) => row.status === "applied" || row.status === "applying")) {
      return `Other accounts were already merged into ${source.name}. Merge ${target.name} into ${source.name} instead, or undo those merges first.`;
    }
    if (String(target.parentAccountId ?? "") === String(source._id)) {
      return `${target.name} sits under ${source.name}. Move it back to the top level first, or merge the other way.`;
    }
    if ([...sourcePeriods, ...targetPeriods].some((row) => row.status === "in_progress")) {
      return "Finish or discard the open reconciliation on these accounts first.";
    }
    if (sourcePeriods.length && targetPeriods.length) {
      return `Both accounts have reconciled statements, and statements can't be combined. Archive ${source.name} instead, or remove one account's statements first.`;
    }
    const sourceLedger = sourceProfile?.ledgerAccountId ? String(sourceProfile.ledgerAccountId) : null;
    const targetLedger = targetProfile?.ledgerAccountId ? String(targetProfile.ledgerAccountId) : String(target._id);
    if (sourceLedger && sourceLedger !== targetLedger) {
      return `${source.name} posts to a different ledger account than ${target.name}. Link both to the same ledger account, or unlink ${source.name}, before merging.`;
    }
    return null;
  };
  return { source, target, sourceProfile, sourceLines, targetLines, journalLines, sourcePeriods, children, error: blockers() };
}

/** Lines on both accounts with the same date and amount: probably the same bank line from two sources. */
export function likelyDuplicateCount(sourceLines: ReadonlyArray<{ date: string; amountCents: number }>, targetLines: ReadonlyArray<{ date: string; amountCents: number }>): number {
  const remaining = new Map<string, number>();
  for (const line of targetLines) {
    const key = `${line.date}|${line.amountCents}`;
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let count = 0;
  for (const line of sourceLines) {
    const key = `${line.date}|${line.amountCents}`;
    const left = remaining.get(key) ?? 0;
    if (left > 0) {
      count++;
      remaining.set(key, left - 1);
    }
  }
  return count;
}

/** What merging `sourceId` into `targetId` would move, and why it can't happen when it can't. */
export async function mergePreviewPortable(ctx: PortableQueryCtx, args: { sourceId: string; targetId: string }) {
  const merge = await loadMerge(ctx, args.sourceId, args.targetId);
  const dates = merge.sourceLines.map((line) => line.date).sort();
  return {
    error: merge.error,
    sourceName: merge.source.name,
    targetName: merge.target.name,
    transactionCount: merge.sourceLines.length,
    journalLineCount: merge.journalLines.length,
    statementCount: merge.sourcePeriods.length,
    subAccountCount: merge.children.length,
    likelyDuplicates: likelyDuplicateCount(merge.sourceLines, merge.targetLines),
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
  };
}

async function journalEntryDates(ctx: PortableQueryCtx, lines: PortableDoc[]): Promise<string[]> {
  const dates: string[] = [];
  for (const id of new Set(lines.map((line) => String(line.journalEntryId ?? "")).filter(Boolean))) {
    const entry = await ctx.db.get(id, "journalEntries");
    if (entry?.date) dates.push(String(entry.date));
  }
  return dates;
}

/** Lines moved per step of a merge or its undo (each journal line also adjusts its stored balance). */
export const MERGE_PAGE = 250;
/** Steps one call runs on the local runtimes (no per-transaction limits there). */
const MERGE_LOCAL_STEPS = 100_000;
/** A server merge not heard from for this long may be resumed from the screen. */
export const MERGE_STALE_MS = 90_000;

type MergeMoveRow = PortableDoc & { mergeId: string; societyId: string; table: string; recordId: string; field: string; previous: string | null; restoredAtISO?: string; skipped?: boolean };
type MergeJob = MergeRow & { stage?: string; step?: number; driver?: string; heartbeatAtISO?: string; moveCount?: number; movesStored?: string; cursor?: string; error?: string; restoredCount?: number; skippedCount?: number; undoTransactionCount?: number };

function mergeDriver(ctx: PortableQueryCtx) {
  return ctx.principal.runtime === "convex-hosted" ? "server" : "client";
}

/** The earliest date among these journal lines' entries (read once each), for the books lock. */
async function earliestEntryDate(ctx: PortableQueryCtx, lines: readonly PortableDoc[]) {
  const dates = await journalEntryDates(ctx, [...lines]);
  return dates.sort()[0];
}

/**
 * Merge one money account into another: the same real account that arrived
 * twice (from Wave and from a bank download, say). Its bank lines, posted
 * journal lines, statements, sub-accounts and links move to the survivor; the
 * merged-away account stays as an archived tombstone pointing at the
 * survivor, so a later Wave or bank import of it lands on the survivor
 * instead of bringing it back. The survivor keeps its own name and balance.
 * Refuses different kinds (a bank account and a credit card), different
 * currencies, closed books, and statement histories on both. Undo with
 * undoMergePortable.
 *
 * The move runs in steps of MERGE_PAGE lines (a main account can have
 * thousands): first every journal line's date is checked against the close
 * date, then bank lines, journal lines and the other links move, each journal
 * line recorded in bankAccountMergeMoves for Undo, and last the old account
 * becomes the tombstone. Hosted Convex continues with the scheduler
 * (convex/bankAccounts.ts); the local runtimes run every step in this call.
 */
export async function mergeAccountsPortable(ctx: PortableMutationCtx, args: { sourceId: string; targetId: string }) {
  const source = await requireMoneyAccount(ctx, args.sourceId);
  await requireMoneyAccount(ctx, args.targetId);
  const merge = await loadMergeChecks(ctx, String(source._id), args.targetId);
  if (merge.error) throw new Error(merge.error);
  const running = await ctx.db.query<MergeJob>("bankAccountMerges").withIndex("by_source", (q) => q.eq("sourceId", String(source._id))).collect();
  if (running.some((row) => row.status === "applying" || row.status === "undoing")) throw new Error(`${source.name} is already being merged or unmerged. Wait for it to finish.`);
  const { target, sourceProfile } = merge;
  // Bank lines: the earliest date is enough for the close date (one index read).
  const firstLine = await takeInIndexOrder(ctx, () => ctx.db.query<TxnRow>("financialTransactions").withIndex("by_account_date", (q) => q.eq("accountId", String(source._id))), ["date"], "asc", 1);
  await assertBooksOpen(ctx, source.societyId, firstLine.map((line) => line.date), "changed");
  const actor = await actorName(ctx, source.societyId);
  const nowISO = new Date().toISOString();
  const sourceBefore: MergeSourceBefore = {
    balanceCents: Number(source.balanceCents ?? 0),
    parentAccountId: source.parentAccountId ? String(source.parentAccountId) : null,
    profileId: sourceProfile ? String(sourceProfile._id) : null,
    archivedAtISO: sourceProfile?.archivedAtISO ?? null,
    archivedByName: sourceProfile?.archivedByName ?? null,
  };
  const mergeId = await ctx.db.insert("bankAccountMerges", {
    societyId: source.societyId,
    survivorId: String(target._id),
    sourceId: String(source._id),
    survivorName: target.name,
    sourceName: source.name,
    sourceBefore,
    moves: [],
    movesStored: "table",
    moveCount: 0,
    transactionCount: 0,
    status: "applying",
    stage: "check",
    step: 0,
    driver: mergeDriver(ctx),
    heartbeatAtISO: nowISO,
    createdAtISO: nowISO,
    createdByName: actor,
  });
  return runMergeSteps(ctx, String(mergeId));
}

/**
 * Undo a merge: the merged-away account comes back with its lines (including
 * any a later import routed to the survivor), statements, sub-accounts and
 * links. A reference changed since the merge stays where it is. Runs in steps
 * like the merge.
 */
export async function undoMergePortable(ctx: PortableMutationCtx, args: { mergeId: string }) {
  const row = await ctx.db.get<MergeJob>(args.mergeId, "bankAccountMerges");
  if (!row || typeof row.societyId !== "string") throw new Error("bankAccountMerges not found.");
  await requirePermissionPortable(ctx, row.societyId, "financials:write");
  if (row.status === "applying") throw new Error("This merge is still running. Wait for it to finish, then undo it.");
  if (row.status !== "applied") throw new Error("This merge was already undone.");
  await getOwned<AccountRow>(ctx, "financialAccounts", row.sourceId, row.societyId);
  const survivor = await getOwned<AccountRow>(ctx, "financialAccounts", row.survivorId, row.societyId);
  if (survivor.mergedIntoAccountId) throw new Error(`${survivor.name} was itself merged into another account. Undo that merge first.`);
  const firstLine = await ctx.db.query<TxnRow>("financialTransactions").withIndex("by_merged_from", (q) => q.eq("mergedFromAccountId", row.sourceId)).take(MERGE_PAGE);
  await assertBooksOpen(ctx, row.societyId, firstLine.filter((line) => String(line.accountId) === String(row.survivorId)).map((line) => line.date), "changed");
  await ctx.db.patch(args.mergeId, { status: "undoing", stage: "check", step: (row.step ?? 0) + 1, cursor: undefined, driver: mergeDriver(ctx), heartbeatAtISO: new Date().toISOString(), restoredCount: 0, skippedCount: 0, undoTransactionCount: 0, error: undefined });
  return runMergeSteps(ctx, args.mergeId);
}

/** Continue a merge or undo: the local runtimes' driver, and "Resume" for a server one that stopped. */
export async function continueMergePortable(ctx: PortableMutationCtx, args: { mergeId: string }) {
  const row = await ctx.db.get<MergeJob>(args.mergeId, "bankAccountMerges");
  if (!row || typeof row.societyId !== "string") throw new Error("bankAccountMerges not found.");
  await requirePermissionPortable(ctx, row.societyId, "financials:write");
  if (row.status !== "applying" && row.status !== "undoing") return mergeResult(row, false);
  if (row.driver === "server" && Date.now() - Date.parse(row.heartbeatAtISO ?? "") < MERGE_STALE_MS) return mergeResult(row, true);
  return runMergeSteps(ctx, args.mergeId);
}

function mergeResult(row: MergeJob, more: boolean) {
  const undoing = row.status === "undoing" || row.status === "undone";
  return {
    mergeId: String(row._id),
    status: row.status,
    done: row.status === "applied" || row.status === "undone",
    more,
    step: row.step ?? 0,
    error: row.error,
    transactionCount: undoing ? row.undoTransactionCount ?? 0 : row.transactionCount,
    moved: row.moveCount ?? row.moves.length,
    restored: row.restoredCount ?? 0,
    skipped: row.skippedCount ?? 0,
  };
}

/**
 * Run the next step (on the local runtimes, every step). A refusal while a
 * person waits (closed books) is thrown, so nothing of the call is kept; a
 * scheduled step (`expectedStep` set) records it on the merge instead.
 */
export async function runMergeSteps(ctx: PortableMutationCtx, mergeId: string, expectedStep?: number) {
  const limit = mergeDriver(ctx) === "client" ? MERGE_LOCAL_STEPS : 1;
  let result = await runMergeStep(ctx, mergeId, expectedStep);
  for (let steps = 1; result.more && steps < limit; steps++) result = await runMergeStep(ctx, mergeId);
  if (result.error && expectedStep === undefined) throw new Error(result.error);
  return result;
}

async function runMergeStep(ctx: PortableMutationCtx, mergeId: string, expectedStep?: number) {
  const row = await ctx.db.get<MergeJob>(mergeId, "bankAccountMerges");
  if (!row) throw new Error("bankAccountMerges not found.");
  const active = row.status === "applying" || row.status === "undoing";
  if (!active || (expectedStep !== undefined && (row.step ?? 0) !== expectedStep)) return mergeResult(row, false);
  let patch: Partial<MergeJob>;
  try {
    patch = row.status === "applying" ? await mergeStep(ctx, row) : await undoStep(ctx, row);
  } catch (error) {
    // Closed books found while checking: nothing has moved, so the merge (or undo) simply doesn't happen.
    // A failure after that leaves the job where it was, to resume; what moved stays recorded for Undo.
    const message = error instanceof Error ? error.message : "The merge stopped.";
    if (row.stage === "check") patch = row.status === "applying" ? { status: "blocked", error: message } : { status: "applied", stage: undefined, cursor: undefined, error: message };
    else patch = { error: message };
  }
  const next = { ...row, ...patch, step: (row.step ?? 0) + 1, heartbeatAtISO: new Date().toISOString() } as MergeJob;
  await ctx.db.patch(mergeId, { ...patch, step: next.step, heartbeatAtISO: next.heartbeatAtISO });
  return mergeResult(next, !patch.error && (next.status === "applying" || next.status === "undoing"));
}

async function mergeStep(ctx: PortableMutationCtx, row: MergeJob): Promise<Partial<MergeJob>> {
  const sourceId = String(row.sourceId);
  const targetId = String(row.survivorId);
  if (row.stage === "check") {
    // Every journal line's entry date against the close date, before anything moves.
    const page = await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", sourceId)).paginate({ numItems: MERGE_PAGE, cursor: row.cursor ?? null });
    const earliest = await earliestEntryDate(ctx, page.page);
    if (earliest) await assertBooksOpen(ctx, row.societyId, [earliest], "changed");
    return page.isDone ? { stage: "bank", cursor: undefined } : { cursor: page.continueCursor };
  }
  if (row.stage === "bank") {
    // Moved lines leave the range, so each step takes the next ones from the start.
    const lines = await ctx.db.query<TxnRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", sourceId)).take(MERGE_PAGE);
    for (const line of lines) await ctx.db.patch(line._id, { accountId: targetId, mergedFromAccountId: sourceId });
    const transactionCount = row.transactionCount + lines.length;
    return lines.length < MERGE_PAGE ? { transactionCount, stage: "journal" } : { transactionCount };
  }
  if (row.stage === "journal") {
    const lines = await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", sourceId)).take(MERGE_PAGE);
    const nowISO = new Date().toISOString();
    let moved = 0;
    for (const line of lines) {
      if (line.societyId !== undefined && line.societyId !== row.societyId) continue;
      await ctx.db.patch(String(line._id), { accountId: targetId });
      await ctx.db.insert("bankAccountMergeMoves", { societyId: row.societyId, mergeId: String(row._id), table: "journalLines", recordId: String(line._id), field: "accountId", previous: sourceId, createdAtISO: nowISO });
      moved += 1;
    }
    const moveCount = (row.moveCount ?? 0) + moved;
    return lines.length < MERGE_PAGE ? { moveCount, stage: "references" } : { moveCount };
  }
  if (row.stage === "references") {
    // The other links are few (statements, runs, mappings, sub-accounts, profiles, cards).
    const nowISO = new Date().toISOString();
    let moved = 0;
    const record = async (table: string, id: string, field: string) => {
      await ctx.db.patch(id, { [field]: targetId });
      await ctx.db.insert("bankAccountMergeMoves", { societyId: row.societyId, mergeId: String(row._id), table, recordId: id, field, previous: sourceId, createdAtISO: nowISO });
      moved += 1;
    };
    for (const { table, field } of MERGE_INDEXED_REFERENCES) {
      if (table === "journalLines") continue;
      const rows = await ctx.db.query(table).withIndex("by_account", (q) => q.eq(field, sourceId)).collect();
      for (const other of rows) if (other.societyId === undefined || other.societyId === row.societyId) await record(table, String(other._id), field);
    }
    for (const { table, field } of MERGE_SOCIETY_REFERENCES) {
      const rows = await ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", row.societyId)).collect();
      for (const other of rows) if (String(other[field] ?? "") === sourceId && String(other._id) !== targetId) await record(table, String(other._id), field);
    }
    return { moveCount: (row.moveCount ?? 0) + moved, stage: "finish" };
  }
  // finish: the tombstone, no balance of its own (the survivor carries the money), out of the lists.
  const source = await getOwned<AccountRow>(ctx, "financialAccounts", sourceId, row.societyId);
  await ctx.db.patch(sourceId, { mergedIntoAccountId: targetId, balanceCents: 0, parentAccountId: undefined });
  await upsertProfile(ctx, source, { archivedAtISO: new Date().toISOString(), archivedByName: row.createdByName });
  await ctx.db.insert("activity", {
    societyId: row.societyId,
    actor: row.createdByName,
    entityType: "financialAccount",
    action: "bank-account-merged",
    summary: `Merged account “${row.sourceName}” into “${row.survivorName}” (${row.transactionCount} transaction${row.transactionCount === 1 ? "" : "s"} moved).`,
    createdAtISO: new Date().toISOString(),
  });
  return { status: "applied", stage: undefined, cursor: undefined };
}

async function undoStep(ctx: PortableMutationCtx, row: MergeJob): Promise<Partial<MergeJob>> {
  const sourceId = String(row.sourceId);
  const survivorId = String(row.survivorId);
  if (row.stage === "check") {
    // The journal lines that move back: their dates against the close date first.
    if (row.movesStored !== "table") {
      const lines = (await Promise.all(row.moves.filter((move) => move.table === "journalLines").map((move) => ctx.db.get(move.id, "journalLines")))).filter((line): line is PortableDoc => Boolean(line && String(line.accountId) === survivorId));
      const earliest = await earliestEntryDate(ctx, lines);
      if (earliest) await assertBooksOpen(ctx, row.societyId, [earliest], "changed");
      return { stage: "bank", cursor: undefined };
    }
    const page = await ctx.db.query<MergeMoveRow>("bankAccountMergeMoves").withIndex("by_merge", (q) => q.eq("mergeId", String(row._id))).paginate({ numItems: MERGE_PAGE, cursor: row.cursor ?? null });
    const lines = (await Promise.all(page.page.filter((move) => move.table === "journalLines").map((move) => ctx.db.get(move.recordId, "journalLines")))).filter((line): line is PortableDoc => Boolean(line && String(line.accountId) === survivorId));
    const earliest = await earliestEntryDate(ctx, lines);
    if (earliest) await assertBooksOpen(ctx, row.societyId, [earliest], "changed");
    return page.isDone ? { stage: "bank", cursor: undefined } : { cursor: page.continueCursor };
  }
  if (row.stage === "bank") {
    const lines = (await ctx.db.query<TxnRow>("financialTransactions").withIndex("by_merged_from", (q) => q.eq("mergedFromAccountId", sourceId)).take(MERGE_PAGE));
    await assertBooksOpen(ctx, row.societyId, lines.map((line) => line.date), "changed");
    for (const line of lines) await ctx.db.patch(line._id, { accountId: sourceId, mergedFromAccountId: undefined });
    const undoTransactionCount = (row.undoTransactionCount ?? 0) + lines.length;
    return lines.length < MERGE_PAGE ? { undoTransactionCount, stage: "moves", cursor: undefined } : { undoTransactionCount };
  }
  if (row.stage === "moves") {
    let restored = row.restoredCount ?? 0;
    let skipped = row.skippedCount ?? 0;
    const restore = async (table: string, id: string, field: string, previous: string | null) => {
      const current = await ctx.db.get(id, table);
      if (!current || String(current[field] ?? "") !== survivorId) {
        skipped += 1;
        return;
      }
      await ctx.db.patch(id, { [field]: previous ?? undefined });
      restored += 1;
    };
    if (row.movesStored !== "table") {
      for (const move of row.moves) await restore(move.table, move.id, move.field, move.previous);
      return { restoredCount: restored, skippedCount: skipped, stage: "finish", cursor: undefined };
    }
    const page = await ctx.db.query<MergeMoveRow>("bankAccountMergeMoves").withIndex("by_merge", (q) => q.eq("mergeId", String(row._id))).paginate({ numItems: MERGE_PAGE, cursor: row.cursor ?? null });
    for (const move of page.page) await restore(move.table, move.recordId, move.field, move.previous);
    const progress = { restoredCount: restored, skippedCount: skipped };
    return page.isDone ? { ...progress, stage: "finish", cursor: undefined } : { ...progress, cursor: page.continueCursor };
  }
  const source = await getOwned<AccountRow>(ctx, "financialAccounts", sourceId, row.societyId);
  const before = row.sourceBefore;
  await ctx.db.patch(sourceId, { mergedIntoAccountId: undefined, balanceCents: before.balanceCents, parentAccountId: before.parentAccountId ?? undefined });
  await upsertProfile(ctx, source, { archivedAtISO: before.archivedAtISO ?? undefined, archivedByName: before.archivedByName ?? undefined });
  const actor = await actorName(ctx, row.societyId);
  const nowISO = new Date().toISOString();
  const lines = row.undoTransactionCount ?? 0;
  const skipped = row.skippedCount ?? 0;
  await ctx.db.insert("activity", {
    societyId: row.societyId,
    actor,
    entityType: "financialAccount",
    action: "bank-account-unmerged",
    summary: `Undid the merge of “${row.sourceName}” into “${row.survivorName}” (${lines} transaction${lines === 1 ? "" : "s"} moved back${skipped ? `; ${skipped} other link${skipped === 1 ? "" : "s"} changed since and left in place` : ""}).`,
    createdAtISO: nowISO,
  });
  return { status: "undone", stage: undefined, undoneAtISO: nowISO, undoneByName: actor };
}
