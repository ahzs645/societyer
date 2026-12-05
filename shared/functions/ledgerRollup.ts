/**
 * PORTABLE FUNCTIONS: building and checking a workspace's stored monthly
 * balances (shared/ledgerRollup.ts), in bounded steps.
 *
 * Build (re-runnable): a new `generation` (a time-based number, so a copied
 * workspace's lines never look counted already) and then a page of journal
 * lines per step: each line not yet counted in this generation is stamped
 * with its entry's date, status and basis and added to its balance row. Lines
 * written meanwhile are counted by the ledger writer as they are written
 * (shared/functions/ledgerWriter.ts), so each line is counted once. The
 * previous generation's rows are then deleted, and a check starts.
 *
 * Check: every line is counted again from its entry (not from its stamp)
 * into a scratch generation (the negative of the live one), the two sets of
 * rows are compared both ways, and the scratch rows are deleted. Reports use
 * the stored balances only once a check finds no difference and no line
 * whose stamp disagrees with its entry ("ready"). A check during which the
 * books changed is run again (up to three times), since the two counts were
 * taken at different moments.
 *
 * Each step stays well inside one Convex transaction (`ROLLUP_PAGE` lines,
 * one read of each distinct entry, one per balance row touched). Hosted
 * Convex continues with the scheduler (convex/financeSnapshots.ts); the
 * local runtimes, which have no per-transaction limits, run every step in
 * the one call.
 */
import type { PortableDoc, PortableDbWriter, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable } from "./permissions";
import { requireSocietyMembership } from "./access";
import {
  ZERO_AMOUNTS,
  accumulate,
  amountsOf,
  contributionOf,
  isZeroAmounts,
  keyString,
  sameAmounts,
  sameStamp,
  stampFields,
  stampOf,
  storedStampOf,
  type BalanceAmounts,
  type BalanceKey,
  type BalanceRow,
} from "../ledgerRollup";
import { applyBalanceDelta, rollupStateRow, unwrappedLedgerDb, type RollupStateRow } from "./ledgerWriter";
import {
  CASH_FLOW_VERSION,
  ZERO_CASH_AMOUNTS,
  cashAccountIdsOf,
  cashAmountsOf,
  cashFlowKeyString,
  entryCashFlows,
  isZeroCashAmounts,
  keyOfCashRow,
  sameCashAmounts,
  sameIdSet,
  type CashFlowAmounts,
  type CashFlowKey,
  type CashFlowRow,
} from "../cashFlowRollup";
import { applyCashFlowDelta, type CashFlowStateFields } from "./ledgerCashWriter";
import type { BooksAccount } from "../booksReports";

/** Journal lines per build or check step, and balance rows per compare or delete step. */
export const ROLLUP_PAGE = 400;
export const ROLLUP_ROW_PAGE = 500;
const VERIFY_ATTEMPTS = 3;
const DIFFERENCES_KEPT = 25;
const LOCAL_STEP_LIMIT = 100_000;
export const ROLLUP_STALE_MS = 90_000;

type StateRow = RollupStateRow & CashFlowStateFields & {
  cashDifferenceCount?: number;
  autoBuildVersion?: number;
  autoBuildAtISO?: string;
  previousGeneration?: number;
  stage?: string;
  driver: "server" | "client";
  step: number;
  cursor?: string;
  linesScanned: number;
  linesCounted: number;
  startedAtISO: string;
  heartbeatAtISO: string;
  builtAtISO?: string;
  verifyStartedAtISO?: string;
  verifyRevision?: number;
  verifyAttempts?: number;
  verifiedAtISO?: string;
  differenceCount?: number;
  differences?: Difference[];
  stampMismatchCount?: number;
  error?: string;
};

type Difference = {
  accountId: string; month: string; basis: string; status: string; fundKey: string; programKey: string;
  storedDebitCents: number; storedCreditCents: number; countedDebitCents: number; countedCreditCents: number; storedLineCount: number; countedLineCount: number;
};

type BalanceDoc = PortableDoc & BalanceRow & { societyId: string; generation: number };
type CashDoc = PortableDoc & CashFlowRow & { societyId: string; generation: number };

/** Whether this build counts cash movements (built with them, and not stale). */
function cashOn(state: StateRow) {
  return state.cashFlowVersion === CASH_FLOW_VERSION && Array.isArray(state.cashAccountIds) && !state.cashFlowStale;
}

