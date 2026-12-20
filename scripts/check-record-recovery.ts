/** Two authenticated editors, real Convex validators, and transaction rollback. */
import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";

process.env.AUTH_MODE = "convex";
process.env.VITE_AUTH_MODE = "convex";
process.env.CONVEX_SITE_URL = "https://recovery.convex.site";
const issuer = process.env.CONVEX_SITE_URL;
const api: any = anyApi;
const t = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api.js"),
  "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./recycleBin.js": () => import("../convex/recycleBin"),
  "./workflows.js": () => import("../convex/workflows"),
  "./filings.js": () => import("../convex/filings"),
  "./directors.js": () => import("../convex/directors"),
  "./documents.js": () => import("../convex/documents"),
  "./files.js": () => import("../convex/files"),
  "./meetings.js": () => import("../convex/meetings"),
  "./members.js": () => import("../convex/members"),
  "./tasks.js": () => import("../convex/tasks"),
  "./minutes.js": () => import("../convex/minutes"),
  "./agendas.js": () => import("../convex/agendas"),
});
const ids = await t.run(async (ctx) => {
  const societyId = await ctx.db.insert("societies", {
    name: "Fictional collaboration workspace",
    isCharity: false,
    isMemberFunded: false,
    updatedAt: Date.now(),
  });
  for (const [subject, role] of [
    ["editor-a", "Owner"],
    ["editor-b", "Admin"],
    ["reader", "Viewer"],
    ["director", "Director"],
    ["treasurer", "Treasurer"],
    ["member", "Member"],
    ["bookkeeper", "Bookkeeper"],
    ["accountant", "Accountant"],
  ]) {
    await ctx.db.insert("users", {
      societyId,
      email: `${subject}@example.test`,
      displayName: subject,
      role,
      status: "Active",
      authSubject: subject,
      authIssuer: issuer,
      authProvider: "convex",
      createdAtISO: "2026-10-01T12:00:00Z",
    });
  }
  const meetingId = await ctx.db.insert("meetings", {
    societyId,
    title: "Fictional board meeting",
    type: "Board",
    scheduledAt: "2026-10-01T12:00:00Z",
    electronic: false,
    status: "Held",
    attendeeIds: [],
  });
  return { societyId, meetingId };
});
const first = t.withIdentity({ subject: "editor-a", issuer });
const second = t.withIdentity({ subject: "editor-b", issuer });
const reader = t.withIdentity({ subject: "reader", issuer });
const createArgs = {
  ...ids,
  heldAt: "2026-10-01T12:00:00Z",
  attendees: [],
  absent: [],
  quorumMet: false,
  quorumStatus: "not_recorded",
  discussion: "",
  motions: [],
  decisions: [],
  actionItems: [],
};
const saved = await first.mutation(api.minutes.create, createArgs);
await first.mutation(api.minutes.update, { id: saved, patch: { approvedAt: "2026-10-03T12:00:00Z" } });
const makeMeeting = async (status = "Scheduled", agendaJson?: string) =>
  first.mutation(api.meetings.create, {
    societyId: ids.societyId,
    agendaJson,
    title: "Throwaway " + status + " meeting",
    type: "Board",
    scheduledAt: "2027-01-01T12:00:00Z",
    electronic: false,
    status,
    attendeeIds: [],
    quorumRequired: 1,
  });
