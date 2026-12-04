/**
 * An audit trail an auditor can take away, and audit rows that say who acted:
 *
 * - the books change log filters by date, kind of record, person and changes
 *   after close, pages on the server, and exports every matching change as
 *   CSV in bounded pages (who, when, what record, the reason, before/after);
 * - the general audit log exports in full the same way;
 * - new audit rows carry the acting user's id and the channel, filled on the
 *   server; `activity:log` ignores a supplied name; role changes record the old
 *   and new role; "Act as" records both people; old rows read as they are.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortablePrincipal } from "../shared/portable/ctx";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { activityChannelFor } from "../shared/activityChannel";
import { stampedActivityWriter } from "../shared/functions/activityStamp";
import { AUDIT_EXPORT_PAGE_SIZE, auditCsvCell } from "../shared/auditExport";
import { parseCsv } from "../src/lib/csv";

const societyId = "societies_audit";
const now = "2026-12-01T12:00:00.000Z";
const users = [
  { _id: "users_owner", societyId, role: "Owner", status: "Active", displayName: "Olive Owner", email: "o@x" },
  { _id: "users_tre", societyId, role: "Treasurer", status: "Active", displayName: "Pat Treasurer", email: "t@x" },
  { _id: "users_book", societyId, role: "Bookkeeper", status: "Active", displayName: "Bea Bookkeeper", email: "b@x" },
  { _id: "users_admin", societyId, role: "Admin", status: "Active", displayName: "Ada Admin", email: "a@x" },
  { _id: "users_viewer", societyId, role: "Viewer", status: "Active", displayName: "Vic Viewer", email: "v@x" },
  { _id: "users_member", societyId, role: "Member", status: "Active", displayName: "Mo Member", email: "m@x" },
];
const TABLES = ["journalEntries", "financialTransactions", "financialAccounts"] as const;
const ledgerChanges = Array.from({ length: 640 }, (_, i) => {
  const day = String(1 + (i % 28)).padStart(2, "0");
  const month = String(1 + Math.floor(i / 28) % 12).padStart(2, "0");
  return {
    _id: `ledgerChanges_${i}`,
    societyId,
    recordTable: TABLES[i % 3],
    recordId: `rec_${i}`,
    recordLabel: `Record ${i}`,
    action: i % 5 === 0 ? "edited" : "posted",
    actorUserId: i % 2 ? "users_tre" : "users_book",
    actorName: i % 2 ? "Pat Treasurer" : "Bea Bookkeeper",
    atISO: `2026-${month}-${day}T10:00:${String(i % 60).padStart(2, "0")}.000Z`,
    reason: i % 5 === 0 ? `Correction ${i}, "quoted"` : undefined,
    summary: `Change ${i}`,
    ledgerDates: [`2026-${month}-${day}`],
    before: i % 5 === 0 ? JSON.stringify({ memo: "=SUM(A1)" }) : undefined,
    after: i % 5 === 0 ? JSON.stringify({ memo: "Fixed" }) : undefined,
    changedFields: i % 5 === 0 ? ["memo"] : [],
    afterClose: i % 7 === 0,
  };
}).sort((a, b) => a.atISO.localeCompare(b.atISO)).map((row, index) => ({ ...row, _creationTime: index + 1 })); // inserted in time order, as the app writes them
// An old audit row: none of the new fields.
const oldActivity = { _id: "activity_old", societyId, actor: "users_owner", entityType: "user", entityId: "users_book", subjectId: "users_book", action: "updated", summary: "Workspace membership updated", createdAtISO: "2025-01-01T00:00:00.000Z" };
const bulkActivity = Array.from({ length: 560 }, (_, i) => ({
  _id: `activity_bulk_${i}`, societyId, actor: "Pat Treasurer", entityType: i % 2 ? "bill" : "expenseReport", action: "approved", summary: `Approved item ${i}`,
  createdAtISO: `2026-${String(1 + (i % 12)).padStart(2, "0")}-15T08:00:00.000Z`, _creationTime: 1000 + i,
}));
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Audit society", fiscalYearEnd: "12-31" }],
    users,
    ledgerChanges,
    activity: [oldActivity, ...bulkActivity],
  },
});
const runtime = (userId: string, extra: Partial<Extract<PortablePrincipal, { kind: "user" }>> = {}) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId, ...extra }),
}).registerAll(PORTABLE_FUNCTIONS);
const owner = runtime("users_owner");
const bookkeeper = runtime("users_book");

/* ------------------------------------------------- the books change log */
type LogPage = { rows: Array<{ _id: string; recordTable: string; afterClose: boolean; atISO: string; before: unknown }>; nextCursor: string | null; people: unknown[] };
async function allLog(args: Record<string, unknown>) {
  const rows: LogPage["rows"] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await bookkeeper.runQuery("ledgerChanges:log", { societyId, ...args, cursor }) as LogPage;
    assert.ok(page.rows.length <= 100, "a page is bounded");
    rows.push(...page.rows);
    if (!page.nextCursor) return rows;
    cursor = page.nextCursor;
  }
  throw new Error("paging never finished");
}
const everything = await allLog({});
assert.equal(everything.length, ledgerChanges.length, "paging reaches every change");
assert.ok(everything.every((row, i) => i === 0 || everything[i - 1].atISO >= row.atISO), "newest first");
const journals = await allLog({ recordTable: "journalEntries" });
assert.equal(journals.length, ledgerChanges.filter((row) => row.recordTable === "journalEntries").length);
const byTreasurer = await allLog({ actorUserId: "users_tre" });
assert.equal(byTreasurer.length, 320);
const afterClose = await allLog({ afterCloseOnly: true });
assert.equal(afterClose.length, ledgerChanges.filter((row) => row.afterClose).length);
assert.ok(afterClose.every((row) => row.afterClose));
const march = await allLog({ from: "2026-03-01", to: "2026-03-31" });
assert.equal(march.length, ledgerChanges.filter((row) => row.atISO.startsWith("2026-03")).length, "date range is inclusive of both days");
const combined = await allLog({ from: "2026-02-01", to: "2026-06-30", recordTable: "financialTransactions", actorUserId: "users_book", afterCloseOnly: true });
assert.equal(combined.length, ledgerChanges.filter((row) => row.atISO >= "2026-02-01" && row.atISO <= "2026-06-30T23:59:59.999Z" && row.recordTable === "financialTransactions" && row.actorUserId === "users_book" && row.afterClose).length);
await assert.rejects(() => bookkeeper.runQuery("ledgerChanges:log", { societyId, from: "March" }), /YYYY-MM-DD/);
await assert.rejects(() => runtime("users_member").runQuery("ledgerChanges:log", { societyId }), /financials:read/);

