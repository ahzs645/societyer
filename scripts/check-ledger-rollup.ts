/**
 * Stored monthly balances (shared/ledgerRollup.ts, shared/functions/ledgerWriter.ts,
 * shared/functions/ledgerRollup.ts) must never change a reported number.
 *
 * 1. A generated ledger of several thousand lines is written through the
 *    ledger writer in random order: entries posted, drafted, edited, re-dated,
 *    voided, reversed (the real reverse), moved between accounts (as an
 *    account merge does), re-coded to other funds and programs, replaced,
 *    deleted line by line and whole (leaving orphan lines), on every basis,
 *    with year-end closing and opening-balance entries. Part of it is written
 *    before the balances exist, part while they are being built (one step at
 *    a time between writes), part after, and a second build runs midway.
 * 2. The stored rows equal an independent recount from the lines and their
 *    entries, every line's copy of its entry is right, and the built-in check
 *    finds no difference.
 * 3. Every balance sheet, statement of operations and trial balance is
 *    identical with and without the stored balances, on both bases, with fund
 *    and program filters, for calendar, March and mid-June fiscal years, for
 *    monthly, quarterly and yearly columns, over whole and part-month ranges.
 *    The server reports (booksReport, trialBalance, restrictedFundBalances)
 *    are compared with the stored balances in use and switched off.
 * 4. The same for the demo workspace's books.
 */
import assert from "node:assert/strict";
import { MemoryDb, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx, PortablePrincipal } from "../shared/portable/ctx";
import {
  buildBalanceSheet,
  buildReportPeriods,
  buildStatementOfOperations,
  buildTrialBalanceReport,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type ReportLineFilter,
} from "../shared/booksReports";
import {
  accumulate,
  amountsOf,
  contributionOf,
  keyString,
  reportBoundaries,
  rollupBooksReport,
  rollupTrialBalanceReport,
  sameAmounts,
  sameStamp,
  stampOf,
  storedStampOf,
  type BalanceAmounts,
  type BalanceKey,
  type BalanceRow,
  type DatedLine,
} from "../shared/ledgerRollup";
import { continuePortable, startBuildPortable, startVerifyPortable, statusPortable } from "../shared/functions/ledgerRollup";
import { booksReportPortable, restrictedFundBalancesPortable, reverseJournalEntryPortable, trialBalancePortable, upsertJournalEntryPortable, updateBooksSettingsPortable } from "../shared/functions/accounting";
import { portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";

/* ------------------------------------------------------------ runtime */

let seed = 20261204;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
const chance = (p: number) => random() < p;

function harness(db: MemoryDb, principal: () => PortablePrincipal) {
  let counter = 0;
  const runtime = () => new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: principal });
  return {
    mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
      const name = `rollup:m${(counter += 1)}`;
      return runtime().register(definePortableMutation({ name, handler: (ctx: PortableMutationCtx) => handler(ctx) })).runMutation<R>(name, {});
    },
    read<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<R> {
      const name = `rollup:q${(counter += 1)}`;
      return runtime().register(definePortableQuery({ name, handler: (ctx: PortableQueryCtx) => handler(ctx) })).runQuery<R>(name, {});
    },
  };
}

/* ------------------------------------------------------------ reading the stored rows back */

async function storedRows(db: MemoryDb, societyId: string, generation: number): Promise<Map<string, BalanceRow>> {
  const rows = (await db.query("ledgerBalances").collect()).filter((row) => row.societyId === societyId && row.generation === generation);
  const out = new Map<string, BalanceRow>();
  for (const row of rows) {
    const key: BalanceKey = { accountId: row.accountId, month: row.month, basis: row.basis, status: row.status, fundKey: row.fundKey, programKey: row.programKey };
    assert.ok(!out.has(keyString(key)), "one stored row per key");
    out.set(keyString(key), { ...key, ...amountsOf(row) });
  }
  return out;
}

