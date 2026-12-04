import { authorizedAction, authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { action, query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  payrollWorkspacePortable,
  payrollSaveSettingsPortable,
  payrollSavePayRunPortable,
  payrollImportPayRunsPortable,
  payrollRemovePayRunPortable,
  payrollRecordRemittancePortable,
  payrollSaveSlipPortable,
  payrollGenerateSlipsPortable,
  payrollRemoveSlipPortable,
  payrollSaveRoePortable,
  payrollRemoveRoePortable,
  payrollSyncDeadlinesPortable,
} from "../shared/functions/businessRegisters";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { linkProviderDrawsPortable } from "../shared/functions/payrollProviderDraws";
import { saveSelfApprovalPortable } from "../shared/functions/payrollSignoff";
import {
  ledgerAccountsPortable,
  ledgerStatusPortable,
  postRegisterRunPortable,
  registerRunPostingPortable,
  saveEhtAccountPortable,
  saveLedgerAccountsPortable,
} from "../shared/functions/payrollLedgerPosting";
import { payrollLedgerAccountsValidator } from "./tables/payrollLedgerFields";
import { payRunLineValidator, payrollLiveUseValidator, providerHandlesValidator } from "./tables/businessRegisters";
import { payrollProviderCatalog, readPayrollProvider } from "./providers/payroll/service";

// Payroll register: record-keeping for pay runs, CRA remittances, year-end
// slips and records of employment. Nothing here runs payroll or pays the CRA.

const amountArgs = {
  grossCents: v.optional(v.number()),
  nonCashTaxableCents: v.optional(v.number()),
  nonTaxableCashCents: v.optional(v.number()),
  cppEmployeeCents: v.optional(v.number()),
  cpp2EmployeeCents: v.optional(v.number()),
  eiEmployeeCents: v.optional(v.number()),
  incomeTaxCents: v.optional(v.number()),
  federalTaxCents: v.optional(v.number()), provincialTaxCents: v.optional(v.number()), additionalIncomeTaxCents: v.optional(v.number()),
  otherDeductionsCents: v.optional(v.number()),
  cppEmployerCents: v.optional(v.number()),
  cpp2EmployerCents: v.optional(v.number()),
  eiEmployerCents: v.optional(v.number()),
  netCents: v.optional(v.number()),
};

const payRunArgs = {
  periodStart: v.string(),
  periodEnd: v.string(),
  payDate: v.string(),
  ...amountArgs,
  lines: v.optional(v.array(payRunLineValidator)),
  clearLines: v.optional(v.boolean()),
  providerName: v.optional(v.string()),
  providerRunId: v.optional(v.string()),
  providerHandles: v.optional(providerHandlesValidator),
  runType: v.optional(v.string()),
  correctsRunId: v.optional(v.id("payRuns")),
  correctionOfProviderRunId: v.optional(v.string()),
  sourceMissingFields: v.optional(v.array(v.string())),
  missingValuesConfirmed: v.optional(v.boolean()),
  transactionId: v.optional(v.id("financialTransactions")),
  notes: v.optional(v.string()),
};

export const workspace = authorizedQuery("payroll:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => payrollWorkspacePortable(await toPortableQueryCtx(ctx), args),
});

export const providerCatalog = authorizedQuery("payroll:providerCatalog", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: (_ctx, { societyId }) => payrollProviderCatalog(societyId),
});

export const readProvider = authorizedAction("payroll:readProvider", action, ({ societyId }) => ({ societyId }))({
  args: { societyId: v.id("societies"), provider: v.string(), operation: v.string(), inputs: v.record(v.string(), v.string()), cursor: v.optional(v.string()) },
  returns: v.object({ rows: v.array(v.object({ label: v.string(), detail: v.string() })), nextCursor: v.optional(v.string()) }),
  handler: (_ctx, args) => readPayrollProvider(args),
});

