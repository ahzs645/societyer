/**
 * Workspace deletion end to end on convex-test (convex/workspaceDeletion.ts).
 *
 * Three workspaces share one deployment, as DDC North and First Form do in
 * production. Each gets a row in every table the purge must reach (generated
 * from the schema validators, so a new table is covered without editing this
 * check) plus hand-made rows: memberships with sign-ins, files claimed by the
 * workspace, a file another workspace also claims, document versions in
 * Societyer's RustFS bucket and one outside the workspace's prefix, child rows
 * reached only through a parent, public links and tokens.
 *
 * - Only a signed-in Owner who types the name can ask; Admins, Viewers and a
 *   wrong name are refused.
 * - Asking locks the workspace: it leaves the lists, reads and writes are
 *   refused, the public page, transparency centre, calendar feed, party portal,
 *   API token, webhooks, billing automation and alert scans stop. Its Owners
 *   and Admins see it under "Deleted workspaces"; only Owners may restore.
 * - Restoring opens it again.
 * - "Delete permanently now" (the name typed again) purges one workspace; the
 *   daily cron purges another after its 30 days, interrupted part way and
 *   resumed by the next cron run.
 * - After both: no row anywhere mentions the purged workspaces, their own files
 *   and RustFS objects are gone, the file the other workspace claims stays,
 *   the other workspace is byte for byte unchanged, sign-in identities stay,
 *   and a tombstone with counts (and no workspace records) proves each deletion.
 *   Only DELETEs to Societyer's own bucket go out; no other provider is called.
 */
import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { defineSchema, defineTable } from "convex/server";
import { v, type ValidatorJSON } from "convex/values";
import { api, internal } from "../convex/_generated/api";
import type { Id, TableNames } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { purgeBatch } from "../convex/workspaceDeletion";
import { DELETION_KEEP, deletionPlan } from "../shared/workspaceDeletion";
import { tableValidators } from "../shared/workspaceTransfer/validators";

const issuer = "https://deletion.convex.site";
const RUSTFS = "https://rustfs.deletion.test";
Object.assign(process.env, {
  AUTH_MODE: "convex", VITE_AUTH_MODE: "convex", CONVEX_SITE_URL: issuer, SITE_URL: "https://app.deletion.example",
  BETTER_AUTH_SECRET: "workspace-deletion-test-secret-00000000000000", SOCIETYER_API_PLATFORM_TOKEN: "platform-service-token-0123456789",
  RUSTFS_ENDPOINT: RUSTFS, RUSTFS_ACCESS_KEY: "rustfs-access", RUSTFS_SECRET_KEY: "rustfs-secret", RUSTFS_BUCKET: "societyer",
});
for (const name of ["RESEND_API_KEY", "RESEND_FROM_EMAIL", "MICROSOFT_MAIL_TENANT_ID", "SOCIETYER_ENTRA_SSO_REQUIRED"]) delete process.env[name];
const now = "2026-11-01T00:00:00.000Z";
// The 27-day reminder overflows Node's timer range in convex-test (it then fires at once, finds no mail
// provider and sends nothing); hide that one warning.
process.removeAllListeners("warning");
process.on("warning", (warning) => { if (warning.name !== "TimeoutOverflowWarning" && warning.name !== "DeprecationWarning") console.warn(warning); });
const SERVICE_TOKEN = process.env.SOCIETYER_API_PLATFORM_TOKEN;

// ---------------------------------------------------------------- the plan covers the schema
const plan = deletionPlan(schema);
const validators = tableValidators(schema);
const tables = [...validators.keys()] as TableNames[];
const classified = new Set([...plan.roots.map((root) => root.table), ...[...plan.children.values()].flat().map((child) => child.table), ...plan.keep.keys(), "societies"]);
assert.deepEqual(tables.filter((table) => !classified.has(table)), [], "every table is classified for deletion");
assert.throws(() => deletionPlan(defineSchema({ ...schema.tables, mysteryRecords: defineTable({ name: v.string() }) })),
  /mysteryRecords: not classified for workspace deletion/, "a new table without a deletion rule fails the check");
