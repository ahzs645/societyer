/**
 * "Start from a backup" end to end on convex-test.
 *
 * A source deployment's Owner makes the in-app backup ZIP (Data export → Export
 * ZIP: the real export functions, files, connections.json and sealed secrets).
 * On a destination that already holds DDC North, a signed-in person reads it
 * with the browser reader and creates a new workspace through the authorized
 * `workspaceImport:*` functions:
 *
 * - interrupted and resumed; files and every typed and string-held reference rewritten;
 * - another person can't read, write, finalize or cancel the run, and no call
 *   reaches DDC North (its rows and files stay byte for byte the same);
 * - a tampered row is forced into the new workspace or refused; foreign files
 *   and locators are dropped; extra rows, oversize batches and oversize files are refused;
 * - the uploader becomes Owner (bound to the backup's membership with their
 *   verified email; a new Owner membership for someone else); other people stay unbound;
 * - sealed secrets: wrong password and another export refused, "vault
 *   unavailable" reported without failing, then re-sealed with this vault's key;
 * - an aborted import removes everything it wrote; the CLI plans the same ZIP.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Id, TableNames } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { openVaultValue, sealVaultValue } from "../convex/secrets";
import { EXPORTABLE_TABLES } from "../shared/functions/exports";
import { CONNECTIONS_MANIFEST_FILE, EXTERNAL_FILES_MANIFEST_FILE, createExternalFilesCollector, type ConnectionsManifest } from "../shared/exportManifests";
import { SEALED_SECRETS_FILE, type SealSecretsResult } from "../shared/sealedSecrets";
import { BackupFormatError, readAppBackup, type BackupEntryReader } from "../shared/workspaceTransfer/appBackup";
import { tableValidators } from "../shared/workspaceTransfer/validators";
import { buildWorkspaceArchive, type ArchiveFile } from "../src/lib/workspaceArchive";
import { openZip, readZipEntryBytes } from "../src/lib/zipStream";
import {
  abortBackupImport, readBackupForImport, restoreBackupSecrets, runBackupImport, type BackupImportPreview, type BackupImportRun, type ImportClient,
} from "../src/lib/backupImport";

const issuer = "https://import-destination.convex.site";
Object.assign(process.env, {
  AUTH_MODE: "convex", VITE_AUTH_MODE: "convex", CONVEX_SITE_URL: issuer, SITE_URL: "https://app.import.example",
  BETTER_AUTH_SECRET: "workspace-import-test-secret-0000000000000000", SECRET_VAULT_ENCRYPTION_KEY: "source-vault-key-0123456789abcdef",
});
delete process.env.SOCIETYER_ENTRA_SSO_REQUIRED;
const PASSWORD = "correct horse battery staple";
const PAPERLESS_TOKEN = "pl-token-a1b2c3d4e5f6";
const now = "2026-11-01T00:00:00.000Z";

const modules = {
  "./_generated/api.js": () => import("../convex/_generated/api"),
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"),
  "./exports.js": () => import("../convex/exports"),
  "./exportsActions.js": () => import("../convex/exportsActions"),
  "./secrets.js": () => import("../convex/secrets"),
  "./society.js": () => import("../convex/society"),
  "./users.js": () => import("../convex/users"),
  "./invitations.js": () => import("../convex/invitations"),
  "./seedRecordTableMetadata.js": () => import("../convex/seedRecordTableMetadata"),
  "./workspaceTransfer.js": () => import("../convex/workspaceTransfer"),
  "./workspaceImport.js": () => import("../convex/workspaceImport"),
  "./workspaceImportActions.js": () => import("../convex/workspaceImportActions"),
};
type Backend = ReturnType<typeof convexTest>;
const tables = [...tableValidators(schema).keys()] as TableNames[];
const claims = (subject: string, email: string) => ({
  issuer, subject, tokenIdentifier: `${issuer}|${subject}`, email, emailVerified: true,
  "societyer_session.id": `session-${subject}`, "societyer_session.createdAt": Date.now() - 60_000,
});

// ---------------------------------------------------------------- source workspace
const src = convexTest(schema, modules);
const source = await src.run(async (ctx) => {
  const society = await ctx.db.insert("societies", { name: "First Form", isCharity: false, isMemberFunded: false, updatedAt: 1, publicSlug: "first-form", calendarFeedToken: "feed-secret" });
  const identity = await ctx.db.insert("externalIdentities", { issuer, subject: "src-ada", status: "Active", createdAtISO: now });
  const member = await ctx.db.insert("members", { societyId: society, firstName: "Ada", lastName: "Owner", membershipClass: "Voting", status: "Active", joinedAt: "2020-01-01", votingRights: true });
  const owner = await ctx.db.insert("users", { societyId: society, email: "ada@firstform.test", displayName: "Ada", role: "Owner", status: "Active",
    authIssuer: issuer, authSubject: "src-ada", authProvider: "convex", externalIdentityId: identity, memberId: member, createdAtISO: now, emailVerifiedAtISO: now });
  const viewer = await ctx.db.insert("users", { societyId: society, email: "bo@firstform.test", displayName: "Bo", role: "Viewer", status: "Active", createdAtISO: now });
  await ctx.db.insert("users", { societyId: society, email: "cy@firstform.test", displayName: "Cy", role: "Director", status: "Disabled", createdAtISO: now });
  const meeting = await ctx.db.insert("meetings", { societyId: society, type: "Board", title: "Board meeting", scheduledAt: "2026-10-01T18:00:00Z", electronic: true, status: "Held", attendeeIds: [member] });
  const minutes = await ctx.db.insert("minutes", { societyId: society, meetingId: meeting, heldAt: "2026-10-01T18:00:00Z", attendees: ["Ada"], absent: [],
    quorumMet: true, discussion: "Adopted the budget.", decisions: [], actionItems: [] });
  await ctx.db.patch(meeting, { minutesId: minutes });
  const file = await ctx.storage.store(new Blob(["%PDF minutes bytes"], { type: "application/pdf" }));
  await ctx.db.insert("storageOwnership", { storageId: file, societyId: society, createdAtISO: now });
  const document = await ctx.db.insert("documents", { societyId: society, title: "Minutes", category: "Minutes", createdAtISO: now, flaggedForDeletion: false, tags: ["board"],
    storageId: file, fileName: "minutes.pdf", mimeType: "application/pdf", meetingId: meeting });
  await ctx.db.insert("documentVersions", { societyId: society, documentId: document, version: 1, storageProvider: "convex", storageKey: file, fileName: "minutes.pdf", uploadedAtISO: now, isCurrent: true });
  await ctx.db.insert("documentVersions", { societyId: society, documentId: document, version: 0, storageProvider: "rustfs", storageKey: "documents/old-minutes.pdf", fileName: "old.pdf", uploadedAtISO: now, isCurrent: false });
  const vault = await ctx.db.insert("secretVaultItems", { societyId: society, name: "Paperless token", service: "Paperless", credentialType: "api_key", storageMode: "stored_encrypted",
    ...(await sealVaultValue(PAPERLESS_TOKEN)), status: "Active", sensitivity: "high", accessLevel: "restricted", createdAtISO: now, updatedAtISO: now });
  await ctx.db.insert("paperlessConnections", { societyId: society, status: "connected", mode: "server", baseUrl: "https://paperless.firstform.test", credentialVaultItemId: vault,
    autoCreateTags: true, autoUpload: false, connectedAtISO: now, demo: false });
  await ctx.db.insert("activity", { societyId: society, actor: "Ada", entityType: "meeting", entityId: meeting, subjectId: meeting, action: "approved",
    summary: `Approved ${JSON.stringify({ documentId: document, by: owner })}`, createdAtISO: now });
  for (let index = 0; index < 150; index++) {
    await ctx.db.insert("activity", { societyId: society, actor: "Ada", entityType: "meeting", entityId: meeting, action: "viewed", summary: `View ${index}`, createdAtISO: now });
  }
  const client = await ctx.db.insert("apiClients", { societyId: society, name: "Zapier", kind: "integration", status: "active", createdAtISO: now, updatedAtISO: now });
  await ctx.db.insert("apiTokens", { societyId: society, clientId: client, name: "t", tokenHash: "hash", tokenStart: "soc_", scopes: [], status: "active", createdAtISO: now });
  return { society, owner, viewer, member, meeting, minutes, document, file, vault };
});

/** The in-app export, as src/pages/Exports.tsx makes it. */
async function makeBackup(t: Backend, societyId: Id<"societies">, exportId: string): Promise<Uint8Array> {
  const owner = t.withIdentity(claims("src-ada", "ada@firstform.test"));
  const records: Record<string, Array<Record<string, unknown>>> = {};
  const external = createExternalFilesCollector();
  for (const table of EXPORTABLE_TABLES) {
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    do {
      const page = await owner.query(api.exports.exportTablePage, { societyId, table, paginationOpts: { cursor, numItems: 100 } }) as { page: Array<Record<string, unknown>>; isDone: boolean; continueCursor: string };
      rows.push(...page.page);
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor);
    if (rows.length) records[table] = rows;
    external.observe(table, rows);
  }
  const sealed = await owner.action(api.exportsActions.sealSecrets, { societyId, exportId, password: PASSWORD }) as SealSecretsResult;
  const connections = await owner.query(api.exports.connectionsManifest, { societyId, sealedVaultItemIds: sealed.sealedVaultItemIds }) as ConnectionsManifest;
  type Attachment = { id: string; documentId: string; storageProvider: string; storageKey?: string; storageId?: string; fileName?: string; mimeType?: string };
  const attachments: Attachment[] = [];
  for (const sourceName of ["documentVersions", "documents"] as const) {
    const page = await owner.query(api.exports.exportAttachmentPage, { societyId, source: sourceName, paginationOpts: { cursor: null, numItems: 100 } }) as { page: Attachment[] };
    attachments.push(...page.page);
  }
  const bundle = {
    kind: "societyer.workspaceExport", version: 2, generatedAtISO: now, society: records.societies[0],
    manifest: { societyId, societyName: "First Form", exportId, sealedSecretsIncluded: true, redactedFields: ["secretEncrypted", "tokenHash", "storageId"] },
    tables: records,
  };
  const archive = await buildWorkspaceArchive(bundle, async (add) => {
    for (const attachment of attachments) {
      const key = attachment.storageKey ?? attachment.storageId;
      const file: ArchiveFile = { fileName: attachment.fileName ?? "document", mimeType: attachment.mimeType, provider: attachment.storageProvider, storageKey: key,
        documentId: attachment.documentId, versionId: attachment.id, status: "included" };
      if (attachment.storageProvider !== "convex" || !key) { await add({ ...file, status: "unavailable", reason: "File download failed (403)." }); continue; }
      const bytes = await t.run(async (ctx) => (await ctx.storage.get(key as Id<"_storage">))?.arrayBuffer() ?? null);
      assert.ok(bytes, "the source file is readable");
      await add(file, new Blob([bytes], { type: attachment.mimeType ?? "" }));
    }
  }, undefined, {
    sidecars: async (files) => [
      { path: CONNECTIONS_MANIFEST_FILE, kind: connections.kind, value: connections },
      { path: EXTERNAL_FILES_MANIFEST_FILE, kind: "societyer.externalFilesManifest", value: external.build(files) },
      { path: SEALED_SECRETS_FILE, kind: sealed.sealed.format, value: sealed.sealed },
    ],
  });
  return new Uint8Array(await archive.blob.arrayBuffer());
}