/** The cash and bank accounts as the chart has them now. */
async function currentCashAccountIds(db: PortableDbWriter | PortableQueryCtx["db"], societyId: string) {
  const accounts = await db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return cashAccountIdsOf(accounts as unknown as BooksAccount[]);
}

/**
 * The stored cash movements' standing: "ready" (the cash flow statement reads
 * them), "missing" (built before they existed: build again), "stale" (a cash
 * account changed: build again), "mismatch" (the check found a difference),
 * or "pending" while the balances are not ready.
 */
export type CashFlowStanding = "ready" | "missing" | "stale" | "mismatch" | "pending";

function cashStanding(state: StateRow | null): CashFlowStanding {
  if (!state || state.phase !== "ready") return "pending";
  if (state.cashFlowVersion !== CASH_FLOW_VERSION || !Array.isArray(state.cashAccountIds)) return "missing";
  if (state.cashFlowStale) return "stale";
  if ((state.cashDifferenceCount ?? 0) > 0) return "mismatch";
  return "ready";
}

function driverOf(ctx: PortableQueryCtx): "server" | "client" {
  return ctx.principal.runtime === "convex-hosted" ? "server" : "client";
}

/** What screens show of the stored balances. */
export function rollupView(state: StateRow | null) {
  if (!state) return { phase: "none" as const, ready: false };
  return {
    phase: state.phase,
    stage: state.stage,
    ready: state.phase === "ready",
    running: state.phase === "building" || state.phase === "cleaning" || state.phase === "verifying",
    linesScanned: state.linesScanned,
    linesCounted: state.linesCounted,
    startedAtISO: state.startedAtISO,
    builtAtISO: state.builtAtISO,
    verifiedAtISO: state.verifiedAtISO,
    differenceCount: state.differenceCount ?? 0,
    stampMismatchCount: state.stampMismatchCount ?? 0,
    error: state.error,
    stale: Date.now() - Date.parse(state.heartbeatAtISO) > ROLLUP_STALE_MS,
    cashFlow: cashStanding(state),
    cashDifferenceCount: state.cashDifferenceCount ?? 0,
    autoBuildAtISO: state.autoBuildAtISO,
  };
}

async function ledgerRevision(db: PortableDbWriter | PortableQueryCtx["db"], societyId: string) {
  const row = await db.query("financeRevisions").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  return Number(row?.ledgerRevision ?? 0);
}

/* ------------------------------------------------------------ start */

/** Build (or rebuild) the stored balances, then check them. Runs the first step now. */
/** `maxSteps` (checks only) stops after that many steps, to interleave writes with a build. */
export async function startBuildPortable(ctx: PortableMutationCtx, { societyId, maxSteps }: { societyId: string; maxSteps?: number }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  return startBuildFor(ctx, societyId, { maxSteps });
}

/**
 * Start a build without the permission check: the caller has checked it
 * (startBuildPortable), or is the build started on a person's first visit
 * (ensureBuiltPortable) or the owner's maintenance command.
 */
export async function startBuildFor(ctx: PortableMutationCtx, societyId: string, options: { maxSteps?: number; auto?: boolean; defer?: boolean } = {}): Promise<RollupStepResult> {
  const { maxSteps } = options;
  const db = unwrappedLedgerDb(ctx.db);
  const state = (await rollupStateRow(db, societyId)) as StateRow | null;
  if (state && isRunning(state) && Date.now() - Date.parse(state.heartbeatAtISO) < ROLLUP_STALE_MS) throw new Error("The stored balances are already being built or checked.");
  const nowISO = new Date().toISOString();
  // Time-based, and never the same as the last one: lines copied from another
  // deployment carry that deployment's generation and are counted again.
  const generation = Math.max(Date.now(), (state?.generation ?? 0) + 1);
  const fields = {
    societyId,
    generation,
    previousGeneration: state && state.generation !== generation ? state.generation : undefined,
    phase: "building",
    stage: undefined,
    driver: driverOf(ctx),
    step: 0,
    cursor: undefined,
    linesScanned: 0,
    linesCounted: 0,
    startedAtISO: nowISO,
    heartbeatAtISO: nowISO,
    builtAtISO: undefined,
    verifyStartedAtISO: undefined,
    verifyRevision: undefined,
    verifyAttempts: 0,
    verifiedAtISO: undefined,
    differenceCount: undefined,
    differences: undefined,
    stampMismatchCount: undefined,
    error: undefined,
    cashFlowVersion: CASH_FLOW_VERSION,
    cashAccountIds: await currentCashAccountIds(db, societyId),
    cashFlowStale: false,
    cashDifferenceCount: undefined,
    ...(options.auto ? { autoBuildVersion: CASH_FLOW_VERSION, autoBuildAtISO: nowISO } : {}),
  };
  const id = state ? String(state._id) : await db.insert("ledgerRollupStates", fields);
  if (state) await db.patch(id, fields);
  // The owner's command starts many workspaces in one call: each continues in a scheduled step.
  if (options.defer) return { state: rollupView({ ...(state ?? {}), ...fields, _id: id } as StateRow), more: true, id, step: 0 };
  return runSteps(ctx, id, undefined, maxSteps);
}

