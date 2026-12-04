/**
 * Direct deposit changes from the employee pay page (hosted only: bank
 * details live in the access vault, which a local runtime doesn't have).
 *
 * - `submit` (public, link + session): the new account is sealed into its own
 *   vault record at once; the request keeps only the masked summary, and
 *   nothing about the employee's payee changes. Payroll administrators are
 *   notified.
 * - `approve` (Owner/Admin with payroll access): copies the sealed value into
 *   the employee's payee record exactly as paymentBatches:savePayeeBanking
 *   does, so CPA-005 files use it from then on, and drops the request's copy.
 *   Declining is portable (payrollSelfService:declineRequest).
 *
 * Bank details never leave this module, are never logged and are never
 * returned in full.
 */
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { authorizedMutation } from "./lib/authorizedServer";
import { mutation } from "./lib/untypedServer";
import { toPortableMutationCtx } from "./lib/portable";
import { openVaultValue, sealVaultValue, writeIntegrationCredentialToVault } from "./secrets";
import { checkedBankRequest } from "../shared/payrollSelfService";
import { savePayeePortable } from "../shared/functions/paymentBatches";
import {
  markBankRequestApprovedPortable,
  recordEmployeeRequest,
  requireEmployeeSessionForServer,
  requirePayrollAdminForServer,
} from "../shared/functions/payrollSelfService";

const maskedBanking = v.object({ institution: v.string(), transitMasked: v.string(), accountMasked: v.string() });

export const submit = authorizedMutation("employeePayBanking:submit", mutation)({
  args: { token: v.string(), session: v.string(), institution: v.string(), transit: v.string(), account: v.string(), ownAccountConfirmed: v.boolean() },
  returns: v.object({ status: v.literal("pending"), bankMasked: maskedBanking }),
  handler: async (ctx, args) => {
    const portable = await toPortableMutationCtx(ctx);
    const open = await requireEmployeeSessionForServer(portable, args.token, args.session);
    if (args.ownAccountConfirmed !== true) throw new Error("Confirm that the account is in your name.");
    const { banking, masked, summary } = checkedBankRequest(args);
    const { secretEncrypted } = await sealVaultValue(JSON.stringify(banking));
    const now = new Date().toISOString();
    const name = `${String(open.employee.firstName ?? "")} ${String(open.employee.lastName ?? "")}`.trim() || "Employee";
    const vaultItemId = await ctx.db.insert("secretVaultItems", {
      societyId: open.link.societyId,
      name: `Bank details requested: ${name}`.slice(0, 120),
      service: "Bank account",
      credentialType: "bank_account",
      storageMode: "stored_encrypted",
      secretEncrypted,
      secretPreview: summary,
      secretUpdatedAtISO: now,
      revealPolicy: "owner_admin",
      status: "NeedsReview",
      sensitivity: "high",
      accessLevel: "restricted",
      notes: "Sent by the employee from their pay page. Applied to their payee only when a payroll administrator approves.",
      createdAtISO: now,
      updatedAtISO: now,
    });
    await recordEmployeeRequest(portable, open, "bank", { bankVaultItemId: vaultItemId, bankMasked: masked });
    return { status: "pending" as const, bankMasked: masked };
  },
});

export const approve = authorizedMutation("employeePayBanking:approve", mutation)({
  args: { societyId: v.id("societies"), requestId: v.id("payrollEmployeeRequests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const portable = await toPortableMutationCtx(ctx);
    const actor = await requirePayrollAdminForServer(portable, args.societyId);
    const request = await ctx.db.get(args.requestId);
    if (!request || request.societyId !== args.societyId || request.kind !== "bank") throw new Error("Request not found.");
    if (request.status !== "pending") throw new Error("This request was already decided.");
    const sealed = request.bankVaultItemId ? await ctx.db.get(request.bankVaultItemId) : null;
    if (!sealed || sealed.societyId !== args.societyId || !sealed.secretEncrypted || sealed.status === "Revoked") throw new Error("The requested bank details are missing. Decline this request and ask the employee to send them again.");
    const { banking, masked, summary } = checkedBankRequest(JSON.parse(await openVaultValue(sealed.secretEncrypted)));
    const employee = await ctx.db.get(request.employeeId);
    if (!employee || employee.societyId !== args.societyId) throw new Error("Employee not found.");
    const name = `${String(employee.firstName ?? "")} ${String(employee.lastName ?? "")}`.trim() || "Employee";
    let payee = await ctx.db.query("paymentPayees").withIndex("by_employee", (q) => q.eq("employeeId", employee._id)).first();
    if (payee && payee.societyId !== args.societyId) payee = null;
    const payeeId = payee?._id ?? await savePayeePortable(portable, { societyId: args.societyId, name, kind: "employee", employeeId: employee._id, email: employee.email || undefined });
    const vaultItemId = await writeIntegrationCredentialToVault(ctx, {
      societyId: args.societyId,
      actingUserId: actor._id as Id<"users">,
      existingVaultItemId: payee?.bankingVaultItemId,
      name: `Bank details: ${name}`.slice(0, 120),
      service: "Bank account",
      value: JSON.stringify(banking),
      preview: summary,
      credentialType: "bank_account",
    });
    const now = new Date().toISOString();
    await ctx.db.patch(payeeId, { bankingVaultItemId: vaultItemId, bankingMasked: masked, bankingUpdatedAtISO: now, updatedAtISO: now });
    await ctx.db.patch(sealed._id, { secretEncrypted: undefined, status: "Revoked", updatedAtISO: now });
    await markBankRequestApprovedPortable(portable, { societyId: args.societyId, requestId: request._id, actorUserId: actor._id, payeeId: String(payeeId) });
    return null;
  },
});