/** The rows a recount from every line and its entry gives (not from the lines' copies). */
async function recount(db: MemoryDb, societyId: string) {
  const [lines, entries] = await Promise.all([db.query("journalLines").collect(), db.query("journalEntries").collect()]);
  const entryById = new Map(entries.map((entry) => [String(entry._id), entry]));
  const counted = new Map<string, { key: BalanceKey; amounts: BalanceAmounts }>();
  let staleStamps = 0;
  for (const line of lines.filter((row) => row.societyId === societyId)) {
    const stamp = stampOf(entryById.get(String(line.journalEntryId)) ?? null);
    if (!sameStamp(storedStampOf(line), stamp)) staleStamps += 1;
    const { key, amounts } = contributionOf(line, stamp);
    accumulate(counted, key, amounts);
  }
  return { counted, staleStamps };
}

async function assertStoredEqualsRecount(db: MemoryDb, societyId: string, generation: number, label: string) {
  const stored = await storedRows(db, societyId, generation);
  const { counted, staleStamps } = await recount(db, societyId);
  assert.equal(staleStamps, 0, `${label}: every line's copy of its entry is current`);
  for (const [id, { amounts }] of counted) {
    const row = stored.get(id);
    assert.ok(row, `${label}: a stored row for ${id}`);
    assert.ok(sameAmounts(amountsOf(row), amounts), `${label}: stored ${JSON.stringify(amountsOf(row))} = counted ${JSON.stringify(amounts)} for ${id}`);
  }
  for (const [id, row] of stored) {
    if (counted.has(id)) continue;
    assert.ok(sameAmounts(amountsOf(row), amountsOf({})), `${label}: a stored row with nothing behind it is zero (${id})`);
  }
}

/* ------------------------------------------------------------ comparing reports */

type Books = { accounts: BooksAccount[]; entries: BooksEntry[]; lines: BooksLine[] };

async function booksOf(db: MemoryDb, societyId: string): Promise<Books & { rows: BalanceRow[]; dated: DatedLine[] }> {
  const state = (await db.query("ledgerRollupStates").collect()).find((row) => row.societyId === societyId);
  const generation = Number(state?.generation);
  const [accounts, entries, lines] = await Promise.all([db.query("financialAccounts").collect(), db.query("journalEntries").collect(), db.query("journalLines").collect()]);
  const own = <T extends PortableDoc>(rows: T[]) => rows.filter((row) => row.societyId === societyId);
  const ownLines = own(lines);
  return {
    accounts: own(accounts) as unknown as BooksAccount[],
    entries: own(entries) as unknown as BooksEntry[],
    lines: ownLines as unknown as BooksLine[],
    rows: [...(await storedRows(db, societyId, generation)).values()],
    dated: ownLines.filter((line) => line.entryStatus === "posted") as unknown as DatedLine[],
  };
}

let reportsCompared = 0;

function compareReports(books: Awaited<ReturnType<typeof booksOf>>, label: string, options: { funds: string[]; programs: string[]; today: string; ranges: Array<[string, string]> }) {
  const filters: Array<ReportLineFilter | null> = [
    null,
    { fund: "all" },
    { fund: "unrestricted" },
    ...options.funds.map((fund) => ({ fund })),
    ...options.programs.map((program) => ({ dimensions: [{ kind: "programCode", values: [program] }] })),
    ...(options.funds[0] && options.programs[0] ? [{ fund: options.funds[0], dimensions: [{ kind: "programCode", values: [options.programs[0]] }] }] : []),
  ];
  for (const fiscalYearEnd of ["12-31", "03-31", "06-15"]) {
    for (const basis of ["accrual", "cash"] as AccountingBasis[]) {
      for (const filter of filters) {
        for (const [from, to] of options.ranges) {
          for (const frequency of ["month", "quarter", "year"] as const) {
            let periods;
            try {
              periods = buildReportPeriods({ from, to, frequency, today: options.today, fiscalCalendar: { periods: [], fiscalYearEnd } });
            } catch {
              continue; // more columns than a report allows
            }
            const base = { accounts: books.accounts, entries: books.entries, lines: books.lines, basis, filter, periods };
            const where = `${label} ${fiscalYearEnd} ${basis} ${JSON.stringify(filter)} ${from}..${to} ${frequency}`;
            assert.deepEqual(rollupBooksReport("balance_sheet", base, books.rows, books.dated), buildBalanceSheet(base), `balance sheet: ${where}`);
            assert.deepEqual(rollupBooksReport("operations", base, books.rows, books.dated), buildStatementOfOperations(base), `operations: ${where}`);
            reportsCompared += 2;
          }
          const trial = { accounts: books.accounts, entries: books.entries, lines: books.lines, basis, filter, from, to };
          assert.deepEqual(rollupTrialBalanceReport(trial, books.rows, books.dated), buildTrialBalanceReport(trial), `trial balance: ${label} ${basis} ${JSON.stringify(filter)} ${from}..${to}`);
          reportsCompared += 1;
        }
      }
    }
  }
}