assert.equal(plan.children.get("inventoryCounts")?.[0]?.table, "inventoryCountLines");
assert.ok(plan.children.get("workspaceTransferRuns")?.some((child) => child.table === "workspaceTransferIdMap"));
assert.ok(plan.roots.some((root) => root.table === "storageOwnership"), "file claims are found by workspace");
assert.ok(plan.children.get("grantDiscoveryPublications")?.some((child) => child.table === "grantDiscoveryBatches"), "grants staging batches are deleted before their publication");
for (const table of ["grantPublisherConnections", "grantDiscoveryPublications", "grantDiscoverySourceHealth"]) {
  assert.ok(plan.roots.some((root) => root.table === table), `${table} is deleted with its workspace`);
}

const modules = {
  "./_generated/api.js": () => import("../convex/_generated/api"),
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"),
  "./society.js": () => import("../convex/society"),
  "./users.js": () => import("../convex/users"),
  "./http.js": () => import("../convex/http"),
  "./workspaceDeletion.js": () => import("../convex/workspaceDeletion"),
  "./workspaceDeletionActions.js": () => import("../convex/workspaceDeletionActions"),
  "./publicPortal.js": () => import("../convex/publicPortal"),
  "./transparency.js": () => import("../convex/transparency"),
  "./partyPortals.js": () => import("../convex/partyPortals"),
  "./calendarFeed.js": () => import("../convex/calendarFeed"),
  "./apiPlatform.js": () => import("../convex/apiPlatform"),
  "./notifications.js": () => import("../convex/notifications"),
  "./billingAutomation.js": () => import("../convex/billingAutomation"),
};
const t = convexTest(schema, modules);
type Backend = typeof t;
const claims = (subject: string, email: string) => ({
  issuer, subject, tokenIdentifier: `${issuer}|${subject}`, email, emailVerified: true,
  "societyer_session.id": `session-${subject}`, "societyer_session.createdAt": Date.now() - 60_000,
});

// ---------------------------------------------------------------- one row in every table, per workspace
type Seeded = { society: Id<"societies">; ids: Set<string>; files: Set<string>; made: Map<string, string> };
const ROOT_FIELD: Record<string, string> = Object.fromEntries(plan.roots.map((root) => [root.table, root.field]));