/* -------------------------------------------- the full change-log CSV export */
async function exportAll(rt: PortableRuntime, name: string, args: Record<string, unknown>) {
  let csv = "";
  let rows = 0;
  let pages = 0;
  let cursor: string | null = null;
  for (;;) {
    const page = await rt.runQuery(name, { societyId, ...args, cursor }) as { csv: string; rowCount: number; nextCursor: string | null };
    assert.ok(page.rowCount <= AUDIT_EXPORT_PAGE_SIZE, "an export page is bounded");
    csv += page.csv;
    rows += page.rowCount;
    pages += 1;
    if (!page.nextCursor) return { csv, rows, pages };
    cursor = page.nextCursor;
  }
}
const full = await exportAll(bookkeeper, "ledgerChanges:exportPage", {});
assert.equal(full.rows, ledgerChanges.length, "the export carries every change, not a loaded page");
assert.ok(full.pages >= 3, "the export ran in several bounded pages");
const parsed = parseCsv(full.csv).filter((row) => row.length > 1);
assert.equal(parsed.length, ledgerChanges.length + 1, "one header, then one line per change");
assert.deepEqual(parsed[0].slice(0, 9), ["changed_at", "changed_by", "record_type", "record", "record_id", "business_record", "action", "reason", "summary"]);
assert.equal(parsed.filter((row) => row[0] === "changed_at").length, 1, "the header appears once");
const edited = parsed.find((row) => row[4] === "rec_0")!;
assert.equal(edited[1], "Bea Bookkeeper");
assert.equal(edited[2], "Journal entry");
assert.equal(edited[7], 'Correction 0, "quoted"', "the reason survives quoting");
assert.ok(edited[13].includes("SUM(A1)") && edited[14].includes("Fixed"), "before and after values are exported");
assert.equal(auditCsvCell("=HYPERLINK(1)").startsWith("‌"), true, "formula-looking cells are defused");
const filteredExport = await exportAll(bookkeeper, "ledgerChanges:exportPage", { afterCloseOnly: true, recordTable: "journalEntries" });
assert.equal(filteredExport.rows, ledgerChanges.filter((row) => row.afterClose && row.recordTable === "journalEntries").length);
await assert.rejects(() => runtime("users_viewer").runQuery("ledgerChanges:exportPage", { societyId }), /financials:export/, "reading is not exporting");

