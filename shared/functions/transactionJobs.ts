/**
 * PORTABLE FUNCTIONS: long-running work on bank lines, a page at a time.
 *
 * Applying rules to past lines, undoing such a run, suggesting categories for
 * existing lines and undoing a statement import can each touch thousands of
 * lines, and every changed line that is posted reads its journal entry and
 * rewrites it. One Convex mutation may read at most 4,096 index ranges
 * (shared/workspaceTransfer/batchLimits.ts), so a job works in steps:
 *
 * - count: read the workspace's lines in pages of `JOB_PAGE.count` (no
 *   lookups) to know what the job will touch, so the screen can say
 *   "320 of 1,150 updated";
 * - write: pages of `JOB_PAGE.write` lines. A changed line costs about five
 *   index ranges (its journal read once, shared by the books lock and the
 *   sync; the transaction re-read after the patch; the change-log entry), so
 *   a full page stays near 750 of the 4,096;
 * - undo_import checks every line of the import first and removes nothing if
 *   any line is held (see lineRemovalBlocker);
 * - cite_documents (no count phase) records the documents existing journal
 *   entries, journal lines and claim items cite in the citation link table,
 *   `CITATION_BACKFILL_PAGE` rows a step (shared/functions/financeCitations.ts);
 * - number_entries gives existing journal entries their numbers: the count
 *   phase places entries numbered before the run, the write phase numbers the
 *   rest in date order (shared/functions/journalNumberReports.ts).
 *
 * Each step saves where it stopped (`cursor`) on the job row, so a step that
 * fails changes nothing and the job can be resumed; doing a page twice is
 * harmless (an applied line no longer matches, a restored line no longer
 * carries the batch). Each step reads one paginated range, which hosted
 * Convex requires. Hosted Convex continues a job with the scheduler
 * (convex/transactionRules.ts); the local runtimes have no scheduler, so the
 * screen following the job continues it (`driver` "client"), several steps
 * per call.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned } from "./access";
import { requirePermissionPortable } from "./permissions";
import { createPostedJournalReader, createTransactionBooksLock, createTransactionJournalSync, patchTransactionWithJournal } from "./accounting";
import { createLedgerChangeRecorder, recordTransactionChange } from "./ledgerChangeLog";
import { tagGroupLookup } from "../financeTags";
import {
  findApplicableRule,
  restoreRuleFieldsPatch,
  ruleDisplayName,
  rulePatchForTransaction,
  ruleProblems,
  ruleReferenceIndex,
  sortRules,
  type RuleActions,
  type RuleBudgetLike,
  type RuleCondition,
  type TransactionRuleLike,
} from "../transactionRules";
import { canSuggestFor } from "../categorySuggestions";
import { lineRemovalBlocker, lineSource, loadActiveRules, loadRemovalContext, loadSuggestionContext, logRemovedLine, removeLine, suggestionFor, type BankLineRow } from "./bankLines";
import { citationBackfillStep } from "./financeCitations";
import { countStep as countJournalNumbers, writeStep as writeJournalNumbers } from "./journalNumberReports";

/** Lines read per step: counting reads only; writing may repost each line's journal entry. */
export const JOB_PAGE = { count: 1000, write: 150, check: 300 } as const;
/** A server job not heard from for this long may be resumed from the screen. */
export const JOB_STALE_MS = 90_000;
/** Steps one call runs on the local runtimes (no per-transaction limits there). */
const LOCAL_STEPS_PER_CALL = 20;
const MAX_BLOCKERS = 25;

export type JobKind = "apply_rules" | "undo_rules" | "suggest" | "undo_import" | "cite_documents" | "number_entries";

