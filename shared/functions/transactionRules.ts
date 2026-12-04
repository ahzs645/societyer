/**
 * PORTABLE FUNCTIONS: transaction categorisation rules
 * (workspace / upsert / remove / reorder / setEnabled / applyToUncategorized /
 * undoBatch / removeApplication).
 *
 * Rules live in `transactionRules`; applying one stamps provenance
 * (`categorizedBy: "rule"`, `ruleId`, `ruleApplication`) on the
 * `financialTransactions` row together with a snapshot of what it replaced so
 * a batch, or a single application, can be undone exactly.
 */

import { createLedgerChangeRecorder, recordTransactionChange } from "./ledgerChangeLog";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireOwnedRow, requireSocietyMembership } from "./access";
import { assertTransactionBooksOpen, createTransactionJournalSync, patchTransactionWithJournal } from "./accounting";
import { startApplyRulesPortable, startUndoRulesPortable, type JobView } from "./transactionJobs";
import {
  autoRuleName,
  findApplicableRule,
  inValues,
  isUncategorized,
  resolveRuleAccount,
  restoreRuleFieldsPatch,
  ruleCoverage,
  ruleDisplayName,
  ruleReferenceIndex,
  ruleProblems,
  sortRules,
  suggestStarterRules,
  validateRule,
  type RuleActions,
  type RuleCategoryMapping,
  type RuleCondition,
  type RuleOutcomeAccount,
  type RuleReferenceIndex,
  type TransactionRuleLike,
} from "../transactionRules";

type RuleRow = PortableDoc & TransactionRuleLike & { _id: string; societyId: string; autoNamed?: boolean };

async function loadRules(ctx: PortableQueryCtx, societyId: string): Promise<RuleRow[]> {
  const rows = await ctx.db
    .query<RuleRow>("transactionRules")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return sortRules(rows.map((row) => ({ ...row, conditions: (row.conditions ?? []) as RuleCondition[], actions: (row.actions ?? {}) as RuleActions })));
}

/** Lines the rules page counts over: the most recent ones (a workspace can hold tens of thousands). */
export const RULES_SAMPLE_LINES = 2000;
/** Of those, the lines sent to the browser for live previews and suggestions in the rule editor. */
export const RULES_PREVIEW_LINES = 1000;

/** The most recent lines, newest first, and whether there are more than the sample holds. */
async function loadRecentTransactions(ctx: PortableQueryCtx, societyId: string) {
  const rows = await ctx.db
    .query("financialTransactions")
    .withIndex("by_society_date", (q) => q.eq("societyId", societyId))
    .order("desc")
    .take(RULES_SAMPLE_LINES + 1);
  return { rows: rows.slice(0, RULES_SAMPLE_LINES), sampled: rows.length > RULES_SAMPLE_LINES };
}

/** Normalise client conditions to the stored shape (drop fields a condition type does not use). */
function cleanConditions(conditions: any[]): RuleCondition[] {
  return (conditions ?? []).map((raw) => {
    const field = String(raw?.field ?? "");
    if (field === "description" || field === "payee") {
      if (raw.operator === "in") return { field, operator: "in", value: "", values: inValues(Array.isArray(raw.values) ? raw.values : []) };
      return { field, operator: (raw.operator ?? "contains") as any, value: String(raw.value ?? "").trim() };
    }
    if (field === "category") return { field, value: String(raw.value ?? "").trim() };
    if (field === "amount") {
      const condition: any = { field, operator: raw.operator ?? "gte", amountCents: Math.round(Number(raw.amountCents)) };
      if (raw.operator === "between") condition.amountMaxCents = Math.round(Number(raw.amountMaxCents));
      return condition;
    }
    if (field === "direction") return { field, value: raw.value === "in" ? "in" : "out" };
    if (field === "account") return { field, accountId: String(raw.accountId ?? "") };
    return { field } as any;
  });
}

