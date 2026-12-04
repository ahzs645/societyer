import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { approverImpact, ruleNamesPerson, type ApprovalRule, type ApproverAccess, type ApproverPerson } from "../../../../shared/expenseApprovals";

type RulePeople = { rules: ApprovalRule[]; people: ApproverPerson[]; approverAccess: ApproverAccess; names: Record<string, string> };

/**
 * The approval rules seen from the Users page: who a rule names, and what
 * removing someone or changing their role would do to the rules. Skipped
 * (everything reads as "no effect") for people who can't read the books.
 */
export function useApproverImpact(societyId: Id<"societies"> | undefined, enabled: boolean) {
  const data = useQuery(api.expenseReports.approvalRulePeople, societyId && enabled ? { societyId } : "skip") as RulePeople | undefined;
  return useMemo(() => {
    const namedInRules = (userId: string) => !!data && data.rules.some((rule) => ruleNamesPerson(rule, userId));
    /** A warning paragraph for the confirm dialog, or null when the rules don't depend on this person. */
    const warningFor = (userId: string, nextRole: string | null): string | null => {
      if (!data) return null;
      const impact = approverImpact(data.rules, data.people, data.approverAccess, userId, nextRole, data.names);
      const parts: string[] = [];
      if (impact.namedIn.length) parts.push(`They are named in ${impact.namedIn.length === 1 ? "an approval rule" : `${impact.namedIn.length} approval rules`}: ${impact.namedIn.join("; ")}.`);
      for (const entry of impact.breaks) parts.push(`${entry.rule}. ${entry.message}`);
      if (!parts.length) return null;
      return `${parts.join(" ")} Review the approval rules (Approvals, Approval rules tab) after this change.`;
    };
    return { namedInRules, warningFor };
  }, [data]);
}
