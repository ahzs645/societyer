/**
 * Email for employee self-service (hosted only; the local runtimes have no
 * outbound email). Uses the same provider as workspace invitations and
 * meeting notices (convex/providers/email.ts).
 *
 * Statement notices carry no pay figures, no SIN and no attachment: the
 * statement itself is on the employee's pay page behind their personal link
 * and date of birth. A notice includes a link only when this send created a
 * new one for that employee; the token is never stored, only its hash.
 *
 * The Outbox (pendingEmails) is not used for these: anyone who can read
 * communications can read the Outbox, and pay notices name employees and
 * may carry a personal link.
 */
import { v } from "convex/values";
import { authorizedAction } from "./lib/authorizedServer";
import { action } from "./lib/untypedServer";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { sendEmail } from "./providers/email";
import { resolveConvexAuthSiteUrls } from "../shared/authConfiguration";
import { chooseLinkOrigin } from "../shared/workspaceDomains";
import { EMPLOYEE_PAY_ROUTE, hashEmployeePaySecret } from "../shared/payrollSelfService";

function payPageUrl(canonicalOrigin: string | undefined, token: string) {
  return `${chooseLinkOrigin(canonicalOrigin, resolveConvexAuthSiteUrls(process.env))}${EMPLOYEE_PAY_ROUTE}/${encodeURIComponent(token)}`;
}

function readableDate(iso: string) {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export const deliverInvite = internalAction({
  args: { linkId: v.id("payrollEmployeeLinks"), token: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.payrollSelfService.inviteEmailContext, { linkId: args.linkId, token: args.token });
    if (!context) return null;
    try {
      const greeting = context.firstName ? `Hello ${context.firstName},` : "Hello,";
      await sendEmail({
        to: context.to,
        subject: `Your pay page at ${context.organizationName}`,
        text: [
          greeting,
          "",
          `${context.organizationName} uses Societyer for payroll. Your personal pay page shows your pay statements and T4 slips, and lets you send a new TD1, a change of address or new direct deposit details.`,
          "",
          payPageUrl(context.canonicalOrigin, args.token),
          "",
          "The page asks for your date of birth before it shows anything. Keep this link private; it works only for you.",
          `It works until ${readableDate(context.expiresAtISO)}. If you weren't expecting this email, you can ignore it.`,
        ].join("\n"),
        tag: "employee-pay-link",
        demo: context.demo,
      });
      await ctx.runMutation(internal.payrollSelfService.recordInviteEmail, { linkId: args.linkId, tokenHash: await hashEmployeePaySecret(args.token), accepted: true });
    } catch {
      const attempt = args.attempt ?? 0;
      if (attempt < 2) await ctx.scheduler.runAfter((attempt + 1) * 30_000, internal.payrollSelfServiceActions.deliverInvite, { ...args, attempt: attempt + 1 });
      else await ctx.runMutation(internal.payrollSelfService.recordInviteEmail, { linkId: args.linkId, tokenHash: await hashEmployeePaySecret(args.token), accepted: false, error: "The email service didn't accept the message. Check the sender settings, then send a new link." });
    }
    return null;
  },
});

type PreparedStatementEmails = {
  organizationName: string;
  payDate: string;
  demo: boolean;
  canonicalOrigin?: string;
  notSent: number;
  items: Array<{ deliveryId: string; employeeId: string; to: string; firstName: string; token?: string; expiresAtISO?: string }>;
};

/** "Send statements" on a finalized run: one notice per employee, each recorded. */
export const sendStatements = authorizedAction("payrollSelfServiceActions:sendStatements", action)({
  args: { societyId: v.id("societies"), calculationId: v.id("payrollCalculations") },
  returns: v.object({ sent: v.number(), failed: v.number(), notSent: v.number() }),
  handler: async (ctx, args: { societyId: string; calculationId: string }) => {
    const prepared = (await ctx.runMutation(internal.payrollSelfService.prepareStatementEmails, args)) as PreparedStatementEmails;
    const deadline = Date.now() + 8 * 60_000;
    let sent = 0, failed = 0;
    for (const item of prepared.items) {
      if (Date.now() >= deadline) break;
      const greeting = item.firstName ? `Hello ${item.firstName},` : "Hello,";
      const linkLines = item.token
        ? ["Open your personal pay page to view and download it:", "", payPageUrl(prepared.canonicalOrigin, item.token), "", "The page asks for your date of birth before it shows anything. Keep this link private; it works only for you."]
        : ["Open your personal pay page with the link from your earlier email to view and download it. If you can't find it, ask your payroll administrator for a new one."];
      try {
        const result = await sendEmail({
          to: item.to,
          subject: `Your pay statement for ${readableDate(prepared.payDate)}`,
          text: [greeting, "", `Your pay statement from ${prepared.organizationName} for the pay date ${readableDate(prepared.payDate)} is ready.`, "", ...linkLines, "", "This email doesn't include your pay details."].join("\n"),
          tag: "pay-statement-notice",
          demo: prepared.demo,
        });
        await ctx.runMutation(internal.payrollSelfService.recordStatementEmail, { societyId: args.societyId, deliveryId: item.deliveryId, accepted: true, provider: result.provider, providerMessageId: result.id });
        sent += 1;
      } catch (error) {
        await ctx.runMutation(internal.payrollSelfService.recordStatementEmail, { societyId: args.societyId, deliveryId: item.deliveryId, accepted: false, error: error instanceof Error ? error.message.slice(0, 200) : undefined });
        failed += 1;
      }
    }
    return { sent, failed, notSent: prepared.notSent };
  },
});