type RawActions = { category?: unknown; accountingAccountId?: unknown; fundRestrictionId?: unknown; tagIds?: unknown; spendBudgetId?: unknown; markReviewed?: unknown };

function cleanActions(actions: RawActions | undefined): RuleActions {
  const out: RuleActions = {};
  if (typeof actions?.category === "string" && actions.category.trim()) out.category = actions.category.trim();
  if (actions?.accountingAccountId) out.accountingAccountId = String(actions.accountingAccountId);
  if (actions?.fundRestrictionId) out.fundRestrictionId = String(actions.fundRestrictionId);
  if (Array.isArray(actions?.tagIds)) {
    const tagIds = [...new Set(actions.tagIds.map(String).filter(Boolean))];
    if (tagIds.length) out.tagIds = tagIds;
  }
  if (actions?.spendBudgetId) out.spendBudgetId = String(actions.spendBudgetId);
  if (actions?.markReviewed) out.markReviewed = true;
  return out;
}

/**
 * The references a saved rule may name: this workspace's accounts and funds,
 * tags that are not archived (at most one per tag group), and an active spend
 * budget. A rule that codes to an account writes that account's name as the
 * category, as choosing the account in the transactions table does, so the
 * two can never disagree.
 */
async function assertRuleReferences(ctx: PortableQueryCtx, societyId: string, conditions: RuleCondition[], actions: RuleActions): Promise<RuleActions> {
  for (const condition of conditions) {
    if (condition.field === "account") await getOwned(ctx, "financialAccounts", condition.accountId, societyId);
  }
  const out: RuleActions = { ...actions };
  if (actions.accountingAccountId) {
    const account = await getOwned(ctx, "financialAccounts", actions.accountingAccountId, societyId);
    out.category = String(account.name);
  }
  if (actions.fundRestrictionId) await getOwned(ctx, "fundRestrictions", actions.fundRestrictionId, societyId);
  if (actions.tagIds?.length) {
    const groups = new Set<string>();
    for (const tagId of actions.tagIds) {
      const tag = await getOwned(ctx, "financeTags", tagId, societyId);
      if (tag.archivedAtISO) throw new Error(`The tag “${tag.name}” is archived. Restore it on the Tags page to use it in a rule.`);
      if (groups.has(String(tag.groupId))) throw new Error("Choose at most one tag from each tag group.");
      groups.add(String(tag.groupId));
    }
  }
  if (actions.spendBudgetId) {
    const budget = await getOwned(ctx, "spendBudgets", actions.spendBudgetId, societyId);
    if (budget.archivedAtISO) throw new Error(`The spend budget “${budget.name}” is archived.`);
  }
  return out;
}

async function loadReferences(ctx: PortableQueryCtx, societyId: string) {
  const [accounts, restrictions, tags, tagGroups, budgets, mappings] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financeTags").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financeTagGroups").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("accountingAccountMappings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  const refs: RuleReferenceIndex = ruleReferenceIndex(accounts, restrictions, { tags, budgets });
  const nameOf = (rows: readonly PortableDoc[]) => {
    const names = new Map(rows.map((row) => [String(row._id), String(row.name)]));
    return (id: string) => names.get(String(id));
  };
  const outcomeAccounts: RuleOutcomeAccount[] = accounts.map((row) => ({ _id: String(row._id), name: String(row.name), code: row.code, accountType: row.accountType }));
  const categoryMappings: RuleCategoryMapping[] = mappings
    .filter((row) => row.financialAccountId)
    .map((row) => ({ status: row.status, externalCategory: row.externalCategory, externalAccountName: row.externalAccountName, financialAccountId: String(row.financialAccountId) }));
  return {
    accounts,
    restrictions,
    tags,
    tagGroups,
    budgets,
    refs,
    resolveAccount: (actions: RuleActions) => resolveRuleAccount(actions, outcomeAccounts, categoryMappings),
    textOptions: { accountName: nameOf(accounts), fundName: nameOf(restrictions), tagName: nameOf(tags), budgetName: nameOf(budgets) },
  };
}