async function seedWorkspace(name: string, slug: string): Promise<Seeded> {
  const ids = new Set<string>();
  const files = new Set<string>();
  const made = new Map<string, string>();
  // convex-test returns only Convex values from `run`; the sets are filled in place.
  const society = await t.run(async (ctx) => {
    const society = await ctx.db.insert("societies", { name, isCharity: false, isMemberFunded: false, updatedAt: 1, publicSlug: slug,
      publicTransparencyEnabled: true, calendarFeedToken: `${slug}-feed-token` });
    ids.add(society);
    const building = new Set<string>();
    const generate = async (shape: ValidatorJSON): Promise<unknown> => {
      switch (shape.type) {
        case "null": return null;
        case "number": return 1;
        case "bigint": return 0n;
        case "boolean": return false;
        case "string": return `${slug}-text`;
        case "bytes": return new ArrayBuffer(0);
        case "any": return `${slug}-any`;
        case "literal": return shape.value;
        case "id": return rowOf(shape.tableName);
        case "array": return [];
        case "record": return {};
        case "union": return generate(shape.value[0]);
        case "object": {
          const out: Record<string, unknown> = {};
          for (const [key, field] of Object.entries(shape.value)) if (!field.optional) out[key] = await generate(field.fieldType);
          return out;
        }
        default: throw new Error(`Can't generate ${shape.type}.`);
      }
    };
    const rowOf = async (table: string): Promise<string> => {
      if (table === "societies") return society;
      if (table === "_storage") {
        const file = await ctx.storage.store(new Blob([`${slug} generated file ${files.size}`]));
        files.add(file);
        return file;
      }
      const existing = made.get(table);
      if (existing) return existing;
      if (building.has(table)) throw new Error(`Reference cycle through ${table}.`);
      building.add(table);
      const shape = validators.get(table)!;
      const doc = await generate(shape) as Record<string, unknown>;
      const fields = shape.type === "object" ? shape.value : {};
      if ("societyId" in fields) doc.societyId = society;
      const rootField = ROOT_FIELD[table];
      if (rootField && rootField !== "societyId") doc[rootField] = society;
      const id = await ctx.db.insert(table as TableNames, doc as never);
      made.set(table, id);
      building.delete(table);
      if (!Object.prototype.hasOwnProperty.call(DELETION_KEEP, table)) ids.add(id);
      return id;
    };
    for (const table of tables) {
      if (table === "societies" || Object.prototype.hasOwnProperty.call(DELETION_KEEP, table)) continue;
      await rowOf(table);
    }
    // A library profile without a workspace, under this workspace's own grant source.
    ids.add(await ctx.db.insert("grantSourceProfiles", { sourceId: made.get("grantSources") as Id<"grantSources">, ...(await generate(validators.get("grantSourceProfiles")!) as object), societyId: undefined } as never));
    // Child rows reached only through their parents, several deep.
    for (let index = 1; index <= 3; index++) {
      ids.add(await ctx.db.insert("inventoryCountLines", { ...(await generate(validators.get("inventoryCountLines")!) as object), societyId: society, inventoryCountId: made.get("inventoryCounts") } as never));
      ids.add(await ctx.db.insert("meetingSourceText", { sourceId: made.get("meetingSources") as Id<"meetingSources">, index, text: `${slug} transcript ${index}` }));
      ids.add(await ctx.db.insert("workspaceTransferIdMap", { ...(await generate(validators.get("workspaceTransferIdMap")!) as object), runId: made.get("workspaceTransferRuns"), sourceId: `${slug}-source-${index}` } as never));
    }
    // Links and tokens the lock must stop.
    await ctx.db.patch(made.get("partyPortals") as Id<"partyPortals">, { token: `${slug}-portal-token` });
    await ctx.db.patch(made.get("apiTokens") as Id<"apiTokens">, { tokenHash: `${slug}-token-hash`, status: "active" });
    return society;
  });
  return { society, ids, files, made };
}

const A = await seedWorkspace("Alder Society", "alder");      // deleted by the cron after its 30 days
const B = await seedWorkspace("Birch Society", "birch");      // never touched
const C = await seedWorkspace("Cedar Test Workspace", "cedar"); // deleted at once by its Owner

