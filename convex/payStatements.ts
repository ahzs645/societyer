import { v } from "convex/values";
import { authorizedQuery } from "./lib/authorizedServer";
import { internalMutation, query } from "./lib/untypedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { payrollStatementValidator } from "./tables/payStatements";
import {
  forEmployeePortable,
  forPayRunPortable,
  upsertImportedPortable,
} from "../shared/functions/payStatements";

const listItem = v.object({
  _id: v.id("payStatements"),
  payRunId: v.optional(v.id("payRuns")),
  employeeId: v.optional(v.id("employees")),
  provider: v.string(),
  providerStatementKey: v.string(),
  originalDocumentId: v.optional(v.id("documents")),
  periodStart: v.string(),
  periodEnd: v.string(),
  payDate: v.string(),
  employeeName: v.string(),
  netCents: v.number(),
  statement: payrollStatementValidator,
});

// Pay statements imported from a payroll provider. Reading needs finance and
// employee read access (checked in the shared handlers); writing is the
// importer's internal mutation only.

export const forPayRun = authorizedQuery("payStatements:forPayRun", query)({
  args: { societyId: v.id("societies"), payRunId: v.id("payRuns") },
  returns: v.array(listItem),
  handler: async (ctx, args) => forPayRunPortable(await toPortableQueryCtx(ctx), args),
});

export const forEmployee = authorizedQuery("payStatements:forEmployee", query)({
  args: { societyId: v.id("societies"), employeeId: v.id("employees") },
  returns: v.array(listItem),
  handler: async (ctx, args) => forEmployeePortable(await toPortableQueryCtx(ctx), args),
});

/** Idempotent on (societyId, providerStatementKey). For the provider importer. */
export const upsertImported = internalMutation({
  args: {
    societyId: v.id("societies"),
    payRunId: v.optional(v.id("payRuns")),
    employeeId: v.optional(v.id("employees")),
    provider: v.string(),
    providerStatementKey: v.string(),
    originalDocumentId: v.optional(v.id("documents")),
    statement: payrollStatementValidator,
  },
  returns: v.object({ id: v.id("payStatements"), created: v.boolean() }),
  handler: async (ctx, args) => upsertImportedPortable(await toPortableMutationCtx(ctx), args),
});
