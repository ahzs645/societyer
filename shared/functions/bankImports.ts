/**
 * PORTABLE FUNCTIONS: importing bank and card statement files (OFX, QFX,
 * QBO and CSV) into a money account, and the per-bank CSV layouts saved for
 * reuse.
 *
 * The file is read in the browser (shared/financeImport/*); these handlers
 * get its lines and run them through the same pipeline as every other bank
 * line: the account resolves to its merge survivor (a tombstone with
 * `financialAccounts.mergedIntoAccountId` sends its lines on, remembering
 * `mergedFromAccountId` so Undo merge moves them back), duplicates are
 * dropped by FITID and by date + amount + description
 * (shared/financeImport/bankImportPlan.ts), nothing dated on or before the
 * books close date is added, payee rename rules and categorisation rules run
 * on each new line, and a completed reconciliation the new lines fall inside
 * is flagged out of balance. Posting to the ledger then happens as for any
 * bank line (Backfill / the transaction panel).
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned } from "./access";
import { requirePermissionPortable } from "./permissions";
import { booksCloseDate } from "./booksLock";
import { flagChangedPeriods } from "./reconciliation";
import { isMoneyAccount } from "../bankAccounts";
import { rulePatchForTransaction } from "../transactionRules";
import { jobView, loadRuleContext, startUndoImportPortable, type JobRow } from "./transactionJobs";
import { loadSuggestionContext, suggestionFor } from "./bankLines";
import { aliasedCounterparty, type PayeeAliasLike } from "../payeeAliases";
import { MAX_STATEMENT_LINES, planStatementImport, type StatementLine, type StatementLineStatus } from "../financeImport/bankImportPlan";
import { cleanBankCsvMapping, validateBankCsvMapping, type BankCsvMapping } from "../financeImport/bankCsv";
import { watchDebits } from "./padWatch";

type AccountRow = PortableDoc & { societyId: string; connectionId: string; name: string; currency?: string; accountType: string; mergedIntoAccountId?: string };
type TxnRow = PortableDoc & { accountId: string; externalId?: string; date: string; amountCents: number; description?: string };
type MappingRow = PortableDoc & { societyId: string; name: string; institution?: string; signature: string; mapping: BankCsvMapping; accountId?: string; lastUsedAtISO?: string; createdAtISO: string; updatedAtISO: string };
type ImportRow = PortableDoc & { societyId: string; accountId: string; fileName: string; fileHash?: string; format: string; createdAtISO: string };
type AliasRow = PortableDoc & PayeeAliasLike;

export type StatementLineInput = StatementLine & { payee?: string; checkNumber?: string; type?: string };

const FORMATS = ["ofx", "qfx", "qbo", "csv", "pdf"] as const;
const MAX_TEXT = 500;

/** The account a line for `account` lands on: itself, or the account it was merged into (a short chain at most). */
export async function mergeSurvivor(ctx: PortableQueryCtx, account: AccountRow): Promise<AccountRow> {
  let current = account;
  for (let hop = 0; hop < 5 && current.mergedIntoAccountId; hop++) {
    const next = await ctx.db.get<AccountRow>(String(current.mergedIntoAccountId), "financialAccounts");
    if (!next || next.societyId !== account.societyId) break;
    current = next;
  }
  return current;
}

async function resolveAccount(ctx: PortableQueryCtx, societyId: string, accountId: string) {
  const requested = await getOwned<AccountRow>(ctx, "financialAccounts", accountId, societyId);
  if (!isMoneyAccount(requested)) throw new Error("Statements import into a bank, credit card or cash account.");
  const account = await mergeSurvivor(ctx, requested);
  return { requested, account, routed: String(account._id) !== String(requested._id) };
}