const societyId = ids.societyId;
const meetingId = await makeMeeting("Held");
const agendaId = await first.mutation(api.agendas.syncForMeeting, {
  societyId,
  meetingId,
  items: [{ title: "Vote" }],
});
const min = await first.query(api.minutes.getByMeeting, { meetingId });
assert.ok(min);
await first.mutation(api.minutes.update, {
  id: min._id,
  patch: { discussion: "Meeting with real draft content" },
});
const createdAtISO = "2027-01-01T15:00:00Z";
const related = await t.run(async (ctx) => {
  const agendaItemId = (await ctx.db
    .query("agendaItems")
    .filter((q) => q.eq(q.field("agendaId"), agendaId))
    .first())!._id;
  const task = await ctx.db.insert("tasks", {
    societyId,
    meetingId,
    agendaItemId,
    title: "Keep me",
    status: "Open",
    priority: "Normal",
    tags: [],
    createdAtISO,
  });
  const note = await ctx.db.insert("meetingPersonalNotes", {
    societyId,
    meetingId,
    userId: "example",
    authorName: "Editor",
    body: "private",
    shared: false,
    createdAtISO,
    updatedAtISO: createdAtISO,
  });
  const transcript = await ctx.db.insert("transcripts", {
    societyId,
    meetingId,
    text: "Example",
    provider: "demo",
    segments: [],
    createdAtISO,
    demo: true,
  });
  return { agendaItemId, task, note, transcript };
});
const load = (id: any): Promise<any> => t.run(async (ctx) => ctx.db.get(id));
const batch = { societyId, kind: "meetings", ids: [meetingId, ids.meetingId] };
const preview = await first.query(api.recycleBin.preview, batch);
assert.deepEqual(preview.eligible, [meetingId]);
assert.equal(preview.linked, 1);
assert.match(preview.protectedReasons[0], /approved minutes/);
await assert.rejects(first.mutation(api.recycleBin.move, batch), /approved minutes/);
assert.equal((await load(meetingId)).recycleEntryId, undefined);
const director = t.withIdentity({ subject: "director", issuer });
await assert.rejects(reader.mutation(api.recycleBin.move, { ...batch, ids: [meetingId] }));
const entry = await director.mutation(api.meetings.remove, { id: meetingId });
assert.ok(entry);
for (const id of [meetingId, agendaId, min._id, related.agendaItemId, related.note, related.transcript])
  assert.equal((await load(id)).recycleEntryId, entry);
assert.equal((await load(related.task)).meetingId, undefined);
assert.ok(!(await first.query(api.meetings.list, { societyId })).some((m: any) => m._id === meetingId));
const choice = { societyId, ids: [entry] };
assert.equal((await reader.query(api.recycleBin.list, { societyId })).items.length, 0);
assert.equal((await second.query(api.recycleBin.list, { societyId })).items.length, 1);
await assert.rejects(reader.mutation(api.recycleBin.restore, choice));
await first.mutation(api.recycleBin.hold, { ...choice, held: true, reason: "Pending review" });
await assert.rejects(second.mutation(api.recycleBin.restore, choice), /hold/);
await first.mutation(api.recycleBin.hold, { ...choice, held: false, reason: "Review complete" });
await director.mutation(api.recycleBin.restore, choice);
assert.equal((await load(related.task)).agendaItemId, related.agendaItemId);
assert.equal(
  (await first.query(api.minutes.getByMeeting, { meetingId })).discussion,
  "Meeting with real draft content",
);
console.log("Record recovery checks passed");

const owner = t.withIdentity({ subject: "editor-a", issuer, "societyer_session.createdAt": Date.now() });
const admin = t.withIdentity({ subject: "editor-b", issuer, "societyer_session.createdAt": Date.now() });
const initial = await owner.query(api.recycleBin.policy, { societyId });
assert.equal(initial.days, 30);
assert.equal(initial.automatic, true);
const adminId = initial.admins[0].id;
const config = {
  societyId,
  days: 7,
  automatic: true,
  managersOnly: ["meetings"],
  purgeAdmins: [],
  emptyAdmins: [],
};
await assert.rejects(second.mutation(api.recycleBin.configure, config), /Owner/);
await owner.mutation(api.recycleBin.configure, config);
await assert.rejects(director.mutation(api.meetings.remove, { id: meetingId }), /cannot move/);
const single = await owner.mutation(api.meetings.remove, { id: meetingId });
const removed = await load(single);
assert.equal(removed.expiresAt - removed.removedAt, 7 * 86_400_000);
const destructive = {
  societyId,
  ids: [single],
  empty: false,
  reason: "Duplicate test",
  confirmName: "Fictional collaboration workspace",
};
await assert.rejects(admin.mutation(api.recycleBin.purge, destructive), /cannot permanently/);
await assert.rejects(first.mutation(api.recycleBin.purge, destructive), /Sign in again/);
await assert.rejects(owner.mutation(api.recycleBin.purge, { ...destructive, reason: " " }), /short reason/);
await assert.rejects(
  owner.mutation(api.recycleBin.purge, { ...destructive, confirmName: "Wrong name" }),
  /exact workspace/,
);
await owner.mutation(api.recycleBin.configure, { ...config, purgeAdmins: [adminId] });
await assert.rejects(admin.mutation(api.recycleBin.purge, { ...destructive, empty: true }), /cannot permanently/);
await owner.mutation(api.recycleBin.hold, { societyId, ids: [single], reason: "Preserve", held: true });
await assert.rejects(admin.mutation(api.recycleBin.purge, destructive), /hold/);
await owner.mutation(api.recycleBin.hold, { societyId, ids: [single], reason: "Released", held: false });
await admin.mutation(api.recycleBin.purge, destructive);
for (const id of [single, meetingId, related.note, related.transcript, agendaId, related.agendaItemId, min._id])
  assert.equal(await load(id), null);