/**
 * Whether a workspace's stored totals should be built without anyone asking:
 * never built, or built and checked before the cash movements existed. Once
 * per workspace and version (`autoBuildVersion`); a build that fails or finds
 * a difference waits for someone to press "Build again".
 */
export function autoBuildWanted(state: StateRow | null): boolean {
  if (!state) return true;
  if (state.autoBuildVersion === CASH_FLOW_VERSION) return false;
  return state.phase === "ready" && cashStanding(state) === "missing";
}

/**
 * The first time someone who may write to the books opens a finance page:
 * start the build and its check in the background if the workspace wants one
 * (autoBuildWanted). Never starts a second job: a build or check that is
 * running is left alone. Reports keep reading the lines until the check passes.
 */
export async function ensureBuiltPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const state = (await rollupStateRow(unwrappedLedgerDb(ctx.db), societyId)) as StateRow | null;
  if (state && isRunning(state)) return { started: false as const, state: rollupView(state), more: false, id: String(state._id), step: state.step };
  if (!autoBuildWanted(state)) return { started: false as const, state: rollupView(state), more: false, id: state ? String(state._id) : null, step: state?.step ?? 0 };
  return { started: true as const, ...(await startBuildFor(ctx, societyId, { auto: true, defer: driverOf(ctx) === "server" })) };
}

/** Check stored balances that are built (again, if checked before). */
export async function startVerifyPortable(ctx: PortableMutationCtx, { societyId, maxSteps }: { societyId: string; maxSteps?: number }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const db = unwrappedLedgerDb(ctx.db);
  const state = (await rollupStateRow(db, societyId)) as StateRow | null;
  if (!state || state.phase === "building" || state.phase === "cleaning") throw new Error("Build the stored balances before checking them.");
  if (isRunning(state) && Date.now() - Date.parse(state.heartbeatAtISO) < ROLLUP_STALE_MS) throw new Error("The stored balances are already being checked.");
  await db.patch(String(state._id), await verifyStart(db, state, 0));
  return runSteps(ctx, String(state._id), undefined, maxSteps);
}

/** Continue a build or check: the local runtimes' driver, and resuming a server one that stopped. */
export async function continuePortable(ctx: PortableMutationCtx, { societyId, maxSteps }: { societyId: string; maxSteps?: number }) {
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const state = (await rollupStateRow(unwrappedLedgerDb(ctx.db), societyId)) as StateRow | null;
  if (!state || !isRunning(state)) return { state: rollupView(state), more: false, id: state ? String(state._id) : null, step: state?.step ?? 0 };
  if (state.driver === "server" && Date.now() - Date.parse(state.heartbeatAtISO) < ROLLUP_STALE_MS) return { state: rollupView(state), more: false, id: String(state._id), step: state.step };
  return runSteps(ctx, String(state._id), undefined, maxSteps);
}

/** The stored balances' status for a workspace. */
export async function statusPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return rollupView((await rollupStateRow(ctx.db, societyId)) as StateRow | null);
}

function isRunning(state: StateRow) {
  return state.phase === "building" || state.phase === "cleaning" || state.phase === "verifying";
}