/* ---------------------------------------------- the full audit-log export */
const audit = await exportAll(owner, "activity:exportPage", {});
assert.equal(audit.rows, bulkActivity.length + 1);
const auditRows = parseCsv(audit.csv).filter((row) => row.length > 1);
const old = auditRows.find((row) => row[8] === "Workspace membership updated")!;
assert.equal(old[1], "users_owner", "an old row reads exactly as stored");
assert.equal(old[2], "", "an old row has no user id");
assert.equal(old[4], "Not recorded", "an old row has no channel");
const billsOnly = await exportAll(owner, "activity:exportPage", { entityType: "bill", from: "2026-01-01", to: "2026-06-30" });
assert.equal(billsOnly.rows, bulkActivity.filter((row) => row.entityType === "bill" && row.createdAtISO < "2026-07").length);
await assert.rejects(() => bookkeeper.runQuery("activity:exportPage", { societyId }), /audit:read/);

/* --------------------------------------------- who acted, and how */
const before = new Set(db.dump("activity").map((row) => String(row._id)));
const newRows = () => (db.dump("activity") as Array<Record<string, unknown>>).filter((row) => !before.has(String(row._id)));
await owner.runMutation("activity:log", { societyId, actor: "Somebody Else", entityType: "note", action: "noted", summary: "Manual note" });
const logged = newRows().find((row) => row.summary === "Manual note")!;
assert.equal(logged.actor, "Olive Owner", "the name comes from the signed-in person, not the argument");
assert.equal(logged.actorUserId, "users_owner");
assert.equal(logged.via, "app");

await owner.runMutation("users:setRole", { id: "users_member", role: "Treasurer" });
const roleRow = newRows().find((row) => row.action === "role-changed")!;
assert.equal(roleRow.previousRole, "Member");
assert.equal(roleRow.newRole, "Treasurer");
assert.match(String(roleRow.summary), /from Member to Treasurer/);
assert.equal(roleRow.actorUserId, "users_owner");

// "Act as" on a local workspace: the acted-as person and the real one are both recorded.
const actingAs = runtime("users_admin", { actingAsFromUserId: "users_owner" });
await actingAs.runMutation("activity:log", { societyId, entityType: "note", action: "noted", summary: "Acting note" });
const acted = newRows().find((row) => row.summary === "Acting note")!;
assert.equal(acted.actor, "Ada Admin");
assert.equal(acted.actorUserId, "users_admin");
assert.equal(acted.realActorUserId, "users_owner");
assert.equal(acted.realActorName, "Olive Owner");