export const saveSettings = authorizedMutation("payroll:saveSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    remitterType: v.string(),
    province: v.optional(v.string()),
    cadence: v.optional(v.string()),
    dueRule: v.optional(v.string()),
    dueValue: v.optional(v.number()),
    remittanceEffectiveFrom: v.optional(v.string()),
    remittanceNoticeReference: v.optional(v.string()),
    payrollAccountNumber: v.optional(v.string()),
    liveUseSetup: v.optional(payrollLiveUseValidator),
    providerName: v.optional(v.string()),
    // null clears it; left out keeps the saved account.
    clearingAccountId: v.optional(v.union(v.id("financialAccounts"), v.null())),
    workersCompProvider: v.optional(v.string()),
    workersCompAccount: v.optional(v.string()),
    workersCompCadence: v.optional(v.string()),
    workersCompFirstDueDate: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => payrollSaveSettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const savePayRun = authorizedMutation("payroll:savePayRun", mutation)({
  args: { id: v.optional(v.id("payRuns")), societyId: v.id("societies"), registerNote: v.optional(v.string()), ...payRunArgs },
  returns: v.any(),
  handler: async (ctx, args) => payrollSavePayRunPortable(await toPortableMutationCtx(ctx), args),
});

export const importPayRuns = authorizedMutation("payroll:importPayRuns", mutation)({
  args: {
    societyId: v.id("societies"),
    providerName: v.optional(v.string()),
    providerHandles: v.optional(providerHandlesValidator),
    runs: v.array(v.object(payRunArgs)),
  },
  returns: v.any(),
  handler: async (ctx, args) => payrollImportPayRunsPortable(await toPortableMutationCtx(ctx), args),
});

export const removePayRun = authorizedMutation("payroll:removePayRun", mutation)({
  args: { id: v.id("payRuns") },
  returns: v.any(),
  handler: async (ctx, args) => payrollRemovePayRunPortable(await toPortableMutationCtx(ctx), args),
});

export const recordRemittance = authorizedMutation("payroll:recordRemittance", mutation)({
  args: {
    id: v.id("payrollRemittances"),
    payrollAccountNumber: v.optional(v.string()),
    paidCents: v.optional(v.number()),
    paidOn: v.optional(v.string()),
    confirmationNumber: v.optional(v.string()),
    transactionId: v.optional(v.id("financialTransactions")),
    notes: v.optional(v.string()),
    clear: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => payrollRecordRemittancePortable(await toPortableMutationCtx(ctx), args),
});

export const saveSlip = authorizedMutation("payroll:saveSlip", mutation)({
  args: {
    id: v.optional(v.id("payrollSlips")),
    societyId: v.id("societies"),
    year: v.number(),
    slipType: v.string(),
    employeeId: v.optional(v.id("employees")),
    providerEmployeeId: v.optional(v.string()),
    providerName: v.optional(v.string()),
    recipientName: v.string(),
    employmentIncomeCents: v.number(),
    cppCents: v.number(),
    cpp2Cents: v.optional(v.number()),
    eiCents: v.number(),
    incomeTaxCents: v.number(),
    otherIncomeCents: v.optional(v.number()),
    status: v.string(),
    issuedOn: v.optional(v.string()),
    filedOn: v.optional(v.string()),
    confirmationNumber: v.optional(v.string()),
    documentId: v.optional(v.id("documents")),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => payrollSaveSlipPortable(await toPortableMutationCtx(ctx), args),
});

export const generateSlips = authorizedMutation("payroll:generateSlips", mutation)({
  args: { societyId: v.id("societies"), year: v.number() },
  returns: v.any(),
  handler: async (ctx, args) => payrollGenerateSlipsPortable(await toPortableMutationCtx(ctx), args),
});

export const removeSlip = authorizedMutation("payroll:removeSlip", mutation)({
  args: { id: v.id("payrollSlips") },
  returns: v.any(),
  handler: async (ctx, args) => payrollRemoveSlipPortable(await toPortableMutationCtx(ctx), args),
});

export const saveRoe = authorizedMutation("payroll:saveRoe", mutation)({
  args: {
    id: v.optional(v.id("recordsOfEmployment")),
    societyId: v.id("societies"),
    employeeId: v.optional(v.id("employees")),
    employeeName: v.optional(v.string()),
    reasonCode: v.optional(v.string()),
    lastDayPaid: v.string(),
    dueDate: v.optional(v.string()),
    status: v.optional(v.string()),
    issuedOn: v.optional(v.string()),
    serialNumber: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => payrollSaveRoePortable(await toPortableMutationCtx(ctx), args),
});

export const removeRoe = authorizedMutation("payroll:removeRoe", mutation)({
  args: { id: v.id("recordsOfEmployment") },
  returns: v.any(),
  handler: async (ctx, args) => payrollRemoveRoePortable(await toPortableMutationCtx(ctx), args),
});

export const syncDeadlines = authorizedMutation("payroll:syncDeadlines", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => payrollSyncDeadlinesPortable(await toPortableMutationCtx(ctx), args),
});

// Links imported provider pay runs to their bank draw and clearing-account entries.
export const linkProviderDraws = authorizedMutation("payroll:linkProviderDraws", mutation)({
  args: { societyId: v.id("societies") },
  returns: v.object({ linked: v.number(), alreadyLinked: v.number(), ambiguous: v.number(), unmatched: v.number(), clearingEntries: v.number() }),
  handler: async (ctx, args) => linkProviderDrawsPortable(await toPortableMutationCtx(ctx), args),
});

// Which pay runs are in the books, and whether calculated runs post by default.
export const ledgerStatus = authorizedQuery("payroll:ledgerStatus", query)({
  args: { societyId: v.id("societies"), year: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => ledgerStatusPortable(await toPortableQueryCtx(ctx), args),
});

// The payroll accounts: one payable per party owed.
export const ledgerAccounts = authorizedQuery("payroll:ledgerAccounts", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => ledgerAccountsPortable(await toPortableQueryCtx(ctx), args),
});

export const saveLedgerAccounts = authorizedMutation("payroll:saveLedgerAccounts", mutation)({
  args: { societyId: v.id("societies"), accounts: payrollLedgerAccountsValidator },
  returns: v.null(),
  handler: async (ctx, args) => saveLedgerAccountsPortable(await toPortableMutationCtx(ctx), args),
});

// Posting a run entered by hand or imported, from its totals.
export const registerRunPosting = authorizedQuery("payroll:registerRunPosting", query)({
  args: { societyId: v.id("societies"), id: v.id("payRuns") },
  returns: v.any(),
  handler: async (ctx, args) => registerRunPostingPortable(await toPortableQueryCtx(ctx), args),
});

export const postRegisterRun = authorizedMutation("payroll:postRegisterRun", mutation)({
  args: { societyId: v.id("societies"), id: v.id("payRuns"), confirmNotInBooks: v.optional(v.boolean()) },
  returns: v.id("journalEntries"),
  handler: async (ctx, args) => postRegisterRunPortable(await toPortableMutationCtx(ctx), args),
});

export const saveEhtAccount = authorizedMutation("payroll:saveEhtAccount", mutation)({
  args: { societyId: v.id("societies"), ehtAccountNumber: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => saveEhtAccountPortable(await toPortableMutationCtx(ctx), args),
});

// Owners only: let the person who prepared a pay run approve it too.
export const saveSelfApproval = authorizedMutation("payroll:saveSelfApproval", mutation)({
  args: { societyId: v.id("societies"), allowPayrollSelfApproval: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => saveSelfApprovalPortable(await toPortableMutationCtx(ctx), args),
});