export type JobRow = PortableDoc & {
  societyId: string;
  kind: JobKind;
  status: "running" | "done" | "blocked" | "failed";
  phase: "count" | "write";
  driver: "server" | "client";
  step: number;
  cursor?: string;
  ruleId?: string;
  batchId?: string;
  undoesJobId?: string;
  undoneByJobId?: string;
  importId?: string;
  total: number;
  scanned: number;
  processed: number;
  changed: number;
  skippedLocked: number;
  byRule?: Array<{ ruleId: string; name: string; count: number }>;
  skippedRules?: Array<{ name: string; problem: string }>;
  blockers?: Array<{ transactionId: string; date: string; description: string; amountCents: number; reason: string }>;
  blockedCount?: number;
  error?: string;
  startedByUserId?: string;
  startedByName: string;
  startedAtISO: string;
  heartbeatAtISO: string;
  finishedAtISO?: string;
};

type TxnRow = BankLineRow & {
  ruleApplication?: { batchId?: string; previous?: Record<string, unknown> };
};

type RuleRow = PortableDoc & TransactionRuleLike & { _id: string; societyId: string };

const KIND_LABEL: Record<JobKind, string> = {
  apply_rules: "Applying rules",
  undo_rules: "Undoing a rule run",
  suggest: "Suggesting categories",
  undo_import: "Undoing an import",
  cite_documents: "Linking documents to the books",
  number_entries: "Numbering journal entries",
};

export function jobDriver(ctx: PortableQueryCtx): JobRow["driver"] {
  return ctx.principal.runtime === "convex-hosted" ? "server" : "client";
}

/** What the screen shows of a job. */
export function jobView(job: JobRow) {
  return {
    _id: String(job._id),
    kind: job.kind,
    label: KIND_LABEL[job.kind],
    status: job.status,
    phase: job.phase,
    driver: job.driver,
    step: job.step,
    ruleId: job.ruleId ? String(job.ruleId) : undefined,
    batchId: job.batchId,
    undoesJobId: job.undoesJobId ? String(job.undoesJobId) : undefined,
    undoneByJobId: job.undoneByJobId ? String(job.undoneByJobId) : undefined,
    importId: job.importId ? String(job.importId) : undefined,
    total: job.total,
    scanned: job.scanned,
    processed: job.processed,
    changed: job.changed,
    skippedLocked: job.skippedLocked,
    byRule: job.byRule ?? [],
    skippedRules: job.skippedRules ?? [],
    blockers: job.blockers ?? [],
    blockedCount: job.blockedCount ?? 0,
    error: job.error,
    startedByName: job.startedByName,
    startedAtISO: job.startedAtISO,
    heartbeatAtISO: job.heartbeatAtISO,
    finishedAtISO: job.finishedAtISO,
  };
}
export type JobView = ReturnType<typeof jobView>;

async function runningJob(ctx: PortableQueryCtx, societyId: string): Promise<JobRow | null> {
  return ctx.db.query<JobRow>("transactionBatchJobs").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "running")).first();
}

async function refuseWhileRunning(ctx: PortableQueryCtx, societyId: string) {
  const running = await runningJob(ctx, societyId);
  if (!running) return;
  const progress = running.phase === "count" ? "it is still counting" : `${running.processed.toLocaleString("en-CA")} of ${running.total.toLocaleString("en-CA")} done`;
  throw new Error(`${KIND_LABEL[running.kind]} is still running (${progress}). Wait for it to finish, or resume it if it stopped.`);
}

/** Who started a job; maintenance starts the citation backfill without a member (`_id` absent). */
type Starter = { _id?: string; displayName?: string; name?: string; email?: string };

async function createJob(ctx: PortableMutationCtx, societyId: string, user: Starter, fields: Partial<JobRow> & { kind: JobKind }) {
  const nowISO = new Date().toISOString();
  const userId = user._id ? String(user._id) : "";
  return ctx.db.insert("transactionBatchJobs", {
    societyId,
    status: "running",
    phase: "count",
    driver: jobDriver(ctx),
    step: 0,
    total: 0,
    scanned: 0,
    processed: 0,
    changed: 0,
    skippedLocked: 0,
    ...fields,
    ...(!userId || userId.startsWith("local-workspace-owner:") ? {} : { startedByUserId: userId }),
    startedByName: String(user.displayName ?? user.name ?? user.email ?? "Workspace member"),
    startedAtISO: nowISO,
    heartbeatAtISO: nowISO,
  });
}