assert.ok(await load(related.task));
assert.ok(await load(saved));

const foreign = await t.run(async (ctx) => {
  const societyId = await ctx.db.insert("societies", {
    name: "Elsewhere",
    isCharity: false,
    isMemberFunded: false,
    updatedAt: Date.now(),
  });
  return ctx.db.insert("tasks", {
    societyId,
    title: "Other task",
    status: "Open",
    priority: "Normal",
    tags: [],
    createdAtISO,
  });
});
await assert.rejects(
  owner.mutation(api.recycleBin.move, { societyId, ids: [related.task, foreign], kind: "tasks" }),
);
assert.equal((await load(related.task)).recycleEntryId, undefined);
await assert.rejects(owner.mutation(api.recycleBin.move, { societyId, ids: [related.task], kind: "meetings" }));
const taskEntry = await owner.mutation(api.tasks.remove, { id: related.task });
const past = Date.now() - 1000;
await t.run(async (ctx) => ctx.db.patch(taskEntry, { expiresAt: past, dueAt: past }));
await owner.mutation(api.recycleBin.configure, { ...config, automatic: false });
await t.mutation(api.recycleBin.expire, { societyId, id: taskEntry });
assert.ok(await load(taskEntry));
await owner.mutation(api.recycleBin.configure, config);
await t.run(async (ctx) => ctx.db.patch(taskEntry, { dueAt: past }));
await t.mutation(api.recycleBin.sweep, {});
await new Promise((resolve) => setTimeout(resolve, 20));
await t.finishInProgressScheduledFunctions();
assert.equal(await load(taskEntry), null);
assert.equal(await load(related.task), null);
const history = await t.run((ctx) => ctx.db.query("activity").collect());
assert.ok(history.some((i) => i.action === "restored"));
assert.ok(history.some((i) => i.action === "purged"));
assert.ok(history.every((i) => !i.summary.includes("Meeting with real draft content")));
console.log("Role, retention, delegation, confirmation, cross-workspace and scheduled expiry checks passed");

const seedDirector = (societyId: string) =>
  t.run((ctx) =>
    ctx.db.insert("directors", {
      societyId,
      firstName: "Test",
      lastName: "Director",
      position: "Director",
      termStart: "2020-01-01",
      isBCResident: true,
      consentOnFile: false,
      status: "Active",
    }),
  );
const directorRow = await seedDirector(societyId);
const otherDirector = await seedDirector((await load(foreign)).societyId);
await assert.rejects(
  owner.mutation(api.directors.endTerms, {
    societyId,
    ids: [directorRow, otherDirector],
    status: "Resigned",
    termEnd: "2023-09-01",
  }),
);
assert.equal((await load(directorRow)).status, "Active");
assert.equal((await load(otherDirector)).status, "Active");
await assert.rejects(owner.mutation(api.directors.remove, { id: directorRow }), /term history/);
await owner.mutation(api.directors.endTerms, {
  societyId,
  ids: [directorRow],
  status: "Resigned",
  termEnd: "2023-09-01",
});
assert.equal((await load(directorRow)).termEnd, "2023-09-01");
const member = await owner.mutation(api.members.create, {
  societyId,
  firstName: "Test",
  lastName: "Member",
  membershipClass: "Regular",
  status: "Active",
  joinedAt: "2020-01-01",
  votingRights: true,
});
await owner.mutation(api.members.remove, { id: member });
assert.equal((await load(member)).status, "Inactive");
assert.equal((await load(member)).votingRights, false);

