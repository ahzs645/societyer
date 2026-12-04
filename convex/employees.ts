import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import { employeesList, employeeCreate, employeeUpdate, employeeRemove, employeePayrollHistory, employeeEndEmployment } from "../shared/functions/employees";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

export const list = authorizedQuery("employees:list", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => employeesList(await toPortableQueryCtx(ctx), args),
});

export const create = authorizedMutation("employees:create", mutation)({
  args: {
    societyId: v.id("societies"),
    firstName: v.string(),
    lastName: v.string(),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    birthDate: v.optional(v.string()),
    addressLine1: v.optional(v.string()),
    addressLine2: v.optional(v.string()),
    city: v.optional(v.string()),
    province: v.optional(v.string()),
    postalCode: v.optional(v.string()),
    country: v.optional(v.string()),
    sinSecretVaultItemId: v.optional(v.id("secretVaultItems")),
    role: v.string(),
    startDate: v.string(),
    endDate: v.optional(v.string()),
    employmentType: v.string(),
    annualSalaryCents: v.optional(v.number()),
    hourlyWageCents: v.optional(v.number()),
    worksafeBCNumber: v.optional(v.string()),
    cppExempt: v.boolean(),
    eiExempt: v.boolean(),
    notes: v.optional(v.string()),
    providerName: v.optional(v.string()),
    providerEmployeeId: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => employeeCreate(await toPortableMutationCtx(ctx), args),
});

export const update = authorizedMutation("employees:update", mutation)({
  args: {
    id: v.id("employees"),
    patch: v.object({
      firstName: v.optional(v.string()),
      lastName: v.optional(v.string()),
      email: v.optional(v.string()),
      phone: v.optional(v.string()),
      birthDate: v.optional(v.string()),
      addressLine1: v.optional(v.string()),
      addressLine2: v.optional(v.string()),
      city: v.optional(v.string()),
      province: v.optional(v.string()),
      postalCode: v.optional(v.string()),
      country: v.optional(v.string()),
      sinSecretVaultItemId: v.optional(v.id("secretVaultItems")),
      role: v.optional(v.string()),
      startDate: v.optional(v.string()),
      endDate: v.optional(v.string()),
      employmentType: v.optional(v.string()),
      annualSalaryCents: v.optional(v.number()),
      hourlyWageCents: v.optional(v.number()),
      worksafeBCNumber: v.optional(v.string()),
      cppExempt: v.optional(v.boolean()),
      eiExempt: v.optional(v.boolean()),
      notes: v.optional(v.string()),
      providerName: v.optional(v.string()),
      providerEmployeeId: v.optional(v.string()),
    }),
  },
  returns: v.any(),
  handler: async (ctx, args) => employeeUpdate(await toPortableMutationCtx(ctx), args),
});

export const remove = authorizedMutation("employees:remove", mutation)({
  args: { id: v.id("employees") },
  returns: v.any(),
  handler: async (ctx, args) => employeeRemove(await toPortableMutationCtx(ctx), args),
});

export const payrollHistory = authorizedQuery("employees:payrollHistory", query)({
  args: { id: v.id("employees") },
  returns: v.any(),
  handler: async (ctx, args) => employeePayrollHistory(await toPortableQueryCtx(ctx), args),
});

export const endEmployment = authorizedMutation("employees:endEmployment", mutation)({
  args: {
    id: v.id("employees"),
    lastDay: v.string(),
    reason: v.string(),
    notes: v.optional(v.string()),
    addRecordOfEmployment: v.optional(v.boolean()),
  },
  returns: v.object({ recordOfEmploymentId: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => employeeEndEmployment(await toPortableMutationCtx(ctx), args),
});
