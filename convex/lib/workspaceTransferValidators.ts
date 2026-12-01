import { v } from "convex/values";
import schema from "../schema";
import { tableValidators } from "../../shared/workspaceTransfer/validators";

/** Validator JSON of every table, for the workspace transfer and backup import (convex/workspaceTransfer.ts). */
export const TRANSFER_VALIDATORS = tableValidators(schema);

/** One row sent by the engine: its table, source id and document. */
export const transferItem = v.object({ table: v.string(), sourceId: v.string(), doc: v.any() });

export const restoreSecretsArgs = {
  items: v.array(v.object({ sourceVaultItemId: v.string(), value: v.string() })),
  settings: v.optional(v.array(v.object({ sourceId: v.string(), status: v.string() }))),
};

export const restoreSecretsResult = v.object({
  restored: v.array(v.string()), kept: v.array(v.string()), unmapped: v.array(v.string()),
  settingsRestored: v.number(), connectionsReady: v.array(v.object({ table: v.string(), id: v.string() })),
});
