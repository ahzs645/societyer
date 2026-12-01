"use node";

/**
 * "Include passwords and tokens" for the backup ZIP (src/pages/Exports.tsx).
 *
 * The Owner's browser sends a backup password; this action has the workspace's
 * stored vault values decrypted server-side (secrets:_unsealForExport, which
 * records each reveal), seals them into ONE blob under a key derived from the
 * password (shared/sealedSecrets.ts) and returns only that blob. No value
 * reaches the browser or a log; the password is used once and not kept. The
 * authorization check sees only the workspace id, never the password.
 */
import { webcrypto } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { authorizedAction } from "./lib/authorizedServer";
import { action } from "./lib/untypedServer";
import { internal } from "./_generated/api";
import {
  backupPasswordProblem, sealSecretsPayload, validExportId,
  type SealedSecretItem, type SealSecretsResult,
} from "../shared/sealedSecrets";

type Unsealed = { items: SealedSecretItem[]; failed: Array<{ vaultItemId: string; name: string }>; sealedAtISO: string };

export const sealSecrets = authorizedAction("exportsActions:sealSecrets", action, (args: { societyId: string }) => ({ societyId: args.societyId }))({
  args: { societyId: v.id("societies"), exportId: v.string(), password: v.string() },
  returns: v.any(),
  handler: async (ctx: { runMutation: (reference: unknown, args: Record<string, unknown>) => Promise<unknown> }, args: { societyId: string; exportId: string; password: string }): Promise<SealSecretsResult> => {
    const problem = backupPasswordProblem(args.password);
    if (problem) throw new ConvexError({ code: "WEAK_BACKUP_PASSWORD", message: problem });
    if (!validExportId(args.exportId)) throw new ConvexError({ code: "INVALID_EXPORT", message: "Invalid export id." });
    const unsealed = await ctx.runMutation(internal.secrets._unsealForExport, { societyId: args.societyId, exportId: args.exportId }) as Unsealed;
    try {
      const sealed = await sealSecretsPayload({
        kind: "societyer.sealedSecretsPayload",
        version: 1,
        sourceSocietyId: args.societyId,
        exportId: args.exportId,
        sealedAtISO: unsealed.sealedAtISO,
        items: unsealed.items,
      }, args.password, { crypto: webcrypto as unknown as Crypto });
      return { sealed, sealedVaultItemIds: unsealed.items.map((item) => item.vaultItemId), failed: unsealed.failed };
    } finally {
      // Drop the plaintext as soon as it is sealed.
      for (const item of unsealed.items) item.value = "";
    }
  },
});
