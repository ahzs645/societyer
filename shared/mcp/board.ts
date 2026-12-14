/** The hosted board connection is a separate, read-only OAuth resource.
 * New registry tools and scopes do not automatically enter this profile. */
export const BOARD_PROFILE_TOOL = "get_profile";
export const BOARD_TOOLS = [
  BOARD_PROFILE_TOOL,
  "get_governance_snapshot", "list_meetings", "get_meeting", "list_tasks",
  "list_deadlines", "list_commitments", "search_documents", "get_document",
] as const;

export const BOARD_DEFAULT_SCOPES = ["society:read", "meetings:read", "tasks:read", "deadlines:read", "filings:read"];
export const BOARD_SCOPES = [...BOARD_DEFAULT_SCOPES, "minutes:read", "documents:read", "commitments:read"];
export const BOARD_REQUESTS_PER_MINUTE = 20;
export const BOARD_MAX_RESULT_BYTES = 48 * 1024;

export function isBoardResource(resource: string): boolean {
  const path = new URL(resource).pathname;
  return path === "/mcp/board" || path.startsWith("/mcp/board/");
}

export function isFullResource(resource: string): boolean {
  const path = new URL(resource).pathname;
  return path === "/mcp/full" || path.startsWith("/mcp/full/");
}

export function fullUrl(endpoint: string): string {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/^\/mcp(?=\/|$)/, "/mcp/full");
  return url.toString();
}

export function boardUrl(endpoint: string): string {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/^\/mcp(?=\/|$)/, "/mcp/board");
  return url.toString();
}
