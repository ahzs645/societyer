import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";
import type { PayrollStatement } from "../../shared/payrollReporting";

/**
 * Pay statements imported from a payroll provider (Wave today): one row per
 * statement the provider issued, keyed by the provider's own statement key so
 * re-importing the same stub updates it in place. The statement itself is the
 * same validated `PayrollStatement` snapshot Societyer renders for its own
 * calculations, with `source.kind === "provider_import"`.
 */

const nullableCents = v.optional(v.union(v.number(), v.null()));

export const payrollStatementEarningValidator = v.object({
  key: v.string(),
  label: v.string(),
  code: v.string(),
  date: v.optional(v.string()),
  hours: v.optional(v.number()),
  rateCents: v.optional(v.number()),
  multiplier: v.optional(v.number()),
  amountCents: v.number(),
  cashCents: v.number(),
  taxableCents: v.number(),
  pensionableCents: v.number(),
  insurableCents: v.number(),
  vacationableCents: v.number(),
  ehtCents: v.number(),
  workSafeCents: v.number(),
  yearToDateCents: v.optional(v.number()),
});

const labelledAmount = v.object({ label: v.string(), amountCents: v.number() });

export const payrollStatementValidator = v.object({
  schemaVersion: v.literal(1),
  calculationId: v.string(),
  calculationVersion: v.number(),
  statementNumber: v.string(),
  status: v.union(
    v.literal("draft"),
    v.literal("approved"),
    v.literal("finalized"),
    v.literal("reversed"),
  ),
  employer: v.object({
    name: v.string(),
    address: v.optional(v.string()),
    registrationNumber: v.optional(v.string()),
  }),
  employee: v.object({
    employeeId: v.string(),
    name: v.string(),
    employeeNumber: v.optional(v.string()),
    provinceOfEmployment: v.string(),
    address: v.optional(v.string()),
  }),
  currency: v.string(),
  periodStart: v.string(),
  periodEnd: v.string(),
  payDate: v.string(),
  runType: v.string(),
  earnings: v.array(payrollStatementEarningValidator),
  totals: v.object({
    grossCents: v.number(),
    taxableCents: v.number(),
    cashCents: v.number(),
    nonCashTaxableCents: v.number(),
    nonTaxableCashCents: v.number(),
    cppEmployeeCents: v.number(),
    cpp2EmployeeCents: v.number(),
    eiEmployeeCents: v.number(),
    federalTaxCents: nullableCents,
    provincialTaxCents: nullableCents,
    additionalIncomeTaxCents: v.optional(v.number()),
    incomeTaxCents: v.number(),
    otherDeductionsCents: v.number(),
    netCents: v.number(),
    cppEmployerCents: v.number(),
    cpp2EmployerCents: v.number(),
    eiEmployerCents: v.number(),
    employerCostCents: v.number(),
  }),
  otherDeductions: v.array(labelledAmount),
  employerCosts: v.array(labelledAmount),
  yearToDate: v.optional(
    v.object({
      year: v.number(),
      grossCents: v.number(),
      cashCents: v.number(),
      taxableCents: v.number(),
      cppEmployeeCents: v.number(),
      cpp2EmployeeCents: v.number(),
      eiEmployeeCents: v.number(),
      incomeTaxCents: v.number(),
      netCents: v.number(),
      pensionableCents: v.number(),
      insurableCents: v.number(),
      insurableHours: v.optional(v.number()),
    }),
  ),
  rules: v.object({
    edition: v.string(),
    method: v.string(),
    sources: v.array(v.string()),
    explanations: v.array(v.string()),
    inputFingerprint: v.optional(v.string()),
    resultFingerprint: v.optional(v.string()),
  }),
  finalizedAtISO: v.optional(v.string()),
  correctionOf: v.optional(v.string()),
  warnings: v.array(v.string()),
  source: v.optional(
    v.object({
      kind: v.literal("provider_import"),
      provider: v.string(),
      reference: v.optional(v.string()),
    }),
  ),
  paidBy: v.optional(v.string()),
  hoursWorked: v.optional(v.number()),
  leaveBalances: v.optional(
    v.object({
      vacationHours: v.optional(v.number()),
      sickHours: v.optional(v.number()),
    }),
  ),
  reportedYearToDate: v.optional(
    v.object({
      year: v.number(),
      grossCents: v.optional(v.number()),
      nonTaxableCashCents: v.optional(v.number()),
      nonCashTaxableCents: v.optional(v.number()),
      cppEmployeeCents: v.optional(v.number()),
      cpp2EmployeeCents: v.optional(v.number()),
      eiEmployeeCents: v.optional(v.number()),
      federalTaxCents: v.optional(v.number()),
      provincialTaxCents: v.optional(v.number()),
      incomeTaxCents: v.optional(v.number()),
      otherDeductionsCents: v.optional(v.number()),
      netCents: v.optional(v.number()),
    }),
  ),
});

// Compile-time guard: the stored shape and the shared type stay identical.
type StoredStatement = Infer<typeof payrollStatementValidator>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const PAYROLL_STATEMENT_VALIDATOR_MATCHES_TYPE: Same<StoredStatement, PayrollStatement> = true;

export const payStatementTables = {
  payStatements: defineTable({
    societyId: v.id("societies"),
    payRunId: v.optional(v.id("payRuns")),
    employeeId: v.optional(v.id("employees")),
    /** Provider display name, e.g. "Wave". */
    provider: v.string(),
    /** e.g. `wave:<run>:<statementNumber>`; unique per workspace. */
    providerStatementKey: v.string(),
    /** The provider's original PDF, kept as a document. */
    originalDocumentId: v.optional(v.id("documents")),
    periodStart: v.string(),
    periodEnd: v.string(),
    payDate: v.string(),
    statement: payrollStatementValidator,
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_key", ["societyId", "providerStatementKey"])
    .index("by_society_pay_run", ["societyId", "payRunId"])
    .index("by_society_employee", ["societyId", "employeeId"])
    // The employee pay page lists one person's statements newest first, in pages.
    .index("by_society_employee_pay_date", ["societyId", "employeeId", "payDate"])
    // The statement a pay stub document is the original of (the document page links back).
    .index("by_original_document", ["originalDocumentId"]),
};