/* ------------------------------------------------------------ rules */

async function loadRuleContext(ctx: PortableQueryCtx, societyId: string) {
  const [rules, accounts, funds, tags, budgets] = await Promise.all([
    ctx.db.query<RuleRow>("transactionRules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financeTags").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const refs = ruleReferenceIndex(accounts, funds, { tags, budgets });
  const names = new Map(accounts.map((row) => [String(row._id), String(row.name)]));
  const fundNames = new Map(funds.map((row) => [String(row._id), String(row.name)]));
  const textOptions = { accountName: (id: string) => names.get(id), fundName: (id: string) => fundNames.get(id) };
  const sorted = sortRules(rules.map((row) => ({ ...row, conditions: (row.conditions ?? []) as RuleCondition[], actions: (row.actions ?? {}) as RuleActions })));
  const named = sorted.map((rule) => ({ ...rule, name: ruleDisplayName(rule, textOptions) }));
  const problems = new Map(named.map((rule) => [rule._id, ruleProblems(rule, refs)]));
  const skip = new Set([...problems.entries()].filter(([, list]) => list.length > 0).map(([id]) => id));
  const budgetById = new Map(budgets.map((row) => [String(row._id), { _id: String(row._id), startDate: String(row.startDate), endDate: row.endDate, archivedAtISO: row.archivedAtISO } as RuleBudgetLike]));
  return {
    rules: named,
    skip,
    problems,
    options: { groupOf: tagGroupLookup(tags.map((tag) => ({ _id: String(tag._id), groupId: String(tag.groupId) }))), budgetOf: (id: string) => budgetById.get(id) },
  };
}
export type RuleContext = Awaited<ReturnType<typeof loadRuleContext>>;
export { loadRuleContext };

/** The rule an apply job would apply to this line (only `ruleId`'s when the job is for one rule), or null. */
function applicableFor(context: RuleContext, txn: TxnRow, ruleId?: string) {
  const rule = findApplicableRule(context.rules, txn, context.skip);
  if (!rule || (ruleId && rule._id !== ruleId)) return null;
  return rule;
}

/**
 * Start applying rules to past lines: every uncategorised line a rule
 * matches (or only `ruleId`'s matches), plus "category is" re-codes. Rules
 * that need attention are skipped and listed. Runs the first step now.
 */
export async function startApplyRulesPortable(ctx: PortableMutationCtx, { societyId, ruleId }: { societyId: string; ruleId?: string }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  if (ruleId) await getOwned(ctx, "transactionRules", ruleId, societyId);
  await refuseWhileRunning(ctx, societyId);
  const context = await loadRuleContext(ctx, societyId);
  if (ruleId && context.skip.has(ruleId)) {
    throw new Error(`This rule needs attention: ${context.problems.get(ruleId)![0]}. Edit the rule before applying it.`);
  }
  const skippedRules = context.rules
    .filter((rule) => rule.enabled && context.skip.has(rule._id) && (!ruleId || rule._id === ruleId))
    .map((rule) => ({ name: rule.name, problem: context.problems.get(rule._id)![0] }));
  const nowISO = new Date().toISOString();
  const jobId = await createJob(ctx, societyId, user, {
    kind: "apply_rules",
    ...(ruleId ? { ruleId } : {}),
    batchId: `apply-${nowISO}-${Math.random().toString(36).slice(2, 8)}`,
    byRule: [],
    skippedRules,
  });
  return runJobSteps(ctx, String(jobId));
}

/** Start undoing a whole rule run (an apply job, or a batch key from an older run). */
export async function startUndoRulesPortable(ctx: PortableMutationCtx, { societyId, jobId, batch }: { societyId: string; jobId?: string; batch?: string }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  let batchId = batch;
  let applyJob: JobRow | null = null;
  if (jobId) {
    applyJob = await getOwned<JobRow>(ctx, "transactionBatchJobs", jobId, societyId);
    if (applyJob.kind !== "apply_rules") throw new Error("Only a rule run can be undone this way.");
    if (applyJob.status === "running") throw new Error("This rule run is still going. Wait for it to finish, then undo it.");
    if (applyJob.undoneByJobId) throw new Error("This rule run was already undone.");
    batchId = applyJob.batchId;
  }
  if (!batchId) throw new Error("Nothing to undo.");
  await refuseWhileRunning(ctx, societyId);
  const undoId = await createJob(ctx, societyId, user, { kind: "undo_rules", batchId, ...(applyJob ? { undoesJobId: String(applyJob._id) } : {}) });
  if (applyJob) await ctx.db.patch(String(applyJob._id), { undoneByJobId: String(undoId) });
  return runJobSteps(ctx, String(undoId));
}

/** Start suggesting categories for existing uncategorised lines no rule takes. */
export async function startSuggestPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  await refuseWhileRunning(ctx, societyId);
  const jobId = await createJob(ctx, societyId, user, { kind: "suggest" });
  return runJobSteps(ctx, String(jobId));
}

/** Start undoing a statement import: every line it added is checked first, and nothing is removed if any is held. */
export async function startUndoImportPortable(ctx: PortableMutationCtx, { importId }: { importId: string }) {
  const record = await ctx.db.get(importId, "bankStatementImports");
  if (!record) throw new Error("This import was not found.");
  const societyId = String(record.societyId);
  await getOwned(ctx, "bankStatementImports", importId, societyId);
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  if (record.undoneAtISO) throw new Error("This import was already undone.");
  if (!(await ctx.db.query("financialTransactions").withIndex("by_import", (q) => q.eq("importId", importId)).first())) {
    throw new Error(
      Number(record.inserted ?? 0) > 0
        ? "This import's lines can't be found: imports from before Undo import was added aren't linked to their lines. Delete those lines one at a time instead."
        : "This import added no lines, so there is nothing to undo.",
    );
  }
  await refuseWhileRunning(ctx, societyId);
  const jobId = await createJob(ctx, societyId, user, { kind: "undo_import", importId, total: Number(record.inserted ?? 0), blockers: [], blockedCount: 0 });
  return runJobSteps(ctx, String(jobId));
}

/* ------------------------------------------------------------ steps */

type StepResult = { job: JobView; more: boolean };

/**
 * Run the next step of a job (and, on the local runtimes, more steps until
 * the call has done `LOCAL_STEPS_PER_CALL`). `expectedStep` makes a
 * scheduled step a no-op once a resume has taken the job over.
 */
export async function runJobSteps(ctx: PortableMutationCtx, jobId: string, expectedStep?: number): Promise<StepResult> {
  const local = jobDriver(ctx) === "client";
  let result = await runJobStep(ctx, jobId, expectedStep);
  for (let steps = 1; local && result.more && steps < LOCAL_STEPS_PER_CALL; steps++) result = await runJobStep(ctx, jobId);
  return result;
}

/** Continue a job from the screen: the local runtimes' driver, and "Resume" for a server job that stopped. */
export async function continueJobPortable(ctx: PortableMutationCtx, { jobId }: { jobId: string }) {
  const found = await ctx.db.get<JobRow>(jobId, "transactionBatchJobs");
  if (!found) throw new Error("This job was not found.");
  const job = await getOwned<JobRow>(ctx, "transactionBatchJobs", jobId, String(found.societyId));
  await requirePermissionPortable(ctx, job.societyId, "financials:write");
  if (job.status !== "running") return { job: jobView(job), more: false };
  // A server job that is still moving is left to its scheduled steps.
  if (job.driver === "server" && Date.now() - Date.parse(job.heartbeatAtISO) < JOB_STALE_MS) return { job: jobView(job), more: false, busy: true };
  return runJobSteps(ctx, jobId);
}

async function runJobStep(ctx: PortableMutationCtx, jobId: string, expectedStep?: number): Promise<StepResult> {
  const job = await ctx.db.get<JobRow>(jobId, "transactionBatchJobs");
  if (!job) throw new Error("This job was not found.");
  if (job.status !== "running" || (expectedStep !== undefined && job.step !== expectedStep)) return { job: jobView(job), more: false };
  const nowISO = new Date().toISOString();
  const patch = await stepFor(ctx, job, nowISO);
  const finished = patch.status !== undefined && patch.status !== "running" ? { finishedAtISO: nowISO } : {};
  const changes = { ...patch, ...finished, step: job.step + 1, heartbeatAtISO: nowISO };
  await ctx.db.patch(jobId, changes);
  const next: JobRow = { ...job, ...changes };
  return { job: jobView(next), more: next.status === "running" };
}

function pageOf(ctx: PortableQueryCtx, job: JobRow, numItems: number) {
  return ctx.db.query<TxnRow>("financialTransactions").withIndex("by_society", (q) => q.eq("societyId", job.societyId)).paginate({ numItems, cursor: job.cursor ?? null });
}

/** After a count page: the next page, or the write phase from the start. */
function afterCount(job: JobRow, page: { page: unknown[]; isDone: boolean; continueCursor: string }, found: number): Partial<JobRow> {
  const total = job.total + found;
  const scanned = job.scanned + page.page.length;
  if (!page.isDone) return { total, scanned, cursor: page.continueCursor };
  // Nothing to do: the job is done after counting.
  if (total === 0) return { total, scanned, cursor: undefined, status: "done" };
  return { total, scanned, cursor: undefined, phase: "write" };
}

function afterWrite(page: { isDone: boolean; continueCursor: string }): Partial<JobRow> {
  return page.isDone ? { cursor: undefined, status: "done" } : { cursor: page.continueCursor };
}

async function stepFor(ctx: PortableMutationCtx, job: JobRow, nowISO: string): Promise<Partial<JobRow>> {
  switch (job.kind) {
    case "apply_rules":
      return job.phase === "count" ? countApply(ctx, job) : writeApply(ctx, job, nowISO);
    case "undo_rules":
      return job.phase === "count" ? countUndo(ctx, job) : writeUndo(ctx, job);
    case "suggest":
      return job.phase === "count" ? countSuggest(ctx, job) : writeSuggest(ctx, job, nowISO);
    case "undo_import":
      return job.phase === "count" ? checkImport(ctx, job) : removeImport(ctx, job, nowISO);
    case "cite_documents":
      return citeDocuments(ctx, job);
    case "number_entries":
      return job.phase === "count" ? countJournalNumbers(ctx, job) : writeJournalNumbers(ctx, job);
    default:
      return { status: "failed", error: "Unknown job." };
  }
}

/* ------------------------------------------------------------ document citations */

/**
 * Start (or return) the workspace's citation backfill: existing journal
 * entry attachments, journal line documents and claim item receipts are
 * recorded in the citation link table so finance seats can open them. Safe
 * to run again: a record already in step is left as it is.
 */
export async function startCitationBackfillPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  return startCitationBackfillFor(ctx, societyId, user);
}