/** The server reports with the stored balances in use, and with them switched off. */
async function compareServerReports(h: ReturnType<typeof harness>, db: MemoryDb, societyId: string, label: string, fiscalYears: string[], options: { from: string; to: string; asOf: string }) {
  const state = (await db.query("ledgerRollupStates").collect()).find((row) => row.societyId === societyId)!;
  assert.equal(state.phase, "ready", `${label}: the stored balances are ready`);
  const run = () => h.read(async (ctx) => {
    const out: Record<string, unknown> = {};
    for (const fiscalYear of [undefined, ...fiscalYears]) {
      out[`trial:${fiscalYear ?? "all"}`] = await trialBalancePortable(ctx, { societyId, fiscalYear });
      out[`funds:${fiscalYear ?? "all"}`] = await restrictedFundBalancesPortable(ctx, { societyId, fiscalYear });
    }
    for (const report of ["balance_sheet", "operations"]) {
      for (const basis of ["accrual", "cash"]) {
        for (const frequency of ["month", "quarter", "year"]) {
          out[`${report}:${basis}:${frequency}`] = await booksReportPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency, basis, asOf: options.asOf });
          out[`${report}:${basis}:${frequency}:unrestricted`] = await booksReportPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency, basis, asOf: options.asOf, filter: { fund: "unrestricted" } });
        }
      }
    }
    return out;
  });
  const withRollup = await run();
  await db.patch(String(state._id), { phase: "mismatch" });
  const withoutRollup = await run();
  await db.patch(String(state._id), { phase: "ready" });
  for (const key of Object.keys(withoutRollup)) assert.deepEqual(withRollup[key], withoutRollup[key], `${label}: server ${key} is the same with and without the stored balances`);
  reportsCompared += Object.keys(withoutRollup).length;
}

