/**
 * How a workspace reaches its Paperless-ngx archive. Paperless is opt-in: a
 * workspace without a `paperlessConnections` row has no Paperless at all.
 *
 * - "server": the Societyer server calls Paperless with the workspace's own
 *   API token from the access vault (or, for a connection saved before
 *   per-workspace credentials, the deployment's operator-assigned token).
 * - "browser": Paperless is only reachable on the organization's own network.
 *   The server never calls it; staff browsers on that network do, each with a
 *   personal API token kept on that device.
 */
export type PaperlessConnectionMode = "server" | "browser";

export type PaperlessConnectionLike = {
  status?: string;
  mode?: PaperlessConnectionMode;
  baseUrl?: string;
  credentialVaultItemId?: string;
} | null | undefined;

export function paperlessConnectionMode(connection: PaperlessConnectionLike): PaperlessConnectionMode {
  return connection?.mode === "browser" ? "browser" : "server";
}

/** A row that hasn't been switched off. Disabled and missing rows show no Paperless features. */
export function isPaperlessConnectionActive(connection: PaperlessConnectionLike): boolean {
  return Boolean(connection && connection.status !== "disconnected");
}

/** A server-mode row saved before per-workspace credentials: it uses the deployment's operator-assigned archive. */
export function usesDeploymentPaperless(connection: PaperlessConnectionLike): boolean {
  return Boolean(connection && paperlessConnectionMode(connection) === "server" && !connection.credentialVaultItemId);
}

export const PAPERLESS_BROWSER_MODE_SERVER_MESSAGE =
  "This workspace reaches Paperless from staff browsers on its own network, so the Societyer server doesn't contact it. Use this from a browser on that network.";

export const PAPERLESS_NOT_CONNECTED_MESSAGE = "Connect Paperless-ngx for this workspace first.";

/**
 * Browser mode: the page is served over HTTPS, so Paperless must be too
 * (browsers block mixed content). A loopback address is allowed for a
 * Paperless running on the same computer.
 */
export function assertBrowserPaperlessUrl(baseUrl: string): void {
  const url = new URL(baseUrl);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !loopback) {
    throw new Error("Paperless must be served over HTTPS for browsers to reach it from Societyer.");
  }
}
