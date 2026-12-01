import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { operatorWaveBusinessId, providerDeploymentEnv } from "../../shared/providerWorkspaceBindings";

/** The fields of a `financialConnections` row that decide how Wave is reached. */
export type WaveConnectionLike = {
  externalBusinessId?: string;
  credentialVaultItemId?: string;
} | null | undefined;

/**
 * How the server reaches Wave for one workspace.
 * "workspace": the connection's own token from the access vault and its own business id.
 * "deployment": the legacy WAVE_ACCESS_TOKEN, only for the business the operator bound to
 * this workspace (SOCIETYER_WAVE_WORKSPACE_BINDINGS_JSON).
 */
export type WaveAccess =
  | { source: "workspace"; businessId: string; accessToken: string }
  | { source: "deployment"; businessId: string; accessToken?: undefined };

export async function resolveWaveAccess(
  ctx: Pick<ActionCtx, "runQuery">,
  args: { societyId: Id<"societies"> | string; connection: WaveConnectionLike; requestedBusinessId?: string },
): Promise<WaveAccess> {
  const connection = args.connection;
  if (connection?.credentialVaultItemId) {
    const businessId = connection.externalBusinessId?.trim();
    if (!businessId) throw new Error("Add this workspace's Wave business ID before syncing.");
    if (args.requestedBusinessId !== undefined && args.requestedBusinessId.trim() !== businessId) {
      throw new Error("Wave business is not assigned to this workspace.");
    }
    const secret: { value?: string } | null = await ctx.runQuery(internal.secrets._revealForServer, {
      id: connection.credentialVaultItemId,
      societyId: args.societyId,
    });
    if (!secret?.value) throw new Error("This workspace's Wave access token is missing from the access vault. Save it again in Financials.");
    return { source: "workspace", businessId, accessToken: secret.value };
  }
  return {
    source: "deployment",
    businessId: operatorWaveBusinessId(String(args.societyId), args.requestedBusinessId, providerDeploymentEnv("SOCIETYER_WAVE_WORKSPACE_BINDINGS_JSON")),
  };
}
