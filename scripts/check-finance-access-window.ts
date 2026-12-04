/**
 * Bringing in the accountant: an optional "access ends on" date for a finance
 * seat, enforced on the server at every request (from the day after, in the
 * organization's time zone); kept only for finance seats; carried on an
 * invitation; a reminder a week before; and the access review download.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { daysUntilAccessEnds, financeAccessEnded, organizationLocalDate, validateAccessEndsOn } from "../shared/financeAccessWindow";
import { scanFinanceAccessEnding } from "../shared/functions/financeNotifications";
import type { PortableMutationCtx } from "../shared/portable/ctx";

const societyId = "societies_window";
const society = { _id: societyId, name: "Window Society", fiscalYearEnd: "12-31", timeZone: "America/Vancouver" };
const today = organizationLocalDate(society);
const shift = (days: number) => new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/* ---------------------------------------------------------------- pure rules */
assert.equal(financeAccessEnded({ role: "Accountant", accessEndsOn: today }, society), false, "the end date itself is still a working day");
assert.equal(financeAccessEnded({ role: "Accountant", accessEndsOn: shift(-1) }, society), true);
assert.equal(financeAccessEnded({ role: "Director", accessEndsOn: shift(-1) }, society), false, "only finance seats end");
assert.equal(financeAccessEnded({ role: "Bookkeeper" }, society), false);
assert.equal(daysUntilAccessEnds({ role: "Treasurer", accessEndsOn: shift(7) }, society), 7);
assert.equal(validateAccessEndsOn(shift(-1), "Accountant", today), "Choose today or a later date for access to end.");
assert.match(String(validateAccessEndsOn(shift(3), "Member", today)), /only to the Treasurer, Bookkeeper and Accountant/);
assert.match(String(validateAccessEndsOn("next week", "Accountant", today)), /YYYY-MM-DD/);
assert.equal(validateAccessEndsOn("", "Accountant", today), null);
// The organization's day, not the UTC day: 2026-03-01 06:00 UTC is still Feb 28 in Vancouver.
assert.equal(financeAccessEnded({ role: "Accountant", accessEndsOn: "2026-02-28" }, society, "2026-03-01T06:00:00.000Z"), false);
assert.equal(financeAccessEnded({ role: "Accountant", accessEndsOn: "2026-02-28" }, society, "2026-03-01T09:00:00.000Z"), true);

/* --------------------------------------------------- enforced on every request */
const now = new Date().toISOString();
const db = new MemoryDb({
  seed: {
    societies: [society],
    users: [
      { _id: "users_owner", societyId, role: "Owner", status: "Active", displayName: "Olive Owner", email: "o@x", createdAtISO: "2024-01-01T00:00:00.000Z", lastLoginAtISO: now },
      { _id: "users_ended", societyId, role: "Accountant", status: "Active", displayName: "Ed Ended", email: "e@x", accessEndsOn: shift(-1), createdAtISO: now },
      { _id: "users_lastday", societyId, role: "Accountant", status: "Active", displayName: "Lia Lastday", email: "l@x", accessEndsOn: today, createdAtISO: now },
      { _id: "users_soon", societyId, role: "Bookkeeper", status: "Active", displayName: "Sam Soon", email: "s@x", accessEndsOn: shift(5), createdAtISO: now },
      { _id: "users_later", societyId, role: "Bookkeeper", status: "Active", displayName: "Lee Later", email: "ll@x", accessEndsOn: shift(30), createdAtISO: now },
      { _id: "users_director", societyId, role: "Director", status: "Active", displayName: "Dee Director", email: "d@x", accessEndsOn: shift(-10), createdAtISO: now },
      { _id: "users_member", societyId, role: "Member", status: "Active", displayName: "Max Member", email: "m@x", createdAtISO: now },
    ],
  },
});
const runtime = (userId: string) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId }),
}).registerAll(PORTABLE_FUNCTIONS);
await assert.rejects(() => runtime("users_ended").runQuery("ledgerChanges:recent", { societyId }), /finance access to this workspace ended on/);
await runtime("users_lastday").runQuery("ledgerChanges:recent", { societyId });
await runtime("users_director").runQuery("ledgerChanges:recent", { societyId });