async function verifyStart(db: PortableDbWriter, state: StateRow, attempts: number): Promise<Partial<StateRow>> {
  const nowISO = new Date().toISOString();
  return {
    phase: "verifying",
    stage: "scan",
    cursor: undefined,
    linesScanned: 0,
    verifyStartedAtISO: nowISO,
    verifyRevision: await ledgerRevision(db, state.societyId),
    verifyAttempts: attempts,
    differenceCount: 0,
    differences: [],
    stampMismatchCount: 0,
    cashDifferenceCount: 0,
    heartbeatAtISO: nowISO,
  };
}

/* ------------------------------------------------------------ steps */

export type RollupStepResult = { state: ReturnType<typeof rollupView>; more: boolean; id: string | null; step: number };

/** Run the next step (on the local runtimes, every step). `expectedStep` makes an overtaken scheduled step do nothing. */
export async function runSteps(ctx: PortableMutationCtx, stateId: string, expectedStep?: number, maxSteps?: number): Promise<RollupStepResult> {
  const limit = maxSteps ?? (driverOf(ctx) === "client" ? LOCAL_STEP_LIMIT : 1);
  let result = await runStep(ctx, stateId, expectedStep);
  for (let steps = 1; result.more && steps < limit; steps++) result = await runStep(ctx, stateId);
  return result;
}

async function runStep(ctx: PortableMutationCtx, stateId: string, expectedStep?: number): Promise<RollupStepResult> {
  const db = unwrappedLedgerDb(ctx.db);
  const state = await db.get<StateRow>(stateId, "ledgerRollupStates");
  if (!state) throw new Error("The stored balances were not found.");
  if (!isRunning(state) || (expectedStep !== undefined && state.step !== expectedStep)) return { state: rollupView(state), more: false, id: stateId, step: state.step };
  let patch: Partial<StateRow>;
  try {
    patch = await stepFor(db, state);
  } catch (error) {
    patch = { phase: "failed", error: error instanceof Error ? error.message.slice(0, 500) : "The step failed." };
  }
  const changes: Partial<StateRow> = { ...patch, step: state.step + 1, heartbeatAtISO: new Date().toISOString() };
  await db.patch(stateId, changes);
  const next = { ...state, ...changes } as StateRow;
  return { state: rollupView(next), more: isRunning(next), id: stateId, step: next.step };
}

async function stepFor(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  if (state.phase === "building") return buildStep(db, state);
  if (state.phase === "cleaning") return cleanStep(db, state);
  if (state.stage === "scan") return scanStep(db, state);
  if (state.stage === "compare_check") return compareStep(db, state, "check");
  if (state.stage === "compare_live") return compareStep(db, state, "live");
  if (state.stage === "compare_cash_check") return compareCashStep(db, state, "check");
  if (state.stage === "compare_cash_live") return compareCashStep(db, state, "live");
  return cleanupCheckStep(db, state);
}

/** Entries of a page of lines, read once each. */
async function entriesOf(db: PortableDbWriter, lines: readonly PortableDoc[]) {
  const ids = [...new Set(lines.map((line) => String(line.journalEntryId ?? "")).filter(Boolean))];
  const rows = await Promise.all(ids.map((id) => db.get(id, "journalEntries")));
  return new Map(ids.map((id, index) => [id, rows[index]]));
}

async function writeDeltas(db: PortableDbWriter, societyId: string, generation: number, deltas: Map<string, { key: BalanceKey; amounts: BalanceAmounts }>) {
  const nowISO = new Date().toISOString();
  for (const { key, amounts } of deltas.values()) await applyBalanceDelta(db, null, societyId, generation, key, amounts, nowISO);
}

/**
 * The cash movements of a page of lines: each line's entry is attributed as a
 * whole (all its lines decide whether it touches cash), counting only the
 * page's lines. Adds them to `generation` (the build's, or the check's).
 */
