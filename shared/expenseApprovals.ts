/**
 * Approval policy for expense claims, bills and payment releases: ordered
 * amount-threshold rules ("bills of $X or more need N approvals from these
 * roles/people, including the Treasurer or President"), shared by the server
 * mutations that enforce them and the screens that explain them. Pure and
 * dependency-free.
 *
 * A rule may say what it applies to (claims, bills, payment releases — batches
 * and payouts — or everything), require that at least one approval comes from
 * a chosen group (workspace roles, officer positions from the governance
 * registers, or named people), and apply only to chosen payees. Stored rules
 * without those fields apply to everything, as they always have.
 */

import { normalizeVendorName } from "./payeeNames";

/** Roles that may hold an approval vote; a Treasurer is a director who approves. */
export const APPROVER_ROLES = ["Owner", "Admin", "Director", "Treasurer"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];

/** What a rule governs. Absent (older rules) means everything. */
export const APPROVAL_APPLIES_TO = ["all", "claims", "bills", "payments"] as const;
export type ApprovalAppliesTo = (typeof APPROVAL_APPLIES_TO)[number];
/** The record being approved: an expense claim, a bill, or a payment release (a payment batch or a payout). */
export type ApprovalItemKind = "claim" | "bill" | "payment";
export const APPROVAL_ITEM_KINDS: readonly ApprovalItemKind[] = ["claim", "bill", "payment"];

/** "At least one approval must come from": workspace roles, officer positions, or named people. */
export type ApprovalRequiredFrom = { roles: string[]; officerTitles: string[]; userIds: string[] };
/** The rule applies only to items for these payees (vendor ids, payee ids or claimant ids, or names). */
export type ApprovalPayeeCondition = { ids: string[]; names: string[] };

export type ApprovalRule = {
  _id?: string;
  /** Applies to items whose amount is at least this many cents. */
  minAmountCents: number;
  requiredApprovals: number;
  /** Roles whose members may approve. Empty with no people = any approver role. */
  approverRoles: string[];
  /** Specific people who may approve, in addition to the roles above. */
  approverUserIds: string[];
  /** The person who submitted or entered the item cannot approve it. */
  blockSelfApproval: boolean;
  enabled: boolean;
  label?: string;
  /** Which records the rule governs; absent means all of them. */
  appliesTo?: ApprovalAppliesTo;
  /** At least one approval must come from this group. Its members may approve even when the pool above leaves them out. */
  requiredFrom?: ApprovalRequiredFrom;
  /** Only items for these payees. */
  payee?: ApprovalPayeeCondition;
  /**
   * Who satisfies `requiredFrom` in this workspace, resolved on the server
   * (roles, officer positions held through the governance registers, named
   * people). Never stored; without it only roles and named people count.
   */
  requiredFromUserIds?: string[];
};

/**
 * Who may record an approval vote, per workspace:
 * - "finance_writers" (default): approving needs finance approval access
 *   (financials:approve: Owners, Admins and Treasurers; never a Bookkeeper);
 *   the rules still apply on top (count, approver roles/people, no
 *   self-approval).
 * - "rule_roles": anyone with finance read access whose role or name is listed
 *   in the matching rule may approve, including read-only directors.
 * Viewers and members never approve under either setting.
 */
export const APPROVER_ACCESS_MODES = ["finance_writers", "rule_roles"] as const;
export type ApproverAccess = (typeof APPROVER_ACCESS_MODES)[number];
export const DEFAULT_APPROVER_ACCESS: ApproverAccess = "finance_writers";
export const FINANCE_EDIT_REQUIRED_REASON = "Approving needs finance approval access in this workspace (an Owner, Admin or Treasurer).";

/** Stored values outside the known modes fall back to the (stricter) default. */
export function normalizeApproverAccess(value: unknown): ApproverAccess {
  return APPROVER_ACCESS_MODES.includes(value as ApproverAccess) ? (value as ApproverAccess) : DEFAULT_APPROVER_ACCESS;
}

/** The workspace setting plus whether this person holds finance edit access. */
export type ApproverAccessContext = { approverAccess: ApproverAccess; hasFinanceWrite: boolean };

export type ApprovalVote = { userId: string; name: string; role?: string; atISO: string };

export type ApproverCandidate = { _id: string; role?: string | null; status?: string | null };

export type ClaimForApproval = {
  amountCents: number;
  claimantUserId?: string | null;
  approvals?: readonly ApprovalVote[] | null;
};

