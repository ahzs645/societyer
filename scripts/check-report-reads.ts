/**
 * How much opening each report reads, before and after the stored totals.
 *
 * Before: the Reports page downloaded the whole books snapshot
 * (commerceReports:sourcePage, five tables in pages of 1,000) and built every
 * report in the browser; a drill-down read every line on the server
 * (accounting:booksReportLines). After: one storedReports query per report,
 * reading the stored balances (and cash movements), the lines of the months a
 * report's dates cut through, and a few small tables.
 *
 * Measured for the demo workspace and for a generated workspace of about
 * 12,000 journal lines (the scale the performance review assumed), by counting
 * every document a query returns from the database and every index range or
 * get it makes (Convex limits a query to 4,096 of those). The assertions keep
 * the stored reports' reads bounded as the books grow.
 */
import assert from "node:assert/strict";
import { MemoryDb, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableDoc, PortableMutationCtx, PortableQuery, PortableQueryCtx, PortablePrincipal, TableName, TransactionalDb } from "../shared/portable/ctx";
import { startBuildPortable } from "../shared/functions/ledgerRollup";
import { sourcePagePortable } from "../shared/functions/commerceReports";
import { booksReportLinesPortable, chartOfAccountsRegisterPortable } from "../shared/functions/accounting";
import { budgetVsActualPortable, drillLinesPortable, fundStatementPortable, generalLedgerPortable, ledgerFiguresPortable, statementPortable, trialBalanceReportPortable } from "../shared/functions/storedReports";
import { portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";

/* ------------------------------------------------------------ counting reads */

type Counts = { documents: number; ranges: number };

/** The database seen through a counter: documents returned and index ranges (each query or get). */
function countingDb(inner: MemoryDb, counts: Counts): TransactionalDb {
  const wrapQuery = <T extends PortableDoc>(query: PortableQuery<T>): PortableQuery<T> =>
    new Proxy(query, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const result = value.apply(target, args);
          if (["withIndex", "withSearchIndex", "order", "filter", "omitFields"].includes(String(property))) return wrapQuery(result as PortableQuery<T>);
          if (["collect", "take", "first", "unique", "paginate"].includes(String(property))) {
            counts.ranges += 1;
            return (result as Promise<unknown>).then((rows) => {
              if (Array.isArray(rows)) counts.documents += rows.length;
              else if (rows && typeof rows === "object" && Array.isArray((rows as { page?: unknown[] }).page)) counts.documents += (rows as { page: unknown[] }).page.length;
              else if (rows) counts.documents += 1;
              return rows;
            });
          }
          return result;
        };
      },
    }) as PortableQuery<T>;
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (property === "query") return (table: TableName) => wrapQuery(target.query(table));
      if (property === "get") {
        return async (...args: Parameters<MemoryDb["get"]>) => {
          counts.ranges += 1;
          const row = await target.get(...args);
          if (row) counts.documents += 1;
          return row;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as TransactionalDb;
}

function harness(db: MemoryDb, principal: () => PortablePrincipal) {
  let counter = 0;
  return {
    mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
      const name = `reads:m${(counter += 1)}`;
      return new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: principal }).register(definePortableMutation({ name, handler })).runMutation<R>(name, {});
    },
    /** Run a query and count what it read. */
    async measure<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<{ result: R; counts: Counts }> {
      const counts: Counts = { documents: 0, ranges: 0 };
      const name = `reads:q${(counter += 1)}`;
      const result = await new PortableRuntime({ db: countingDb(db, counts), capabilities: makeCapabilities({}), principalProvider: principal }).register(definePortableQuery({ name, handler })).runQuery<R>(name, {});
      return { result, counts };
    },
  };
}

type Row = { report: string; beforeRequests: number; beforeDocuments: number; afterRequests: number; afterDocuments: number; afterRanges: number };

