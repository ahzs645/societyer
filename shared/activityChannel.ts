/**
 * How a change reached Societyer, for the audit log: the app, an API token,
 * an AI connector, or an automation (a schedule, a workflow, a background
 * job). Derived from the server-side principal only, never from arguments.
 */
import type { PortablePrincipal } from "./portable/ctx";

export const ACTIVITY_CHANNELS = ["app", "api_token", "ai_connector", "automation"] as const;
export type ActivityChannel = (typeof ACTIVITY_CHANNELS)[number];

export function activityChannelFor(principal: PortablePrincipal): ActivityChannel {
  if (principal.kind === "service") {
    if (principal.clientId === "mcp" || principal.subject.startsWith("agentGrant:")) return "ai_connector";
    if (principal.clientId === "api" || principal.subject.startsWith("apiToken:") || principal.subject.startsWith("apiClient:")) return "api_token";
    return "automation";
  }
  if (principal.kind === "user" && principal.gatewayService) return "api_token";
  return "app";
}
