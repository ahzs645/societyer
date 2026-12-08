/**
 * PORTABLE FUNCTION: `exports:connectionsManifest`, the `connections.json` of a
 * workspace backup ZIP (see shared/exportManifests.ts).
 *
 * Every field is taken from an allow-list, so a token, key hash, ciphertext or
 * provider configuration blob can't reach the manifest. Deployment credentials
 * are reported by name and presence only. On a local runtime there is no
 * deployment environment, so presence is `null`.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import {
  CONNECTIONS_NOTES, DEPLOYMENT_CREDENTIALS, deploymentCredentialStatus, safeLocatorUrl,
  type ConnectionCredential, type ConnectionEntry, type ConnectionsManifest, type ManifestValue, type WorkspaceConnections,
} from "../exportManifests";

type Args = { societyId: string; sealedVaultItemIds?: string[] };

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

/** Rows of a workspace table; a runtime without the table (older local stores) has none. */
async function societyRows(ctx: PortableQueryCtx, table: string, societyId: string): Promise<PortableDoc[]> {
  try {
    return await ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  } catch {
    return [];
  }
}

function deploymentEnv(): Record<string, string | undefined> | null {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env && typeof env === "object" ? env : null;
}

function envNames(provider: string): string[] {
  return [...(DEPLOYMENT_CREDENTIALS.find((group) => group.provider === provider)?.names ?? [])];
}

/** Scalar settings only, minus anything that isn't a plain value. */
function pick(row: PortableDoc, fields: readonly string[]): Record<string, ManifestValue> {
  const out: Record<string, ManifestValue> = {};
  for (const field of fields) {
    const value = row[field];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") out[field] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) out[field] = value as string[];
  }
  return out;
}

