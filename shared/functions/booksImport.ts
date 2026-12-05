/**
 * PORTABLE FUNCTIONS: importing books from QuickBooks Online, Xero and Wave
 * (chart of accounts, opening balances and journal history).
 *
 * The export is read and previewed in the browser
 * (shared/financeImport/ledgerFile.ts); these handlers then:
 *
 * 1. `start`: refuse anything dated on or before the books close date or in
 *    a closed fiscal period, create the new chart accounts chosen in the
 *    mapping step, remember each mapping (accountingAccountMappings, provider
 *    = the system) for the next import, and open a `booksImports` record.
 * 2. `postEntries` (in batches): post each entry as a journal entry with
 *    source "books_import" and sourceExternalId `<system>:<entry key>`. An
 *    entry already posted under that key is skipped, so importing the same or
 *    an overlapping file again adds nothing twice. Opening balances post as
 *    the "opening_balance" entry, once per workspace. Lines in another
 *    currency are converted with the stored Bank of Canada rate for the date.
 * 3. `finish`, and `undo` (voids what the import posted, a batch at a time).
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireRolePortable } from "./access";
import { requirePermissionPortable } from "./permissions";
import { assertBooksOpen, booksCloseDate } from "./booksLock";
import { assertPeriodOpen, upsertChartAccountPortable } from "./accounting";
import { recordLedgerChange } from "./ledgerChangeLog";
import { quoteFor } from "./exchangeRates";
import { validateBalancedJournalLines } from "../accountingCore";
import { closedBooksError } from "../booksReports";
import { convertCents } from "../exchangeRates";
import { parseDateOnly } from "../dateOnly";
import { MAX_CELL_CHARS } from "../financeImport/tabular";
import { CHART_SECTIONS, type BooksSystem, type ChartSection } from "../financeImport/ledgerFile";

export const BOOKS_IMPORT_SOURCE = "books_import";
const SYSTEMS: readonly BooksSystem[] = ["quickbooks", "xero", "wave"];
export const MAX_ENTRIES_PER_BATCH = 200;
const MAX_MAPPINGS = 2_000;

type AccountRow = PortableDoc & { societyId: string; code?: string; name: string; accountType: string; currency?: string; mergedIntoAccountId?: string };
type EntryRow = PortableDoc & { societyId: string; source: string; sourceExternalId?: string; status: string; date: string; rawJson?: string };
type PeriodRow = PortableDoc & { societyId: string; periodLabel: string; fiscalYear: string; startDate: string; endDate: string; status: string };
type ImportRow = PortableDoc & {
  societyId: string;
  system: string;
  fileName: string;
  status: string;
  entriesPosted: number;
  entriesSkipped: number;
  accountsCreated: number;
  accountsMapped: number;
  convertedLines?: number;
  openingBalancesPosted?: boolean;
  createdAtISO: string;
  updatedAtISO: string;
};
type MappingRow = PortableDoc & { societyId: string; provider: string; externalAccountName: string; externalAccountCode?: string; financialAccountId: string; status: string };

export type BooksMappingInput = {
  sourceKey: string;
  sourceCode?: string;
  accountId?: string;
  create?: { name: string; code?: string; section: string };
};

export type BooksEntryInput = {
  key: string;
  date: string;
  memo: string;
  reference?: string;
  type?: string;
  /** The opening balances entry. */
  opening?: boolean;
  lines: Array<{ accountId: string; side: string; amountCents: number; description?: string; currency?: string }>;
};

function requireSystem(value: string): BooksSystem {
  const system = SYSTEMS.find((entry) => entry === value);
  if (!system) throw new Error("Choose QuickBooks Online, Xero or Wave.");
  return system;
}

