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

/** Journal lines per build or check step, and balance rows per compare or delete step. */
export const ROLLUP_PAGE = 400;
export const ROLLUP_ROW_PAGE = 500;
const VERIFY_ATTEMPTS = 3;
const DIFFERENCES_KEPT = 25;
const LOCAL_STEP_LIMIT = 100_000;
export const ROLLUP_STALE_MS = 90_000;

type StateRow = RollupStateRow & {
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
  };
  const id = state ? String(state._id) : await db.insert("ledgerRollupStates", fields);
  if (state) await db.patch(id, fields);
  return runSteps(ctx, id, undefined, maxSteps);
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
  const progress = { linesScanned: state.linesScanned + page.page.length, linesCounted: state.linesCounted + counted };
  if (!page.isDone) return progress;
  return { ...progress, cursor: undefined, phase: "cleaning" };
}

/** Delete the previous build's rows, and any check rows left by a stopped check. */
async function cleanStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  for (const generation of [state.previousGeneration, state.previousGeneration !== undefined ? -state.previousGeneration : undefined, -state.generation]) {
    if (generation === undefined) continue;
    const rows = await db.query("ledgerBalances").withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", generation)).take(ROLLUP_ROW_PAGE);
    if (rows.length) {
      for (const row of rows) await db.delete(String(row._id));
      return {};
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
  return { ...progress, cursor: undefined, stage: side === "check" ? "compare_live" : "cleanup" };
}

async function cleanupCheckStep(db: PortableDbWriter, state: StateRow): Promise<Partial<StateRow>> {
  const rows = await db.query("ledgerBalances").withIndex("by_society_gen_month", (q) => q.eq("societyId", state.societyId).eq("generation", -state.generation)).take(ROLLUP_ROW_PAGE);
  if (rows.length) {
    for (const row of rows) await db.delete(String(row._id));
    return {};
  }
  // The books changed while the two counts were taken: count again.
  const revision = await ledgerRevision(db, state.societyId);
  const clean = (state.differenceCount ?? 0) === 0 && (state.stampMismatchCount ?? 0) === 0;
  if (!clean && revision !== state.verifyRevision && (state.verifyAttempts ?? 0) + 1 < VERIFY_ATTEMPTS) {
    return verifyStart(db, state, (state.verifyAttempts ?? 0) + 1);
  }
  return { stage: undefined, cursor: undefined, phase: clean ? "ready" : "mismatch", verifiedAtISO: new Date().toISOString() };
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

/** Posted lines dated in [from, to] (by the copy of their entry's date), for months a report cuts through. */
export async function datedPostedLines(ctx: PortableQueryCtx, societyId: string, from: string, to: string) {
  return ctx.db.query("journalLines").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("entryStatus", "posted").gte("entryDate", from).lte("entryDate", to)).omitFields("rawJson").collect();
}

export { keyString };