// People, files, objects and links on top of the generated rows.
const people = await t.run(async (ctx) => {
  const person = async (subject: string, email: string, displayName: string) => {
    const identity = await ctx.db.insert("externalIdentities", { issuer, subject, status: "Active", createdAtISO: now });
    const member = async (societyId: Id<"societies">, role: string, ids: Set<string>) => {
      const id = await ctx.db.insert("users", { societyId, email, displayName, role, status: "Active", authIssuer: issuer, authSubject: subject,
        authProvider: "convex", externalIdentityId: identity, createdAtISO: now, emailVerifiedAtISO: now });
      ids.add(id);
      return id;
    };
    return { identity, member };
  };
  const ada = await person("ada", "ada@alder.test", "Ada");
  const bea = await person("bea", "bea@alder.test", "Bea");
  const cy = await person("cy", "cy@alder.test", "Cy");
  const dee = await person("dee", "dee@birch.test", "Dee");
  const adaA = await ada.member(A.society, "Owner", A.ids);
  await ada.member(B.society, "Director", B.ids);
  await ada.member(C.society, "Owner", C.ids);
  await bea.member(A.society, "Admin", A.ids);
  await cy.member(A.society, "Viewer", A.ids);
  await dee.member(B.society, "Owner", B.ids);

  const claimed = async (seeded: Seeded, text: string) => {
    const file = await ctx.storage.store(new Blob([text], { type: "application/pdf" }));
    seeded.ids.add(await ctx.db.insert("storageOwnership", { storageId: file, societyId: seeded.society, createdAtISO: now }));
    seeded.files.add(file);
    return file;
  };
  const extras = async (seeded: Seeded, slug: string) => {
    const logo = await claimed(seeded, `${slug} logo`);
    await ctx.db.patch(seeded.society, { logoStorageId: logo });
    const minutes = await claimed(seeded, `${slug} minutes`);
    const version = await claimed(seeded, `${slug} version 1`);
    const recording = await claimed(seeded, `${slug} recording`);
    const document = await ctx.db.insert("documents", { societyId: seeded.society, title: `${slug} secret minutes`, category: "Minutes", createdAtISO: now,
      flaggedForDeletion: false, tags: [], storageId: minutes, fileName: "minutes.pdf" });
    seeded.ids.add(document);
    seeded.ids.add(await ctx.db.insert("documentVersions", { societyId: seeded.society, documentId: document, version: 1, storageProvider: "convex", storageKey: version,
      fileName: "minutes.pdf", uploadedAtISO: now, isCurrent: false }));
    seeded.ids.add(await ctx.db.insert("documentVersions", { societyId: seeded.society, documentId: document, version: 2, storageProvider: "rustfs",
      storageKey: `societies/${seeded.society}/documents/${document}/v2-minutes.pdf`, fileName: "minutes.pdf", uploadedAtISO: now, isCurrent: true }));
    // An imported version naming an object outside this workspace's prefix: never deleted.
    seeded.ids.add(await ctx.db.insert("documentVersions", { societyId: seeded.society, documentId: document, version: 0, storageProvider: "rustfs",
      storageKey: "documents/legacy-shared.pdf", fileName: "legacy.pdf", uploadedAtISO: now, isCurrent: false }));
    seeded.ids.add(await ctx.db.insert("documentVersions", { societyId: seeded.society, documentId: document, version: 3, storageProvider: "sharepoint",
      storageKey: "sharepoint-item-123", fileName: "minutes.pdf", uploadedAtISO: now, isCurrent: false }));
    seeded.ids.add(await ctx.db.insert("documentUploadHandles", { societyId: seeded.society, documentId: document, actorUserId: adaA, provider: "rustfs",
      stagingKey: `societies/${seeded.society}/documents/${document}/uploads/u1-minutes.pdf`, fileName: "minutes.pdf", fileSizeBytes: 10, expiresAtISO: now, status: "consumed" }));
    const meeting = await ctx.db.insert("meetings", { societyId: seeded.society, type: "Board", title: `${slug} board`, scheduledAt: now, electronic: false, status: "Held", attendeeIds: [] });
    seeded.ids.add(meeting);
    seeded.ids.add(await ctx.db.insert("meetingRecordings", { societyId: seeded.society, meetingId: meeting, fileName: "r.webm", size: 3, provider: "convex", storageKey: recording, createdAtISO: now }));
    return { document, meeting };
  };
  const aExtras = await extras(A, "alder");
  await extras(C, "cedar");
  // A file Birch claims that an Alder document also points at: it must survive.
  const shared = await ctx.storage.store(new Blob(["birch shared bytes"]));
  B.ids.add(await ctx.db.insert("storageOwnership", { storageId: shared, societyId: B.society, createdAtISO: now }));
  B.files.add(shared);
  A.ids.add(await ctx.db.insert("documents", { societyId: A.society, title: "Points at Birch's file", category: "Other", createdAtISO: now, flaggedForDeletion: false, tags: [], storageId: shared }));
  return { adaA, aDocument: aExtras.document, shared, identities: [ada.identity, bea.identity, cy.identity, dee.identity] };
});

// Every outgoing request is recorded: only DELETEs to Societyer's own bucket may happen.
const requests: Array<{ method: string; url: string }> = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  requests.push({ method: init?.method ?? "GET", url });
  return new Response(null, { status: 204 });
}) as typeof fetch;