export const DEFAULT_APPROVAL_RULES: ApprovalRule[] = [
  { minAmountCents: 0, requiredApprovals: 1, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, label: "Default" },
  { minAmountCents: 500_000, requiredApprovals: 2, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, label: "Dual approval" },
];

export type SigningAuthorityLike = {
  status?: string | null;
  endDate?: string | null;
  authorityType?: string | null;
  tiers?: readonly { minCents?: number | null; maxCents?: number | null; signaturesRequired: number; notes?: string | null }[] | null;
};

/**
 * Threshold rules derived from recorded signing-authority tiers (for example
 * "one signature up to $5,000; two above"). Returns null when no active
 * signing authority records tiers.
 */
export function rulesFromSigningAuthorities(rows: readonly SigningAuthorityLike[], asOf: string): ApprovalRule[] | null {
  const byMin = new Map<number, number>();
  for (const row of rows) {
    if (row.status && !/^(active|current|verified)$/i.test(row.status)) continue;
    if (row.endDate && row.endDate < asOf) continue;
    if (row.authorityType && !/sign|bank|cheque/i.test(row.authorityType)) continue;
    for (const tier of row.tiers ?? []) {
      const required = Math.max(1, Math.round(Number(tier.signaturesRequired) || 1));
      // Kept exact: a tier that starts at $5,000.01 leaves $5,000.00 in the lower tier.
      const min = Math.max(0, Math.round(Number(tier.minCents ?? 0)));
      byMin.set(min, Math.max(byMin.get(min) ?? 0, required));
    }
  }
  if (byMin.size === 0) return null;
  const sorted = [...byMin.entries()].sort((a, b) => a[0] - b[0]);
  if (sorted[0][0] !== 0) sorted.unshift([0, 1]);
  const rules: ApprovalRule[] = [];
  for (const [minAmountCents, requiredApprovals] of sorted) {
    // Drop tiers that do not change the requirement.
    if (rules.length && rules[rules.length - 1].requiredApprovals === requiredApprovals) continue;
    rules.push({ minAmountCents, requiredApprovals, approverRoles: [], approverUserIds: [], blockSelfApproval: true, enabled: true, label: "From signing authority" });
  }
  return rules;
}

/* ------------------------------------------------------ scope and matching */

export function normalizeAppliesTo(value: unknown): ApprovalAppliesTo {
  return APPROVAL_APPLIES_TO.includes(value as ApprovalAppliesTo) ? (value as ApprovalAppliesTo) : "all";
}

const KIND_SCOPE: Record<ApprovalItemKind, ApprovalAppliesTo> = { claim: "claims", bill: "bills", payment: "payments" };

/** Whether the rule governs this kind of record. */
export function ruleAppliesToKind(rule: Pick<ApprovalRule, "appliesTo">, kind: ApprovalItemKind): boolean {
  const scope = normalizeAppliesTo(rule.appliesTo);
  return scope === "all" || scope === KIND_SCOPE[kind];
}

export function hasRequiredFrom(rule: Pick<ApprovalRule, "requiredFrom">): boolean {
  const group = rule.requiredFrom;
  return !!group && (group.roles.length + group.officerTitles.length + group.userIds.length) > 0;
}

export function hasPayeeCondition(rule: Pick<ApprovalRule, "payee">): boolean {
  const payee = rule.payee;
  return !!payee && (payee.ids.length + payee.names.length) > 0;
}

/**
 * Payee names compared the way bills are matched to vendors
 * (shared/payeeNames.ts): without case, accents, punctuation or words like
 * "Inc." and "Ltd.", so a rule for "Coastal Hydro" covers "COASTAL HYDRO INC.".
 */
export function payeeKey(value: unknown): string {
  return normalizeVendorName(typeof value === "string" ? value : value == null ? "" : String(value));
}