const createDoc = (title: string, share: boolean) =>
  t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob([title], { type: "text/plain" }));
    const record = {
      societyId,
      storageId,
      title,
      category: "Other",
      flaggedForDeletion: false,
      tags: [],
      createdAtISO,
    };
    await ctx.db.insert("storageOwnership", { societyId, storageId, createdAtISO });
    const documentId = await ctx.db.insert("documents", record);
    if (share) await ctx.db.insert("documents", { ...record, title: "Keep this reference" });
    return { documentId, storageId };
  });
const sole = await createDoc("Unique", false);
const shared = await createDoc("Shared upload", true);
const a = await owner.mutation(api.documents.remove, { id: sole.documentId });
const b = await owner.mutation(api.documents.remove, { id: shared.documentId });
await assert.rejects(owner.query(api.files.getUrl, { storageId: sole.storageId }), /not found/);
assert.ok(await t.run(async (ctx) => !!(await ctx.storage.get(sole.storageId))));
await owner.mutation(api.recycleBin.configure, { ...config, emptyAdmins: [adminId] });
await assert.rejects(admin.mutation(api.recycleBin.purge, { ...destructive, ids: [a] }), /cannot permanently/);
await assert.rejects(admin.mutation(api.recycleBin.purge, { ...destructive, empty: true, ids: [a] }), /changed/);
await admin.mutation(api.recycleBin.purge, { ...destructive, empty: true, ids: [a, b] });
assert.equal(await t.run((ctx) => ctx.storage.get(sole.storageId)), null);
assert.equal(await t.run(async (ctx) => (await ctx.storage.get(shared.storageId))?.text()), "Shared upload");
console.log("Register history, private files, shared storage, and bulk-only delegation checks passed");

// A standard scheduled meeting owns its generated pending motions. A tally,
// even zero, must prevent the same meeting from being recycled.
const scheduled = await makeMeeting(
  "Scheduled",
  JSON.stringify([
    {
      title: "Adopt agenda",
      motionText: "BE IT RESOLVED THAT the agenda for this meeting be adopted as presented.",
    },
  ]),
);
const draft = await owner.query(api.minutes.getByMeeting, { meetingId: scheduled });
const [motion] = (await load(draft._id)).motionIds;
assert.ok(motion);
const recycledMeeting = await owner.mutation(api.meetings.remove, { id: scheduled });
assert.equal((await load(motion)).recycleEntryId, recycledMeeting);
const restored = await owner.mutation(api.recycleBin.restore, { societyId, ids: [recycledMeeting] });
assert.equal(restored.review, true);
assert.equal((await load(motion)).recycleEntryId, undefined);
assert.equal((await load(scheduled)).recoveryReviewPending, true);
await owner.mutation(api.meetings.update, { id: scheduled, patch: { title: "Reviewed meeting" } });
assert.equal((await load(scheduled)).recoveryReviewPending, undefined);
await t.run(async (ctx) => ctx.db.patch(motion, { votesFor: 0 }));
await assert.rejects(owner.mutation(api.meetings.remove, { id: scheduled }), /formal records/);

const workflow = await t.run((ctx) =>
  ctx.db.insert("workflows", {
    societyId,
    name: "Test workflow",
    recipe: "test",
    status: "active",
    trigger: { kind: "manual" },
    scheduleEnabled: true,
    nextRunAtISO: "2027-01-10T15:00:00Z",
  }),
);
const workflowEntry = await owner.mutation(api.workflows.remove, { id: workflow });
assert.ok(workflowEntry);
await owner.mutation(api.recycleBin.restore, { societyId, ids: [workflowEntry] });
const reviewed = await load(workflow);
assert.equal(reviewed.status, "paused");
assert.equal(reviewed.scheduleEnabled, false);
assert.equal(reviewed.nextRunAtISO, undefined);
const filed = await t.run((ctx) =>
  ctx.db.insert("filings", {
    societyId,
    kind: "Annual",
    dueDate: "2027-03-31",
    status: "Filed",
  }),
);
await assert.rejects(owner.mutation(api.filings.remove, { id: filed }), /submitted filings/);
console.log("Meeting scaffold, vote protection, reminder review, workflow pause and filing checks passed");