/** The backfill for one workspace, started by a member or by maintenance (convex/financeCitationBackfill.ts). */
export async function startCitationBackfillFor(ctx: PortableMutationCtx, societyId: string, user: Starter) {
  const running = await runningJob(ctx, societyId);
  if (running?.kind === "cite_documents") return { job: jobView(running), more: running.status === "running" };
  await refuseWhileRunning(ctx, societyId);
  const jobId = await createJob(ctx, societyId, user, { kind: "cite_documents", phase: "write" });
  return runJobSteps(ctx, String(jobId));
}

/* ------------------------------------------------------------ journal entry numbers */

/**
 * Start (or return) the workspace's journal-number backfill: every existing
 * entry with no number gets one, in date order, after the highest number
 * already given (shared/functions/journalNumberReports.ts). Safe to run again.
 */
export async function startJournalNumberBackfillPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  const user = (await requirePermissionPortable(ctx, societyId, "financials:write")) as Starter;
  return startJournalNumberBackfillFor(ctx, societyId, user);
}

/** The backfill for one workspace, started by a member or by maintenance (convex/journalNumberBackfill.ts). */
export async function startJournalNumberBackfillFor(ctx: PortableMutationCtx, societyId: string, user: Starter) {
  const running = await runningJob(ctx, societyId);
  if (running?.kind === "number_entries") return { job: jobView(running), more: running.status === "running" };
  await refuseWhileRunning(ctx, societyId);
  const jobId = await createJob(ctx, societyId, user, { kind: "number_entries", phase: "count" });
  return runJobSteps(ctx, String(jobId));
}