/** Rules that point at a removed account or an archived fund, with the reasons. */
function invalidRules(rules: RuleRow[], refs: RuleReferenceIndex) {
  const out = new Map<string, string[]>();
  for (const rule of rules) {
    const problems = ruleProblems(rule, refs);
    if (problems.length) out.set(rule._id, problems);
  }
  return out;
}

/**
 * Everything the rules page needs: rules with match counts, overlap
 * (`coverage`), `problems` and their ledger-account outcome, a bounded sample
 * of recent lines for the editor's live preview, pick lists and starter
 * rules. Counts cover the most recent `RULES_SAMPLE_LINES` lines; `sampled`
 * says when the workspace has more (applying rules then counts them all, in
 * batches).
 */
export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [rules, recent, references] = await Promise.all([
    loadRules(ctx, societyId),
    loadRecentTransactions(ctx, societyId),
    loadReferences(ctx, societyId),
  ]);
  const { accounts, restrictions, tags, tagGroups, budgets, refs, textOptions } = references;
  const invalid = invalidRules(rules, refs);
  const skip = new Set(invalid.keys());
  const transactions = recent.rows.map((t) => ({
    _id: String(t._id),
    date: String(t.date),
    description: String(t.description ?? ""),
    counterparty: t.counterparty as string | undefined,
    amountCents: Number(t.amountCents),
    accountId: t.accountId ? String(t.accountId) : undefined,
    category: t.category as string | undefined,
    categorizedBy: t.categorizedBy as string | undefined,
    ruleId: t.ruleId ? String(t.ruleId) : undefined,
    // Split lines only matter as "this is a split": rules pass splits by.
    ...(Array.isArray(t.lines) && t.lines.length > 1 ? { lines: t.lines.map((line: { id: string }) => ({ id: String(line.id) })) } : {}),
  }));
  const uncategorized = transactions.filter((t) => isUncategorized(t));
  const firstMatch = new Map<string, number>();
  for (const txn of transactions) {
    const rule = findApplicableRule(rules, txn, skip);
    if (rule) firstMatch.set(rule._id, (firstMatch.get(rule._id) ?? 0) + 1);
  }
  const coverage = ruleCoverage(rules, transactions, skip);
  const appliedCount = new Map<string, number>();
  for (const txn of transactions) if (txn.ruleId) appliedCount.set(txn.ruleId, (appliedCount.get(txn.ruleId) ?? 0) + 1);
  const categories = [...new Set(transactions.map((t) => String(t.category ?? "").trim()).filter((c) => c && !isUncategorized({ category: c })))].sort((a, b) => a.localeCompare(b));
  const outcomes = new Map(rules.map((rule) => [rule._id, references.resolveAccount(rule.actions)]));
  const needsAccount = rules.filter((rule) => outcomes.get(rule._id)?.kind === "needs_account");
  const groupName = new Map(tagGroups.map((group) => [String(group._id), String(group.name)]));
  const archivedGroups = new Set(tagGroups.filter((group) => group.archivedAtISO).map((group) => String(group._id)));
  return {
    rules: rules.map((rule) => {
      const outcome = outcomes.get(rule._id)!;
      return {
        ...rule,
        name: ruleDisplayName(rule, textOptions),
        autoNamed: Boolean(rule.autoNamed) || !String(rule.name ?? "").trim(),
        matchCount: coverage[rule._id]?.matches ?? 0,
        pendingCount: firstMatch.get(rule._id) ?? 0,
        appliedCount: appliedCount.get(rule._id) ?? 0,
        coverage: coverage[rule._id],
        problems: invalid.get(rule._id) ?? [],
        outcome,
      };
    }),
    invalidRuleCount: invalid.size,
    // Older rules that set a category matching no ledger account: they still run as before.
    needsAccountCount: needsAccount.length,
    transactions: transactions.slice(0, RULES_PREVIEW_LINES),
    sample: { lines: transactions.length, sampled: recent.sampled, since: transactions[transactions.length - 1]?.date },
    uncategorizedCount: uncategorized.length,
    pendingMatches: [...firstMatch.values()].reduce((sum, n) => sum + n, 0),
    categories,
    accounts: accounts
      .map((a) => ({ _id: String(a._id), name: String(a.name), code: a.code as string | undefined, accountType: a.accountType as string | undefined, isRestricted: Boolean(a.isRestricted), ...(a.archivedAtISO ? { archivedAtISO: String(a.archivedAtISO) } : {}) }))
      .sort((a, b) => String(a.code ?? a.name).localeCompare(String(b.code ?? b.name))),
    fundRestrictions: restrictions
      .filter((r) => r.status !== "archived")
      .map((r) => ({ _id: String(r._id), name: String(r.name), purpose: r.purpose as string | undefined })),
    // Archived funds, so a rule that still tags one can name it and say it was archived (not removed).
    archivedFunds: restrictions.filter((r) => r.status === "archived").map((r) => ({ _id: String(r._id), name: String(r.name) })),
    // Tags and spend budgets a rule can set (archived ones only so a rule can still name them).
    tags: tags.map((tag) => ({
      _id: String(tag._id),
      name: String(tag.name),
      groupId: String(tag.groupId),
      groupName: groupName.get(String(tag.groupId)) ?? "Tags",
      archived: Boolean(tag.archivedAtISO) || archivedGroups.has(String(tag.groupId)),
    })),
    budgets: budgets.map((budget) => ({
      _id: String(budget._id),
      name: String(budget.name),
      startDate: String(budget.startDate),
      endDate: budget.endDate as string | undefined,
      archived: Boolean(budget.archivedAtISO),
    })),
    suggestions: suggestStarterRules(transactions, rules, 3),
  };
}