async function writeCashFlows(db: PortableDbWriter, state: StateRow, generation: number, page: readonly PortableDoc[], entries: Map<string, PortableDoc | null>) {
  if (!cashOn(state)) return;
  const cash = new Set(state.cashAccountIds ?? []);
  const pageIds = new Set(page.map((line) => String(line._id)));
  const entryIds = [...new Set(page.map((line) => String(line.journalEntryId ?? "")).filter(Boolean))];
  const linesByEntry = await Promise.all(entryIds.map((id) => db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", id)).omitFields("rawJson").collect()));
  const deltas = new Map<string, { key: CashFlowKey; amounts: CashFlowAmounts }>();
  entryIds.forEach((entryId, index) => {
    // The page's own copies, so a line is counted as this step saw it.
    const lines = linesByEntry[index].map((line) => page.find((own) => String(own._id) === String(line._id)) ?? line);
    for (const { key, amounts } of entryCashFlows(entries.get(entryId) ?? null, lines, cash, (line) => pageIds.has(String(line._id)))) {
      const id = cashFlowKeyString(key);
      const current = deltas.get(id);
      deltas.set(id, { key, amounts: current ? { debitCents: current.amounts.debitCents + amounts.debitCents, creditCents: current.amounts.creditCents + amounts.creditCents, lineCount: current.amounts.lineCount + amounts.lineCount } : amounts });
    }
  });
  const nowISO = new Date().toISOString();
  for (const { key, amounts } of deltas.values()) await applyCashFlowDelta(db, null, state.societyId, generation, key, amounts, nowISO);
}

/**
 * The next lines not yet counted in this build: never counted (no
 * generation), or counted in an earlier one. Each step takes lines out of
 * this range by counting them, and the ledger writer takes out the ones it
 * writes, so no cursor is kept and none can drift as lines come and go.
 */
async function uncountedLines(db: PortableDbWriter, state: StateRow) {
  const [never, earlier] = await Promise.all([
    db.query("journalLines").withIndex("by_society_rollup", (q) => q.eq("societyId", state.societyId).eq("rollupGeneration", undefined)).take(ROLLUP_PAGE),
    db.query("journalLines").withIndex("by_society_rollup", (q) => q.eq("societyId", state.societyId).lt("rollupGeneration", state.generation)).take(ROLLUP_PAGE),
  ]);
  const byId = new Map<string, PortableDoc>();
  for (const line of [...never, ...earlier]) if (line.rollupGeneration !== state.generation) byId.set(String(line._id), line);
  return [...byId.values()].slice(0, ROLLUP_PAGE);
}

async function buildStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  const lines = await uncountedLines(db, state);
  const page = { page: lines, isDone: lines.length === 0 };
  const entries = await entriesOf(db, page.page);
  const deltas = new Map<string, { key: BalanceKey; amounts: BalanceAmounts }>();
  let counted = 0;
  for (const line of page.page) {
    const stamp = stampOf(entries.get(String(line.journalEntryId ?? "")) ?? null);
    await db.patch(String(line._id), { ...stampFields(stamp), rollupGeneration: state.generation });
    const { key, amounts } = contributionOf(line, stamp);
    accumulate(deltas, key, amounts);
    counted += 1;
  }
  await writeDeltas(db, state.societyId, state.generation, deltas);
  await writeCashFlows(db, state, state.generation, page.page, entries);
  const progress = { linesScanned: state.linesScanned + page.page.length, linesCounted: state.linesCounted + counted };
  if (!page.isDone) return progress;
  return { ...progress, cursor: undefined, phase: "cleaning" };
}

/** Delete the previous build's rows, and any check rows left by a stopped check. */
async function cleanStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  for (const table of ["ledgerBalances", "ledgerCashFlows"] as const) {
    for (const generation of [state.previousGeneration, state.previousGeneration !== undefined ? -state.previousGeneration : undefined, -state.generation]) {
      if (generation === undefined) continue;
      const rows = await db.query(table).withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", generation)).take(ROLLUP_ROW_PAGE);
      if (rows.length) {
        for (const row of rows) await db.delete(String(row._id));
        return {};
      }
    }
  }
  const nowISO = new Date().toISOString();
  return { previousGeneration: undefined, builtAtISO: nowISO, ...(await verifyStart(db, state, 0)) };
}

async function scanStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  const page = await db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", state.societyId)).paginate({ numItems: ROLLUP_PAGE, cursor: state.cursor ?? null });
  const entries = await entriesOf(db, page.page);
  const deltas = new Map<string, { key: BalanceKey; amounts: BalanceAmounts }>();
  let mismatches = state.stampMismatchCount ?? 0;
  for (const line of page.page) {
    // Counted from the entry itself, not from the line's copy of it.
    const stamp = stampOf(entries.get(String(line.journalEntryId ?? "")) ?? null);
    if (!sameStamp(storedStampOf(line), stamp) || line.rollupGeneration !== state.generation) mismatches += 1;
    const { key, amounts } = contributionOf(line, stamp);
    accumulate(deltas, key, amounts);
  }
  await writeDeltas(db, state.societyId, -state.generation, deltas);
  // Every line is attributed again from its entry and that entry's lines, into the check's rows.
  await writeCashFlows(db, state, -state.generation, page.page, entries);
  const scanned = state.linesScanned + page.page.length;
  if (!page.isDone) return { linesScanned: scanned, stampMismatchCount: mismatches, cursor: page.continueCursor };
  return { linesScanned: scanned, stampMismatchCount: mismatches, cursor: undefined, stage: "compare_check" };
}