const zipBytes = await makeBackup(src, source.society, "export-1");
const otherExportZip = await makeBackup(src, source.society, "export-2");
const backupFile = new File([zipBytes as BlobPart], "first-form-workspace.zip", { type: "application/zip" });
assert.ok(!Buffer.from(zipBytes).toString("latin1").includes(PAPERLESS_TOKEN), "the backup holds no plaintext secret");

// ---------------------------------------------------------------- reader and plan (browser module)
const preview = await readBackupForImport(backupFile);
const report = preview.plan.report;
assert.equal(report.ok, true, JSON.stringify(report.findings.filter((finding) => finding.severity === "blocking")));
assert.equal(report.sourceLayout, "app-backup");
assert.equal(report.sourceSocietyName, "First Form");
assert.equal(report.files.count, 1, "one saved file (the document and its current version share it)");
assert.equal(preview.sealed?.count, 1);
assert.equal(preview.plan.exportId, "export-1");
assert.ok(preview.plan.missingFiles.some((file) => file.fileName === "old.pdf"), "the unavailable version is listed");
assert.ok(report.findings.some((finding) => finding.code === "TABLE_NOT_IMPORTED" && finding.table === "apiTokens"), "credentials are not imported");
assert.ok(![...preview.plan.rows.values()].some((row) => row.table === "apiTokens" || row.table === "apiClients" || row.table === "invitations"));
const versionRows = [...preview.plan.rows.values()].filter((row) => row.table === "documentVersions");
assert.equal(versionRows.find((row) => row.doc.version === 0)?.doc.storageProvider, "unavailable", "a locator into a signing store is never kept");
assert.equal(versionRows.find((row) => row.doc.version === 1)?.doc.storageKey, source.file, "the original storage id is kept so string references rewrite");
assert.equal([...preview.plan.rows.values()].find((row) => row.table === "documents")?.doc.storageId, source.file, "the redacted storageId is restored from the inventory");
assert.deepEqual(preview.plan.people.map((person) => person.email).sort(), ["ada@firstform.test", "bo@firstform.test", "cy@firstform.test"]);

