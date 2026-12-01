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
  backupPasswordProblem, openSecretsFile, sealSecretsPayload, validExportId,
  type SealedSecretItem, type SealSecretsResult,
} from "../shared/sealedSecrets";

type Unsealed = { items: SealedSecretItem[]; failed: Array<{ vaultItemId: string; name: string }>; sealedAtISO: string };

export const sealSecrets = authorizedAction("exportsActions:sealSecrets", action, (args: { societyId: string }) => ({ societyId: args.societyId }))({
  // No password: the Owner chose to include the values as readable text in the ZIP.
  args: { societyId: v.id("societies"), exportId: v.string(), password: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx: { runMutation: (reference: unknown, args: Record<string, unknown>) => Promise<unknown> }, args: { societyId: string; exportId: string; password?: string }): Promise<SealSecretsResult> => {
    const password = args.password ?? "";
    const problem = password ? backupPasswordProblem(password) : null;
    if (problem) throw new ConvexError({ code: "WEAK_BACKUP_PASSWORD", message: problem });
    if (!validExportId(args.exportId)) throw new ConvexError({ code: "INVALID_EXPORT", message: "Invalid export id." });
    const unsealed = await ctx.runMutation(internal.secrets._unsealForExport, { societyId: args.societyId, exportId: args.exportId, withoutPassword: !password }) as Unsealed;
    try {
      const payload = {
        kind: "societyer.sealedSecretsPayload" as const,
        version: 1 as const,
        sourceSocietyId: args.societyId,
        exportId: args.exportId,
        sealedAtISO: unsealed.sealedAtISO,
        items: unsealed.items,
      };
      // Without a password the file carries its own copy of the values: the
      // `finally` below clears the originals before the response is sent.
      const sealed = password
        ? await sealSecretsPayload(payload, password, { crypto: webcrypto as unknown as Crypto })
        : openSecretsFile({ ...payload, items: payload.items.map((item) => ({ ...item, usedBy: [...item.usedBy] })) });
      return { sealed, sealedVaultItemIds: unsealed.items.map((item) => item.vaultItemId), failed: unsealed.failed };
    } finally {
      // Drop the plaintext as soon as it is sealed.
      for (const item of unsealed.items) item.value = "";
    }
  },
});
