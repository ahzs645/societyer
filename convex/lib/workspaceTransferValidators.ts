import { v } from "convex/values";
import schema from "../schema";
import { tableValidators } from "../../shared/workspaceTransfer/validators";

/** Validator JSON of every table, for the workspace transfer and backup import (convex/workspaceTransfer.ts). */
export const TRANSFER_VALIDATORS = tableValidators(schema);

/**
 * One row sent by the engine: its table, source id and document. On insert,
 * `final` says the document is already its final form (every reference it holds
 * was written before it), so it needs no second pass.
 */
export const transferItem = v.object({ table: v.string(), sourceId: v.string(), doc: v.any(), final: v.optional(v.boolean()) });

/** What an insert batch returns per row. */
export const insertResult = v.object({ sourceId: v.string(), destId: v.string(), inserted: v.boolean(), rewritten: v.optional(v.boolean()) });

/** Optional write slot (0 to TRANSFER_BATCH.slots - 1) of a batch call; one slot's batches run one after another. */
export const slotArg = { slot: v.optional(v.number()) };

/** Files uploaded by the engine, recorded in one call. */
export const uploadedFilesArg = v.array(v.object({ sourceId: v.string(), destStorageId: v.string(), sha256: v.string(), size: v.number() }));
export const recordedFilesResult = v.array(v.object({ sourceId: v.string(), destId: v.string(), recorded: v.boolean() }));

export const restoreSecretsArgs = {
  items: v.array(v.object({ sourceVaultItemId: v.string(), value: v.string() })),
  settings: v.optional(v.array(v.object({ sourceId: v.string(), status: v.string() }))),
};

export const restoreSecretsResult = v.object({
  restored: v.array(v.string()), kept: v.array(v.string()), unmapped: v.array(v.string()),
  settingsRestored: v.number(), connectionsReady: v.array(v.object({ table: v.string(), id: v.string() })),
});