// Reader caps and tampering.
const zipEntries = await openZip(backupFile);
const zipReader = (overrides: Record<string, Uint8Array> = {}): BackupEntryReader => ({
  names: () => [...zipEntries.keys()],
  size: (name) => overrides[name]?.length ?? zipEntries.get(name)?.size,
  read: async (name) => overrides[name] ?? readZipEntryBytes(backupFile, zipEntries.get(name)!),
});
await assert.rejects(readAppBackup(zipReader(), { rows: 5 }), (error: unknown) => error instanceof BackupFormatError && /more than 5 records/.test(error.message), "a backup over the record cap is refused");
const tamperedRecords = new TextEncoder().encode((new TextDecoder().decode(await zipReader().read("workspace.json"))).replace("Adopted the budget.", "Adopted a different budget"));
await assert.rejects(readAppBackup(zipReader({ "workspace.json": tamperedRecords })), /checksum|size mismatch/, "changed records fail their checksum");

// ---------------------------------------------------------------- destination with DDC North
const dst = convexTest(schema, modules);
const ddc = await dst.run(async (ctx) => {
  const society = await ctx.db.insert("societies", { name: "DDC North", isCharity: true, isMemberFunded: false, updatedAt: 1, publicSlug: "ddc-north" });
  const identity = await ctx.db.insert("externalIdentities", { issuer, subject: "ddc-owner", status: "Active", createdAtISO: now });
  await ctx.db.insert("users", { societyId: society, email: "dee@ddc.test", displayName: "Dee", role: "Owner", status: "Active", authIssuer: issuer, authSubject: "ddc-owner",
    authProvider: "convex", externalIdentityId: identity, createdAtISO: now });
  const meeting = await ctx.db.insert("meetings", { societyId: society, type: "Board", title: "DDC board", scheduledAt: now, electronic: false, status: "Held", attendeeIds: [] });
  const file = await ctx.storage.store(new Blob(["ddc private bytes"]));
  await ctx.db.insert("storageOwnership", { storageId: file, societyId: society, createdAtISO: now });
  await ctx.db.insert("documents", { societyId: society, title: "DDC bylaws", category: "Bylaws", createdAtISO: now, flaggedForDeletion: false, tags: [], storageId: file });
  return { society, meeting, file };
});
async function snapshot(t: Backend): Promise<Map<string, string>> {
  const rows = new Map<string, string>();
  for (const table of tables) for (const row of await t.run((ctx) => ctx.db.query(table).collect())) rows.set(row._id, JSON.stringify(row));
  for (const file of await t.run((ctx) => ctx.db.system.query("_storage").collect())) rows.set(file._id, JSON.stringify(file));
  return rows;
}
const ddcBefore = await snapshot(dst);
const assertDdcUntouched = async (label: string) => {
  const after = await snapshot(dst);
  for (const [id, json] of ddcBefore) assert.equal(after.get(id), json, `${label}: existing row ${id} is unchanged`);
};