// Channels come from the principal only.
const service = (subject: string, clientId?: string): PortablePrincipal => ({ kind: "service", runtime: "test", assurance: "trusted-internal", subject, societyId, actorUserId: "users_tre", ...(clientId ? { clientId } : {}), scopes: ["*"] });
assert.equal(activityChannelFor(service("agentGrant:1", "mcp")), "ai_connector");
assert.equal(activityChannelFor(service("workflowSchedule:1", "workflow-schedule")), "automation");
assert.equal(activityChannelFor(service("billing-automation")), "automation");
assert.equal(activityChannelFor({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: "s", gatewayService: true }), "api_token");
assert.equal(activityChannelFor({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: "s" }), "app");
const stampedDb = stampedActivityWriter(db, service("agentGrant:7", "mcp"), makeCapabilities({}));
const stampedId = await stampedDb.insert("activity", { societyId, actor: "AI connector", entityType: "document", action: "drafted", summary: "Drafted by a connector", createdAtISO: now });
const stamped = await db.get(stampedId);
assert.equal(stamped?.via, "ai_connector");
assert.equal(stamped?.actorUserId, "users_tre", "a service records the person it acts for");
// Other tables pass through untouched.
const taskId = await stampedDb.insert("tasks", { societyId, title: "Untouched", status: "open", createdAtISO: now });
assert.equal((await db.get(taskId))?.via, undefined);

/* ------------------------------- money-out actions in the audit log, T4A numbers masked */
{
  const vaultItemId = "secretVaultItems_t4a";
  await db.insert("accountingCounterparties", {
    _id: "accountingCounterparties_pixel", societyId, kind: "vendor", name: "Pixel Studio", status: "active",
    t4aRecipientType: "individual", t4aTaxNumberVaultItemId: vaultItemId, t4aTaxNumberMasked: "SIN ••• ••• 286", createdAtISO: now, updatedAtISO: now,
  });
  await db.insert("bills", {
    _id: "bills_first", societyId, vendorId: "accountingCounterparties_pixel", vendorName: "Pixel Studio", billNumber: "INV-7", billDate: "2026-11-01", dueDate: "2026-12-01",
    status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 0, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now,
  });
  // Turning the T4A slip on: recorded with the acting user; nothing about the number.
  await bookkeeper.runMutation("bills:saveVendorT4a", { societyId, id: "accountingCounterparties_pixel", issue: true, paymentKind: "fees_for_services", recipientType: "individual" });
  await bookkeeper.runMutation("bills:saveVendorT4a", { societyId, id: "accountingCounterparties_pixel", issue: true, paymentKind: "fees_for_services", recipientType: "individual", legalName: "Pixel Studio" });
  const t4aRows = newRows().filter((row) => row.action === "t4a-turned-on");
  assert.equal(t4aRows.length, 1, "saving the slip details again without changing the flag adds nothing");
  assert.equal(t4aRows[0].actorUserId, "users_book");
  assert.equal(t4aRows[0].via, "app");
  // "Save anyway" on a bill that looks like a duplicate: recorded with the acting user.
  await bookkeeper.runMutation("bills:upsert", { societyId, vendorId: "accountingCounterparties_pixel", billNumber: "INV-7", billDate: "2026-11-02", lines: [], duplicateAcknowledged: true });
  const dupRow = newRows().find((row) => row.action === "duplicate-saved-anyway");
  assert.equal(dupRow?.actorUserId, "users_book");
  assert.match(String(dupRow?.summary), /Saved anyway Pixel Studio bill INV-7 although it looks like a duplicate of bill INV-7 \(the same bill number\)/);
  // A finance role never reads the T4A number in full, nor the vault item behind it: the year-end view,
  // the vendor list, the audit log and its export carry the masked form at most.
  const shown = JSON.stringify([
    await bookkeeper.runQuery("bills:t4aYear", { societyId, year: 2026 }),
    (await bookkeeper.runQuery("bills:workspace", { societyId }) as { vendors: unknown[] }).vendors,
    newRows(),
    await owner.runQuery("activity:exportPage", { societyId }),
  ]);
  assert.ok(shown.includes("SIN ••• ••• 286"), "the masked number is what shows");
  assert.ok(!shown.includes(vaultItemId), "the vault item behind the number never reaches the page");
}

console.log("Change log paging and export, audit-log export, and audit row stamping checks passed.");