function cleanLines(lines: ReadonlyArray<StatementLineInput>): StatementLineInput[] {
  if (!Array.isArray(lines)) throw new Error("No lines to import.");
  if (lines.length > MAX_STATEMENT_LINES) throw new Error(`Import at most ${MAX_STATEMENT_LINES.toLocaleString("en-CA")} lines at a time. Download a shorter date range.`);
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : undefined);
  return lines.map((line) => ({
    date: String(line.date ?? ""),
    amountCents: Number(line.amountCents),
    description: text(line.description, MAX_TEXT) || "Bank transaction",
    ...(text(line.fitId, 255) ? { fitId: text(line.fitId, 255) } : {}),
    ...(text(line.reference, 100) ? { reference: text(line.reference, 100) } : {}),
    ...(text(line.payee, 200) ? { payee: text(line.payee, 200) } : {}),
    ...(text(line.checkNumber, 40) ? { checkNumber: text(line.checkNumber, 40) } : {}),
    ...(text(line.type, 40) ? { type: text(line.type, 40) } : {}),
  }));
}

function checkCurrency(account: AccountRow, currency: string | undefined) {
  const fileCurrency = currency?.trim().toUpperCase();
  if (fileCurrency && !/^[A-Z]{3}$/.test(fileCurrency)) throw new Error("The file's currency isn't valid.");
  const accountCurrency = String(account.currency ?? "CAD").toUpperCase();
  if (fileCurrency && fileCurrency !== accountCurrency) {
    throw new Error(`This file is in ${fileCurrency}, but ${account.name} is in ${accountCurrency}. Choose a ${fileCurrency} account.`);
  }
}

async function accountLines(ctx: PortableQueryCtx, accountId: string): Promise<TxnRow[]> {
  return ctx.db.query<TxnRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect();
}

/**
 * What importing these lines into the account would do, line by line: new,
 * already there (same bank id, or same date, amount and description), a
 * possible duplicate, or dated in closed books. Also says where the lines
 * land when the account was merged into another, and whether this file was
 * imported before.
 */
export async function previewStatementPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; accountId: string; lines: StatementLineInput[]; currency?: string; fileHash?: string },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const { requested, account, routed } = await resolveAccount(ctx, args.societyId, args.accountId);
  const lines = cleanLines(args.lines);
  let currencyError: string | null = null;
  try {
    checkCurrency(account, args.currency);
  } catch (error) {
    currencyError = error instanceof Error ? error.message : String(error);
  }
  const [existing, closeDate] = await Promise.all([accountLines(ctx, String(account._id)), booksCloseDate(ctx, args.societyId)]);
  const plan = planStatementImport(String(account._id), existing, lines, { closeDate });
  let previousImport: { fileName: string; createdAtISO: string } | null = null;
  if (args.fileHash) {
    const imports = await ctx.db.query<ImportRow>("bankStatementImports").withIndex("by_account", (q) => q.eq("accountId", String(account._id))).collect();
    const match = imports.filter((row) => row.fileHash === args.fileHash).sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO))[0];
    if (match) previousImport = { fileName: match.fileName, createdAtISO: match.createdAtISO };
  }
  return {
    account: { _id: String(account._id), name: account.name, currency: String(account.currency ?? "CAD") },
    requestedAccount: { _id: String(requested._id), name: requested.name },
    routed,
    currencyError,
    closeDate,
    counts: plan.counts,
    firstDate: plan.firstDate,
    lastDate: plan.lastDate,
    lines: plan.lines.map((line) => ({ index: line.index, status: line.status, ...(line.reason ? { reason: line.reason } : {}) })),
    previousImport,
  };
}

/**
 * Import a statement's lines into a money account (or the account it was
 * merged into). Only new lines are added, plus possible duplicates when
 * `includePossibleDuplicates` is set. Rules and payee renames run on each.
 */