/* ---------------------------------------------- set, cleared, kept to finance seats */
const owner = runtime("users_owner");
const save = (id: string, role: string, accessEndsOn?: string) => owner.runMutation("users:upsert", {
  id, societyId, email: (db.dump("users") as Array<Record<string, string>>).find((row) => row._id === id)!.email,
  displayName: (db.dump("users") as Array<Record<string, string>>).find((row) => row._id === id)!.displayName, role, status: "Active",
  ...(accessEndsOn !== undefined ? { accessEndsOn } : {}),
});
const userRow = (id: string) => (db.dump("users") as Array<Record<string, unknown>>).find((row) => row._id === id)!;
await save("users_ended", "Accountant", shift(60));
assert.equal(userRow("users_ended").accessEndsOn, shift(60), "an owner extends access");
await runtime("users_ended").runQuery("ledgerChanges:recent", { societyId });
await assert.rejects(() => save("users_ended", "Accountant", shift(-2)), /today or a later date/);
await save("users_ended", "Accountant", "");
assert.equal(userRow("users_ended").accessEndsOn, undefined, "an empty date clears it");
await save("users_later", "Bookkeeper");
assert.equal(userRow("users_later").accessEndsOn, shift(30), "a save that doesn't send the date keeps it");
await owner.runMutation("users:setRole", { id: "users_later", role: "Director" });
assert.equal(userRow("users_later").accessEndsOn, undefined, "leaving a finance seat clears its end date");

// Invitations carry the date for the membership they create.
await owner.runMutation("invitations:create", { societyId, email: "acct@example.org", role: "Accountant", accessEndsOn: shift(90) });
assert.equal((db.dump("invitations") as Array<Record<string, unknown>>).at(-1)?.accessEndsOn, shift(90));
await assert.rejects(() => owner.runMutation("invitations:create", { societyId, email: "dir@example.org", role: "Director", accessEndsOn: shift(90) }), /only to the Treasurer/);

/* ------------------------------------------------------ a reminder a week before */
const ctx: PortableMutationCtx = {
  db, capabilities: makeCapabilities({}),
  principal: { kind: "service", runtime: "test", assurance: "trusted-internal", subject: "alert-scan", societyId, scopes: ["*"] },
  runQuery: async () => { throw new Error("not used"); },
  runMutation: async () => { throw new Error("not used"); },
};
assert.equal(await scanFinanceAccessEnding(ctx, societyId), 2, "Sam (5 days) and Lia (today); not later dates, not a director");
assert.equal(await scanFinanceAccessEnding(ctx, societyId), 0, "once per person and end date");
const reminders = (db.dump("notifications") as Array<Record<string, unknown>>).filter((row) => row.kind === "finance_role");
assert.ok(reminders.every((row) => !row.userId), "a workspace notice, shown to people who manage access");
assert.ok(reminders.some((row) => String(row.title).includes("Sam Soon") && String(row.title).includes(shift(5))));

/* ------------------------------------------------------------- access review */
type Review = { rows: Array<{ name: string; role: string; financePermissions: string[]; since: string | null; grantedBy: string | null; accessEndsOn: string | null; lastActive: string | null }>; csv: string };
await owner.runMutation("users:setRole", { id: "users_member", role: "Treasurer" });
const review = await owner.runQuery("users:accessReview", { societyId }) as Review;
const treasurer = review.rows.find((row) => row.name === "Max Member")!;
assert.equal(treasurer.role, "Treasurer");
assert.equal(treasurer.grantedBy, "Olive Owner", "who granted it comes from the recorded role change");
assert.equal(treasurer.since, new Date().toISOString().slice(0, 10), "since the change was recorded");
assert.ok(treasurer.financePermissions.includes("Approve bills, claims and adjustments"));
const soon = review.rows.find((row) => row.name === "Sam Soon")!;
assert.equal(soon.accessEndsOn, shift(5));
assert.equal(soon.grantedBy, null, "older grants say they weren't recorded rather than guess");
assert.ok(review.rows.some((row) => row.role === "Owner" && row.lastActive));
assert.ok(review.csv.startsWith("name,email,role,status,finance_permissions,since,granted_by,access_ends_on,last_active\n"));
assert.ok(review.csv.includes("not recorded"));
await assert.rejects(() => runtime("users_soon").runQuery("users:accessReview", { societyId }), /users/, "a bookkeeper can't download the access review");

console.log("Finance seat end dates, reminders and the access review checks passed.");
