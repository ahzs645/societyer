"use node";

/**
 * Restores the passwords and tokens of a backup's `secrets.sealed.json` into a
 * workspace created from that backup (convex/workspaceImport.ts).
 *
 * The browser has already checked the password locally (import preview); it
 * sends the sealed file and the password here once. This action opens the file
 * only if it is bound to the backup the run was started from (source workspace
 * AND export id), and has each value re-sealed with this deployment's vault key
 * onto the vault row the run wrote for it (workspaceTransfer restoreSecretItems).
 * No value is returned or logged. The authorization check sees only the run id.
 *
 * When this deployment has no vault key, the vault refuses to seal
 * (convex/secrets.ts fails closed on hosted deployments); that is reported as
 * "vault-unavailable", and the workspace stays as created, without them.
 */
import { webcrypto } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { authorizedAction } from "./lib/authorizedServer";
import { openSealedSecrets, SealedSecretsError, type SealedSecretItem } from "../shared/sealedSecrets";
import { BACKUP_IMPORT_LIMITS } from "../shared/workspaceTransfer/importLimits";

type Owned = { status: string; sourceSocietyId: string; sourceExportId: string | null; societyId: string | null };
type BatchResult = { restored: string[]; kept: string[]; unmapped: string[]; settingsRestored: number; connectionsReady: Array<{ table: string; id: string }> };
export type RestoreBackupSecretsResult =
  | { status: "restored"; sealed: number; restored: number; kept: number; unmapped: number; settingsRestored: number; connectionsReady: number }
  | { status: "vault-unavailable"; sealed: number };

function vaultUnavailable(error: unknown): boolean {
  const data = error instanceof ConvexError ? error.data as unknown : undefined;
  if (data && typeof data === "object" && (data as { code?: unknown }).code === "VAULT_KEY_MISSING") return true;
  return error instanceof Error && /SECRET_VAULT_ENCRYPTION_KEY/.test(error.message);
}

export const restoreSecrets = authorizedAction("workspaceImportActions:restoreSecrets", action, (args: { runId: string }) => ({ runId: args.runId }))({
  args: { runId: v.id("workspaceTransferRuns"), sealed: v.any(), password: v.string() },
  returns: v.any(),
  handler: async (ctx, args): Promise<RestoreBackupSecretsResult> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity?.issuer || !identity.subject) throw new Error("Sign in to restore passwords and tokens.");
    const owner = { issuer: identity.issuer, subject: identity.subject };
    const run = await ctx.runQuery(internal.workspaceImport.runForOwner, { runId: args.runId, ...owner }) as Owned | null;
    if (!run) throw new Error("That backup import was not found.");
    if (run.status !== "finalized") throw new Error("Open the new workspace before restoring its passwords and tokens.");
    if (!run.sourceExportId) throw new Error("This backup doesn't record which export sealed its passwords and tokens, so they can't be matched to it.");
    if (JSON.stringify(args.sealed ?? null).length > BACKUP_IMPORT_LIMITS.sealedChars) throw new Error("The sealed passwords and tokens file is too large.");
    let items: SealedSecretItem[];
    try {
      // Refuses a file sealed for another workspace or another export, and a wrong password.
      items = (await openSealedSecrets(args.sealed, args.password, { sourceSocietyId: run.sourceSocietyId, exportId: run.sourceExportId },
        { crypto: webcrypto as unknown as Crypto })).items;
    } catch (error) {
      if (error instanceof SealedSecretsError) throw new Error(error.message);
      throw error;
    }
    const actor = identity.name ?? identity.email ?? "Owner";
    const totals = { restored: 0, kept: 0, unmapped: 0, settingsRestored: 0, connectionsReady: 0 };
    try {
      for (let start = 0; start < items.length; start += 25) {
        const batch = items.slice(start, start + 25);
        const settings = batch.flatMap((item) => item.usedBy.filter((use) => use.table === "aiProviderSettings" && use.status).map((use) => ({ sourceId: use.id, status: String(use.status) })));
        const result = await ctx.runMutation(internal.workspaceImport.restoreSecretBatch, {
          runId: args.runId, ...owner, actor, items: batch.map((item) => ({ sourceVaultItemId: item.vaultItemId, value: item.value })), settings,
        }) as BatchResult;
        totals.restored += result.restored.length;
        totals.kept += result.kept.length;
        totals.unmapped += result.unmapped.length;
        totals.settingsRestored += result.settingsRestored;
        totals.connectionsReady += result.connectionsReady.length;
      }
    } catch (error) {
      if (!vaultUnavailable(error)) throw error;
      await ctx.runMutation(internal.workspaceImport.recordSecretsOutcome, { runId: args.runId, ...owner, outcome: "vault-unavailable" });
      return { status: "vault-unavailable", sealed: items.length };
    } finally {
      for (const item of items) item.value = "";
    }
    await ctx.runMutation(internal.workspaceImport.recordSecretsOutcome, {
      runId: args.runId, ...owner, outcome: `restored ${totals.restored} of ${items.length}`,
    });
    return { status: "restored", sealed: items.length, ...totals };
  },
});
