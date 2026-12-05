/**
 * Where an old Treasurer's report address (/app/treasurer) now lands. The
 * page was folded into Financials: its report into Financials › Board
 * report, its expense claims into Claims and approvals. Links that opened a
 * claim (`?claim=`) or the new-claim form (`?intent=new-claim`) go to
 * Claims and approvals with those parameters; everything else (bookmarks,
 * budget alerts, the command palette) opens the Board report.
 */
export const BOARD_REPORT_PATH = "/app/financials/board-report";
export const CLAIMS_PATH = "/app/approvals";

/** Parameters that still mean something on Claims and approvals. */
const CLAIM_PARAMS = ["claim", "tab"] as const;

export function treasurerRedirectTarget(search: string): { pathname: string; search: string } {
  const params = new URLSearchParams(search);
  const intent = params.get("intent");
  if (params.has("claim") || intent === "new-claim") {
    const next = new URLSearchParams();
    for (const key of CLAIM_PARAMS) {
      const value = params.get(key);
      if (value) next.set(key, value);
    }
    if (intent === "new-claim") next.set("intent", "new-claim");
    const query = next.toString();
    return { pathname: CLAIMS_PATH, search: query ? `?${query}` : "" };
  }
  // The Treasurer page took no other parameters; a period chosen in a shared link
  // (preset, from, to) carries over to the Board report's period control.
  const next = new URLSearchParams();
  for (const key of ["preset", "from", "to"]) {
    const value = params.get(key);
    if (value) next.set(key, value);
  }
  const query = next.toString();
  return { pathname: BOARD_REPORT_PATH, search: query ? `?${query}` : "" };
}