// A grouped deletion must never orphan a separately recoverable child.
const taskRow = { societyId, status: "Open", priority: "Normal", tags: [], createdAtISO };
const parentId = await t.run((ctx) => ctx.db.insert("tasks", { ...taskRow, title: "Parent" }));
const childId = await t.run((ctx) =>
  ctx.db.insert("tasks", { ...taskRow, title: "Child", parentTaskId: parentId }),
);
const childEntry = await owner.mutation(api.tasks.remove, { id: childId });
await assert.rejects(owner.mutation(api.tasks.remove, { id: parentId }), /already in the Recycle Bin/);
assert.equal((await load(parentId)).recycleEntryId, undefined);
await owner.mutation(api.recycleBin.restore, { societyId, ids: [childEntry] });
const [parentEntry] = await owner.mutation(api.recycleBin.move, {
  societyId,
  kind: "tasks",
  ids: [parentId, childId],
});
assert.equal((await load(childId)).recycleEntryId, parentEntry);
await owner.mutation(api.recycleBin.restore, { societyId, ids: [parentEntry] });
assert.equal((await load(childId)).parentTaskId, parentId);

// When a task has since been reassigned, leave the user's newer link alone.
const source = await makeMeeting();
await t.run((ctx) => ctx.db.patch(parentId, { meetingId: source }));
const sourceEntry = await owner.mutation(api.meetings.remove, { id: source });
await t.run((ctx) => ctx.db.patch(parentId, { meetingId: scheduled }));
const conflict = await owner.mutation(api.recycleBin.restore, { societyId, ids: [sourceEntry] });
assert.equal(conflict.skippedLinks, 1);
assert.equal((await load(parentId)).meetingId, scheduled);

// Losing the delegated role takes effect on the next operation.
const checkRole = await owner.mutation(api.tasks.remove, { id: parentId });
await t.run((ctx) => ctx.db.patch(adminId, { role: "Viewer" }));
await assert.rejects(admin.mutation(api.recycleBin.purge, { ...destructive, empty: true, ids: [checkRole] }));
assert.ok(await load(checkRole));
console.log("Independent child protection, link conflicts and role revocation checks passed");

// An Owner cannot override document retention through either deletion path.
const retained = await createDoc("Retain for review", false);
await t.run((ctx) => ctx.db.patch(retained.documentId, { retentionYears: 99 }));
const retainEntry = await owner.mutation(api.documents.remove, { id: retained.documentId });
await assert.rejects(
  owner.mutation(api.recycleBin.purge, { ...destructive, ids: [retainEntry] }),
  /retention period/,
);
await t.run((ctx) => ctx.db.patch(retainEntry, { expiresAt: past, dueAt: past }));
await t.mutation(api.recycleBin.expire, { societyId, id: retainEntry });
assert.match((await load(retainEntry)).hold, /retention period/);
assert.ok(await load(retained.documentId));
assert.ok(await t.run(async (ctx) => !!(await ctx.storage.get(retained.storageId))));

// Turning expiry back on must not silently schedule an item moved while off.
await owner.mutation(api.recycleBin.configure, { ...config, automatic: false });
const manualMeeting = await makeMeeting();
const manualEntry = await owner.mutation(api.meetings.remove, { id: manualMeeting });
await owner.mutation(api.recycleBin.configure, { ...config, days: 90 });
assert.equal((await load(manualEntry)).dueAt, undefined);
await t.run((ctx) => ctx.db.patch(manualEntry, { expiresAt: past }));
await t.mutation(api.recycleBin.expire, { societyId, id: manualEntry });
assert.ok(await load(manualMeeting));
assert.equal(
  (await owner.query(api.recycleBin.list, { societyId })).items.find((item) => item.id === manualEntry)?.expiresAt,
  null,
);
console.log("Retention locks and manual-only expiry checks passed");
