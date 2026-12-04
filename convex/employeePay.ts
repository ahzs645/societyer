/**
 * The employee's personal pay page (public: no account). The link token is
 * the first credential; `verify` checks the employee's date of birth and
 * opens a short session, which every other call also needs. Each handler is
 * scoped to the link's one employee in its one workspace
 * (shared/functions/payrollSelfService.ts).
 */
import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { employeeAddressRequestValidator, employeeTd1RequestValidator } from "./tables/payrollSelfService";
import {
  endSessionPortable,
  olderStatementsPortable,
  openStatementPortable,
  openT4Portable,
  pagePortable,
  submitAddressPortable,
  submitTd1Portable,
  verifyPortable,
} from "../shared/functions/payrollSelfService";

const token = v.string(), session = v.string();

export const page = authorizedQuery("employeePay:page", query)({
  args: { token, session: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => pagePortable(await toPortableQueryCtx(ctx), args),
});

export const verify = authorizedMutation("employeePay:verify", mutation)({
  args: { token, birthDate: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => verifyPortable(await toPortableMutationCtx(ctx), args),
});

export const endSession = authorizedMutation("employeePay:endSession", mutation)({
  args: { token, session },
  returns: v.null(),
  handler: async (ctx, args) => endSessionPortable(await toPortableMutationCtx(ctx), args),
});

export const olderStatements = authorizedQuery("employeePay:olderStatements", query)({
  args: { token, session, before: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => olderStatementsPortable(await toPortableQueryCtx(ctx), args),
});

export const openStatement = authorizedMutation("employeePay:openStatement", mutation)({
  args: { token, session, ref: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => openStatementPortable(await toPortableMutationCtx(ctx), args),
});

export const openT4 = authorizedMutation("employeePay:openT4", mutation)({
  args: { token, session, copyId: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => openT4Portable(await toPortableMutationCtx(ctx), args),
});

export const submitTd1 = authorizedMutation("employeePay:submitTd1", mutation)({
  args: { token, session, td1: employeeTd1RequestValidator },
  returns: v.any(),
  handler: async (ctx, args) => submitTd1Portable(await toPortableMutationCtx(ctx), args),
});

export const submitAddress = authorizedMutation("employeePay:submitAddress", mutation)({
  args: { token, session, address: employeeAddressRequestValidator },
  returns: v.any(),
  handler: async (ctx, args) => submitAddressPortable(await toPortableMutationCtx(ctx), args),
});