/** Officer positions compared without case, accents or punctuation (company words are kept: "Co-Chair" is not "Chair"). */
export function titleKey(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The record being approved, as the rules see it. */
export type ApprovalItem = {
  kind: ApprovalItemKind;
  amountCents: number;
  /** Vendor, payee or claimant ids on the item (a payment batch can have several). */
  payeeIds?: readonly (string | null | undefined)[];
  payeeNames?: readonly (string | null | undefined)[];
};

export function payeeMatches(rule: Pick<ApprovalRule, "payee">, item: Pick<ApprovalItem, "payeeIds" | "payeeNames">): boolean {
  if (!hasPayeeCondition(rule)) return true;
  const ids = new Set((rule.payee?.ids ?? []).map(String));
  const names = new Set((rule.payee?.names ?? []).map(payeeKey).filter(Boolean));
  return (item.payeeIds ?? []).some((id) => id && ids.has(String(id)))
    || (item.payeeNames ?? []).some((name) => name && names.has(payeeKey(name)));
}

/**
 * The rule that applies to an item: among the enabled rules for its kind
 * whose threshold the amount meets, a rule naming the item's payee replaces
 * the general ones; then the highest threshold wins, and at the same
 * threshold a rule for this kind of record wins over one for everything.
 * Older rules (no scope, no payee) choose exactly as before.
 */
export function ruleForItem<T extends ApprovalRule>(rules: readonly T[], item: ApprovalItem): T | null {
  const amount = Math.abs(Math.round(item.amountCents));
  const candidates = rules.filter((rule) =>
    rule.enabled && amount >= rule.minAmountCents && ruleAppliesToKind(rule, item.kind) && (!hasPayeeCondition(rule) || payeeMatches(rule, item)));
  const specific = candidates.filter(hasPayeeCondition);
  const pool = specific.length ? specific : candidates;
  let best: T | null = null;
  for (const rule of pool) {
    if (!best || rule.minAmountCents > best.minAmountCents) best = rule;
    else if (rule.minAmountCents === best.minAmountCents && normalizeAppliesTo(best.appliesTo) === "all" && normalizeAppliesTo(rule.appliesTo) !== "all") best = rule;
  }
  return best;
}

/** The general rule for an expense claim of this amount (no payee). */
export function ruleForAmount<T extends ApprovalRule>(rules: readonly T[], amountCents: number): T | null {
  return ruleForItem(rules, { kind: "claim", amountCents });
}

export type Eligibility = { eligible: true } | { eligible: false; reason: string };

function isApproverRole(role: string | null | undefined): role is ApproverRole {
  return APPROVER_ROLES.includes(String(role) as ApproverRole);
}

/** Whether a person (or a recorded vote) counts toward the rule's "at least one from" group. */
export function inRequiredGroup(rule: Pick<ApprovalRule, "requiredFrom" | "requiredFromUserIds">, userId: string, role?: string | null): boolean {
  if (!hasRequiredFrom(rule)) return true;
  const group = rule.requiredFrom!;
  if ((rule.requiredFromUserIds ?? []).map(String).includes(String(userId))) return true;
  return group.userIds.map(String).includes(String(userId)) || (!!role && group.roles.includes(String(role)));
}

const listOr = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}` : items[0] ?? "");

/** "the Treasurer or President", "an owner, Sam Lee". */
export function describeRequiredFrom(rule: Pick<ApprovalRule, "requiredFrom">, peopleNames: Readonly<Record<string, string>> = {}): string {
  if (!hasRequiredFrom(rule)) return "";
  const group = rule.requiredFrom!;
  const titles = group.officerTitles.map((title) => title.trim()).filter(Boolean);
  const parts = [
    ...(titles.length ? [`the ${listOr(titles)}`] : []),
    ...group.roles.map((role) => `${/^[aeiou]/i.test(role) ? "an" : "a"} ${role.toLowerCase()}`),
    ...group.userIds.map((id) => peopleNames[String(id)] ?? "a named person"),
  ];
  return listOr(parts);
}

/**
 * Whether this person may approve the item under the rule. Pass `access`
 * (the workspace's approver-access setting and the person's finance edit
 * access) wherever a vote is recorded or offered; without it only the rule
 * itself is checked.
 */
export function approverEligibility(rule: ApprovalRule, user: ApproverCandidate, claim: ClaimForApproval, access?: ApproverAccessContext): Eligibility {
  if (user.status && user.status !== "Active") return { eligible: false, reason: "Your membership is not active." };
  if (!isApproverRole(user.role)) return { eligible: false, reason: "Only owners, admins, directors and treasurers can approve claims." };
  if (access && normalizeApproverAccess(access.approverAccess) === "finance_writers" && !access.hasFinanceWrite) {
    return { eligible: false, reason: FINANCE_EDIT_REQUIRED_REASON };
  }
  if (rule.blockSelfApproval && claim.claimantUserId && String(claim.claimantUserId) === String(user._id)) {
    return { eligible: false, reason: "You can't approve your own claim." };
  }
  const roles = rule.approverRoles ?? [];
  const people = (rule.approverUserIds ?? []).map(String);
  const group = hasRequiredFrom(rule);
  const inGroup = group && inRequiredGroup(rule, String(user._id), user.role);
  if (roles.length || people.length) {
    const byRole = roles.includes(String(user.role));
    const byPerson = people.includes(String(user._id));
    if (!byRole && !byPerson && !inGroup) return { eligible: false, reason: "You aren't an approver for claims of this size." };
  }
  const votes = claim.approvals ?? [];
  if (votes.some((vote) => String(vote.userId) === String(user._id))) {
    return { eligible: false, reason: "You've already approved this claim." };
  }
  if (group && !inGroup) {
    const satisfied = votes.some((vote) => inRequiredGroup(rule, String(vote.userId), vote.role));
    const required = Math.max(1, rule.requiredApprovals);
    if (!satisfied && votes.length + 1 >= required) {
      return { eligible: false, reason: `The remaining approval has to come from ${describeRequiredFrom(rule)}.` };
    }
  }
  return { eligible: true };
}

export function approvalProgress(rule: (Pick<ApprovalRule, "requiredApprovals"> & Partial<Pick<ApprovalRule, "requiredFrom" | "requiredFromUserIds">>) | null, claim: ClaimForApproval) {
  const required = Math.max(1, rule?.requiredApprovals ?? 1);
  const votes = claim.approvals ?? [];
  const count = votes.length;
  const groupSatisfied = !rule || !hasRequiredFrom(rule) || votes.some((vote) => inRequiredGroup(rule, String(vote.userId), vote.role));
  return { required, count, remaining: Math.max(0, required - count), complete: count >= required && groupSatisfied };
}

const scopeKey = (rule: ApprovalRule) =>
  `${normalizeAppliesTo(rule.appliesTo)}|${[...(rule.payee?.ids ?? [])].map(String).sort().join(",")}|${[...(rule.payee?.names ?? [])].map(payeeKey).sort().join(",")}`;

/** Problems with a rule set (ordered thresholds, sensible counts, every kind of record covered). */
export function validateApprovalRules(rules: readonly ApprovalRule[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  rules.forEach((rule, index) => {
    const n = index + 1;
    if (!Number.isSafeInteger(rule.minAmountCents) || rule.minAmountCents < 0) errors.push(`Rule ${n}: enter a threshold of $0 or more.`);
    if (!Number.isSafeInteger(rule.requiredApprovals) || rule.requiredApprovals < 1 || rule.requiredApprovals > 5) errors.push(`Rule ${n}: require between 1 and 5 approvals.`);
    if (rule.approverRoles.some((role) => !isApproverRole(role))) errors.push(`Rule ${n}: approvers must be owners, admins, directors or treasurers.`);
    if (rule.appliesTo !== undefined && !APPROVAL_APPLIES_TO.includes(rule.appliesTo)) errors.push(`Rule ${n}: choose what the rule applies to.`);
    if ((rule.requiredFrom?.roles ?? []).some((role) => !isApproverRole(role))) errors.push(`Rule ${n}: the required approver must be an owner, admin, director or treasurer.`);
    if ((rule.payee?.names ?? []).some((name) => !payeeKey(name))) errors.push(`Rule ${n}: enter the payee's name.`);
    const key = `${scopeKey(rule)}|${rule.minAmountCents}`;
    if (seen.has(key)) errors.push(`Rule ${n}: another rule already starts at this amount.`);
    seen.add(key);
  });
  if (rules.length) {
    const general = rules.filter((rule) => rule.enabled && rule.minAmountCents === 0 && !hasPayeeCondition(rule));
    const missing = APPROVAL_ITEM_KINDS.filter((kind) => !general.some((rule) => ruleAppliesToKind(rule, kind)));
    if (missing.length === APPROVAL_ITEM_KINDS.length) errors.push("Add an enabled rule starting at $0 so every claim has an approver.");
    else if (missing.length) errors.push(`Add an enabled rule starting at $0 for ${listAnd(missing.map((kind) => ITEM_NOUNS[kind].plural))}, so every one has an approver.`);
  }
  return errors;
}