async function citeDocuments(ctx: PortableMutationCtx, job: JobRow): Promise<Partial<JobRow>> {
  const step = await citationBackfillStep(ctx, job.societyId, job.cursor);
  const progress = { scanned: job.scanned + step.scanned, processed: job.processed + step.scanned, changed: job.changed + step.cited };
  return step.done ? { ...progress, cursor: undefined, status: "done" } : { ...progress, cursor: step.cursor };
}

async function countApply(ctx: PortableMutationCtx, job: JobRow) {
  const [context, page] = await Promise.all([loadRuleContext(ctx, job.societyId), pageOf(ctx, job, JOB_PAGE.count)]);
  const found = page.page.filter((row) => applicableFor(context, row, job.ruleId)).length;
  return afterCount(job, page, found);
}

async function writeApply(ctx: PortableMutationCtx, job: JobRow, nowISO: string): Promise<Partial<JobRow>> {
  const [context, page] = await Promise.all([loadRuleContext(ctx, job.societyId), pageOf(ctx, job, JOB_PAGE.write)]);
  const journal = createPostedJournalReader(ctx);
  const sync = createTransactionJournalSync(ctx, job.societyId, journal);
  const lockedByBooks = createTransactionBooksLock(ctx, job.societyId, journal);
  const log = createLedgerChangeRecorder(ctx, job.societyId);
  const byRule = new Map((job.byRule ?? []).map((entry) => [entry.ruleId, { ...entry }]));
  let processed = 0;
  let changed = 0;
  let skippedLocked = 0;
  for (const txn of page.page) {
    if (!applicableFor(context, txn, job.ruleId)) continue;
    const result = rulePatchForTransaction(context.rules, txn, nowISO, job.batchId!, context.skip, context.options);
    if (!result) continue;
    processed += 1;
    if (await lockedByBooks(String(txn._id))) {
      skippedLocked += 1;
      continue;
    }
    if (!(await patchTransactionWithJournal(ctx, sync, txn, result.patch))) {
      skippedLocked += 1;
      continue;
    }
    await recordTransactionChange(log, txn, await ctx.db.get(String(txn._id), "financialTransactions"), { action: "categorized", reason: `Rule: ${result.rule.name} (run started by ${job.startedByName})` });
    changed += 1;
    const entry = byRule.get(result.rule._id) ?? { ruleId: result.rule._id, name: result.rule.name, count: 0 };
    entry.count += 1;
    byRule.set(result.rule._id, entry);
  }
  const done = afterWrite(page);
  if (done.status === "done") {
    // "Last applied" for every rule that categorised a line in this run.
    for (const ruleId of byRule.keys()) {
      if (await ctx.db.get(ruleId, "transactionRules")) await ctx.db.patch(ruleId, { lastAppliedAtISO: nowISO });
    }
  }
  return {
    ...done,
    scanned: job.scanned + page.page.length,
    processed: job.processed + processed,
    changed: job.changed + changed,
    skippedLocked: job.skippedLocked + skippedLocked,
    byRule: [...byRule.values()],
  };
}