/* ------------------------------------------------------------ 1. a generated ledger */

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const ids = await h.mutate(async (ctx) => {
    const societyId = await ctx.db.insert("societies", { name: "Rollup Co", fiscalYearEnd: "03-31" });
    await seedPortableTestMembership(ctx, societyId);
    const connectionId = await ctx.db.insert("financialConnections", { societyId, provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: "2026-01-01T00:00:00.000Z", demo: false });
    const account = (code: string, name: string, accountType: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("financialAccounts", { societyId, connectionId, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false, ...extra });
    const accounts = [
      await account("1000", "Chequing", "Bank"),
      await account("1010", "Savings", "Bank"),
      await account("1100", "Receivables", "Asset", { subtype: "receivable" }),
      await account("1500", "Equipment", "Asset", { subtype: "fixed_asset" }),
      await account("2000", "Payables", "Liability"),
      await account("2100", "Visa", "Credit"),
      await account("2500", "Loan", "Liability", { statementSubtype: "long_term_debt" }),
      await account("3000", "Net assets", "Equity"),
      await account("4000", "Donations", "Income"),
      await account("4100", "Grants", "Income"),
      await account("5000", "Supplies", "Expense"),
      await account("5100", "Wages", "Expense"),
      await account("5200", "Rent", "Expense"),
      await account("9000", "US dollar account", "Bank", { currency: "USD" }),
    ];
    const fund = (name: string) => ctx.db.insert("fundRestrictions", { societyId, name, purpose: name, status: "active", fundClass: "externally_restricted", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
    const funds = [await fund("Youth fund"), await fund("Building fund")];
    await ctx.db.insert("accountingFiscalPeriods", { societyId, fiscalYear: "2025-2026", periodLabel: "FY 2025-2026", startDate: "2025-04-01", endDate: "2026-03-31", status: "open", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
    return { societyId, accounts: accounts.map(String), funds: funds.map(String) };
  });
  const { societyId: S, accounts, funds } = ids;
  const programs = ["Youth", " Arts ", "Unallocated"];
  const sources = ["manual", "manual", "manual", "invoice", "bill_cash_basis", "opening_balance", "year_end_close", "payroll", "financialTransactionBackfill"];
  const bases = [undefined, undefined, "accrual-only", "cash-only", "both"];
  const randomDate = () => {
    const day = Math.floor(random() * (4 * 365));
    return new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10);
  };
  const lineDoc = (societyId: string, journalEntryId: string, lineOrder: number, side: "debit" | "credit", amountCents: number) => ({
    societyId,
    journalEntryId,
    accountId: pick(accounts),
    lineOrder,
    amountCents,
    side,
    ...(chance(0.3) ? { fundRestrictionId: pick(funds) } : {}),
    ...(chance(0.35) ? { programCode: pick(programs) } : {}),
    createdAtISO: "2026-01-01T00:00:00.000Z",
    updatedAtISO: "2026-01-01T00:00:00.000Z",
  });

  const createEntry = () => h.mutate(async (ctx) => {
    const source = pick(sources);
    const basis = pick(bases);
    const entryId = await ctx.db.insert("journalEntries", {
      societyId: S, date: randomDate(), memo: "Generated", source, status: chance(0.85) ? "posted" : "draft",
      ...(basis ? { basis } : {}), createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z",
    });
    const count = 2 + Math.floor(random() * 3);
    const amount = 100 + Math.floor(random() * 500_000);
    for (let index = 0; index < count; index++) await ctx.db.insert("journalLines", lineDoc(S, entryId, index, index % 2 === 0 ? "debit" : "credit", index < 2 ? amount : Math.floor(random() * 20_000)));
    return entryId;
  });

  const someLine = async () => pick((await db.query("journalLines").collect()).filter((row) => row.societyId === S));
  const someEntry = async (status?: string) => {
    const entries = (await db.query("journalEntries").collect()).filter((row) => row.societyId === S && (!status || row.status === status));
    return entries.length ? pick(entries) : null;
  };

  const operations: Array<[string, () => Promise<unknown>]> = [
    ["create", createEntry],
    ["create", createEntry],
    ["create through the journal form", () => h.mutate((ctx) => upsertJournalEntryPortable(ctx, {
      societyId: S, date: randomDate(), memo: "Manual", source: "manual", status: "posted", allowClosedPeriodAdjustment: true,
      lines: [{ accountId: accounts[10], amountCents: 12_345, side: "debit", fundRestrictionId: funds[0], programCode: "Youth" }, { accountId: accounts[0], amountCents: 12_345, side: "credit" }],
    }))],
    ["edit an amount", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { amountCents: Math.floor(random() * 300_000), side: pick(["debit", "credit"]) })); }],
    ["move a line to another account (merge)", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { accountId: pick(accounts) })); }],
    ["recode fund and program", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { fundRestrictionId: chance(0.5) ? pick(funds) : undefined, programCode: chance(0.5) ? pick(programs) : undefined })); }],
    ["re-date an entry", async () => { const entry = await someEntry(); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { date: randomDate() })); }],
    ["post a draft", async () => { const entry = await someEntry("draft"); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { status: "posted" })); }],
    ["void", async () => { const entry = await someEntry("posted"); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { status: "void", voidedAtISO: "2026-06-01T00:00:00.000Z" })); }],
    ["change basis", async () => { const entry = await someEntry(); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { basis: pick(["both", "accrual-only", "cash-only"]) })); }],
    ["reverse", async () => {
      const entry = (await db.query("journalEntries").collect()).find((row) => row.societyId === S && row.status === "posted" && row.source === "manual" && !row.reversedByEntryId && !row.reversesEntryId);
      if (entry) await h.mutate((ctx) => reverseJournalEntryPortable(ctx, { id: String(entry._id), date: randomDate(), reason: "Generated reversal" })).catch(() => undefined);
    }],
    ["replace a line", async () => { const line = await someLine(); if (line) await h.mutate(async (ctx) => { const { _id, _creationTime, entityId, ...rest } = line; void _creationTime; void entityId; await ctx.db.replace(String(_id), { ...rest, amountCents: 777, side: "credit" }); }); }],
    ["delete a line", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.delete(String(line._id))); }],
    ["delete an entry and its lines", async () => {
      const entry = await someEntry();
      if (!entry) return;
      await h.mutate(async (ctx) => {
        for (const line of (await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).collect())) await ctx.db.delete(String(line._id));
        await ctx.db.delete(String(entry._id));
      });
    }],
    ["delete an entry, leaving its lines", async () => { const entry = await someEntry(); if (entry && chance(0.3)) await h.mutate((ctx) => ctx.db.delete(String(entry._id))); }],
    ["move a line to another entry", async () => { const [line, entry] = [await someLine(), await someEntry()]; if (line && entry) await h.mutate((ctx) => ctx.db.patch(String(line._id), { journalEntryId: String(entry._id) })); }],
  ];
  const randomOps = async (count: number) => {
    for (let index = 0; index < count; index++) await pick(operations)[1]();
  };

  // Before the stored balances exist: lines are only stamped.
  for (let index = 0; index < 700; index++) await createEntry();
  await randomOps(300);
  assert.equal((await db.query("ledgerBalances").collect()).length, 0, "nothing is stored before a build");
  const unstamped = (await db.query("journalLines").collect()).filter((line) => line.entryStatus === undefined).length;
  assert.equal(unstamped, 0, "lines written through the writer carry their entry's date, status and basis");
  // Lines written before the copy existed (as on a live workspace): strip some stamps.
  for (const line of (await db.query("journalLines").collect()).slice(0, 400)) await db.patch(String(line._id), { entryDate: undefined, entryStatus: undefined, entryBasis: undefined });

  // A build, one step at a time, with writes between steps.
  let step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S, maxSteps: 1 }));
  let guard = 0;
  while (step.more && step.state.phase !== "verifying") {
    await randomOps(4);
    step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S, maxSteps: 1 }));
    assert.ok((guard += 1) < 500, "the build finishes");
  }
  // The check, without writes, finds nothing.
  step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready", `the first build checks out: ${JSON.stringify(step.state)}`);
  let generation = Number((await db.query("ledgerRollupStates").collect())[0].generation);
  await assertStoredEqualsRecount(db, S, generation, "after the first build");

  // The writer keeps the balances while the books change.
  for (let index = 0; index < 600; index++) await createEntry();
  await randomOps(500);
  await assertStoredEqualsRecount(db, S, generation, "after more writes");

  // A second build (re-run) with writes between its steps, then the check.
  step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S, maxSteps: 1 }));
  guard = 0;
  while (step.more && step.state.phase !== "verifying") {
    await randomOps(3);
    step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S, maxSteps: 1 }));
    assert.ok((guard += 1) < 500, "the rebuild finishes");
  }
  step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S }));
  if (step.state.phase !== "ready") console.log(JSON.stringify((await db.query("ledgerRollupStates").collect())[0], null, 1).slice(0, 3000));
  assert.equal(step.state.phase, "ready", "the rebuild checks out");
  const states = await db.query("ledgerRollupStates").collect();
  assert.equal(states.length, 1, "one state row per workspace");
  assert.ok(Number(states[0].generation) > generation, "a rebuild writes a new generation");
  generation = Number(states[0].generation);
  assert.ok((await db.query("ledgerBalances").collect()).every((row) => row.generation === generation), "the previous build's rows and the check's rows are gone");
  await assertStoredEqualsRecount(db, S, generation, "after the rebuild");
  await randomOps(200);
  await assertStoredEqualsRecount(db, S, generation, "after the rebuild and more writes");

  // A check that finds a difference keeps the reports on the lines.
  const victim = (await db.query("ledgerBalances").collect()).find((row) => row.status === "posted")!;
  await db.patch(String(victim._id), { debitCents: Number(victim.debitCents) + 1 });
  step = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "mismatch", "a changed row fails the check");
  assert.equal(step.state.differenceCount, 1);
  await db.patch(String(victim._id), { debitCents: Number(victim.debitCents) });
  step = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready");
  assert.equal((await h.read((ctx) => statusPortable(ctx, { societyId: S }))).ready, true);

  const lineTotal = (await db.query("journalLines").collect()).length;
  assert.ok(lineTotal >= 3000, `several thousand lines (${lineTotal})`);
  const books = await booksOf(db, S);
  compareReports(books, "generated", {
    funds,
    programs: ["Youth", "Arts", "Unallocated"],
    today: "2026-08-17",
    ranges: [["2023-01-01", "2026-12-31"], ["2024-02-15", "2025-11-20"], ["2025-04-01", "2026-03-31"], ["2026-06-10", "2026-06-20"]],
  });
  await h.mutate((ctx) => updateBooksSettingsPortable(ctx, { societyId: S, accountingBasis: "cash" }));
  await compareServerReports(h, db, S, "generated (cash books)", ["2024-2025", "2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17" });
  await h.mutate((ctx) => updateBooksSettingsPortable(ctx, { societyId: S, accountingBasis: "accrual" }));
  await compareServerReports(h, db, S, "generated (accrual books)", ["2024-2025", "2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17" });
  console.log(`✓ generated ledger: ${lineTotal} lines, stored balances equal a recount through builds, rebuilds and random writes`);
}

