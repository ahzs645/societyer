/**
 * Employee self-service, administrator side (shared/functions/payrollSelfService.ts
 * holds the rules). Owners and Admins: personal pay page links, employee
 * requests, run statement bundles and delivery records, T4 employee copies.
 *
 * `invite` emails the link from the server when the employee has an email
 * address, as workspace invitations do: the token travels only in the
 * scheduled action's arguments and the email, and is stored as a hash.
 */
import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import { internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { t4EmployeeCopySlipValidator } from "./tables/payrollSelfService";
import {
  approveRequestPortable,
  declineRequestPortable,
  employeeAccessPortable,
  invitePortable,
  inviteEmailContextPortable,
  pendingRequestCountPortable,
  pendingRequestsPortable,
  prepareStatementEmailsPortable,
  publishedT4CopiesPortable,
  publishT4CopiesPortable,
  recordInviteEmailPortable,
  recordStatementEmailPortable,
  renewLinkPortable,
  revokeLinkPortable,
  runStatementsPortable,
} from "../shared/functions/payrollSelfService";

const societyId = v.id("societies");

export const employeeAccess = authorizedQuery("payrollSelfService:employeeAccess", query)({
  args: { societyId, employeeId: v.id("employees") },
  returns: v.any(),
  handler: async (ctx, args) => employeeAccessPortable(await toPortableQueryCtx(ctx), args),
});

export const pendingRequests = authorizedQuery("payrollSelfService:pendingRequests", query)({
  args: { societyId },
  returns: v.any(),
  handler: async (ctx, args) => pendingRequestsPortable(await toPortableQueryCtx(ctx), args),
});

/** For a "needs you" card: how many employee requests wait for a payroll administrator. */
export const pendingRequestCount = authorizedQuery("payrollSelfService:pendingRequestCount", query)({
  args: { societyId },
  returns: v.object({ count: v.number(), capped: v.boolean(), href: v.string() }),
  handler: async (ctx, args) => pendingRequestCountPortable(await toPortableQueryCtx(ctx), args),
});

export const invite = authorizedMutation("payrollSelfService:invite", mutation)({
  args: { societyId, employeeId: v.id("employees"), expiresInDays: v.optional(v.number()), sendEmail: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const issued = await invitePortable(await toPortableMutationCtx(ctx), args);
    if (args.sendEmail !== false && issued.emailTo) {
      await ctx.db.patch(issued.linkId, { emailStatus: "queued" });
      await ctx.scheduler.runAfter(0, internal.payrollSelfServiceActions.deliverInvite, { linkId: issued.linkId, token: issued.token });
      issued.emailQueued = true;
    }
    return issued;
  },
});

export const renewLink = authorizedMutation("payrollSelfService:renewLink", mutation)({
  args: { societyId, linkId: v.id("payrollEmployeeLinks") },
  returns: v.any(),
  handler: async (ctx, args) => renewLinkPortable(await toPortableMutationCtx(ctx), args),
});

export const revokeLink = authorizedMutation("payrollSelfService:revokeLink", mutation)({
  args: { societyId, linkId: v.id("payrollEmployeeLinks") },
  returns: v.null(),
  handler: async (ctx, args) => revokeLinkPortable(await toPortableMutationCtx(ctx), args),
});

export const approveRequest = authorizedMutation("payrollSelfService:approveRequest", mutation)({
  args: { societyId, requestId: v.id("payrollEmployeeRequests"), effectiveFrom: v.optional(v.string()), reviewed: v.optional(v.boolean()), note: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => approveRequestPortable(await toPortableMutationCtx(ctx), args),
});

export const declineRequest = authorizedMutation("payrollSelfService:declineRequest", mutation)({
  args: { societyId, requestId: v.id("payrollEmployeeRequests"), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => declineRequestPortable(await toPortableMutationCtx(ctx), args),
});

export const runStatements = authorizedQuery("payrollSelfService:runStatements", query)({
  args: { societyId, calculationId: v.id("payrollCalculations") },
  returns: v.any(),
  handler: async (ctx, args) => runStatementsPortable(await toPortableQueryCtx(ctx), args),
});

export const publishT4Copies = authorizedMutation("payrollSelfService:publishT4Copies", mutation)({
  args: {
    societyId,
    year: v.number(),
    copies: v.array(v.object({ employeeId: v.id("employees"), slip: t4EmployeeCopySlipValidator, sinLast3: v.optional(v.string()) })),
  },
  returns: v.object({ published: v.number() }),
  handler: async (ctx, args) => publishT4CopiesPortable(await toPortableMutationCtx(ctx), args),
});

export const publishedT4Copies = authorizedQuery("payrollSelfService:publishedT4Copies", query)({
  args: { societyId, year: v.number() },
  returns: v.any(),
  handler: async (ctx, args) => publishedT4CopiesPortable(await toPortableQueryCtx(ctx), args),
});

/* ------------------------------------------------ server-only steps */

export const inviteEmailContext = internalQuery({
  args: { linkId: v.id("payrollEmployeeLinks"), token: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => inviteEmailContextPortable(await toPortableQueryCtx(ctx), args),
});

export const recordInviteEmail = internalMutation({
  args: { linkId: v.id("payrollEmployeeLinks"), tokenHash: v.string(), accepted: v.boolean(), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => recordInviteEmailPortable(await toPortableMutationCtx(ctx), args),
});

/** Runs with the signed-in administrator's identity (called from sendStatements). */
export const prepareStatementEmails = internalMutation({
  args: { societyId, calculationId: v.id("payrollCalculations") },
  returns: v.any(),
  handler: async (ctx, args) => prepareStatementEmailsPortable(await toPortableMutationCtx(ctx), args),
});

export const recordStatementEmail = internalMutation({
  args: { societyId, deliveryId: v.id("payrollStatementDeliveries"), accepted: v.boolean(), provider: v.optional(v.string()), providerMessageId: v.optional(v.string()), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => recordStatementEmailPortable(await toPortableMutationCtx(ctx), args),
});