async function countUndo(ctx: PortableMutationCtx, job: JobRow) {
  const page = await pageOf(ctx, job, JOB_PAGE.count);
  const found = page.page.filter((row) => row.ruleApplication?.batchId === job.batchId).length;
  return afterCount(job, page, found);
}

async function writeUndo(ctx: PortableMutationCtx, job: JobRow): Promise<Partial<JobRow>> {
  const page = await pageOf(ctx, job, JOB_PAGE.write);
  const journal = createPostedJournalReader(ctx);
  const sync = createTransactionJournalSync(ctx, job.societyId, journal);
  const lockedByBooks = createTransactionBooksLock(ctx, job.societyId, journal);
  const log = createLedgerChangeRecorder(ctx, job.societyId);
  let processed = 0;
  let changed = 0;
  let skippedLocked = 0;
  for (const txn of page.page) {
    if (txn.ruleApplication?.batchId !== job.batchId) continue;
    processed += 1;
    if (await lockedByBooks(String(txn._id))) {
      skippedLocked += 1;
      continue;
    }
    if (!(await patchTransactionWithJournal(ctx, sync, txn, restoreRuleFieldsPatch(txn.ruleApplication?.previous)))) {
      skippedLocked += 1;
      continue;
    }
    await recordTransactionChange(log, txn, await ctx.db.get(String(txn._id), "financialTransactions"), { action: "restored", reason: `Undid a rule run (by ${job.startedByName})` });
    changed += 1;
  }
  return {
    ...afterWrite(page),
    scanned: job.scanned + page.page.length,
    processed: job.processed + processed,
    changed: job.changed + changed,
    skippedLocked: job.skippedLocked + skippedLocked,
  };
}