/** Number of eligible approvers available for a rule — a rule nobody can satisfy is a configuration error. */
export function eligibleApproverCount(
  rule: ApprovalRule,
  users: readonly ApproverCandidate[],
  claim: ClaimForApproval,
  access?: { approverAccess: ApproverAccess; hasFinanceWrite: (user: ApproverCandidate) => boolean },
): number {
  return users.filter((user) =>
    approverEligibility(rule, user, { ...claim, approvals: [] }, access ? { approverAccess: access.approverAccess, hasFinanceWrite: access.hasFinanceWrite(user) } : undefined).eligible,
  ).length;
}

export type RuleCapacity = {
  /** People who could cast a vote under the rule. */
  approverCount: number;
  /** Of those, people who satisfy the "at least one from" group (all of them when the rule has no group). */
  groupCount: number;
  /** "err": the rule can't be met at all; "warn": it can, but one more absence or a self-submission blocks it. */
  level: "ok" | "warn" | "err";
  message?: string;
};

/**
 * Whether the people in the workspace can meet a rule: enough approvers for
 * the count, someone from the required group, and room for the person who
 * entered an item to sit out.
 */
export function ruleCapacity(
  rule: ApprovalRule,
  users: readonly ApproverCandidate[],
  access?: { approverAccess: ApproverAccess; hasFinanceWrite: (user: ApproverCandidate) => boolean },
): RuleCapacity {
  const open: ClaimForApproval = { amountCents: rule.minAmountCents, approvals: [] };
  // With no votes recorded, the group check only bites a one-approval rule; count the pool without it first.
  const pool = { ...rule, requiredApprovals: Math.max(2, rule.requiredApprovals) };
  const approverCount = eligibleApproverCount(pool, users, open, access);
  const groupCount = hasRequiredFrom(rule)
    ? eligibleApproverCount(pool, users.filter((user) => inRequiredGroup(rule, String(user._id), user.role)), open, access)
    : approverCount;
  const required = Math.max(1, rule.requiredApprovals);
  const noun = `${approverCount} ${approverCount === 1 ? "person" : "people"}`;
  if (approverCount < required) {
    return { approverCount, groupCount, level: "err", message: approverCount === 0 ? "Nobody can approve under this rule right now." : `Only ${noun} can approve under this rule, but it needs ${required}.` };
  }
  if (hasRequiredFrom(rule) && groupCount === 0) {
    return { approverCount, groupCount, level: "err", message: `Nobody who can approve is ${describeRequiredFrom(rule)}, so this rule can't be met.` };
  }
  if (rule.blockSelfApproval && approverCount === required) {
    return { approverCount, groupCount, level: "warn", message: `Only ${noun} can approve under this rule. If one of them enters an item, nobody else can approve it.` };
  }
  if (rule.blockSelfApproval && hasRequiredFrom(rule) && groupCount === 1) {
    return { approverCount, groupCount, level: "warn", message: `Only one person is ${describeRequiredFrom(rule)}. Items they enter can't be approved.` };
  }
  return { approverCount, groupCount, level: "ok" };
}