export async function importStatementPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    accountId: string;
    format: string;
    fileName: string;
    fileHash?: string;
    layout?: string;
    currency?: string;
    lines: StatementLineInput[];
    includePossibleDuplicates?: boolean;
    statementBalanceCents?: number;
    statementBalanceDate?: string;
    /** Lines added from this open reconciliation's statement PDF (marks the import as coming from it). */
    reconciliationPeriodId?: string;
  },
) {
  const user = await requirePermissionPortable(ctx, args.societyId, "financials:write");
  if (!FORMATS.includes(args.format as (typeof FORMATS)[number])) throw new Error("Choose an OFX, QFX, QBO or CSV file.");
  if (args.format === "pdf" && !args.reconciliationPeriodId) throw new Error("Add a statement PDF's lines from its reconciliation.");
  const fileName = String(args.fileName ?? "").trim().slice(0, 200) || "statement";
  const { requested, account, routed } = await resolveAccount(ctx, args.societyId, args.accountId);
  checkCurrency(account, args.currency);
  if (args.statementBalanceCents !== undefined && !Number.isSafeInteger(args.statementBalanceCents)) throw new Error("The statement balance isn't valid.");
  if (args.statementBalanceDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(args.statementBalanceDate)) throw new Error("The statement balance date isn't valid.");
  const lines = cleanLines(args.lines);
  const accountId = String(account._id);
  const periodId = args.reconciliationPeriodId ? await statementPeriodFor(ctx, args.societyId, args.reconciliationPeriodId, [String(requested._id), accountId], lines) : undefined;
  const [existing, closeDate, ruleContext, aliases, suggestions] = await Promise.all([
    accountLines(ctx, accountId),
    booksCloseDate(ctx, args.societyId),
    // Rules pointing at a removed account, an archived fund, tag or budget are skipped, as in "Apply rules".
    loadRuleContext(ctx, args.societyId),
    ctx.db.query<AliasRow>("payeeAliases").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    // Learned suggestions for new lines no rule takes.
    loadSuggestionContext(ctx, args.societyId),
  ]);
  const plan = planStatementImport(accountId, existing, lines, { closeDate });
  const nowISO = new Date().toISOString();
  const ruleBatch = `import-${nowISO}`;
  const take = new Set<StatementLineStatus>(args.includePossibleDuplicates ? ["new", "possible_duplicate"] : ["new"]);
  const name = String(user.displayName ?? user.name ?? "Workspace member");
  const userId = String(user._id);
  // The import's record first, so every line it adds carries its id (Undo import finds them by it).
  const importId = await ctx.db.insert("bankStatementImports", {
    societyId: args.societyId,
    accountId,
    ...(routed ? { requestedAccountId: String(requested._id) } : {}),
    format: args.format,
    fileName,
    ...(args.fileHash ? { fileHash: String(args.fileHash).slice(0, 128) } : {}),
    ...(args.layout ? { layout: String(args.layout).slice(0, 60) } : {}),
    ...(periodId ? { reconciliationPeriodId: periodId } : {}),
    inserted: 0,
    duplicates: 0,
    possibleDuplicates: 0,
    closedBooks: 0,
    invalid: 0,
    categorized: 0,
    importedByName: name,
    ...(userId.startsWith("local-workspace-owner:") ? {} : { importedByUserId: userId }),
    createdAtISO: nowISO,
  });
  let inserted = 0;
  let categorized = 0;
  let suggested = 0;
  const ruleUses = new Set<string>();
  const dates: string[] = [];
  for (const entry of plan.lines) {
    if (!take.has(entry.status) || !entry.externalId) continue;
    const line = lines[entry.index];
    const counterparty = line.payee || undefined;
    const base = {
      societyId: args.societyId,
      connectionId: account.connectionId,
      accountId,
      importId: String(importId),
      externalId: entry.externalId,
      date: line.date,
      description: line.description,
      amountCents: line.amountCents,
      status: "posted",
      ...(line.checkNumber ? { method: `Cheque ${line.checkNumber}` } : {}),
      ...(routed ? { mergedFromAccountId: String(requested._id) } : {}),
    };
    const aliased = aliasedCounterparty(aliases, { ...base, counterparty });
    const row = { ...base, ...(aliased ?? counterparty ? { counterparty: aliased ?? counterparty } : {}) };
    const ruled = rulePatchForTransaction(ruleContext.rules, row, nowISO, ruleBatch, ruleContext.skip, ruleContext.options);
    if (ruled) {
      categorized += 1;
      ruleUses.add(ruled.rule._id);
    }
    // A rule always wins; a line no rule takes may get a suggestion from its payee's history.
    const suggestion = ruled ? undefined : suggestionFor(suggestions, row, nowISO);
    if (suggestion) suggested += 1;
    await ctx.db.insert("financialTransactions", { ...row, ...(ruled?.patch ?? {}), ...(suggestion ? { suggestion } : {}) });
    inserted += 1;
    dates.push(line.date);
  }
  // "Last applied" counts imports too.
  for (const ruleId of ruleUses) await ctx.db.patch(ruleId, { lastAppliedAtISO: nowISO });
  // New withdrawals are checked against the vendors' pre-authorized debit agreements.
  if (dates.length) await watchDebits(ctx, args.societyId, { from: [...dates].sort()[0] });
  // A completed reconciliation the new lines fall inside no longer balances: flag it.
  if (dates.length) {
    const periods = await ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect();
    for (const period of periods) {
      if (period.status === "in_progress") continue;
      const covered = dates.find((date) => date >= String(period.startDate) && date <= String(period.endDate));
      if (covered) await flagChangedPeriods(ctx, accountId, covered);
    }
  }
  await ctx.db.patch(String(importId), {
    ...(plan.firstDate ? { firstDate: plan.firstDate } : {}),
    ...(plan.lastDate ? { lastDate: plan.lastDate } : {}),
    inserted,
    duplicates: plan.counts.duplicate,
    possibleDuplicates: args.includePossibleDuplicates ? 0 : plan.counts.possible_duplicate,
    closedBooks: plan.counts.closed_books,
    invalid: plan.counts.invalid,
    categorized,
    ...(args.statementBalanceCents !== undefined ? { statementBalanceCents: args.statementBalanceCents } : {}),
    ...(args.statementBalanceDate ? { statementBalanceDate: args.statementBalanceDate } : {}),
  });
  await ctx.db.insert("activity", {
    societyId: args.societyId,
    actor: name,
    entityType: "financialAccount",
    action: "bank-statement-imported",
    summary: `Imported ${inserted} line${inserted === 1 ? "" : "s"} from ${fileName} into ${account.name}${routed ? ` (merged from ${requested.name})` : ""}.`,
    createdAtISO: nowISO,
  });
  return {
    importId,
    accountId,
    accountName: account.name,
    routed,
    inserted,
    categorized,
    // New lines with a suggested category, and new lines still without a category.
    suggested,
    uncategorized: inserted - categorized,
    duplicates: plan.counts.duplicate,
    possibleDuplicates: args.includePossibleDuplicates ? 0 : plan.counts.possible_duplicate,
    closedBooks: plan.counts.closed_books,
    invalid: plan.counts.invalid,
    firstDate: plan.firstDate,
    lastDate: plan.lastDate,
  };
}