async function chartAccounts(ctx: PortableQueryCtx, societyId: string): Promise<AccountRow[]> {
  return ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

async function fiscalPeriods(ctx: PortableQueryCtx, societyId: string): Promise<PeriodRow[]> {
  return ctx.db.query<PeriodRow>("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

function baseCurrency(accounts: AccountRow[]): string {
  const counts = new Map<string, number>();
  for (const account of accounts) if (account.currency) counts.set(account.currency, (counts.get(account.currency) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "CAD";
}

/** Dates the books refuse: on or before the close date, or inside a closed fiscal period. */
function lockedDates(dates: string[], closeDate: string | null, periods: PeriodRow[]) {
  const problems: string[] = [];
  const closed = closedBooksError(closeDate, dates, "imported");
  if (closed) problems.push(closed);
  for (const period of periods) {
    if (period.status === "open") continue;
    const inside = dates.filter((date) => date >= period.startDate && date <= period.endDate).sort();
    if (inside.length) problems.push(`Fiscal period ${period.periodLabel} (${period.startDate} to ${period.endDate}) is ${period.status}, and ${inside.length} entr${inside.length === 1 ? "y is" : "ies are"} dated in it. Reopen it, or import a date range after it.`);
  }
  return problems;
}

/**
 * What the mapping step needs: the chart, mappings saved by an earlier import
 * from this system, the books close date and closed periods, whether opening
 * balances are already posted, and earlier imports.
 */
export async function contextPortable(ctx: PortableQueryCtx, args: { societyId: string; system: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const system = requireSystem(args.system);
  const [accounts, mappings, closeDate, periods, openings, imports] = await Promise.all([
    chartAccounts(ctx, args.societyId),
    ctx.db.query<MappingRow>("accountingAccountMappings").withIndex("by_society_provider", (q) => q.eq("societyId", args.societyId).eq("provider", system)).collect(),
    booksCloseDate(ctx, args.societyId),
    fiscalPeriods(ctx, args.societyId),
    ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", args.societyId).eq("source", "opening_balance")).collect(),
    ctx.db.query<ImportRow>("booksImports").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  const live = accounts.filter((account) => !account.mergedIntoAccountId);
  return {
    chart: live
      .map((account) => ({ _id: String(account._id), ...(account.code ? { code: account.code } : {}), name: account.name, accountType: account.accountType, currency: account.currency ?? "CAD" }))
      .sort((a, b) => String(a.code ?? "~").localeCompare(String(b.code ?? "~")) || a.name.localeCompare(b.name)),
    savedMappings: mappings
      .filter((row) => row.status === "active")
      .map((row) => ({ externalAccountName: row.externalAccountName, ...(row.externalAccountCode ? { externalAccountCode: row.externalAccountCode } : {}), financialAccountId: String(row.financialAccountId) })),
    closeDate,
    closedPeriods: periods.filter((period) => period.status !== "open").map((period) => ({ label: period.periodLabel, startDate: period.startDate, endDate: period.endDate, status: period.status })),
    openingBalancesPosted: openings.some((entry) => entry.status === "posted"),
    baseCurrency: baseCurrency(live),
    imports: imports
      .sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO))
      .slice(0, 20)
      .map(({ _creationTime, ...row }) => row),
  };
}

/** Which of these entry keys were already posted from this system (so the preview can say "already imported"). */
export async function existingKeysPortable(ctx: PortableQueryCtx, args: { societyId: string; system: string; keys: string[] }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const system = requireSystem(args.system);
  if (!Array.isArray(args.keys) || args.keys.length > 30_000) throw new Error("Too many entries to check at once.");
  const entries = await ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", args.societyId).eq("source", BOOKS_IMPORT_SOURCE)).collect();
  const posted = new Set(entries.filter((entry) => entry.status !== "void").map((entry) => String(entry.sourceExternalId ?? "")));
  return args.keys.filter((key) => posted.has(`${system}:${key}`));
}

/**
 * Begin an import: check the dates are open, create and remember the account
 * mapping, and open the import record. Returns the chart account for each
 * source account.
 */
export async function startPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    system: string;
    fileName: string;
    fileHash?: string;
    kind: string;
    dates: string[];
    mappings: BooksMappingInput[];
    actingUserId?: string;
  },
) {
  const { user } = await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Admin" });
  const system = requireSystem(args.system);
  if (args.kind !== "ledger" && args.kind !== "chart") throw new Error("Choose a ledger or chart of accounts file.");
  if (!Array.isArray(args.mappings) || args.mappings.length > MAX_MAPPINGS) throw new Error(`Map at most ${MAX_MAPPINGS.toLocaleString("en-CA")} accounts at once.`);
  if (!Array.isArray(args.dates) || args.dates.length > 30_000 || args.dates.some((date) => !parseDateOnly(date))) throw new Error("The entry dates aren't valid.");
  const dates = [...new Set(args.dates)].sort();
  const [closeDate, periods] = await Promise.all([booksCloseDate(ctx, args.societyId), fiscalPeriods(ctx, args.societyId)]);
  const problems = lockedDates(dates, closeDate, periods);
  if (problems.length) throw new Error(problems[0]);

  const nowISO = new Date().toISOString();
  const existingMappings = await ctx.db.query<MappingRow>("accountingAccountMappings").withIndex("by_society_provider", (q) => q.eq("societyId", args.societyId).eq("provider", system)).collect();
  const accountIds = new Map<string, string>();
  const currency = args.mappings.some((mapping) => mapping.create)
    ? baseCurrency((await chartAccounts(ctx, args.societyId)).filter((account) => !account.mergedIntoAccountId))
    : undefined;
  let accountsCreated = 0;
  for (const mapping of args.mappings) {
    const sourceKey = String(mapping.sourceKey ?? "").trim();
    if (!sourceKey || sourceKey.length > MAX_CELL_CHARS) throw new Error("Each account in the file needs a valid name.");
    if (accountIds.has(sourceKey)) throw new Error(`Map “${sourceKey}” only once.`);
    let accountId: string;
    if (mapping.accountId) {
      const account = await getOwned<AccountRow>(ctx, "financialAccounts", mapping.accountId, args.societyId);
      if (account.mergedIntoAccountId) throw new Error(`${account.name} was merged into another account. Choose that one.`);
      accountId = String(account._id);
    } else if (mapping.create) {
      const section = CHART_SECTIONS.find((entry) => entry === mapping.create?.section) as ChartSection | undefined;
      if (!section) throw new Error(`Choose the type of the new account “${mapping.create.name}”.`);
      accountId = String(
        await upsertChartAccountPortable(ctx, {
          societyId: args.societyId,
          name: String(mapping.create.name ?? "").slice(0, 120),
          ...(mapping.create.code ? { code: mapping.create.code } : {}),
          accountType: section,
          currency,
          actingUserId: args.actingUserId,
        }),
      );
      accountsCreated += 1;
    } else throw new Error(`Choose an account for “${sourceKey}”.`);
    accountIds.set(sourceKey, accountId);
    const code = mapping.sourceCode?.trim().slice(0, 40) || undefined;
    const saved = existingMappings.find((row) => row.externalAccountName === sourceKey);
    if (saved) {
      if (String(saved.financialAccountId) !== accountId || saved.status !== "active") await ctx.db.patch(saved._id, { financialAccountId: accountId, status: "active", confidence: "manual", updatedAtISO: nowISO });
    } else {
      await ctx.db.insert("accountingAccountMappings", {
        societyId: args.societyId,
        provider: system,
        externalAccountName: sourceKey,
        ...(code ? { externalAccountCode: code } : {}),
        financialAccountId: accountId,
        confidence: "manual",
        status: "active",
        notes: "Saved by the books import.",
        createdAtISO: nowISO,
        updatedAtISO: nowISO,
      });
    }
  }
  const importId = await ctx.db.insert("booksImports", {
    societyId: args.societyId,
    system,
    fileName: String(args.fileName ?? "").trim().slice(0, 200) || "export",
    ...(args.fileHash ? { fileHash: String(args.fileHash).slice(0, 128) } : {}),
    kind: args.kind,
    status: args.kind === "chart" ? "completed" : "in_progress",
    ...(dates.length ? { firstDate: dates[0], lastDate: dates[dates.length - 1] } : {}),
    accountsCreated,
    accountsMapped: args.mappings.length,
    entriesPosted: 0,
    entriesSkipped: 0,
    importedByName: String(user?.displayName ?? user?.name ?? "Workspace admin"),
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
  return { importId, accountsCreated, accountMappings: [...accountIds].map(([sourceKey, accountId]) => ({ sourceKey, accountId })) };
}

async function opening(ctx: PortableQueryCtx, societyId: string) {
  const rows = await ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("source", "opening_balance")).collect();
  return rows.some((entry) => entry.status === "posted");
}

async function openingEquityAccount(ctx: PortableMutationCtx, societyId: string, accounts: AccountRow[], actingUserId?: string): Promise<string> {
  const found = accounts.find((account) => account.accountType === "Equity" && /opening bal/i.test(account.name) && !account.mergedIntoAccountId);
  if (found) return String(found._id);
  return String(await upsertChartAccountPortable(ctx, { societyId, name: "Opening balance equity", accountType: "Equity", actingUserId }));
}

/**
 * Post a batch of entries for an import. Already-posted keys are skipped;
 * the batch is refused whole when a date is in closed books or a rate is missing.
 */
export async function postEntriesPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; importId: string; entries: BooksEntryInput[]; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Admin" });
  const record = await getOwned<ImportRow>(ctx, "booksImports", args.importId, args.societyId);
  if (record.status !== "in_progress") throw new Error("This import is finished. Start a new one to post more.");
  const system = requireSystem(record.system);
  if (!Array.isArray(args.entries) || args.entries.length > MAX_ENTRIES_PER_BATCH) throw new Error(`Post at most ${MAX_ENTRIES_PER_BATCH} entries at a time.`);
  const accounts = await chartAccounts(ctx, args.societyId);
  const byId = new Map(accounts.map((account) => [String(account._id), account]));
  const periods = await fiscalPeriods(ctx, args.societyId);
  const closeDate = await booksCloseDate(ctx, args.societyId);
  for (const entry of args.entries) {
    if (!parseDateOnly(entry.date)) throw new Error("Each entry needs a date.");
  }
  const problems = lockedDates(args.entries.map((entry) => entry.date), closeDate, periods);
  if (problems.length) throw new Error(problems[0]);
  const createdByUserId = await principalUserId(ctx, args.societyId);
  const nowISO = new Date().toISOString();
  let posted = 0;
  let skipped = 0;
  let converted = 0;
  let openingPosted = false;
  let openingSkipped = false;
  const postedDates: string[] = [];
  // In date order (the opening balances first), so the books number the batch's entries in date order.
  const ordered = [...args.entries].sort((a, b) => Number(Boolean(b.opening)) - Number(Boolean(a.opening)) || String(a.date).localeCompare(String(b.date)));
  for (const entry of ordered) {
    const key = String(entry.key ?? "").trim().slice(0, 200);
    if (!key) throw new Error("Each entry needs a key.");
    const source = entry.opening ? "opening_balance" : BOOKS_IMPORT_SOURCE;
    const sourceExternalId = `${system}:${key}`;
    if (entry.opening) {
      if (await opening(ctx, args.societyId)) {
        openingSkipped = true;
        skipped += 1;
        continue;
      }
    } else {
      const existing = await ctx.db
        .query<EntryRow>("journalEntries")
        .withIndex("by_society_source_external", (q) => q.eq("societyId", args.societyId).eq("source", source).eq("sourceExternalId", sourceExternalId))
        .collect();
      if (existing.some((row) => row.status !== "void")) {
        skipped += 1;
        continue;
      }
    }
    if (!Array.isArray(entry.lines) || entry.lines.length < 1 || entry.lines.length > 500) throw new Error(`Entry ${entry.date} ${entry.reference ?? ""} has no lines.`);
    const conversions: Array<{ currency: string; amountCents: number; rate: string; asOfDate: string }> = [];
    const lines: Array<{ accountId: string; side: "debit" | "credit"; amountCents: number; description?: string; converted: boolean }> = [];
    for (const line of entry.lines) {
      let account = byId.get(String(line.accountId));
      if (!account) throw new Error("An entry uses an account that isn't in this workspace's chart.");
      // Posting resolves a merged-away account to the account it was merged into.
      for (let hop = 0; hop < 5 && account.mergedIntoAccountId; hop++) account = byId.get(String(account.mergedIntoAccountId)) ?? account;
      if (line.side !== "debit" && line.side !== "credit") throw new Error("Each line is a debit or a credit.");
      if (!Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) throw new Error("Line amounts must be positive whole cents.");
      let amountCents = line.amountCents;
      const accountCurrency = String(account.currency ?? "CAD").toUpperCase();
      const lineCurrency = line.currency ? String(line.currency).toUpperCase() : accountCurrency;
      let wasConverted = false;
      if (lineCurrency !== accountCurrency) {
        const quote = await quoteFor(ctx, args.societyId, lineCurrency, accountCurrency, entry.date);
        if (!quote) throw new Error(`No Bank of Canada rate for ${lineCurrency} to ${accountCurrency} on ${entry.date}. Get the rates for those dates under Exchange rates, then continue.`);
        amountCents = convertCents(amountCents, quote.rate);
        conversions.push({ currency: lineCurrency, amountCents: line.amountCents, rate: quote.rate, asOfDate: quote.asOfDate });
        converted += 1;
        wasConverted = true;
      }
      if (amountCents > 0) lines.push({ accountId: String(account._id), side: line.side, amountCents, description: line.description?.slice(0, 500), converted: wasConverted });
    }
    let difference = lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
    // Converting each line rounds once; put the leftover cents on the largest converted line.
    const convertedLines = lines.filter((line) => line.converted);
    if (difference !== 0 && convertedLines.length && Math.abs(difference) <= convertedLines.length) {
      const largest = convertedLines.sort((a, b) => b.amountCents - a.amountCents)[0];
      largest.amountCents += largest.side === "debit" ? -difference : difference;
      difference = 0;
    }
    if (difference !== 0 && entry.opening) {
      lines.push({ accountId: await openingEquityAccount(ctx, args.societyId, accounts, args.actingUserId), side: difference > 0 ? "credit" : "debit", amountCents: Math.abs(difference), description: "Opening balance difference", converted: false });
      difference = 0;
    }
    try {
      validateBalancedJournalLines(lines);
    } catch {
      throw new Error(`The entry dated ${entry.date}${entry.reference ? ` (${entry.reference})` : ""} doesn't balance. Check the account mapping, or leave that entry out.`);
    }
    await assertBooksOpen(ctx, args.societyId, [entry.date], "imported");
    const period = await assertPeriodOpen(ctx, { societyId: args.societyId, date: entry.date });
    const entryId = await ctx.db.insert("journalEntries", {
      societyId: args.societyId,
      ...(period?._id ? { fiscalPeriodId: period._id, fiscalYear: period.fiscalYear } : {}),
      ...(entry.reference ? { reference: String(entry.reference).slice(0, 100) } : {}),
      date: entry.date,
      memo: String(entry.memo ?? "").slice(0, 500) || (entry.opening ? "Opening balances" : "Imported entry"),
      source,
      sourceExternalId,
      status: "posted",
      createdByUserId,
      postedAtISO: nowISO,
      rawJson: JSON.stringify({ importId: String(record._id), system, key, ...(entry.type ? { type: String(entry.type).slice(0, 60) } : {}), ...(conversions.length ? { conversions } : {}) }),
      createdAtISO: nowISO,
      updatedAtISO: nowISO,
    });
    for (const [index, line] of lines.entries()) {
      await ctx.db.insert("journalLines", {
        societyId: args.societyId,
        journalEntryId: entryId,
        accountId: line.accountId,
        lineOrder: index,
        amountCents: line.amountCents,
        side: line.side,
        ...(line.description ? { description: line.description } : {}),
        sourceExternalId,
        createdAtISO: nowISO,
        updatedAtISO: nowISO,
      });
    }
    posted += 1;
    postedDates.push(entry.date);
    if (entry.opening) openingPosted = true;
  }
  await ctx.db.patch(record._id, {
    entriesPosted: record.entriesPosted + posted,
    entriesSkipped: record.entriesSkipped + skipped,
    convertedLines: (record.convertedLines ?? 0) + converted,
    ...(openingPosted ? { openingBalancesPosted: true } : {}),
    updatedAtISO: nowISO,
  });
  if (posted > 0) {
    await recordLedgerChange(ctx, args.societyId, {
      recordTable: "booksImports",
      recordId: record._id,
      recordLabel: record.fileName,
      action: "posted",
      summary: `Imported ${posted} journal ${posted === 1 ? "entry" : "entries"} from ${record.fileName}.`,
      ledgerDates: postedDates,
    });
  }
  return { posted, skipped, converted, openingPosted, openingSkipped };
}

/** Mark an import finished. */
export async function finishPortable(ctx: PortableMutationCtx, args: { societyId: string; importId: string; actingUserId?: string }) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Admin" });
  const record = await getOwned<ImportRow>(ctx, "booksImports", args.importId, args.societyId);
  if (record.status === "undone") throw new Error("This import has been undone.");
  if (record.status === "completed") return { entriesPosted: record.entriesPosted, entriesSkipped: record.entriesSkipped };
  const nowISO = new Date().toISOString();
  await ctx.db.patch(record._id, { status: "completed", updatedAtISO: nowISO });
  await ctx.db.insert("activity", {
    societyId: args.societyId,
    actor: "Books import",
    entityType: "journalEntry",
    action: "books-imported",
    summary: `Imported ${record.entriesPosted} journal entr${record.entriesPosted === 1 ? "y" : "ies"} from ${record.fileName}.`,
    createdAtISO: nowISO,
  });
  return { entriesPosted: record.entriesPosted, entriesSkipped: record.entriesSkipped };
}

/**
 * Undo an import: void the journal entries it posted (they stay on record
 * and leave every report), up to 300 per call; call again while `remaining`
 * is above zero. Refused when any of them is in closed books.
 */
export async function undoPortable(ctx: PortableMutationCtx, args: { societyId: string; importId: string; actingUserId?: string }) {
  const { user } = await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Admin" });
  const record = await getOwned<ImportRow>(ctx, "booksImports", args.importId, args.societyId);
  if (record.status === "undone") return { voided: 0, remaining: 0 };
  const importId = String(record._id);
  const mine = (entry: EntryRow) => {
    if (entry.status !== "posted" || !entry.rawJson) return false;
    try {
      const raw: unknown = JSON.parse(entry.rawJson);
      return Boolean(raw && typeof raw === "object" && (raw as { importId?: unknown }).importId === importId);
    } catch {
      return false;
    }
  };
  const [imported, openings] = await Promise.all([
    ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", args.societyId).eq("source", BOOKS_IMPORT_SOURCE)).collect(),
    ctx.db.query<EntryRow>("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", args.societyId).eq("source", "opening_balance")).collect(),
  ]);
  const targets = [...imported, ...openings].filter(mine);
  const periods = await fiscalPeriods(ctx, args.societyId);
  const problems = lockedDates(targets.map((entry) => entry.date), await booksCloseDate(ctx, args.societyId), periods);
  if (problems.length) throw new Error(problems[0].replace("imported", "undone"));
  const batch = targets.slice(0, 300);
  const nowISO = new Date().toISOString();
  for (const entry of batch) await ctx.db.patch(entry._id, { status: "void", voidedAtISO: nowISO, updatedAtISO: nowISO });
  if (batch.length) {
    await recordLedgerChange(ctx, args.societyId, {
      recordTable: "booksImports",
      recordId: record._id,
      recordLabel: record.fileName,
      action: "voided",
      summary: `Voided ${batch.length} journal ${batch.length === 1 ? "entry" : "entries"} from ${record.fileName}.`,
      ledgerDates: batch.map((entry) => entry.date),
    });
  }
  const remaining = targets.length - batch.length;
  if (!remaining) {
    await ctx.db.patch(record._id, { status: "undone", undoneAtISO: nowISO, undoneByName: String(user?.displayName ?? user?.name ?? "Workspace admin"), updatedAtISO: nowISO });
  }
  return { voided: batch.length, remaining };
}