// Uploads go to the destination's storage, as an upload URL would.
globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  const body = init?.body as Uint8Array;
  const storageId = await dst.run((ctx) => ctx.storage.store(new Blob([body as BlobPart], { type: String((init?.headers as Record<string, string>)?.["Content-Type"] ?? "") })));
  return new Response(JSON.stringify({ storageId }), { status: 200 });
}) as typeof fetch;

function client(t: ReturnType<Backend["withIdentity"]>, failOn?: { name: string; call: number }): ImportClient {
  let calls = 0;
  return {
    query: (reference, args) => t.query(reference, args),
    mutation: async (reference: FunctionReference<"mutation">, args) => {
      if (failOn && getFunctionName(reference).endsWith(`:${failOn.name}`) && ++calls === failOn.call) throw new Error("Simulated network failure.");
      return t.mutation(reference, args);
    },
    action: (reference, args) => t.action(reference, args),
  };
}
const ada = dst.withIdentity(claims("ba-ada", "ada@firstform.test"));
const mallory = dst.withIdentity(claims("ba-mallory", "mallory@evil.test"));
const dee = dst.withIdentity(claims("ddc-owner", "dee@ddc.test"));
type Summary = BackupImportRun & { verified: boolean };

// ---------------------------------------------------------------- interrupted import
await assert.rejects(runBackupImport(client(ada, { name: "rewriteBatch", call: 1 }), preview, { workspaceName: "First Form (restored)" }), /Simulated network failure/);
const [partial] = await ada.query(api.workspaceImport.mine, {}) as Summary[];
assert.equal(partial.status, "applying");
assert.ok(partial.societyId && partial.insertedRows === partial.plannedRows && partial.uploadedFiles === 1, "rows and files are in; linking was interrupted");
const runId = partial.runId as Id<"workspaceTransferRuns">;
const newSociety = partial.societyId as Id<"societies">;
const quarantined = await dst.run((ctx) => ctx.db.get(newSociety));
assert.ok(quarantined?.transferQuarantinedAtISO, "the importing workspace is quarantined");
assert.equal(quarantined?.publicSlug, undefined, "its public slug is held back");
assert.equal(quarantined?.calendarFeedToken, undefined);
assert.equal((await dst.run((ctx) => ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect())).filter((row) => row.authSubject).length, 0,
  "nobody can open the importing workspace");