async function countSuggest(ctx: PortableMutationCtx, job: JobRow) {
  const [rules, page] = await Promise.all([loadActiveRules(ctx, job.societyId), pageOf(ctx, job, JOB_PAGE.count)]);
  const found = page.page.filter((row) => canSuggestFor(row) && !rules.takes(row)).length;
  return afterCount(job, page, found);
}

async function writeSuggest(ctx: PortableMutationCtx, job: JobRow, nowISO: string): Promise<Partial<JobRow>> {
  const [rules, context, page] = await Promise.all([loadActiveRules(ctx, job.societyId), loadSuggestionContext(ctx, job.societyId), pageOf(ctx, job, JOB_PAGE.write)]);
  let processed = 0;
  let changed = 0;
  for (const txn of page.page) {
    if (!canSuggestFor(txn) || rules.takes(txn)) continue;
    processed += 1;
    const suggestion = suggestionFor(context, txn, nowISO);
    const before = txn.suggestion ? `${txn.suggestion.accountingAccountId}|${txn.suggestion.uses}|${txn.suggestion.of}` : "";
    const after = suggestion ? `${suggestion.accountingAccountId}|${suggestion.uses}|${suggestion.of}` : "";
    if (before === after) continue;
    await ctx.db.patch(String(txn._id), { suggestion });
    if (suggestion) changed += 1;
  }
  return { ...afterWrite(page), scanned: job.scanned + page.page.length, processed: job.processed + processed, changed: job.changed + changed };
}

function blockerOf(row: TxnRow, reason: string) {
  return { transactionId: String(row._id), date: String(row.date), description: String(row.description ?? "").slice(0, 200), amountCents: Number(row.amountCents), reason };
}