/* -------------------------------------------- overlap and duplicate checks */

const money = (cents: number) => {
  const whole = cents % 100 === 0;
  return `$${(cents / 100).toLocaleString("en-CA", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};

const listAnd = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0] ?? "");

const approversKey = (rule: ApprovalRule) =>
  `${[...(rule.approverRoles ?? [])].sort().join(",")}|${[...(rule.approverUserIds ?? [])].map(String).sort().join(",")}|${JSON.stringify(rule.requiredFrom ?? null)}`;

export const ITEM_NOUNS: Record<ApprovalItemKind, { singular: string; plural: string; capital: string; enteredBy: string }> = {
  claim: { singular: "claim", plural: "expense claims", capital: "Expense claims", enteredBy: "the person who submitted it" },
  bill: { singular: "bill", plural: "bills", capital: "Bills", enteredBy: "the person who entered it" },
  payment: { singular: "payment", plural: "payment releases", capital: "Payment releases", enteredBy: "the person who prepared it" },
};

/** What a payment release is, wherever "payment releases" are described. */
export const PAYMENT_RELEASES_NOTE = "Payment releases are payment batches sent as a bank file and manual payment runs of e-Transfers and cheques.";

/** The plural noun for what a rule covers: "bills", "claims, bills and payments". */
export function appliesToNoun(appliesTo: ApprovalAppliesTo | undefined): { plural: string; capital: string; enteredBy: string } {
  const scope = normalizeAppliesTo(appliesTo);
  if (scope === "claims") return ITEM_NOUNS.claim;
  if (scope === "bills") return ITEM_NOUNS.bill;
  if (scope === "payments") return ITEM_NOUNS.payment;
  return { plural: "claims, bills and payments", capital: "Claims, bills and payments", enteredBy: "the person who entered it" };
}

export type ApprovalRuleWarning = { index: number; message: string };

/**
 * Soft warnings for a rule set (indexes follow the input order): two rules at
 * the same threshold, a higher threshold that asks for less than a lower one,
 * and a rule that changes nothing from the one below it. Rules compare only
 * with rules of the same scope (what they apply to, and which payees).
 */
export function approvalRuleWarnings(rules: readonly ApprovalRule[]): ApprovalRuleWarning[] {
  const warnings: ApprovalRuleWarning[] = [];
  const indexed = rules.map((rule, index) => ({ rule, index })).filter(({ rule }) => Number.isFinite(rule.minAmountCents));
  const scopes = new Map<string, typeof indexed>();
  for (const entry of indexed) scopes.set(scopeKey(entry.rule), [...(scopes.get(scopeKey(entry.rule)) ?? []), entry]);
  for (const group of scopes.values()) {
    const noun = appliesToNoun(group[0].rule.appliesTo).plural;
    const enabled = group.filter(({ rule }) => rule.enabled).sort((a, b) => a.rule.minAmountCents - b.rule.minAmountCents);
    const byThreshold = new Map<number, number[]>();
    for (const { rule, index } of group) byThreshold.set(rule.minAmountCents, [...(byThreshold.get(rule.minAmountCents) ?? []), index]);
    for (const [threshold, indexes] of byThreshold) {
      for (const index of indexes.slice(1)) {
        warnings.push({ index, message: `Another rule already starts at ${money(threshold)}. Only one of them can apply.` });
      }
    }
    for (let i = 1; i < enabled.length; i += 1) {
      const lower = enabled[i - 1];
      const higher = enabled[i];
      if (lower.rule.minAmountCents === higher.rule.minAmountCents) continue;
      if (higher.rule.requiredApprovals < lower.rule.requiredApprovals) {
        warnings.push({
          index: higher.index,
          message: `This overlaps with the ${money(lower.rule.minAmountCents)} rule: larger ${noun} would need fewer approvals (${higher.rule.requiredApprovals}) than smaller ones (${lower.rule.requiredApprovals}).`,
        });
      } else if (lower.rule.blockSelfApproval && !higher.rule.blockSelfApproval) {
        warnings.push({ index: higher.index, message: `People could approve their own ${noun} of ${money(higher.rule.minAmountCents)} or more, but not smaller ones.` });
      } else if (
        higher.rule.requiredApprovals === lower.rule.requiredApprovals &&
        higher.rule.blockSelfApproval === lower.rule.blockSelfApproval &&
        approversKey(higher.rule) === approversKey(lower.rule)
      ) {
        warnings.push({ index: higher.index, message: `This rule changes nothing: it matches the ${money(lower.rule.minAmountCents)} rule below it.` });
      }
    }
  }
  return warnings.sort((a, b) => a.index - b.index);
}

/* ------------------------------------------------- describing and diffing */

/**
 * The rule in plain words, as it will apply: "Bills of $1,000 or more need 2
 * approvals, including the Treasurer or President; the person who entered it
 * can't approve."
 */
export function describeApprovalRule(
  rule: ApprovalRule,
  peopleNames: Readonly<Record<string, string>> = {},
  payeeNames: Readonly<Record<string, string>> = {},
): string {
  const noun = appliesToNoun(rule.appliesTo);
  const payees = [
    ...(rule.payee?.ids ?? []).map((id) => payeeNames[String(id)] ?? peopleNames[String(id)] ?? "a chosen payee"),
    ...(rule.payee?.names ?? []),
  ];
  // A payment release is a bank-file batch or a manual run of e-Transfers and cheques; say so.
  const capital = normalizeAppliesTo(rule.appliesTo) === "payments" ? `${noun.capital} (bank files, e-Transfers and cheques)` : noun.capital;
  const plural = normalizeAppliesTo(rule.appliesTo) === "payments" ? `${noun.plural} (bank files, e-Transfers and cheques)` : noun.plural;
  const subject = payees.length ? `${capital} for ${listOr(payees)}` : capital;
  const amount = rule.minAmountCents === 0 ? (payees.length ? "of any amount" : "") : `of ${money(rule.minAmountCents)} or more`;
  const who = [
    ...(rule.approverRoles ?? []).map((role) => `${role.toLowerCase()}s`),
    ...(rule.approverUserIds ?? []).map((id) => peopleNames[String(id)] ?? "a named person"),
  ];
  const from = who.length ? ` from ${listOr(who)}` : "";
  const including = hasRequiredFrom(rule) ? `, including ${describeRequiredFrom(rule, peopleNames)}` : "";
  const self = rule.blockSelfApproval ? `; ${noun.enteredBy} can't approve` : `; ${noun.enteredBy} may approve`;
  const off = rule.enabled ? "" : " (off)";
  const lead = rule.minAmountCents === 0 && !payees.length ? `All ${plural}` : `${subject} ${amount}`.trim();
  return `${lead} need ${rule.requiredApprovals} approval${rule.requiredApprovals === 1 ? "" : "s"}${from}${including}${self}${off}`;
}