export async function upsertPortable(
  ctx: PortableMutationCtx,
  args: { id?: string; societyId: string; name?: string; enabled?: boolean; conditions: any[]; actions: RawActions; actingUserId?: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const conditions = cleanConditions(args.conditions);
  const cleaned = cleanActions(args.actions);
  const errors = validateRule({ name: args.name, conditions, actions: cleaned });
  if (errors.length) throw new Error(errors[0]);
  const actions = await assertRuleReferences(ctx, args.societyId, conditions, cleaned);
  // A blank name is generated from the rule ("Coastal Hydro → Facilities")
  // and regenerated on every save until someone types a name.
  const typedName = String(args.name ?? "").trim();
  const autoNamed = !typedName;
  const name = typedName || autoRuleName(conditions, actions, (await loadReferences(ctx, args.societyId)).textOptions);
  const nowISO = new Date().toISOString();
  if (args.id) {
    await getOwned(ctx, "transactionRules", args.id, args.societyId);
    await ctx.db.patch(args.id, {
      name,
      autoNamed,
      ...(args.enabled === undefined ? {} : { enabled: args.enabled }),
      conditions,
      actions,
      updatedAtISO: nowISO,
    });
    return args.id;
  }
  const existing = await loadRules(ctx, args.societyId);
  const priority = existing.reduce((max, rule) => Math.max(max, rule.priority), 0) + 1;
  return ctx.db.insert("transactionRules", {
    societyId: args.societyId,
    name,
    autoNamed,
    priority,
    enabled: args.enabled ?? true,
    conditions,
    actions,
    createdByUserId: await principalUserId(ctx, args.societyId).catch(() => undefined),
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
}

export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const rule = await requireOwnedRow<RuleRow>(ctx, "transactionRules", id);
  await ctx.db.delete(id);
  // Keep priorities contiguous.
  const rest = await loadRules(ctx, rule.societyId);
  for (const [index, row] of rest.entries()) {
    if (row.priority !== index + 1) await ctx.db.patch(row._id, { priority: index + 1 });
  }
}

export async function reorderPortable(ctx: PortableMutationCtx, { societyId, orderedIds }: { societyId: string; orderedIds: string[] }) {
  await requireSocietyMembership(ctx, societyId);
  const rules = await loadRules(ctx, societyId);
  const known = new Set(rules.map((rule) => rule._id));
  if (orderedIds.length !== rules.length || orderedIds.some((id) => !known.has(id)) || new Set(orderedIds).size !== orderedIds.length) {
    throw new Error("The rule list changed. Refresh and try again.");
  }
  const nowISO = new Date().toISOString();
  for (const [index, id] of orderedIds.entries()) {
    const rule = rules.find((row) => row._id === id)!;
    if (rule.priority !== index + 1) await ctx.db.patch(id, { priority: index + 1, updatedAtISO: nowISO });
  }
}

export async function setEnabledPortable(ctx: PortableMutationCtx, { id, enabled }: { id: string; enabled: boolean }) {
  await requireOwnedRow(ctx, "transactionRules", id);
  await ctx.db.patch(id, { enabled, updatedAtISO: new Date().toISOString() });
}

/** A job as the rule screens and older callers read it: the counts so far, and whether it is still running. */
function applyResult(result: { job: JobView; more: boolean }) {
  const { job } = result;
  return {
    jobId: job._id,
    job,
    done: job.status !== "running",
    batchId: job.batchId ?? "",
    applied: job.changed,
    restored: job.changed,
    byRule: job.byRule,
    skippedRules: job.skippedRules,
    skippedLocked: job.skippedLocked,
  };
}

/**
 * Apply rules to every uncategorised transaction (or only one rule's
 * matches), plus "category is" re-codes of lines that are not
 * hand-categorised. Invalid rules are skipped and listed in `skippedRules`.
 * Large books are done in batches (shared/functions/transactionJobs.ts): the
 * result says whether the run is `done`, and `jobId` follows its progress.
 */
export async function applyToUncategorizedPortable(
  ctx: PortableMutationCtx,
  { societyId, ruleId }: { societyId: string; ruleId?: string },
) {
  return applyResult(await startApplyRulesPortable(ctx, { societyId, ruleId }));
}

/**
 * Undo a whole rule run, restoring the previous values, in batches. Lines
 * whose journal entry is now inside the books close date (or a closed fiscal
 * period) keep the rule's values and are counted in `skippedLocked`. `job` is
 * the run's job id; `batch` the batch key of a run (older callers).
 */
// The batch key is named `batch` (not `batchId`): it is an opaque key, not a row reference.
export async function undoBatchPortable(ctx: PortableMutationCtx, { societyId, batch, jobId }: { societyId: string; batch?: string; jobId?: string }) {
  return applyResult(await startUndoRulesPortable(ctx, { societyId, ...(jobId ? { jobId } : {}), ...(batch ? { batch } : {}) }));
}

/** Remove a rule's application from one transaction (refused inside the books close date or a closed fiscal period). */
export async function removeApplicationPortable(ctx: PortableMutationCtx, { txnId }: { txnId: string }) {
  const txn = await requireOwnedRow<any>(ctx, "financialTransactions", txnId);
  if (txn.categorizedBy !== "rule") throw new Error("This transaction was not categorized by a rule.");
  await assertTransactionBooksOpen(ctx, String(txn.societyId), txnId);
  // A single edit: a closed fiscal period refuses it (and leaves the transaction as it was).
  await patchTransactionWithJournal(ctx, createTransactionJournalSync(ctx, String(txn.societyId)), txn, restoreRuleFieldsPatch(txn.ruleApplication?.previous), { onLocked: "throw" });
  await recordTransactionChange(createLedgerChangeRecorder(ctx, String(txn.societyId)), txn, await ctx.db.get(txnId, "financialTransactions"), { action: "restored", reason: "Removed a rule's category" });
  return txnId;
}