/* ------------------------------------------------------------ 2. the demo workspace */

{
  const { tables } = await import("../src/lib/staticConvexFixtures");
  const fixture: Record<string, PortableDoc[]> = {};
  for (const [table, rows] of Object.entries(tables as Record<string, PortableDoc[]>)) fixture[table] = JSON.parse(JSON.stringify(rows));
  fixture.users = fixture.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
  const owner = fixture.users.find((user) => user.role === "Owner") ?? fixture.users[0];
  const S = String(owner.societyId);
  const db = new MemoryDb({ seed: fixture });
  const h = harness(db, () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: String(owner._id), societyId: S } as PortablePrincipal));
  const step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready", `the demo builds and checks out: ${JSON.stringify(step.state)}`);
  const generation = Number((await db.query("ledgerRollupStates").collect()).find((row) => row.societyId === S)!.generation);
  await assertStoredEqualsRecount(db, S, generation, "demo");
  const books = await booksOf(db, S);
  assert.ok(books.lines.length > 20, "the demo has journal lines");
  const funds = (await db.query("fundRestrictions").collect()).filter((row) => row.societyId === S).map((row) => String(row._id));
  compareReports(books, "demo", {
    funds: funds.slice(0, 2),
    programs: [...new Set(books.lines.map((line) => String(line.programCode ?? "").trim()).filter(Boolean))].slice(0, 2),
    today: "2026-12-04",
    ranges: [["2024-01-01", "2026-12-31"], ["2025-03-15", "2026-10-20"]],
  });
  await compareServerReports(h, db, S, "demo", [], { from: "2024-01-01", to: "2026-12-31", asOf: "2026-12-04" });
  console.log(`✓ demo workspace: ${books.lines.length} lines`);
}

console.log(`ledger roll-up checks passed: ${reportsCompared} reports identical with and without stored balances.`);