export type ApprovalRuleDiffLine =
  | { kind: "added"; thresholdCents: number; after: string }
  | { kind: "removed"; thresholdCents: number; before: string }
  | { kind: "changed"; thresholdCents: number; before: string; after: string };

/** Line-by-line change between two rule sets, keyed by scope and threshold. */
export function diffApprovalRules(before: readonly ApprovalRule[], after: readonly ApprovalRule[], peopleNames: Readonly<Record<string, string>> = {}): ApprovalRuleDiffLine[] {
  const describe = (rule: ApprovalRule) => describeApprovalRule(rule, peopleNames);
  const key = (rule: ApprovalRule) => `${scopeKey(rule)}|${rule.minAmountCents}`;
  const beforeBy = new Map(before.map((rule) => [key(rule), rule]));
  const afterBy = new Map(after.map((rule) => [key(rule), rule]));
  const keys = [...new Set([...beforeBy.keys(), ...afterBy.keys()])].sort((a, b) => {
    const ra = (beforeBy.get(a) ?? afterBy.get(a))!;
    const rb = (beforeBy.get(b) ?? afterBy.get(b))!;
    return ra.minAmountCents - rb.minAmountCents || a.localeCompare(b);
  });
  const lines: ApprovalRuleDiffLine[] = [];
  for (const k of keys) {
    const was = beforeBy.get(k);
    const now = afterBy.get(k);
    const thresholdCents = (was ?? now)!.minAmountCents;
    if (was && now) {
      if (describe(was) !== describe(now)) lines.push({ kind: "changed", thresholdCents, before: describe(was), after: describe(now) });
    } else if (now) lines.push({ kind: "added", thresholdCents, after: describe(now) });
    else if (was) lines.push({ kind: "removed", thresholdCents, before: describe(was) });
  }
  return lines;
}

