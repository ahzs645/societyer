// PowerSync only runs on the preparation page. Remember counts in this tab
// for the same workspace and principal. Never cache meeting data or use these
// advisory counts for authorization or approval decisions.
const key = (societyId: string, userId: string) => `societyer.meetingSync.${societyId}.${userId}`;

export function rememberMeetingSync(societyId: string, userId: string, pending: number, review: number) {
  try {
    if (pending || review) sessionStorage.setItem(key(societyId, userId), JSON.stringify({ pending, review, at: Date.now() }));
    else sessionStorage.removeItem(key(societyId, userId));
  } catch { /* Preparation works with browser storage disabled. */ }
}

export function lastMeetingSync(societyId: string, userId: string): { pending: number; review: number; at: number } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key(societyId, userId)) ?? "null");
    return value && [value.pending, value.review, value.at].every(n => Number.isSafeInteger(n) && n >= 0) ? value : null;
  } catch { return null; }
}