function differenceOf(stored: BalanceAmounts, counted: BalanceAmounts, key: BalanceKey): Difference {
  return {
    accountId: key.accountId, month: key.month, basis: key.basis, status: key.status, fundKey: key.fundKey, programKey: key.programKey,
    storedDebitCents: stored.debitCents, storedCreditCents: stored.creditCents, countedDebitCents: counted.debitCents, countedCreditCents: counted.creditCents,
    storedLineCount: stored.lineCount, countedLineCount: counted.lineCount,
  };
}

const keyOfRow = (row: BalanceDoc): BalanceKey => ({ accountId: row.accountId, month: row.month, basis: row.basis, status: row.status, fundKey: row.fundKey, programKey: row.programKey });

/** Compare one page of rows (the recount's, or the stored ones) with their counterparts. */
async function compareStep(db: PortableDbWriter, state: StateRow, side: "check" | "live"): Promise<Partial<StateRow>> {
  const from = side === "check" ? -state.generation : state.generation;
  const other = -from;
  const page = await db.query<BalanceDoc>("ledgerBalances").withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", from)).paginate({ numItems: ROLLUP_ROW_PAGE, cursor: state.cursor ?? null });
  const differences = [...(state.differences ?? [])];
  let count = state.differenceCount ?? 0;
  for (const row of page.page) {
    const key = keyOfRow(row);
    const counterpart = await db
      .query<BalanceDoc>("ledgerBalances")
      .withIndex("by_key", (q) => q.eq("societyId", state.societyId).eq("generation", other).eq("accountId", key.accountId).eq("month", key.month).eq("basis", key.basis).eq("status", key.status).eq("fundKey", key.fundKey).eq("programKey", key.programKey))
      .first();
    const mine = amountsOf(row);
    const theirs = counterpart ? amountsOf(counterpart) : ZERO_AMOUNTS;
    // Each pair is compared once: from the recount's side, and from the stored side only when the recount has no row.
    if (side === "live" && counterpart) continue;
    if (sameAmounts(mine, theirs) || (side === "live" && isZeroAmounts(mine))) continue;
    count += 1;
    if (differences.length < DIFFERENCES_KEPT) differences.push(side === "check" ? differenceOf(theirs, mine, key) : differenceOf(mine, theirs, key));
  }
  const progress = { differences, differenceCount: count };
  if (!page.isDone) return { ...progress, cursor: page.continueCursor };
  return { ...progress, cursor: undefined, stage: side === "check" ? "compare_live" : cashOn(state) ? "compare_cash_check" : "cleanup" };
}

/** The same comparison for the cash movements (differences counted apart: they keep only the cash flow statement on the lines). */
async function compareCashStep(db: PortableDbWriter, state: StateRow, side: "check" | "live"): Promise<Partial<StateRow>> {
  const from = side === "check" ? -state.generation : state.generation;
  const other = -from;
  const page = await db.query<CashDoc>("ledgerCashFlows").withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", from)).paginate({ numItems: ROLLUP_ROW_PAGE, cursor: state.cursor ?? null });
  let count = state.cashDifferenceCount ?? 0;
  for (const row of page.page) {
    const key = keyOfCashRow(row);
    const counterpart = await db
      .query<CashDoc>("ledgerCashFlows")
      .withIndex("by_key", (q) => q.eq("societyId", state.societyId).eq("generation", other).eq("accountId", key.accountId).eq("month", key.month).eq("basis", key.basis).eq("opening", key.opening).eq("cashKey", key.cashKey).eq("fundKey", key.fundKey).eq("programKey", key.programKey))
      .first();
    const mine = cashAmountsOf(row);
    const theirs = counterpart ? cashAmountsOf(counterpart) : ZERO_CASH_AMOUNTS;
    if (side === "live" && counterpart) continue;
    if (sameCashAmounts(mine, theirs) || (side === "live" && isZeroCashAmounts(mine))) continue;
    count += 1;
  }
  if (!page.isDone) return { cashDifferenceCount: count, cursor: page.continueCursor };
  return { cashDifferenceCount: count, cursor: undefined, stage: side === "check" ? "compare_cash_live" : "cleanup" };
}