/** The old page: the whole books snapshot, five tables in pages of 1,000 (read once a session, then shared by every report). */
async function snapshotReads(h: ReturnType<typeof harness>, societyId: string) {
  let requests = 0;
  let documents = 0;
  for (const sourceTable of ["financialAccounts", "journalEntries", "journalLines", "accountingCounterparties", "budgets"] as const) {
    let cursor: string | null = null;
    for (;;) {
      const { result, counts } = await h.measure((ctx) => sourcePagePortable(ctx, { societyId, source: "ledger", sourceTable, cursor, pageSize: 1000 }));
      requests += 1;
      documents += counts.documents;
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
  }
  return { requests, documents };
}

async function measureWorkspace(h: ReturnType<typeof harness>, db: MemoryDb, societyId: string, label: string, today: string) {
  // A stored report reads the stored rows, the lines of the (at most four) months its dates cut through, and a few small tables.
  const storedRows = (await db.query("ledgerBalances").collect()).length + (await db.query("ledgerCashFlows").collect()).length;
  const lineCount = (await db.query("journalLines").collect()).length;
  const budget = storedRows + Math.ceil(lineCount / 9) + 500;
  const snapshot = await snapshotReads(h, societyId);
  const rows: Row[] = [];
  const after = async (report: string, handler: (ctx: PortableQueryCtx) => Promise<{ available: boolean }>) => {
    const { result, counts } = await h.measure(handler);
    assert.ok(result.available, `${label}: ${report} is served from the stored totals`);
    rows.push({ report, beforeRequests: snapshot.requests, beforeDocuments: snapshot.documents, afterRequests: 1, afterDocuments: counts.documents, afterRanges: counts.ranges });
    return counts;
  };
  const fyFrom = `${Number(today.slice(0, 4)) - (today.slice(5, 7) < "04" ? 1 : 0)}-04-01`;
  const range = { from: fyFrom, to: today };
  for (const report of ["balance_sheet", "operations", "cash_flow"]) {
    await after(report, (ctx) => statementPortable(ctx, { societyId, report, from: range.from, to: range.to, frequency: "month", asOf: today }));
    await after(`${report} (compared with last year)`, (ctx) => statementPortable(ctx, { societyId, report, from: range.from, to: range.to, frequency: "month", asOf: today, compare: { current: { start: range.from, end: today, label: "This year" }, prior: { start: `${Number(range.from.slice(0, 4)) - 1}${range.from.slice(4)}`, end: `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`, label: "Last year" } } }));
  }
  await after("trial balance", (ctx) => trialBalanceReportPortable(ctx, { societyId, from: range.from, to: today }));
  await after("budget vs actual", (ctx) => budgetVsActualPortable(ctx, { societyId, ranges: [{ id: "month", label: "Month", start: `${today.slice(0, 7)}-01`, end: today }, { id: "ytd", label: "Year to date", start: range.from, end: today }], annual: { start: range.from, end: `${Number(range.from.slice(0, 4)) + 1}-03-31`, label: "Year" } }));
  await after("by fund", (ctx) => fundStatementPortable(ctx, { societyId, kind: "operations", from: range.from, to: today }));
  const ledger = await after("general ledger (this month)", (ctx) => generalLedgerPortable(ctx, { societyId, from: `${today.slice(0, 7)}-01`, to: today }));
  // The Financials overview and the Board report: their own figures and one-column statements.
  const fyEnd = `${Number(range.from.slice(0, 4)) + 1}-03-31`;
  await after("overview: fiscal-year tiles and restricted funds", (ctx) => ledgerFiguresPortable(ctx, { societyId, from: range.from, to: fyEnd, asOf: today }));
  await after("overview: budget card", (ctx) => budgetVsActualPortable(ctx, { societyId, ranges: [{ id: "ytd", label: "To date", start: range.from, end: today }], annual: { start: range.from, end: fyEnd, label: "Year" }, groupBy: "none" }));
  await after("board: statement of operations (one column)", (ctx) => statementPortable(ctx, { societyId, report: "operations", from: range.from, to: today, frequency: "month", period: { start: range.from, end: today, label: "This year" } }));
  await after("board: balance sheet (compared)", (ctx) => statementPortable(ctx, { societyId, report: "balance_sheet", from: range.from, to: today, frequency: "month", compare: { current: { start: range.from, end: today, label: "Now" }, prior: { start: `${Number(range.from.slice(0, 4)) - 1}${range.from.slice(4)}`, end: `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`, label: "Then" } } }));
  await after("board: budget against actual", (ctx) => budgetVsActualPortable(ctx, { societyId, ranges: [{ id: "range", label: "This year", start: range.from, end: today }], groupBy: "none" }));
  // The board's cash, funds and notable entries: notable entries read the period's own lines and entries (by date).
  const periodLines = (await db.query("journalLines").collect()).filter((line) => line.societyId === societyId && line.entryStatus === "posted" && String(line.entryDate) >= range.from && String(line.entryDate) <= today).length;
  const board = await h.measure((ctx) => ledgerFiguresPortable(ctx, { societyId, from: range.from, to: today, notable: true }));
  assert.ok(board.result.available, `${label}: the board's figures are served from the stored totals`);
  rows.push({ report: "board: cash, funds and notable entries (fiscal year to date)", beforeRequests: snapshot.requests, beforeDocuments: snapshot.documents, afterRequests: 1, afterDocuments: board.counts.documents, afterRanges: board.counts.ranges });
  assert.ok(board.counts.documents <= budget + periodLines * 2, `${label}: the board's figures read the stored rows and the period's lines and entries (${board.counts.documents}, period lines ${periodLines})`);
  assert.ok(board.counts.documents < snapshot.documents, `${label}: the board reads less than the whole books (${board.counts.documents} of ${snapshot.documents})`);
  // A drill-down: the first page of a bank account's balance, against the old read of every line.
  const bank = (await h.measure((ctx) => ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect())).result.find((account) => account.accountType === "Bank")!;
  const drillAfter = await h.measure((ctx) => drillLinesPortable(ctx, { societyId, accountIds: [String(bank._id)], scope: "balance", to: today, currency: "CAD" }));
  const drillBefore = await h.measure((ctx) => booksReportLinesPortable(ctx, { societyId, accountIds: [String(bank._id)], scope: "balance", to: today, currency: "CAD" }));
  rows.push({ report: "drill-down (bank balance, first page)", beforeRequests: 1, beforeDocuments: drillBefore.counts.documents, afterRequests: 1, afterDocuments: drillAfter.counts.documents, afterRanges: drillAfter.counts.ranges });
  const chart = await h.measure((ctx) => chartOfAccountsRegisterPortable(ctx, { societyId }));
  rows.push({ report: "chart of accounts register", beforeRequests: 1, beforeDocuments: snapshot.documents, afterRequests: 1, afterDocuments: chart.counts.documents, afterRanges: chart.counts.ranges });

  console.log(`\n${label}`);
  console.log("report\tbefore: requests / documents\tafter: requests / documents / index ranges");
  for (const row of rows) console.log(`${row.report}\t${row.beforeRequests} / ${row.beforeDocuments.toLocaleString("en-CA")}\t${row.afterRequests} / ${row.afterDocuments.toLocaleString("en-CA")} / ${row.afterRanges}`);

  // Bounded: one request each, within Convex's index-range limit, and (for the statements) far below the books' size.
  for (const row of rows) {
    assert.equal(row.afterRequests, 1, `${label}: ${row.report} is one request`);
    assert.ok(row.afterRanges < 600, `${label}: ${row.report} stays well inside the 4,096 index ranges (${row.afterRanges})`);
  }
  for (const row of rows.filter((item) => !item.report.startsWith("drill") && !item.report.startsWith("board: cash"))) {
    assert.ok(row.afterDocuments <= budget, `${label}: ${row.report} reads ${row.afterDocuments} documents (at most the stored rows, four months of lines and the small tables: ${budget})`);
  }
  assert.ok(ledger.documents <= budget, `${label}: a month of general ledger reads the stored rows and that month's lines (${ledger.documents})`);
  assert.ok(drillAfter.counts.documents <= 2_500, `${label}: a drill-down page is bounded (${drillAfter.counts.documents})`);
  return rows;
}

/* ------------------------------------------------------------ a generated workspace at the review's scale */

let seed = 4242;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const { societyId, accounts, funds } = await h.mutate(async (ctx) => {
    const societyId = await ctx.db.insert("societies", { name: "Scale Co", fiscalYearEnd: "03-31" });
    await seedPortableTestMembership(ctx, societyId);
    const account = (code: string, name: string, accountType: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("financialAccounts", { societyId, connectionId: societyId, externalId: code, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false, ...extra });
    const accounts = [
      await account("1000", "Chequing", "Bank"), await account("1010", "Savings", "Bank"), await account("1100", "Receivables", "Asset"), await account("1500", "Equipment", "Asset", { statementSubtype: "capital_assets" }),
      await account("2000", "Payables", "Liability"), await account("2100", "Visa", "Credit"), await account("3000", "Net assets", "Equity"),
      ...(await Promise.all(Array.from({ length: 12 }, (_, index) => account(`4${index}00`, `Revenue ${index + 1}`, "Income")))),
      ...(await Promise.all(Array.from({ length: 28 }, (_, index) => account(`5${String(index).padStart(2, "0")}0`, `Expense ${index + 1}`, "Expense")))),
    ];
    const funds = await Promise.all(["Youth", "Building", "Endowment"].map((name) => ctx.db.insert("fundRestrictions", { societyId, name, purpose: name, status: "active", fundClass: "externally_restricted", createdAtISO: "x", updatedAtISO: "x" })));
    return { societyId, accounts: accounts.map(String), funds: funds.map(String) };
  });
  const programs = ["Youth", "Arts", "Outreach", "Admin"];
  // About 12,000 lines over three fiscal years: 4,000 entries of three lines, most of them through a bank account.
  for (let batch = 0; batch < 20; batch++) {
    await h.mutate(async (ctx) => {
      for (let index = 0; index < 200; index++) {
        const day = Math.floor(random() * 3 * 365);
        const date = new Date(Date.UTC(2023, 3, 1 + day)).toISOString().slice(0, 10);
        const entryId = await ctx.db.insert("journalEntries", { societyId, date, memo: "Generated", source: pick(["manual", "financialTransactionBackfill", "financialTransactionBackfill", "invoice", "bill", "payroll"]), status: "posted", createdAtISO: "x", updatedAtISO: "x" });
        const amount = 1_000 + Math.floor(random() * 400_000);
        const part = Math.floor(amount / 3);
        const other = pick(accounts.slice(7));
        const line = (accountId: string, side: "debit" | "credit", amountCents: number, lineOrder: number) => ctx.db.insert("journalLines", { societyId, journalEntryId: entryId, accountId, side, amountCents, lineOrder, ...(random() < 0.3 ? { fundRestrictionId: pick(funds) } : {}), ...(random() < 0.5 ? { programCode: pick(programs) } : {}), createdAtISO: "x", updatedAtISO: "x" });
        const income = other.startsWith("financialAccounts") && accounts.indexOf(other) < 19;
        await line(pick(accounts.slice(0, 2)), income ? "debit" : "credit", amount, 0);
        await line(other, income ? "credit" : "debit", amount - part, 1);
        await line(pick(accounts.slice(7)), income ? "credit" : "debit", part, 2);
      }
    });
  }
  await h.mutate(async (ctx) => {
    for (const accountId of accounts.slice(7, 20)) await ctx.db.insert("budgets", { societyId, fiscalYear: "2026", category: "Budget", accountId, plannedCents: 1_000_000, currency: "CAD", createdAtISO: "x", updatedAtISO: "x" });
  });
  const lines = (await db.query("journalLines").collect()).length;
  assert.ok(lines >= 11_000, `about 12,000 lines (${lines})`);
  const built = await h.mutate((ctx) => startBuildPortable(ctx, { societyId }));
  assert.equal(built.state.phase, "ready");
  assert.equal(built.state.cashFlow, "ready");
  const balanceRows = (await db.query("ledgerBalances").collect()).length;
  const cashRows = (await db.query("ledgerCashFlows").collect()).length;
  console.log(`generated workspace: ${lines.toLocaleString("en-CA")} journal lines, ${balanceRows.toLocaleString("en-CA")} stored balance rows, ${cashRows.toLocaleString("en-CA")} stored cash rows (${Math.round(cashRows / 36)} a month)`);
  await measureWorkspace(h, db, societyId, "generated workspace (about 12,000 lines)", "2026-02-17");
}

/* ------------------------------------------------------------ the demo workspace */

{
  const { tables } = await import("../src/lib/staticConvexFixtures");
  const fixture: Record<string, PortableDoc[]> = {};
  for (const [table, rows] of Object.entries(tables as Record<string, PortableDoc[]>)) fixture[table] = JSON.parse(JSON.stringify(rows));
  fixture.users = fixture.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
  const owner = fixture.users.find((user) => user.role === "Owner") ?? fixture.users[0];
  const societyId = String(owner.societyId);
  const db = new MemoryDb({ seed: fixture });
  const h = harness(db, () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: String(owner._id), societyId } as PortablePrincipal));
  const built = await h.mutate((ctx) => startBuildPortable(ctx, { societyId }));
  assert.equal(built.state.phase, "ready");
  await measureWorkspace(h, db, societyId, "demo workspace", "2026-12-04");
}

console.log("\nreport reads stay bounded.");