async function checkImport(ctx: PortableMutationCtx, job: JobRow): Promise<Partial<JobRow>> {
  const context = await loadRemovalContext(ctx, job.societyId);
  const page = await ctx.db.query<TxnRow>("financialTransactions").withIndex("by_import", (q) => q.eq("importId", String(job.importId))).paginate({ numItems: JOB_PAGE.check, cursor: job.cursor ?? null });
  const blockers = [...(job.blockers ?? [])];
  let blockedCount = job.blockedCount ?? 0;
  for (const row of page.page) {
    const reason = lineSource(row) === "feed" ? "It came from a connected bank feed." : await lineRemovalBlocker(ctx, row, context);
    if (!reason) continue;
    blockedCount += 1;
    if (blockers.length < MAX_BLOCKERS) blockers.push(blockerOf(row, reason));
  }
  const scanned = job.scanned + page.page.length;
  if (!page.isDone) return { scanned, blockers, blockedCount, cursor: page.continueCursor };
  if (blockedCount > 0) return { scanned, blockers, blockedCount, cursor: undefined, status: "blocked" };
  if (scanned === 0) return { scanned, cursor: undefined, status: "done" };
  return { scanned, blockers, blockedCount, cursor: undefined, total: scanned, phase: "write" };
}

async function removeImport(ctx: PortableMutationCtx, job: JobRow, nowISO: string): Promise<Partial<JobRow>> {
  const context = await loadRemovalContext(ctx, job.societyId);
  // Removed lines leave the index, so each step takes the next lines from the start.
  const rows = await ctx.db.query<TxnRow>("financialTransactions").withIndex("by_import", (q) => q.eq("importId", String(job.importId))).take(JOB_PAGE.write);
  const log = createLedgerChangeRecorder(ctx, job.societyId);
  const record = await ctx.db.get(String(job.importId), "bankStatementImports");
  const reason = `Undid the import of ${record?.fileName ?? "a statement"} (by ${job.startedByName})`;
  let changed = 0;
  for (const row of rows) {
    // Checked again: a line may have been reconciled or matched since the check.
    const blocker = await lineRemovalBlocker(ctx, row, context);
    if (blocker) {
      return {
        status: "blocked",
        changed: job.changed + changed,
        processed: job.processed + changed,
        blockers: [blockerOf(row, blocker)],
        blockedCount: 1,
        error: `Stopped after removing ${job.changed + changed} line${job.changed + changed === 1 ? "" : "s"}: a line changed while the import was being undone.`,
      };
    }
    await removeLine(ctx, row, context);
    await logRemovedLine(log, row, reason);
    changed += 1;
  }
  const total = job.changed + changed;
  if (rows.length < JOB_PAGE.write) {
    if (record) await ctx.db.patch(String(record._id), { undoneAtISO: nowISO, undoneByName: job.startedByName, removed: total });
    await ctx.db.insert("activity", {
      societyId: job.societyId,
      actor: job.startedByName,
      entityType: "financialAccount",
      action: "bank-statement-import-undone",
      summary: `Undid the import of ${record?.fileName ?? "a statement"}: removed ${total} line${total === 1 ? "" : "s"}.`,
      createdAtISO: nowISO,
    });
    return { status: "done", changed: total, processed: total };
  }
  return { changed: total, processed: total };
}

/* ------------------------------------------------------------ reads */

/** One job, for a screen following it. */
export async function jobPortable(ctx: PortableQueryCtx, { jobId }: { jobId: string }) {
  const found = await ctx.db.get<JobRow>(jobId, "transactionBatchJobs");
  if (!found) return null;
  const job = await getOwned<JobRow>(ctx, "transactionBatchJobs", jobId, String(found.societyId));
  await requirePermissionPortable(ctx, job.societyId, "financials:read");
  return jobView(job);
}

/** The workspace's most recent jobs, newest first (the running one, if any, first). */
export async function recentJobsPortable(ctx: PortableQueryCtx, { societyId, limit }: { societyId: string; limit?: number }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const rows = await ctx.db.query<JobRow>("transactionBatchJobs").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(Math.min(Math.max(limit ?? 5, 1), 20));
  return rows.map(jobView).sort((a, b) => Number(b.status === "running") - Number(a.status === "running"));
}