await assert.rejects(ada.query(api.society.getById, { id: newSociety }), /./, "not even its uploader, before finalize");

// Another person can't see or touch the run; nobody can reach DDC through it.
assert.deepEqual(await mallory.query(api.workspaceImport.mine, {}), []);
for (const [name, call] of [
  ["status", () => mallory.query(api.workspaceImport.status, { runId })],
  ["idMapPage", () => mallory.query(api.workspaceImport.idMapPage, { runId, cursor: null })],
  ["insertBatch", () => mallory.mutation(api.workspaceImport.insertBatch, { runId, items: [] })],
  ["rewriteBatch", () => mallory.mutation(api.workspaceImport.rewriteBatch, { runId, items: [] })],
  ["generateUploadUrl", () => mallory.mutation(api.workspaceImport.generateUploadUrl, { runId })],
  ["verifyPage", () => mallory.mutation(api.workspaceImport.verifyPage, { runId, restart: true })],
  ["finalize", () => mallory.mutation(api.workspaceImport.finalize, { runId })],
  ["abort", () => mallory.mutation(api.workspaceImport.abort, { runId })],
  ["restoreSecrets", () => mallory.action(api.workspaceImportActions.restoreSecrets, { runId, sealed: preview.sealed, password: PASSWORD })],
] as const) await assert.rejects(call(), /not found/, `another person can't call ${name} on the run`);
assert.deepEqual(await dst.query(api.workspaceImport.mine, {}), [], "a signed-out caller sees no imports");
await assert.rejects(dst.query(api.workspaceImport.status, { runId }), /Authentication|Sign in/i, "and can't read a run");
await assert.rejects(dst.mutation(api.workspaceImport.start, { sourceSocietyId: "x", sourceName: "x", planDigest: "a".repeat(64), exportDigest: "a".repeat(64), schemaDigest: "x",
  plannedRows: 1, plannedFiles: 0, plannedFileBytes: 0, sealedSecrets: 0, society: {} }), /Sign in|verified|user account/i, "or start one");

// Tampered rows: societyId forced, references outside the run refused, foreign files dropped.
const memberRow = await dst.run(async (ctx) => (await ctx.db.query("members").withIndex("by_society", (q) => q.eq("societyId", newSociety)).first())!);
const sourceMemberId = (await ada.query(api.workspaceImport.idMapPage, { runId, cursor: null }) as { page: Array<{ sourceId: string; destId: string }> }).page.find((row) => row.destId === memberRow._id)!.sourceId;
const { _id: _memberId, _creationTime: _memberTime, ...memberDoc } = memberRow;
await ada.mutation(api.workspaceImport.rewriteBatch, { runId, items: [{ table: "members", sourceId: sourceMemberId, doc: { ...memberDoc, societyId: ddc.society } }] });
assert.equal((await dst.run((ctx) => ctx.db.get(memberRow._id)))?.societyId, newSociety, "a row claiming DDC's id is forced into the new workspace");
const minutesRow = await dst.run(async (ctx) => (await ctx.db.query("minutes").withIndex("by_society", (q) => q.eq("societyId", newSociety)).first())!);
const { _id: _minutesId, _creationTime: _minutesTime, ...minutesDoc } = minutesRow;
await assert.rejects(ada.mutation(api.workspaceImport.rewriteBatch, { runId, items: [{ table: "minutes", sourceId: source.minutes, doc: { ...minutesDoc, meetingId: ddc.meeting } }] }),
  /references a meetings row this transfer did not write/, "a reference into DDC is refused");