/* -------------------------------------------- people the rules depend on */

/** A person as the rule editor and the Users page see them. */
export type ApproverPerson = {
  _id: string;
  name: string;
  role: string;
  status?: string | null;
  /** Officer positions held through the governance registers. */
  officerTitles: string[];
  /** Holds finance approval access (Owner, Admin, Treasurer). */
  canApproveFinance: boolean;
};

/** Who satisfies a rule's group among these people (roles, named people, officer positions). */
export function requiredFromUserIdsAmong(rule: ApprovalRule, people: readonly ApproverPerson[]): string[] | undefined {
  if (!hasRequiredFrom(rule)) return undefined;
  const group = rule.requiredFrom!;
  const wanted = new Set(group.officerTitles.map(titleKey).filter(Boolean));
  return people
    .filter((person) => !person.status || person.status === "Active")
    .filter((person) =>
      group.roles.includes(person.role)
      || group.userIds.map(String).includes(person._id)
      || person.officerTitles.some((title) => wanted.has(titleKey(title))))
    .map((person) => person._id);
}

/** Whether these people can meet the rule, with the workspace's approver-access setting. */
export function capacityAmong(rule: ApprovalRule, people: readonly ApproverPerson[], approverAccess: ApproverAccess): RuleCapacity {
  const resolved = { ...rule, requiredFromUserIds: requiredFromUserIdsAmong(rule, people) };
  const byId = new Map(people.map((person) => [person._id, person]));
  return ruleCapacity(resolved, people.map((person) => ({ _id: person._id, role: person.role, status: person.status ?? "Active" })), {
    approverAccess,
    hasFinanceWrite: (candidate) => byId.get(String(candidate._id))?.canApproveFinance ?? false,
  });
}

/** Whether a rule names this person as an approver or in its "at least one from" group. */
export function ruleNamesPerson(rule: ApprovalRule, userId: string): boolean {
  return (rule.approverUserIds ?? []).map(String).includes(userId) || (rule.requiredFrom?.userIds ?? []).map(String).includes(userId);
}

export type ApproverImpact = {
  /** Rules (in plain words) that name the person. */
  namedIn: string[];
  /** Enabled rules the change would leave impossible or newly fragile. */
  breaks: { rule: string; message: string }[];
};

/** Roles holding finance approval access (financials:approve in the role matrix). */
export const FINANCE_APPROVE_ROLES = ["Owner", "Admin", "Treasurer"] as const;

/**
 * What removing someone (`nextRole` null) or changing their role would do to
 * the approval rules: the rules that name them, and the rules that nobody (or
 * too few people) could then satisfy.
 */