/**
 * The open reconciliation a statement PDF's lines are added to: in this
 * workspace, for this account, still in progress, and every line dated
 * inside its dates. A completed statement is never changed this way.
 */
async function statementPeriodFor(ctx: PortableQueryCtx, societyId: string, periodId: string, accountIds: string[], lines: ReadonlyArray<StatementLineInput>): Promise<string> {
  const period = await getOwned(ctx, "reconciliationPeriods", periodId, societyId);
  if (!accountIds.includes(String(period.accountId))) throw new Error("This reconciliation is for another account.");
  if (period.status !== "in_progress") throw new Error("This reconciliation is completed. Reopen it before adding lines from its statement.");
  const start = String(period.startDate);
  const end = String(period.endDate);
  if (lines.some((line) => line.date < start || line.date > end)) throw new Error("Only lines dated inside this reconciliation's statement dates can be added from its statement.");
  return String(period._id);
}

/** Recent statement imports, newest first (optionally for one account). */
export async function recentImportsPortable(ctx: PortableQueryCtx, args: { societyId: string; accountId?: string; limit?: number }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const rows = args.accountId
    ? await ctx.db.query<ImportRow>("bankStatementImports").withIndex("by_account", (q) => q.eq("accountId", args.accountId)).collect()
    : await ctx.db.query<ImportRow>("bankStatementImports").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  const recent = rows
    .filter((row) => row.societyId === args.societyId)
    .sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO))
    .slice(0, Math.min(Math.max(args.limit ?? 20, 1), 100));
  // The latest Undo import attempt of each (running, blocked with its reasons, or done).
  return Promise.all(recent.map(async ({ _creationTime, ...row }) => {
    const undo = await ctx.db.query<JobRow>("transactionBatchJobs").withIndex("by_import", (q) => q.eq("importId", String(row._id))).order("desc").first();
    return { ...row, ...(undo ? { undoJob: jobView(undo) } : {}) };
  }));
}