const versionRow = await dst.run(async (ctx) => (await ctx.db.query("documentVersions").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect()).find((row) => row.version === 0)!);
const versionSource = (await ada.query(api.workspaceImport.idMapPage, { runId, cursor: null }) as { page: Array<{ sourceId: string; destId: string }> }).page.find((row) => row.destId === versionRow._id)!.sourceId;
const { _id: _versionId, _creationTime: _versionTime, ...versionDoc } = versionRow;
await ada.mutation(api.workspaceImport.rewriteBatch, { runId, items: [{ table: "documentVersions", sourceId: versionSource,
  doc: { ...versionDoc, storageProvider: "convex", storageKey: ddc.file, changeNote: `copy of ${ddc.file}` } }] });
const forgedVersion = await dst.run((ctx) => ctx.db.get(versionRow._id));
assert.equal(forgedVersion?.storageProvider, "unavailable", "a version can't point at another workspace's file");
assert.equal(forgedVersion?.storageKey, "");
assert.ok(!forgedVersion?.changeNote?.includes(ddc.file), "another workspace's file id held in text is removed");
await ada.mutation(api.workspaceImport.rewriteBatch, { runId, items: [{ table: "documentVersions", sourceId: versionSource, doc: { ...versionDoc, storageProvider: "rustfs", storageKey: "ddc/secret.pdf" } }] });
assert.equal((await dst.run((ctx) => ctx.db.get(versionRow._id)))?.storageProvider, "unavailable", "a provider locator is never accepted");
await assert.rejects(ada.mutation(api.workspaceImport.insertBatch, { runId, items: [{ table: "apiTokens", sourceId: "x", doc: {} }] }), /doesn't bring in apiTokens|not copied/);
await assert.rejects(ada.mutation(api.workspaceImport.insertBatch, { runId, items: [{ table: "users", sourceId: "extra-user",
  doc: { societyId: ddc.society, email: "x@y.test", displayName: "X", role: "Owner", status: "Active", createdAtISO: now } }] }), /more records than its backup holds/, "rows beyond the plan are refused");
await assert.rejects(ada.mutation(api.workspaceImport.insertBatch, { runId, items: Array.from({ length: 101 }, (_, index) => ({ table: "activity", sourceId: `a${index}`, doc: {} })) }), /at most 100/);
await assert.rejects(ada.mutation(api.workspaceImport.recordFile, { runId, sourceId: "ddc-file", destStorageId: ddc.file, sha256: "0".repeat(64), size: 17 }), /already claimed|already uploaded|every file/i,
  "DDC's file can't be claimed by the import");
await assert.rejects(ada.mutation(api.workspaceImport.finalize, { runId }), /Upload and check/, "an unfinished import can't be opened");
await assertDdcUntouched("after tampering");

// Resume: the same backup continues the same run.
const done = await runBackupImport(client(ada), preview, { workspaceName: "First Form (restored)" });
assert.equal(done.runId, runId, "choosing the same backup resumes its run");
assert.equal(done.societyId, newSociety);
assert.equal(done.ownerMembership, "imported", "the backup's membership with the uploader's verified email becomes the Owner");
await assertDdcUntouched("after import");

const result = await dst.run(async (ctx) => ({
  society: await ctx.db.get(newSociety),
  users: await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  meetings: await ctx.db.query("meetings").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  minutes: await ctx.db.query("minutes").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  members: await ctx.db.query("members").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  documents: await ctx.db.query("documents").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  versions: await ctx.db.query("documentVersions").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  vault: await ctx.db.query("secretVaultItems").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  paperless: await ctx.db.query("paperlessConnections").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  activity: await ctx.db.query("activity").withIndex("by_society", (q) => q.eq("societyId", newSociety)).collect(),
  claims: await ctx.db.query("storageOwnership").collect(),
  tokens: await ctx.db.query("apiTokens").collect(),
}));
assert.equal(result.society?.name, "First Form (restored)");
assert.equal(result.society?.transferQuarantinedAtISO, undefined, "finalize opens the workspace");
assert.equal(result.society?.publicSlug, "first-form", "a free public slug comes back");
const adaRow = result.users.find((row) => row.email === "ada@firstform.test")!;
assert.deepEqual([adaRow.role, adaRow.status, adaRow.authSubject, adaRow.authIssuer], ["Owner", "Active", "ba-ada", issuer]);
for (const email of ["bo@firstform.test", "cy@firstform.test"]) {
  const row = result.users.find((user) => user.email === email)!;
  assert.equal(row.authSubject ?? row.authIssuer ?? row.externalIdentityId, undefined, `${email} has no login`);
}
assert.equal(result.users.find((row) => row.email === "cy@firstform.test")?.status, "Disabled");
assert.equal(result.users.length, 3, "no extra membership");
const [meeting] = result.meetings;
assert.ok(result.minutes[0] && meeting.minutesId === result.minutes[0]._id, "the meeting→minutes reference is rewritten");
assert.deepEqual(meeting.attendeeIds, [result.members[0]._id], "string-held member ids are rewritten");
const doc = result.documents[0];
assert.equal(doc.meetingId, meeting._id);
assert.ok(doc.storageId && doc.storageId !== source.file);
assert.equal(await dst.run(async (ctx) => (await ctx.storage.get(doc.storageId!))?.text()), "%PDF minutes bytes", "the file came across byte for byte");
assert.deepEqual(result.claims.filter((claim) => claim.societyId === newSociety).map((claim) => claim.storageId), [doc.storageId], "the file is claimed by the new workspace");
assert.equal(result.versions.find((row) => row.version === 1)?.storageKey, doc.storageId, "the version's string-held storage id is rewritten");
const approved = result.activity.find((row) => row.action === "approved")!;
assert.equal(approved.entityId, meeting._id);
assert.ok(approved.summary.includes(doc._id) && approved.summary.includes(adaRow._id) && !approved.summary.includes(source.document), "ids inside text are rewritten");
assert.ok(result.activity.some((row) => row.action === "created-from-backup"));
assert.equal(result.vault[0].secretEncrypted, undefined, "no ciphertext from the backup");
assert.equal(result.vault[0].status, "NeedsReview");
assert.equal(result.paperless[0].credentialVaultItemId, result.vault[0]._id, "the connection points at the imported vault row");
assert.equal(result.tokens.length, 0);
const reachable = async (who: ReturnType<Backend["withIdentity"]>, id: Id<"societies">) => {
  try { return (await who.query(api.society.getById, { id }))._id === id; } catch { return false; }
};
assert.equal(await reachable(ada, newSociety), true, "the uploader opens the new workspace");
assert.equal(await reachable(ada, ddc.society), false, "and not DDC");
assert.equal(await reachable(mallory, newSociety), false);
assert.equal(await reachable(dee, ddc.society), true, "DDC keeps working");

// A finalized run is immutable.
await assert.rejects(ada.mutation(api.workspaceImport.insertBatch, { runId, items: [] }), /already open/);
await assert.rejects(ada.mutation(api.workspaceImport.abort, { runId }), /already open/);
assert.deepEqual(await ada.mutation(api.workspaceImport.finalize, { runId }), { societyId: newSociety, ownerMembership: "imported" }, "finalize again just answers");
const people = await ada.query(api.workspaceImport.people, { runId }) as Array<{ email: string; invited: boolean }>;
assert.deepEqual(people.map((person) => person.email).sort(), ["bo@firstform.test", "cy@firstform.test"], "the invite checklist lists the people without a login");

// ---------------------------------------------------------------- sealed secrets
const otherPreview = await readBackupForImport(new File([otherExportZip as BlobPart], "other.zip"));
await assert.rejects(restoreBackupSecrets(client(ada), runId, preview.sealed!, "not the backup password"), /password is wrong/);
await assert.rejects(restoreBackupSecrets(client(ada), runId, otherPreview.sealed!, PASSWORD), /different export/, "a sealed file from another export is refused");
const sourceKey = process.env.SECRET_VAULT_ENCRYPTION_KEY;
delete process.env.SECRET_VAULT_ENCRYPTION_KEY;
const noVault = await restoreBackupSecrets(client(ada), runId, preview.sealed!, PASSWORD);
assert.deepEqual(noVault, { status: "vault-unavailable", sealed: 1 }, "no vault key: reported, not a failure");
assert.equal((await dst.run((ctx) => ctx.db.get(result.vault[0]._id)))?.secretEncrypted, undefined);
process.env.SECRET_VAULT_ENCRYPTION_KEY = "destination-vault-key-fedcba9876543210";
const restored = await restoreBackupSecrets(client(ada), runId, preview.sealed!, PASSWORD);
assert.equal(restored.status, "restored");
assert.ok(restored.status === "restored" && restored.restored === 1 && restored.connectionsReady === 1, JSON.stringify(restored));
const vaultAfter = await dst.run((ctx) => ctx.db.get(result.vault[0]._id));
assert.equal(vaultAfter?.status, "Active");
assert.equal(await openVaultValue(vaultAfter!.secretEncrypted!), PAPERLESS_TOKEN, "re-sealed with this deployment's key");
assert.ok(!JSON.stringify(restored).includes(PAPERLESS_TOKEN), "no value is returned");
process.env.SECRET_VAULT_ENCRYPTION_KEY = sourceKey;

// ---------------------------------------------------------------- someone else, a new Owner; then an aborted import
const zed = dst.withIdentity(claims("ba-zed", "zed@elsewhere.test"));
const zedDone = await runBackupImport(client(zed), preview, {});
assert.equal(zedDone.ownerMembership, "new", "without a matching email the uploader gets a new Owner membership");
const zedUsers = await dst.run((ctx) => ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", zedDone.societyId as Id<"societies">)).collect());
assert.deepEqual(zedUsers.filter((row) => row.authSubject).map((row) => [row.email, row.role]), [["zed@elsewhere.test", "Owner"]]);
assert.equal((await dst.run((ctx) => ctx.db.get(zedDone.societyId as Id<"societies">)))?.publicSlug, undefined, "a public slug already in use is dropped");
assert.equal(zedDone.publicSlugDropped, "first-form");

const beforeAbort = await snapshot(dst);
await assert.rejects(runBackupImport(client(ada, { name: "insertBatch", call: 2 }), preview, {}), /Simulated network failure/);
const aborting = (await ada.query(api.workspaceImport.mine, {}) as Summary[]).find((run) => run.status === "applying")!;
assert.ok(aborting && aborting.runId !== runId && aborting.uploadedFiles === 1);
await abortBackupImport(client(ada), aborting.runId);
const afterAbort = await snapshot(dst);
for (const id of afterAbort.keys()) {
  if (beforeAbort.has(id)) continue;
  const row = JSON.parse(afterAbort.get(id)!) as { _id: string; status?: string; origin?: string };
  assert.ok(row._id === aborting.runId && row.status === "aborted", `abort left ${id} behind`);
}
for (const [id, json] of beforeAbort) assert.equal(afterAbort.get(id), json, `abort touched ${id}`);
assert.ok(!(await ada.query(api.workspaceImport.mine, {}) as Summary[]).some((run) => run.runId === aborting.runId), "an aborted import drops off the list");

// Oversize: files beyond what the import planned are refused and deleted.
const tiny: BackupImportPreview = { ...preview, plan: { ...preview.plan, report: { ...report, planDigest: "f".repeat(64), files: { count: 1, bytes: 4 } } } };
await assert.rejects(runBackupImport(client(ada), tiny, {}), /larger than its backup said/);
const tinyRun = (await ada.query(api.workspaceImport.mine, {}) as Summary[]).find((run) => run.planDigest === "f".repeat(64))!;
assert.equal(tinyRun.uploadedFiles, 0);
await abortBackupImport(client(ada), tinyRun.runId);
await assert.rejects(ada.mutation(api.workspaceImport.start, {
  sourceSocietyId: source.society, sourceName: "Huge", planDigest: "e".repeat(64), exportDigest: report.exportDigest, schemaDigest: report.schemaDigest,
  plannedRows: 300_000, plannedFiles: 0, plannedFileBytes: 0, sealedSecrets: 0, society: { name: "Huge", isCharity: false, isMemberFunded: false, updatedAt: 1 },
}), /more records than an import accepts/);
await assertDdcUntouched("at the end");

// ---------------------------------------------------------------- the CLI reads the same ZIP
const dir = mkdtempSync(join(tmpdir(), "workspace-import-"));
const zipPath = join(dir, "first-form.zip");
writeFileSync(zipPath, zipBytes);
const cli = spawnSync("./node_modules/.bin/tsx", ["scripts/workspace-transfer.ts", "plan", "--export", zipPath], { encoding: "utf8" });
assert.equal(cli.status, 0, cli.stdout + cli.stderr);
assert.match(cli.stdout, /First Form/);
assert.match(cli.stdout, /Plan OK/);
rmSync(dir, { recursive: true, force: true });

console.log(`workspace import: ${report.rows} rows and ${report.files.count} file from an in-app backup into a new workspace (resumed, tamper-checked, owner bound, secrets restored); another uploader got a new Owner; an aborted import left nothing; the CLI plans the same ZIP`);
