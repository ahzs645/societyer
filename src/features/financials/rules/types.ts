import type { RuleAccountResolution, RuleActions, RuleCondition, RuleCoverage, StarterRuleSuggestion } from "../../../../shared/transactionRules";
import type { JobView } from "../../../../shared/functions/transactionJobs";

export type RuleTransactionRow = {
  _id: string;
  date: string;
  description: string;
  counterparty?: string;
  amountCents: number;
  accountId?: string;
  category?: string;
  categorizedBy?: string;
  ruleId?: string;
};

export type RuleRow = {
  _id: string;
  /** Always set: the typed name, or the generated one when `autoNamed`. */
  name: string;
  /** Nobody typed a name; the editor leaves the name field blank. */
  autoNamed?: boolean;
  priority: number;
  enabled: boolean;
  conditions: RuleCondition[];
  actions: RuleActions;
  matchCount: number;
  pendingCount: number;
  appliedCount: number;
  lastAppliedAtISO?: string;
  /** Overlap with higher rules (see `ruleCoverage`). */
  coverage?: RuleCoverage;
  /** Why the rule can't run, e.g. "the account was removed"; empty when fine. */
  problems?: string[];
  /** The ledger account the rule codes to, or the older category text that still needs one. */
  outcome?: RuleAccountResolution;
};

/** A batched job on bank lines (shared/functions/transactionJobs.ts). */
export type RuleJob = JobView;

/** Result of `transactionRules:applyToUncategorized` and `transactionRules:undoBatch`: the job and its counts so far. */
export type ApplyRulesResult = {
  jobId: string;
  job: RuleJob;
  /** False while the job still has batches to do. */
  done: boolean;
  batchId: string;
  applied: number;
  restored: number;
  byRule: { ruleId: string; name: string; count: number }[];
  /** Rules passed over because they need attention. */
  skippedRules?: { name: string; problem: string }[];
  /** Matching lines left alone because they are posted inside the books close date. */
  skippedLocked?: number;
};

/** Shape returned by `transactionRules:workspace`. */
export type RulesWorkspace = {
  rules: RuleRow[];
  /** The most recent lines (a bounded sample) for live previews. */
  transactions: RuleTransactionRow[];
  /** How many recent lines the counts cover, and whether the workspace has more. */
  sample?: { lines: number; sampled: boolean; since?: string };
  uncategorizedCount: number;
  pendingMatches: number;
  invalidRuleCount?: number;
  /** Older rules whose category text matches no ledger account. */
  needsAccountCount?: number;
  categories: string[];
  accounts: { _id: string; name: string; code?: string; accountType?: string; isRestricted?: boolean; archivedAtISO?: string }[];
  fundRestrictions: { _id: string; name: string; purpose?: string }[];
  archivedFunds?: { _id: string; name: string }[];
  tags?: { _id: string; name: string; groupId: string; groupName: string; archived: boolean }[];
  budgets?: { _id: string; name: string; startDate: string; endDate?: string; archived: boolean }[];
  suggestions: StarterRuleSuggestion[];
};