async function cleanupCheckStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  for (const table of ["ledgerBalances", "ledgerCashFlows"] as const) {
    const rows = await db.query(table).withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", -state.generation)).take(ROLLUP_ROW_PAGE);
    if (rows.length) {
      for (const row of rows) await db.delete(String(row._id));
      return {};
    }
  }
  // The books changed while the two counts were taken: count again.
  const revision = await ledgerRevision(db, state.societyId);
  const clean = (state.differenceCount ?? 0) === 0 && (state.stampMismatchCount ?? 0) === 0;
  const cashClean = !cashOn(state) || (state.cashDifferenceCount ?? 0) === 0;
  if ((!clean || !cashClean) && revision !== state.verifyRevision && (state.verifyAttempts ?? 0) + 1 < VERIFY_ATTEMPTS) {
    return verifyStart(db, state, (state.verifyAttempts ?? 0) + 1);
  }
  // Cash accounts changed some way the writer did not see: the cash movements wait for a build.
  const stale = cashOn(state) && !sameIdSet(state.cashAccountIds ?? [], await currentCashAccountIds(db, state.societyId));
  return { stage: undefined, cursor: undefined, phase: clean ? "ready" : "mismatch", verifiedAtISO: new Date().toISOString(), ...(stale ? { cashFlowStale: true } : {}) };
}

/* ------------------------------------------------------------ reads for reports */

/** The generation reports may read, or null: only stored balances that were built and checked with no difference. */
export async function readyGeneration(ctx: PortableQueryCtx, societyId: string): Promise<number | null> {
  const state = (await rollupStateRow(ctx.db, societyId)) as StateRow | null;
  return state && state.phase === "ready" ? state.generation : null;
}

/** Every stored balance row of a generation (one index range; a workspace has hundreds to a few thousand). */
export async function balanceRows(ctx: PortableQueryCtx, societyId: string, generation: number): Promise<BalanceRow[]> {
  const rows = await ctx.db.query<BalanceDoc>("ledgerBalances").withIndex("by_society_gen_month", (q) => q.eq("societyId", societyId).eq("generation", generation)).collect();
  return rows.map((row) => ({ ...keyOfRow(row), ...amountsOf(row) }));
}

/**
 * The generation and cash accounts the cash flow statement may read, or
 * null: only cash movements built with the balances, checked with no
 * difference and not stale. The caller also compares the cash accounts with
 * the chart it reads (`sameIdSet`), so a change no writer saw is never served.
 */
export async function readyCashFlows(ctx: PortableQueryCtx, societyId: string): Promise<{ generation: number; cashAccountIds: string[] } | null> {
  const state = (await rollupStateRow(ctx.db, societyId)) as StateRow | null;
  if (cashStanding(state) !== "ready" || !state) return null;
  return { generation: state.generation, cashAccountIds: state.cashAccountIds ?? [] };
}

/** The stored cash-movement rows of a generation for months first..last (one index range). */
export async function cashFlowRows(ctx: PortableQueryCtx, societyId: string, generation: number, months: { first: string; last: string }): Promise<CashFlowRow[]> {
  const rows = await ctx.db.query<CashDoc>("ledgerCashFlows").withIndex("by_society_gen_month", (q) => q.eq("societyId", societyId).eq("generation", generation).gte("month", months.first).lte("month", months.last)).collect();
  return rows.map((row) => ({ ...keyOfCashRow(row), ...cashAmountsOf(row) }));
}

/** Posted lines dated in [from, to] (by the copy of their entry's date), for months a report cuts through. */
export async function datedPostedLines(ctx: PortableQueryCtx, societyId: string, from: string, to: string) {
  return ctx.db.query("journalLines").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("entryStatus", "posted").gte("entryDate", from).lte("entryDate", to)).omitFields("rawJson").collect();
}

export { keyString };