async function snapshot(): Promise<Map<string, string>> {
  const rows = new Map<string, string>();
  for (const table of tables) for (const row of await t.run((ctx) => ctx.db.query(table).collect())) rows.set(row._id, JSON.stringify(row));
  for (const file of await t.run((ctx) => ctx.db.system.query("_storage").collect())) rows.set(file._id, JSON.stringify(file));
  return rows;
}
const before = await snapshot();
const birchRows = [...before].filter(([id, json]) => B.ids.has(id) || B.files.has(id) || json.includes(B.society));
assert.ok(birchRows.length > tables.length - Object.keys(DELETION_KEEP).length, `Birch has a row in every workspace table (${birchRows.length})`);
const assertBirchUntouched = async (label: string) => {
  const after = await snapshot();
  for (const [id, json] of birchRows) assert.equal(after.get(id), json, `${label}: Birch's ${id} is unchanged`);
};

const ada = t.withIdentity(claims("ada", "ada@alder.test"));
const bea = t.withIdentity(claims("bea", "bea@alder.test"));
const cy = t.withIdentity(claims("cy", "cy@alder.test"));
const dee = t.withIdentity(claims("dee", "dee@birch.test"));
type Pending = Array<{ societyId: string; name: string; purgeAfterISO: string; canRestore: boolean; purging: boolean }>;
const listed = async (who: typeof ada) => ((await who.query(api.society.list, {})) as Array<{ _id: string }>).map((row) => row._id);
const opens = async (who: typeof ada, id: Id<"societies">) => {
  try { return (await who.query(api.society.getById, { id }))._id === id; } catch { return false; }
};

