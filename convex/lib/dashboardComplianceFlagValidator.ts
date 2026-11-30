// The dashboard:summary compliance flag return validator. It lives outside
// convex/dashboard.ts because every export of a Convex module is scanned as a
// function; scripts/check-dashboard-dismissals.ts compares flags against it.
import { v, type Validator } from "convex/values";
import type { ComplianceFlagLevel } from "../../shared/dashboardComplianceRules";
import type { RequirementBasis } from "../../shared/dashboardFindingPolicy";

const validator = v as unknown as {
  id: (tableName: string) => unknown;
  string: () => unknown;
  number: () => unknown;
  boolean: () => unknown;
  null: () => unknown;
  literal: (value: string) => unknown;
  optional: (value: unknown) => unknown;
  array: (value: unknown) => unknown;
  object: (fields: Record<string, unknown>) => unknown;
  union: (...values: unknown[]) => unknown;
};

// Keep the hosted validator exhaustive when the shared flag levels change.
const complianceFlagLevels = {
  ok: v.literal("ok"),
  info: v.literal("info"),
  warn: v.literal("warn"),
  err: v.literal("err"),
} satisfies { [Level in ComplianceFlagLevel]: Validator<Level> };

// Keep the hosted validator exhaustive when the requirement bases change.
const requirementBases = {
  statutory: v.literal("statutory"),
  bylaw: v.literal("bylaw"),
  internal_policy: v.literal("internal_policy"),
  recommendation: v.literal("recommendation"),
} satisfies { [Basis in RequirementBasis]: Validator<Basis> };

export const complianceFlagValidator = validator.object({
  ruleId: validator.string(),
  level: validator.union(...Object.values(complianceFlagLevels)),
  text: validator.string(),
  citationId: validator.optional(validator.string()),
  citationIds: validator.optional(validator.array(validator.string())),
  evidenceRequired: validator.array(validator.string()),
  remediationActions: validator.array(validator.object({
    id: validator.string(),
    label: validator.string(),
    intent: validator.string(),
    to: validator.optional(validator.string()),
  })),
  remediationStatus: validator.optional(validator.string()),
  remediationTaskId: validator.optional(validator.id("tasks")),
  remediationUpdatedAtISO: validator.optional(validator.string()),
  requirementBasis: validator.optional(validator.union(...Object.values(requirementBases))),
  subjectKey: validator.optional(validator.string()),
  dismissable: validator.optional(validator.boolean()),
  dismissal: validator.optional(validator.object({
    level: validator.union(complianceFlagLevels.warn, complianceFlagLevels.info),
    dismissedAtISO: validator.string(),
    dismissedByName: validator.optional(validator.string()),
    reason: validator.optional(validator.string()),
  })),
  acknowledgement: validator.optional(validator.object({
    acknowledgedAtISO: validator.string(),
    acknowledgedByName: validator.optional(validator.string()),
    note: validator.optional(validator.string()),
  })),
  snooze: validator.optional(validator.object({
    untilISO: validator.string(),
    snoozedByName: validator.optional(validator.string()),
  })),
  followUp: validator.optional(validator.object({
    assignee: validator.optional(validator.string()),
    dueDate: validator.optional(validator.string()),
  })),
});
