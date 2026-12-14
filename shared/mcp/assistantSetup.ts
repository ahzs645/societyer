/** A published ChatGPT listing belongs to one exact OAuth resource. Never infer an ID from a product name. */
export const CHATGPT_DIRECTORY = "https://chatgpt.com/plugins";

export function listingFor(server: string, listings: unknown): string | null {
  if (!listings || typeof listings !== "object" || !Object.prototype.hasOwnProperty.call(listings, server)) return null;
  const id = (listings as Record<string, unknown>)[server];
  // A Sites plugin is private to its owner or invited workspace.
  return typeof id === "string" && !id.startsWith("plugin_asdk_app_sites_") && /^plugin_asdk_app_[a-zA-Z0-9_-]{1,120}$/.test(id)
    ? CHATGPT_DIRECTORY + "/" + id : null;
}

export function claudeSetup(server: string, title: string) {
  const params = new URLSearchParams({ modal: "add-custom-connector", connectorName: title, connectorUrl: server });
  return "https://claude.ai/customize/connectors?" + params;
}

export type AssistantGrant = {
  kind: "oauth" | "token";
  fullAccess?: boolean;
  boardOnly?: boolean;
  clientHost?: string;
  revokedAtISO?: string;
  expiresAtISO: string;
  sessions?: { redirectHost: string; expiresAtISO: string }[];
};

/** Personal grants only. The client name is self-declared, so use the verified callback host. */
export function connectedTo(grant: AssistantGrant, provider: "chatgpt.com" | "claude.ai", mode: "full" | "board", now: number) {
  if (grant.kind !== "oauth" || grant.revokedAtISO || !(Date.parse(grant.expiresAtISO) > now)) return false;
  if (mode === "full" ? !grant.fullAccess : !grant.boardOnly) return false;
  if (grant.clientHost && grant.clientHost !== provider) return false;
  return !!grant.sessions?.some(session => {
    if (!(Date.parse(session.expiresAtISO) > now)) return false;
    if (session.redirectHost === provider) return true;
    // A private Sites plugin uses a registered public client. The server
    // already checked its exact callback before creating this session.
    // This display check never grants OAuth access or generates a link.
    return provider === "chatgpt.com" && mode === "full" && !grant.clientHost &&
      /^[a-z0-9-]+\.[a-z0-9-]+\.chatgpt\.site$/.test(session.redirectHost);
  });
}
