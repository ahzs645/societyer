import { useCallback, useRef } from "react";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { isUncategorized, normalizeRuleText, transactionPayee } from "../../../../shared/transactionRules";
import { draftFromTransaction, type RuleDraft } from "./draftFromTransaction";
import type { RuleEditorDraft } from "./ruleDraft";
import type { RulesWorkspace } from "./types";

export type PromptTransaction = {
  _id: string;
  description?: string | null;
  counterparty?: string | null;
  amountCents: number;
  category?: string | null;
  categorizedBy?: string | null;
  ruleId?: string | null;
  ruleApplication?: { ruleName?: string } | null;
};

/**
 * After someone changes a transaction's category by hand, offer to turn it
 * into a rule right there:
 * - the old category came from a rule → "Update the rule?" (opens that rule
 *   with the new category);
 * - otherwise, when the payee has at least two other transactions →
 *   "Categorise all {payee} transactions as {category}?" (opens a new rule
 *   prefilled from the transaction).
 * One prompt per payee is on screen at a time, and the same payee and
 * category is only offered once per visit.
 */
export function useRulePromptAfterCategorise({
  transactions,
  workspace,
  openDraft,
  editRule,
  canWrite,
}: {
  transactions: readonly PromptTransaction[] | undefined;
  workspace: RulesWorkspace | undefined;
  openDraft: (draft: RuleDraft) => void;
  editRule: (ruleId: string, patch?: Partial<RuleEditorDraft>) => boolean;
  canWrite: boolean;
}) {
  const toast = useToast();
  const offered = useRef(new Set<string>());

  return useCallback(
    (previous: PromptTransaction, nextCategory: unknown) => {
      if (!canWrite || !workspace) return;
      const category = String(nextCategory ?? "").trim();
      if (!category || isUncategorized({ category })) return;
      if (normalizeRuleText(previous.category) === normalizeRuleText(category)) return;
      const payee = transactionPayee(previous).trim();
      const payeeNorm = normalizeRuleText(payee);
      if (!payeeNorm) return;
      const offerKey = `${payeeNorm}|${normalizeRuleText(category)}`;
      if (offered.current.has(offerKey)) return;
      const dedupeKey = `rule-prompt:${payeeNorm}`;

      const rule = previous.categorizedBy === "rule" && previous.ruleId
        ? workspace.rules.find((row) => row._id === String(previous.ruleId))
        : undefined;
      if (rule) {
        if (normalizeRuleText(rule.actions.category) === normalizeRuleText(category)) return;
        offered.current.add(offerKey);
        toast.info(`You changed a category set by “${rule.name}”. Update the rule?`, {
          description: `The rule would set ${category} from now on.`,
          duration: 12_000,
          dedupeKey,
          // The editor finds the ledger account by the category's name.
          action: { label: "Update rule", onClick: () => editRule(rule._id, { category, accountingAccountId: "" }) },
        });
        return;
      }

      const others = (transactions ?? []).filter(
        (txn) => String(txn._id) !== String(previous._id) && normalizeRuleText(transactionPayee(txn)) === payeeNorm,
      ).length;
      if (others < 2) return;
      offered.current.add(offerKey);
      toast.info(`Categorize all ${payee} transactions as ${category}?`, {
        description: `${pluralize(others, "other transaction")} from this payee. A rule also categorizes future imports.`,
        duration: 12_000,
        dedupeKey,
        action: { label: "Create rule", onClick: () => openDraft(draftFromTransaction(previous, category)) },
      });
    },
    [canWrite, editRule, openDraft, toast, transactions, workspace],
  );
}

export type AcceptedLine = { _id: string; description?: string | null; counterparty?: string | null; amountCents: number; category: string; accountingAccountId: string };

/**
 * After accepting suggested categories: when several accepted lines share a
 * payee and a ledger account, offer the same "Categorise all … as …?" prompt
 * a hand change gets, so the next import is categorised by a rule.
 */
export function useRuleOfferAfterAccept({ openDraft, canWrite }: { openDraft: ((draft: RuleDraft) => void) | undefined; canWrite: boolean }) {
  const toast = useToast();
  const offered = useRef(new Set<string>());
  return useCallback(
    (accepted: readonly AcceptedLine[]) => {
      if (!canWrite || !openDraft) return;
      const groups = new Map<string, AcceptedLine[]>();
      for (const line of accepted) {
        const key = `${normalizeRuleText(transactionPayee(line))}|${line.accountingAccountId}`;
        if (!normalizeRuleText(transactionPayee(line))) continue;
        groups.set(key, [...(groups.get(key) ?? []), line]);
      }
      const [first] = [...groups.entries()].filter(([key, lines]) => lines.length >= 2 && !offered.current.has(key)).sort((a, b) => b[1].length - a[1].length);
      if (!first) return;
      const [key, lines] = first;
      offered.current.add(key);
      const payee = transactionPayee(lines[0]).trim();
      const category = lines[0].category;
      toast.info(`Categorize all ${payee} transactions as ${category}?`, {
        description: `You accepted ${pluralize(lines.length, "suggestion")} for this payee. A rule also categorizes future imports.`,
        duration: 12_000,
        dedupeKey: `rule-prompt:${normalizeRuleText(payee)}`,
        action: {
          label: "Create rule",
          onClick: () => {
            const draft = draftFromTransaction(lines[0], category);
            openDraft({ ...draft, actions: { accountingAccountId: lines[0].accountingAccountId } });
          },
        },
      });
    },
    [canWrite, openDraft, toast],
  );
}