// ---------------------------------------------------------------- who may ask
assert.deepEqual((await listed(ada)).sort(), [A.society, B.society, C.society].sort());
await assert.rejects(bea.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" }), /Only an Owner/, "an Admin can't");
await assert.rejects(cy.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" }), /Only an Owner/, "a Viewer can't");
await assert.rejects(dee.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" }), /not found/, "an outsider can't");
await assert.rejects(t.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" }), /Authentication required|Sign in/, "nobody signed in can't");
await assert.rejects(ada.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder" }), /Type the workspace name/, "the name must match");
await assert.rejects(ada.mutation(api.workspaceDeletion.purgeNow, { societyId: A.society, confirmName: "Alder Society" }), /Schedule the workspace for deletion first/);
assert.deepEqual(await ada.query(api.workspaceDeletion.pending, {}), []);

// ---------------------------------------------------------------- asking locks it at once
const requested = await ada.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "  alder   society " });
const days = (Date.parse(requested.purgeAfterISO) - Date.now()) / 86_400_000;
assert.ok(days > 29.9 && days <= 30, "purged after 30 days");
const lockedSociety = await t.run((ctx) => ctx.db.get(A.society));
assert.ok(lockedSociety?.deletionRequestedAtISO && lockedSociety.deletionRequestedByUserId === people.adaA && lockedSociety.purgeAfterISO === requested.purgeAfterISO);
await assert.rejects(ada.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" }), /already scheduled/);

assert.deepEqual((await listed(ada)).sort(), [B.society, C.society].sort(), "it leaves the Owner's list");
assert.deepEqual(await listed(bea), [], "Bea's only workspace is gone from her list");
assert.equal(await opens(ada, A.society), false, "reads are refused");
assert.equal(await opens(ada, B.society), true, "other workspaces keep working");
await assert.rejects(ada.query(api.users.list, { societyId: A.society }), /scheduled for deletion/);
await assert.rejects(ada.mutation(api.society.setLogoInvertInDarkMode, { societyId: A.society, invert: true }), /scheduled for deletion/, "writes are refused");
await assert.rejects(cy.query(api.users.list, { societyId: A.society }), /scheduled for deletion/, "for every member");
const memberships = await ada.query(api.http.currentPrincipalMemberships, {}) as { memberships: Array<{ society: { _id: string } }>; lockedWorkspaces: unknown[]; deletedWorkspaceCount: number };
assert.deepEqual(memberships.memberships.map((row) => row.society._id).sort(), [B.society, C.society].sort(), "not in the sign-in picker");
assert.equal(memberships.lockedWorkspaces.length, 0, "not offered as a locked workspace either");
assert.equal(memberships.deletedWorkspaceCount, 1);
const adaPending = await ada.query(api.workspaceDeletion.pending, {}) as Pending;
assert.deepEqual(adaPending.map((row) => [row.name, row.canRestore, row.purging]), [["Alder Society", true, false]], "the Owner sees it under Deleted workspaces");
assert.deepEqual((await bea.query(api.workspaceDeletion.pending, {}) as Pending).map((row) => [row.name, row.canRestore]), [["Alder Society", false]], "an Admin sees it, without Restore");
assert.deepEqual(await cy.query(api.workspaceDeletion.pending, {}), [], "a Viewer doesn't");
assert.deepEqual(await dee.query(api.workspaceDeletion.pending, {}), []);

// Public pages, links, tokens and automation stop.
assert.equal(await t.query(api.publicPortal.getSocietyBySlug, { slug: "alder" }), null, "public page");
assert.notEqual(await t.query(api.publicPortal.getSocietyBySlug, { slug: "birch" }), null);
assert.equal(await t.query(api.transparency.publicCenter, { slug: "alder" }), null, "transparency centre");
assert.equal(await t.query(internal.calendarFeed.feedByToken, { token: "alder-feed-token" }), null, "calendar feed");
assert.notEqual(await t.query(internal.calendarFeed.feedByToken, { token: "birch-feed-token" }), null);
assert.equal(await t.query(api.partyPortals.center, { token: "alder-portal-token" }), null, "party portal link");
const verified = await t.mutation(api.apiPlatform.verifyToken, { tokenHash: "alder-token-hash", serviceToken: SERVICE_TOKEN });
assert.deepEqual(verified, { valid: false, reason: "workspace_scheduled_for_deletion" }, "API tokens");
assert.deepEqual(await t.query(api.apiPlatform.listWebhookSubscriptionsForEvent, { societyId: A.society, eventType: "*", serviceToken: SERVICE_TOKEN }), [], "webhooks");
const billing = await t.query(internal.billingAutomation.dueWork, { scanAtISO: "2099-01-01T00:00:00.000Z" }) as { actors: Array<{ societyId: string }> };
assert.ok(!billing.actors.some((actor) => actor.societyId === A.society), "billing automation skips it");
assert.ok(!(await t.query(internal.notifications.societyIds, {}) as string[]).includes(A.society), "digests skip it");

// ---------------------------------------------------------------- restore
await assert.rejects(bea.mutation(api.workspaceDeletion.restore, { societyId: A.society }), /Only an Owner/);
await ada.mutation(api.workspaceDeletion.restore, { societyId: A.society });
assert.ok((await listed(ada)).includes(A.society), "back in the list");
assert.equal(await opens(cy, A.society), true, "members open it again");
assert.notEqual(await t.query(api.publicPortal.getSocietyBySlug, { slug: "alder" }), null);
const restoredSociety = await t.run((ctx) => ctx.db.get(A.society));
assert.equal(restoredSociety?.deletionRequestedAtISO, undefined);
assert.equal(restoredSociety?.purgeAfterISO, undefined);
const firstTombstone = (await t.run((ctx) => ctx.db.query("workspaceDeletions").withIndex("by_workspace", (q) => q.eq("workspaceId", A.society)).collect()))[0];
assert.equal(firstTombstone.status, "restored");
assert.equal(firstTombstone.restoredByName, "Ada");

/** Lets scheduled functions run until the tombstone says the purge is done. */
async function untilPurged(workspaceId: string) {
  for (let round = 0; round < 2_000; round++) {
    const tombstone = (await t.run((ctx) => ctx.db.query("workspaceDeletions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())).at(-1);
    if (tombstone?.status === "purged") return tombstone;
    await new Promise((resolve) => setTimeout(resolve, 2));
    await t.finishInProgressScheduledFunctions();
  }
  throw new Error(`The purge of ${workspaceId} didn't finish.`);
}

function assertGone(seeded: Seeded, rows: Map<string, string>, label: string) {
  for (const id of seeded.ids) assert.equal(rows.has(id), false, `${label}: ${id} is deleted`);
  for (const id of seeded.files) {
    if (id === people.shared) continue;
    assert.equal(rows.has(id), false, `${label}: file ${id} is deleted`);
  }
  for (const [id, json] of rows) {
    if (json.includes(`"workspaceId":"${seeded.society}"`)) continue; // its tombstone
    assert.ok(!json.includes(seeded.society), `${label}: nothing names the workspace any more (${id}: ${json.slice(0, 160)})`);
  }
}

// ---------------------------------------------------------------- "Delete permanently now"
await ada.mutation(api.workspaceDeletion.request, { societyId: C.society, confirmName: "Cedar Test Workspace" });
await assert.rejects(ada.mutation(api.workspaceDeletion.purgeNow, { societyId: C.society, confirmName: "Cedar" }), /Type the workspace name/);
await assert.rejects(bea.mutation(api.workspaceDeletion.purgeNow, { societyId: C.society, confirmName: "Cedar Test Workspace" }), /not found/);
await ada.mutation(api.workspaceDeletion.purgeNow, { societyId: C.society, confirmName: "Cedar Test Workspace" });
await assert.rejects(ada.mutation(api.workspaceDeletion.restore, { societyId: C.society }), /can't be restored|not found/, "a purge can't be undone");
const cedar = await untilPurged(C.society);
const afterCedar = await snapshot();
assertGone(C, afterCedar, "Cedar");
await assertBirchUntouched("after Cedar");
assert.equal(await opens(ada, A.society), true, "Alder (restored) is untouched by Cedar's purge");
assert.equal(cedar.purgeStartedBy, "owner");
assert.ok((cedar.counts.users ?? 0) >= 1 && (cedar.counts.documents ?? 0) >= 2 && cedar.counts.inventoryCountLines === 4 && cedar.counts.workspaceTransferIdMap === 4 && cedar.counts.societies === 1,
  JSON.stringify(cedar.counts));
assert.equal(cedar.filesKeptShared, 0);
assert.ok(cedar.filesDeleted >= 5, `Cedar's files: ${cedar.filesDeleted}`);
assert.equal(cedar.externalObjectsDeleted, 2, "its document version and upload staging objects in RustFS");
assert.ok(!JSON.stringify(cedar).includes("secret minutes"), "the tombstone holds no workspace records");

// ---------------------------------------------------------------- the cron after 30 days, interrupted and resumed
await ada.mutation(api.workspaceDeletion.request, { societyId: A.society, confirmName: "Alder Society" });
assert.equal((await t.mutation(internal.workspaceDeletion.purgeDue, {})).started, 0, "not before the 30 days are over");
const yesterday = new Date(Date.now() - 86_400_000).toISOString();
await t.run(async (ctx) => {
  await ctx.db.patch(A.society, { purgeAfterISO: yesterday });
  const open = (await ctx.db.query("workspaceDeletions").withIndex("by_workspace", (q) => q.eq("workspaceId", A.society)).collect()).find((row) => row.status === "scheduled")!;
  await ctx.db.patch(open._id, { purgeAfterISO: yesterday });
});
// Hold back the cron's scheduled batch, as if the process stopped right after it.
const realSetTimeout = globalThis.setTimeout;
const held: Array<() => void> = [];
globalThis.setTimeout = ((handler: () => void, delay?: number) => {
  if (!delay) { held.push(handler); return 0; }
  return realSetTimeout(handler, delay);
}) as typeof setTimeout;
assert.equal((await t.mutation(internal.workspaceDeletion.purgeDue, {})).started, 1, "the cron starts the purge");
const alderTombstone = async () => (await t.run((ctx) => ctx.db.query("workspaceDeletions").withIndex("by_workspace", (q) => q.eq("workspaceId", A.society)).collect())).at(-1)!;
const deletionId = (await alderTombstone())._id;
for (let batch = 0; batch < 4; batch++) assert.equal(await t.run((ctx) => purgeBatch(ctx, deletionId, { rows: 40, bytes: 3_000_000, reads: 400 })), "more");
const partial = await alderTombstone();
assert.equal(partial.status, "purging");
assert.ok(Object.values(partial.counts).reduce((sum, count) => sum + count, 0) >= 120, "four batches deleted rows");
assert.ok(await t.run((ctx) => ctx.db.get(A.society)), "the workspace row goes last");
assert.equal(await opens(ada, A.society), false, "and it stays locked meanwhile");
held.length = 0; // the held batch is lost
globalThis.setTimeout = realSetTimeout;
assert.equal((await t.mutation(internal.workspaceDeletion.purgeDue, {})).resumed, 0, "a purge that just made progress isn't restarted");
await t.run((ctx) => ctx.db.patch(deletionId, { lastProgressAtMs: 0 }));
assert.equal((await t.mutation(internal.workspaceDeletion.purgeDue, {})).resumed, 1, "the next cron run picks the stalled purge up");
const alder = await untilPurged(A.society);
const afterAlder = await snapshot();
assertGone(A, afterAlder, "Alder");
await assertBirchUntouched("after Alder");
assert.ok(afterAlder.has(people.shared), "the file Birch also claims stays");
assert.equal(alder.filesKeptShared, 1);
assert.equal(alder.purgeStartedBy, "schedule");
for (const identity of people.identities) assert.ok(afterAlder.has(identity), "sign-in identities stay");
assert.equal(await opens(ada, B.society), true, "Ada still opens Birch");
await assert.rejects(bea.query(api.society.list, {}), /membership not found/i, "Bea has no workspace left");
assert.deepEqual(await ada.query(api.workspaceDeletion.pending, {}), [], "nothing left to restore");
const totalCounted = Object.values(alder.counts).reduce((sum, count) => sum + count, 0);
assert.ok(totalCounted >= A.ids.size, `the tombstone counts every deleted row (${totalCounted} >= ${A.ids.size})`);
assert.equal(alder.counts.inventoryCountLines, 4);
assert.equal(alder.counts.meetingSourceText, 4);
assert.equal(alder.counts.grantSourceProfiles, 2, "the library profile under Alder's source went with it");
assert.equal(alder.externalObjectsDeleted, 2);
assert.ok(alder.purgedAtISO && alder.workspaceName === "Alder Society" && alder.requestedByName === "Ada");
assert.ok(!JSON.stringify(alder).includes("secret minutes"));
assert.equal((await t.run((ctx) => ctx.db.query("workspaceDeletionFiles").collect())).length, 0, "the file queue is empty");

// Outgoing calls: DELETEs of each purged workspace's own objects, nothing else.
assert.equal(requests.length, 4, `two objects per purged workspace: ${JSON.stringify(requests)}`);
for (const request of requests) {
  assert.equal(request.method, "DELETE");
  assert.ok(request.url.startsWith(`${RUSTFS}/societyer/societies/`), request.url);
  assert.ok(!request.url.includes("legacy-shared") && !request.url.includes(B.society) && !request.url.includes("sharepoint"), request.url);
}

const operatorView = await t.query(internal.workspaceDeletion.tombstones, {}) as Array<{ workspaceName: string; status: string }>;
assert.deepEqual(operatorView.map((row) => [row.workspaceName, row.status]).sort(), [["Alder Society", "purged"], ["Alder Society", "restored"], ["Cedar Test Workspace", "purged"]]);

console.log(`workspace deletion: ${plan.roots.length} root tables, ${[...plan.children.values()].flat().length} child relations, ${plan.keep.size} kept; `
  + `Cedar purged now (${Object.values(cedar.counts).reduce((s, c) => s + c, 0)} rows, ${cedar.filesDeleted} files), `
  + `Alder purged by the cron after an interruption (${totalCounted} rows, ${alder.filesDeleted} files, ${alder.filesKeptShared} shared kept); Birch unchanged`);
