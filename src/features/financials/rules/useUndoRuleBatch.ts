import { useCallback } from "react";
import { pluralize } from "../../../lib/format";
import type { ApplyRulesResult } from "./types";
import { booksLockedNote, joinNotes } from "../transactions/booksLockNote";
import { useTrackRuleJob } from "./ruleJobs";

/**
 * "Skipped Grant fund spending: the fund was archived." for rules that need
 * attention, and how many matching lines were left alone because they are
 * posted inside the books close date.
 */
export function skippedRulesNote(result: Pick<ApplyRulesResult, "skippedRules" | "skippedLocked">): string | undefined {
  const skipped = result.skippedRules ?? [];
  const rulesNote = skipped.length === 0
    ? undefined
    : skipped.length === 1
      ? `Skipped ${skipped[0].name}: ${skipped[0].problem}.`
      : `Skipped ${pluralize(skipped.length, "rule")} that need attention: ${skipped.map((rule) => rule.name).join(", ")}.`;
  return joinNotes(rulesNote, booksLockedNote(result.skippedLocked));
}

/**
 * Follows a rule run with a toast: its progress while batches remain, then
 * how many lines it categorised with an Undo that restores the whole run
 * (itself in batches).
 */
export function useUndoRuleBatch(_societyId: string | undefined) {
  const track = useTrackRuleJob();
  return useCallback(
    (result: Pick<ApplyRulesResult, "jobId">, title?: string) => track(result.jobId, title),
    [track],
  );
}
