import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Employee self-service (shared/functions/payrollSelfService.ts).
 *
 * - payrollEmployeeLinks: one personal pay page link per employee. The token
 *   and the current session are stored only as SHA-256 hashes.
 * - payrollEmployeeLinkEvents: each use of a link (opened, wrong answer,
 *   locked, statement or T4 opened, request sent) and each administrator action.
 * - payrollEmployeeRequests: TD1, address and bank changes sent by an
 *   employee. Nothing is applied until an administrator approves. Bank
 *   details live in the access vault; the row keeps a masked summary.
 * - payrollStatementDeliveries: per run and employee, when a statement notice
 *   was sent and to which address, or why it wasn't.
 * - payrollT4EmployeeCopies: T4 employee copies published to the pay page,
 *   without the SIN (its last three digits only).
 */

const maskedBanking = v.object({ institution: v.string(), transitMasked: v.string(), accountMasked: v.string() });

const td1FormFields = {
  totalClaimCents: v.number(),
  multipleEmployers: v.boolean(),
  totalIncomeLessThanClaims: v.boolean(),
};

export const t4EmployeeCopySlipValidator = v.object({
  year: v.number(),
  employerName: v.string(),
  employerAddressLines: v.array(v.string()),
  payrollAccount: v.string(),
  employeeName: v.string(),
  employeeAddressLines: v.array(v.string()),
  provinceOfEmployment: v.string(),
  amounts: v.object({
    employmentIncomeCents: v.number(),
    cppEmployeeCents: v.number(),
    cpp2EmployeeCents: v.number(),
    eiEmployeeCents: v.number(),
    incomeTaxCents: v.number(),
    insurableEarningsCents: v.number(),
    pensionableEarningsCents: v.number(),
    rppContributionsCents: v.optional(v.number()),
    unionDuesCents: v.optional(v.number()),
    pensionAdjustmentCents: v.optional(v.number()),
  }),
  cppExempt: v.boolean(),
  eiExempt: v.boolean(),
  dentalBenefitsCode: v.string(),
  rppRegistrationNumber: v.optional(v.string()),
  otherInformation: v.array(v.object({ code: v.string(), amountCents: v.number() })),
});

export const employeeTd1RequestValidator = v.object({
  year: v.number(),
  federal: v.optional(v.object({ ...td1FormFields, additionalTaxCents: v.number() })),
  bc: v.optional(v.object(td1FormFields)),
  residentOfCanada: v.literal(true),
  signedName: v.string(),
});

export const employeeAddressRequestValidator = v.object({
  line1: v.string(),
  line2: v.optional(v.string()),
  city: v.string(),
  province: v.string(),
  postalCode: v.string(),
  country: v.string(),
});

export const payrollSelfServiceTables = {
  payrollEmployeeLinks: defineTable({
    societyId: v.id("societies"),
    employeeId: v.id("employees"),
    tokenHash: v.string(),
    createdAtISO: v.string(),
    createdByUserId: v.optional(v.id("users")),
    expiresAtISO: v.string(),
    renewedAtISO: v.optional(v.string()),
    revokedAtISO: v.optional(v.string()),
    revokedByUserId: v.optional(v.id("users")),
    revokedReason: v.optional(v.string()),
    failedAttempts: v.number(),
    lockedAtISO: v.optional(v.string()),
    lastOpenedAtISO: v.optional(v.string()),
    sessionHash: v.optional(v.string()),
    sessionExpiresAtISO: v.optional(v.string()),
    emailTo: v.optional(v.string()),
    emailStatus: v.optional(v.union(v.literal("queued"), v.literal("sent"), v.literal("failed"), v.literal("not_sent"))),
    emailSentAtISO: v.optional(v.string()),
    emailError: v.optional(v.string()),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_session_hash", ["sessionHash"])
    .index("by_society_employee", ["societyId", "employeeId"])
    .index("by_society", ["societyId"]),

  payrollEmployeeLinkEvents: defineTable({
    societyId: v.id("societies"),
    employeeId: v.id("employees"),
    linkId: v.optional(v.id("payrollEmployeeLinks")),
    atISO: v.string(),
    kind: v.string(),
    /** Plain words for the activity list; never a personal identifier. */
    detail: v.string(),
    actorUserId: v.optional(v.id("users")),
  })
    .index("by_society_employee_at", ["societyId", "employeeId", "atISO"])
    .index("by_link", ["linkId"]),

  payrollEmployeeRequests: defineTable({
    societyId: v.id("societies"),
    employeeId: v.id("employees"),
    linkId: v.optional(v.id("payrollEmployeeLinks")),
    kind: v.union(v.literal("td1"), v.literal("address"), v.literal("bank")),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined")),
    submittedAtISO: v.string(),
    /** The organization's date when it arrived: the TD1 "received on" date. */
    receivedOn: v.string(),
    td1: v.optional(employeeTd1RequestValidator),
    address: v.optional(employeeAddressRequestValidator),
    bankVaultItemId: v.optional(v.id("secretVaultItems")),
    bankMasked: v.optional(maskedBanking),
    decidedAtISO: v.optional(v.string()),
    decidedByUserId: v.optional(v.id("users")),
    decisionNote: v.optional(v.string()),
    appliedRecordIds: v.optional(v.array(v.string())),
  })
    .index("by_society_status", ["societyId", "status"])
    .index("by_society_employee", ["societyId", "employeeId"]),

  payrollStatementDeliveries: defineTable({
    societyId: v.id("societies"),
    calculationId: v.id("payrollCalculations"),
    employeeId: v.id("employees"),
    status: v.union(v.literal("queued"), v.literal("sent"), v.literal("not_sent"), v.literal("failed")),
    to: v.optional(v.string()),
    reason: v.optional(v.string()),
    provider: v.optional(v.string()),
    providerMessageId: v.optional(v.string()),
    /** The email also carried a new personal pay page link. */
    includedNewLink: v.optional(v.boolean()),
    requestedAtISO: v.string(),
    requestedByUserId: v.optional(v.id("users")),
    sentAtISO: v.optional(v.string()),
  })
    .index("by_society_calculation", ["societyId", "calculationId"])
    .index("by_society_employee", ["societyId", "employeeId"]),

  payrollT4EmployeeCopies: defineTable({
    societyId: v.id("societies"),
    employeeId: v.id("employees"),
    year: v.number(),
    provinceOfEmployment: v.string(),
    slip: t4EmployeeCopySlipValidator,
    sinLast3: v.optional(v.string()),
    publishedAtISO: v.string(),
    publishedByUserId: v.optional(v.id("users")),
  })
    .index("by_society_employee_year", ["societyId", "employeeId", "year"])
    .index("by_society_year", ["societyId", "year"]),
};