export function approverImpact(
  rules: readonly ApprovalRule[],
  people: readonly ApproverPerson[],
  approverAccess: ApproverAccess,
  userId: string,
  nextRole: string | null,
  peopleNames: Readonly<Record<string, string>> = {},
): ApproverImpact {
  const after = people.flatMap((person) => {
    if (person._id !== userId) return [person];
    if (nextRole === null) return [];
    return [{ ...person, role: nextRole, canApproveFinance: (FINANCE_APPROVE_ROLES as readonly string[]).includes(nextRole) }];
  });
  const namedIn = rules.filter((rule) => ruleNamesPerson(rule, userId)).map((rule) => describeApprovalRule(rule, peopleNames));
  const breaks: ApproverImpact["breaks"] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const before = capacityAmong(rule, people, approverAccess);
    const next = capacityAmong(rule, after, approverAccess);
    const worse = (next.level === "err" && before.level !== "err") || (next.level === "warn" && before.level === "ok");
    if (worse && next.message) breaks.push({ rule: describeApprovalRule(rule, peopleNames), message: next.message });
  }
  return { namedIn, breaks };
}

/* ------------------------------------------------ finance-control findings */

export type FinanceControlFinding = {
  id: "FINANCE-CONTROL-SINGLE-APPROVAL" | "FINANCE-CONTROL-SELF-APPROVAL" | "FINANCE-CONTROL-SIGNING-AUTHORITY";
  level: "warn" | "err";
  text: string;
  fixLabel: string;
  fixTo: string;
};

const RULES_TAB = "/app/approvals?tab=rules";

/**
 * Weak spots in the expense approval controls, for the compliance checks:
 * claims above the top threshold need only one approval, requesters may
 * approve their own claims, or recorded signing authority asks for more
 * signatures than the approval rules do. Wording fits any organization.
 */
export function financeControlFindings(
  rules: readonly ApprovalRule[],
  options: { signingAuthorities?: readonly SigningAuthorityLike[]; asOf: string; rulesAreConfigured: boolean; claimSetupUntilISO?: string },
): FinanceControlFinding[] {
  const findings: FinanceControlFinding[] = [];
  const enabled = rules.filter((rule) => rule.enabled).sort((a, b) => a.minAmountCents - b.minAmountCents);
  if (!enabled.length) return findings;
  const top = enabled[enabled.length - 1];
  if (top.requiredApprovals < 2) {
    findings.push({
      id: "FINANCE-CONTROL-SINGLE-APPROVAL",
      level: "warn",
      text: top.minAmountCents === 0
        ? "Expense claims of any amount need only 1 approval. Add a threshold where larger claims need a second approver."
        : `Expense claims over ${money(top.minAmountCents)} need only 1 approval. Add a threshold where larger claims need a second approver.`,
      fixLabel: "Review approval rules",
      fixTo: RULES_TAB,
    });
  }
  const selfApproving = enabled.filter((rule) => !rule.blockSelfApproval);
  if (selfApproving.length) {
    const lowest = selfApproving[0].minAmountCents;
    findings.push({
      id: "FINANCE-CONTROL-SELF-APPROVAL",
      level: "err",
      text: lowest === 0
        ? "Requesters can approve their own expense claims."
        : `Requesters can approve their own expense claims of ${money(lowest)} or more.`,
      fixLabel: "Block self-approval",
      fixTo: RULES_TAB,
    });
  } else if (options.claimSetupUntilISO) {
    findings.push({
      id: "FINANCE-CONTROL-SELF-APPROVAL",
      level: "warn",
      text: `Owners and admins can approve their own claims during setup until ${options.claimSetupUntilISO}.`,
      fixLabel: "Review setup approvals",
      fixTo: RULES_TAB,
    });
  }
  // Only configured rules can fall behind the signing authority; without them
  // the approval rules are derived from it.
  const signing = options.rulesAreConfigured ? rulesFromSigningAuthorities(options.signingAuthorities ?? [], options.asOf) : null;
  for (const tier of signing ?? []) {
    if (tier.requiredApprovals < 2) continue;
    const required = ruleForAmount(enabled, tier.minAmountCents)?.requiredApprovals ?? 1;
    if (required < tier.requiredApprovals) {
      findings.push({
        id: "FINANCE-CONTROL-SIGNING-AUTHORITY",
        level: "warn",
        text: `No approval rule covers the signing authority limit: claims of ${money(tier.minAmountCents)} or more need ${tier.requiredApprovals} signatures, but the approval rules ask for ${required} approval${required === 1 ? "" : "s"}.`,
        fixLabel: "Add a threshold",
        fixTo: RULES_TAB,
      });
      break;
    }
  }
  return findings;
}