/** Undo a statement import: remove every line it added, unless any is held (then nothing is removed). Runs in batches. */
export async function undoImportPortable(ctx: PortableMutationCtx, { importId }: { importId: string }) {
  return startUndoImportPortable(ctx, { importId });
}

/* ------------------------------------------------ saved CSV layouts */

/** The bank CSV layouts saved in this workspace. */
export async function csvMappingsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const rows = await ctx.db.query<MappingRow>("bankCsvMappings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows
    .sort((a, b) => String(b.lastUsedAtISO ?? b.updatedAtISO).localeCompare(String(a.lastUsedAtISO ?? a.updatedAtISO)))
    .map((row) => ({ _id: String(row._id), name: row.name, institution: row.institution, signature: row.signature, mapping: row.mapping, accountId: row.accountId ? String(row.accountId) : undefined, lastUsedAtISO: row.lastUsedAtISO }));
}

/**
 * Save a CSV layout for files with this signature (one per signature: saving
 * again updates it), or mark a saved one as used.
 */
export async function saveCsvMappingPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; name: string; institution?: string; signature: string; mapping: BankCsvMapping; accountId?: string; columnCount?: number },
) {
  const user = await requirePermissionPortable(ctx, args.societyId, "financials:write");
  const name = String(args.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Name this layout, for example “Vancity chequing”.");
  const signature = String(args.signature ?? "").trim();
  if (!/^(header|shape):/.test(signature) || signature.length > 2000) throw new Error("This file's layout can't be saved.");
  const mapping = cleanBankCsvMapping(args.mapping);
  const problems = validateBankCsvMapping(mapping, Math.min(Math.max(Number(args.columnCount ?? 60), 1), 60));
  if (problems.length) throw new Error(problems[0]);
  if (args.accountId) await getOwned(ctx, "financialAccounts", args.accountId, args.societyId);
  const nowISO = new Date().toISOString();
  const existing = (await ctx.db.query<MappingRow>("bankCsvMappings").withIndex("by_society_signature", (q) => q.eq("societyId", args.societyId).eq("signature", signature)).collect())[0];
  const fields = {
    name,
    institution: args.institution?.trim().slice(0, 80) || undefined,
    mapping,
    ...(args.accountId ? { accountId: args.accountId } : {}),
    lastUsedAtISO: nowISO,
    updatedAtISO: nowISO,
  };
  if (existing) {
    await ctx.db.patch(existing._id, fields);
    return String(existing._id);
  }
  const count = (await ctx.db.query("bankCsvMappings").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect()).length;
  if (count >= 100) throw new Error("This workspace has 100 saved layouts. Remove one first.");
  return ctx.db.insert("bankCsvMappings", { societyId: args.societyId, signature, ...fields, createdByName: String(user.displayName ?? user.name ?? ""), createdAtISO: nowISO });
}

/** Forget a saved CSV layout. */
export async function removeCsvMappingPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await ctx.db.get<MappingRow>(id, "bankCsvMappings");
  if (!row) return id;
  await requirePermissionPortable(ctx, row.societyId, "financials:write");
  await ctx.db.delete(id);
  return id;
}