export async function connectionsManifestPortable(ctx: PortableQueryCtx, { societyId, sealedVaultItemIds }: Args): Promise<ConnectionsManifest> {
  const viewer = await requireSocietyMembership(ctx, societyId);
  const society = await ctx.db.get(societyId, "societies");
  if (!society) throw new Error("Society not found.");
  const sealed = new Set(sealedVaultItemIds ?? []);

  const vault = new Map((await societyRows(ctx, "secretVaultItems", societyId)).map((row) => [String(row._id), row]));
  const storedInVault = (row: PortableDoc | undefined) => Boolean(row && row.storageMode === "stored_encrypted" && str(row.secretEncrypted));

  const connections: ConnectionEntry[] = [];
  const vaultCredential = (vaultItemId: string): { credential: ConnectionCredential; reconnect: string; needsReentry: boolean } => {
    const item = vault.get(vaultItemId);
    const isSealed = sealed.has(vaultItemId) && storedInVault(item);
    const credential: ConnectionCredential = { kind: "vault", vaultItemId, ...(str(item?.name) ? { vaultItemName: String(item!.name) } : {}), sealed: isSealed, storedInVault: storedInVault(item) };
    if (isSealed) return { credential, needsReentry: false, reconnect: "Token included in sealed secrets: the operator restores it with the backup password (workspace transfer restore-secrets); nobody re-enters it." };
    if (storedInVault(item)) return { credential, needsReentry: true, reconnect: "Re-enter the token: it is in this deployment's vault but was not exported. Export again with “Include passwords and tokens” to carry it." };
    return { credential, needsReentry: true, reconnect: "Re-enter the credential: the vault record only notes where it is kept." };
  };
  const envCredential = (provider: string, label: string) => ({
    credential: { kind: "deployment-env", provider, envNames: envNames(provider) } satisfies ConnectionCredential,
    needsReentry: true,
    reconnect: `Re-enter: the credential lives in the deployment environment (${envNames(provider).filter((name) => /TOKEN|SECRET|KEY|PASSWORD/.test(name)).join(", ")}). The destination's operator sets it for ${label}, or a workspace token is entered in settings.`,
  });
  const noCredential = (reconnect: string) => ({ credential: { kind: "none" } satisfies ConnectionCredential, needsReentry: false, reconnect });

  for (const row of await societyRows(ctx, "paperlessConnections", societyId)) {
    const mode = str(row.mode) ?? "server";
    const vaultItemId = str(row.credentialVaultItemId);
    const how = row.demo === true ? noCredential("Demo connection; nothing to reconnect.")
      : vaultItemId ? vaultCredential(vaultItemId)
      : mode === "browser" ? { credential: { kind: "browser-session" } satisfies ConnectionCredential, needsReentry: true, reconnect: "Sign in to Paperless again from the browser on the destination; browser sessions are not exported." }
      : envCredential("paperless", "Paperless-ngx");
    connections.push({
      table: "paperlessConnections", id: String(row._id), provider: "paperless", label: "Paperless-ngx", status: str(row.status),
      settings: { ...pick(row, ["tagPrefix", "autoUpload", "autoCreateTags", "apiVersion", "serverVersion", "demo", "lastSyncAtISO"]), mode, ...(safeLocatorUrl(row.baseUrl) ? { baseUrl: safeLocatorUrl(row.baseUrl)! } : {}) },
      ...how,
    });
  }

  for (const row of await societyRows(ctx, "financialConnections", societyId)) {
    const provider = str(row.provider) ?? "unknown";
    const vaultItemId = str(row.credentialVaultItemId);
    const how = row.demo === true || provider === "demo" ? noCredential("Demo connection; nothing to reconnect.")
      : vaultItemId ? vaultCredential(vaultItemId)
      : row.syncMode === "browser" ? { credential: { kind: "browser-session" } satisfies ConnectionCredential, needsReentry: true, reconnect: "Sign in to the provider again from the browser on the destination; the browser profile is not exported." }
      : DEPLOYMENT_CREDENTIALS.some((group) => group.provider === provider) ? envCredential(provider, provider === "wave" ? "Wave" : provider)
      : { credential: { kind: "none" } satisfies ConnectionCredential, needsReentry: true, reconnect: "Reconnect the provider in Financials on the destination." };
    connections.push({
      table: "financialConnections", id: String(row._id), provider, label: provider === "wave" ? "Wave" : provider, status: str(row.status),
      settings: pick(row, ["externalBusinessId", "syncMode", "accountLabel", "demo", "lastSyncAtISO"]),
      ...how,
    });
  }

  // The workspace's own Stripe account for invoice card payments: both secrets are vault records.
  for (const row of await societyRows(ctx, "stripeConnections", societyId)) {
    const vaultItemId = str(row.secretKeyVaultItemId);
    const how = vaultItemId ? vaultCredential(vaultItemId) : noCredential("Disconnected; connect Stripe again in Online payments if card payments are wanted.");
    connections.push({
      table: "stripeConnections", id: String(row._id), provider: "stripe", label: str(row.label) ?? "Stripe", status: str(row.status),
      settings: pick(row, ["mode", "lastEventAtISO"]),
      ...how,
      reconnect: `${how.reconnect} The webhook address names this deployment: on the destination, add its new webhook address in Stripe and save the new signing secret.`,
    });
  }

  for (const row of await societyRows(ctx, "inventoryConnections", societyId)) {
    const provider = str(row.provider) ?? "unknown";
    const local = ["manual", "csv", "receipt", "demo"].includes(provider);
    connections.push({
      table: "inventoryConnections", id: String(row._id), provider, label: str(row.displayName) ?? provider, status: str(row.status),
      settings: { ...pick(row, ["externalOrganizationId", "lastSyncedAtISO"]), ...(safeLocatorUrl(row.baseUrl) ? { baseUrl: safeLocatorUrl(row.baseUrl)! } : {}) },
      ...(local ? noCredential("Nothing to reconnect: records are kept in Societyer.")
        : { credential: { kind: "none" } satisfies ConnectionCredential, needsReentry: true, reconnect: "Re-enter the provider's API credentials in Inventory settings on the destination (provider settings are not in this manifest)." }),
    });
  }

  for (const row of await societyRows(ctx, "procurementPublisherConnections", societyId)) {
    connections.push({
      table: "procurementPublisherConnections", id: String(row._id), provider: "procurement-publisher", label: "Procurement publisher", status: row.enabled === true ? "enabled" : "disabled",
      settings: pick(row, ["enabled", "lastUsedAt", "lastOperation"]),
      credential: { kind: "key-hash" }, needsReentry: true,
      reconnect: "Create a new publisher key on the destination and give it to the publishing server; only the old key's hash was stored.",
    });
  }

  for (const row of await societyRows(ctx, "grantPublisherConnections", societyId)) {
    connections.push({
      table: "grantPublisherConnections", id: String(row._id), provider: "grants-publisher", label: "Grants publisher", status: row.enabled === true ? "enabled" : "disabled",
      settings: pick(row, ["enabled", "sourceIds", "lastUsedAt"]),
      credential: { kind: "key-hash" }, needsReentry: true,
      reconnect: "Create a new grants publisher key on the destination and reconnect Zoer; only the old key's hash was stored. Refresh discovery to rebuild publication receipts and source health.",
    });
  }

  for (const row of await societyRows(ctx, "meetingTranscriptionConnections", societyId)) {
    const settings = row.settings && typeof row.settings === "object" ? row.settings as PortableDoc : undefined;
    connections.push({
      table: "meetingTranscriptionConnections", id: String(row._id), provider: "transcription-worker", label: str(row.name) ?? "Transcription worker", status: row.enabled === true ? "enabled" : "disabled",
      settings: { ...pick(row, ["enabled", "capabilities"]), ...(settings ? Object.fromEntries(Object.entries(pick(settings, Object.keys(settings))).map(([key, value]) => [`settings.${key}`, value])) : {}) },
      credential: { kind: "key-hash" }, needsReentry: true,
      reconnect: "Issue a new worker key on the destination and update the transcription worker; only the old key's hash was stored.",
    });
  }

  for (const row of await societyRows(ctx, "aiProviderSettings", societyId)) {
    if (row.scope !== "workspace" && row.userId !== viewer._id) continue;
    const vaultItemId = str(row.secretVaultItemId);
    connections.push({
      table: "aiProviderSettings", id: String(row._id), provider: str(row.provider) ?? "ai", label: str(row.label) ?? "AI provider", status: str(row.status),
      settings: { ...pick(row, ["scope", "provider", "modelId", "temperature", "maxSteps", "validationStatus"]), ...(safeLocatorUrl(row.baseUrl) ? { baseUrl: safeLocatorUrl(row.baseUrl)! } : {}) },
      ...(vaultItemId ? vaultCredential(vaultItemId) : envCredential("ai", "AI features")),
    });
  }

  const tokens = await societyRows(ctx, "apiTokens", societyId);
  for (const row of await societyRows(ctx, "apiClients", societyId)) {
    const own = tokens.filter((token) => token.clientId === row._id && token.status === "active");
    connections.push({
      table: "apiClients", id: String(row._id), provider: "api", label: str(row.name) ?? "API client", status: str(row.status),
      settings: { ...pick(row, ["kind", "description"]), activeTokens: own.length, scopes: [...new Set(own.flatMap((token) => Array.isArray(token.scopes) ? token.scopes.map(String) : []))] },
      credential: { kind: "key-hash" }, needsReentry: own.length > 0,
      reconnect: own.length ? "Issue new API tokens on the destination and update the integration; tokens are stored only as hashes." : "No active tokens; create one on the destination if the integration is still used.",
    });
  }

  const grants = (await societyRows(ctx, "agentGrants", societyId)).filter((grant) => !grant.revokedAtISO);
  const connectorSetting = (await societyRows(ctx, "agentConnectorSettings", societyId))[0];
  if (grants.length || connectorSetting) {
    connections.push({
      table: "agentGrants", id: `agentGrants:${societyId}`, provider: "mcp", label: "AI connectors (MCP)", status: connectorSetting?.enabled === true ? "enabled" : "disabled",
      settings: { enabled: connectorSetting?.enabled === true, activeGrants: grants.length, apps: [...new Set(grants.map((grant) => str(grant.name) ?? "connector"))] },
      credential: { kind: "key-hash" }, needsReentry: grants.length > 0,
      reconnect: "Turn on AI connectors on the destination and reconnect each AI app (OAuth) or mint new personal tokens; grants are hashes bound to this deployment.",
    });
  }

  for (const row of await societyRows(ctx, "webhookSubscriptions", societyId)) {
    let origin: string | undefined;
    try { origin = new URL(String(row.targetUrl)).origin; } catch { origin = undefined; }
    connections.push({
      table: "webhookSubscriptions", id: String(row._id), provider: "webhook", label: str(row.name) ?? "Webhook", status: str(row.status),
      settings: { ...pick(row, ["eventTypes"]), ...(origin ? { targetOrigin: origin } : {}) },
      credential: { kind: "signing-secret" }, needsReentry: true,
      reconnect: "Recreate the subscription (full target URL is in the webhookSubscriptions records) and give the receiver the new signing secret.",
    });
  }

  for (const row of await societyRows(ctx, "pluginInstallations", societyId)) {
    connections.push({
      table: "pluginInstallations", id: String(row._id), provider: "plugin", label: str(row.name) ?? "Plugin", status: str(row.status),
      settings: pick(row, ["slug", "capabilities"]),
      credential: { kind: "none" }, needsReentry: true,
      reconnect: "Reinstall the plugin on the destination; its API client and configuration are not carried by this manifest.",
    });
  }

  for (const row of await societyRows(ctx, "documentSources", societyId)) {
    const config = row.config && typeof row.config === "object" ? row.config as PortableDoc : undefined;
    connections.push({
      table: "documentSources", id: String(row._id), provider: "sharepoint", label: str(row.label) ?? "SharePoint", status: row.enabled === true ? "enabled" : "disabled",
      settings: { ...pick(row, ["enabled"]), ...(config ? pick(config, ["tenantId", "clientId", "siteId", "driveId"]) : {}), ...(config && safeLocatorUrl(config.siteUrl) ? { siteUrl: safeLocatorUrl(config.siteUrl)! } : {}) },
      ...envCredential("sharepoint", "SharePoint"),
      reconnect: "Uses the deployment's SharePoint application (SHAREPOINT_CLIENT_SECRET); the destination's operator must grant it the same site, or linked files stay unreachable.",
    });
  }

  const syncGroups = new Map<string, { provider: string; resourceType: string; count: number; statuses: Set<string> }>();
  for (const row of await societyRows(ctx, "integrationSyncStates", societyId)) {
    const key = `${String(row.provider)}|${String(row.resourceType)}`;
    const group = syncGroups.get(key) ?? { provider: String(row.provider), resourceType: String(row.resourceType), count: 0, statuses: new Set<string>() };
    group.count += 1;
    if (str(row.status)) group.statuses.add(String(row.status));
    syncGroups.set(key, group);
  }
  for (const group of syncGroups.values()) {
    connections.push({
      table: "integrationSyncStates", id: `integrationSyncStates:${group.provider}:${group.resourceType}`, provider: group.provider, label: `${group.provider} ${group.resourceType}`,
      settings: { resourceType: group.resourceType, resources: group.count, statuses: [...group.statuses] },
      credential: { kind: "none" }, needsReentry: true,
      reconnect: "Re-authorize the provider on the destination; sync cursors and webhook channels start over.",
    });
  }

  const storage = society.integrationSettings && typeof society.integrationSettings === "object" ? society.integrationSettings as PortableDoc : undefined;
  if (storage) {
    const provider = str(storage.preferredProvider) ?? "existing";
    connections.push({
      table: "societies", id: `${societyId}:integrationSettings`, provider: `storage:${provider}`, label: "Document storage",
      settings: pick(storage, ["preferredProvider", "authorizationMode", "tenantId", "siteId", "libraryId", "storageRegion", "canadianResidencyRequired", "custodian", "procurementCatalogSource"]),
      ...(["sharepoint", "rustfs", "r2"].includes(provider) ? envCredential(provider, provider === "sharepoint" ? "SharePoint" : provider.toUpperCase())
        : noCredential("Nothing to reconnect.")),
    });
  }

  const valued = [...vault.values()].filter(storedInVault);
  const workspace: WorkspaceConnections = {
    societyId,
    societyName: String(society.name ?? ""),
    connections,
    sealedVaultItems: valued.filter((row) => sealed.has(String(row._id))).map((row) => ({ vaultItemId: String(row._id), name: String(row.name ?? ""), service: String(row.service ?? "") })),
    unsealedVaultItems: valued.filter((row) => !sealed.has(String(row._id))).map((row) => ({ vaultItemId: String(row._id), name: String(row.name ?? ""), service: String(row.service ?? "") })),
  };
  return {
    kind: "societyer.connectionsManifest",
    version: 1,
    generatedAtISO: new Date().toISOString(),
    sealedSecretsIncluded: sealedVaultItemIds !== undefined,
    workspaces: [workspace],
    // Only the deployment credentials this workspace's own connections rely on:
    // on a shared deployment, other workspaces' services are not this export's business.
    deploymentCredentials: deploymentCredentialStatus(deploymentEnv()).filter((group) => connections.some((connection) =>
      connection.credential.kind === "deployment-env" && connection.credential.provider === group.provider)),
    notes: CONNECTIONS_NOTES,
  };
}
