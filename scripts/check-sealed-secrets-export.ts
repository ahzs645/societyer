/**
 * Backup ZIP as a complete, safe backup: password-sealed secrets, the
 * connections and external-files manifests, and the operator restore.
 *
 * - shared/sealedSecrets.ts: round trip, wrong password, changed binding (AAD),
 *   too few PBKDF2 iterations.
 * - exportsActions:sealSecrets on convex-test: Owner only (Admin, Director
 *   refused), each value recorded as revealed, no plaintext in what returns,
 *   in the exported records or in the ZIP.
 * - exports:connectionsManifest and the external-files collector: no secret
 *   field or value, deployment credentials by name only.
 * - The ZIP's sidecars are checksummed and read back; the transfer CLI reads the
 *   sealed file straight from the in-app ZIP.
 * - workspaceTransfer:restoreSecrets re-seals with the destination's vault key,
 *   sets the vault row Active and puts the AI setting's status back.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { openVaultValue, sealVaultValue } from "../convex/secrets";
import {
  SEALED_SECRETS_FILE, SEALED_SECRETS_MIN_ITERATIONS, checkSealedSecretsPassword, openSealedSecrets, openSecretsFile, parseSealedSecretsFile, sealSecretsPayload, secretsFileNeedsPassword,
  type SealSecretsResult, type SealedSecretsFile, type SealedSecretsPayload,
} from "../shared/sealedSecrets";
import {
  CONNECTIONS_MANIFEST_FILE, EXTERNAL_FILES_MANIFEST_FILE, FORBIDDEN_MANIFEST_KEYS, collectKeys, createExternalFilesCollector,
  type ConnectionsManifest,
} from "../shared/exportManifests";
import { actionPermission } from "../shared/functions/actionPolicy";
import { hasPermission } from "../shared/functions/permissions";
import { buildWorkspaceArchive, readWorkspaceArchiveFile } from "../src/lib/workspaceArchive";
import { readSealedSecretsFile, restoreSealedSecrets, type TransferDestination } from "./lib/workspaceTransfer";

const PASSWORD = "correct horse battery staple";
const SECRETS = {
  paperless: "pl-token-7f3a9c1e5b",
  wave: "wave-token-2d8e4b6a0c",
  openai: "sk-openai-9b1c3e5d7f",
  registry: "registry-key-4a6c8e0b2d",
};
const ENV_TOKEN = "env-paperless-token-5e7c9a1b3d";
const KEY_HASHES = ["worker-key-hash-8c0e2a4b6d", "publisher-key-hash-1f3b5d7e9a", "api-token-hash-0d2f4b6c8e", "grants-key-hash-2e4f6a8c0b"];
const issuer = "https://sealed-secrets.test";
Object.assign(process.env, { AUTH_MODE: "better-auth", VITE_AUTH_MODE: "better-auth", BETTER_AUTH_BASE_URL: issuer, PAPERLESS_NGX_TOKEN: ENV_TOKEN });
delete process.env.SECRET_VAULT_ENCRYPTION_KEY;
delete process.env.API_SECRET_ENCRYPTION_KEY;

const noSecretIn = (label: string, text: string) => {
  for (const value of [...Object.values(SECRETS), ENV_TOKEN, ...KEY_HASHES, PASSWORD]) assert.ok(!text.includes(value), `${label} must not contain a secret value`);
};
const noForbiddenKeys = (label: string, value: unknown) => {
  const keys = collectKeys(value);
  for (const key of FORBIDDEN_MANIFEST_KEYS) assert.ok(!keys.has(key), `${label} must not have a "${key}" field`);
};

// ---------------------------------------------------------------- sealed format
const payload: SealedSecretsPayload = {
  kind: "societyer.sealedSecretsPayload", version: 1, sourceSocietyId: "society_1", exportId: "export-1", sealedAtISO: "2026-12-01T00:00:00.000Z",
  items: [{ vaultItemId: "vault_1", name: "Registry key", service: "Registry", credentialType: "registry_key", value: SECRETS.registry, usedBy: [] }],
};
const file = await sealSecretsPayload(payload, PASSWORD);
assert.equal(file.format, "societyer-sealed-secrets");
assert.equal(file.version, 1);
assert.ok(file.kdf.iterations >= 600_000, "PBKDF2 runs at least 600,000 iterations");
assert.equal(atob(file.kdf.salt).length, 16);
assert.equal(atob(file.cipher.iv).length, 12);
noSecretIn("sealed file", JSON.stringify(file));
const opened = await openSealedSecrets(JSON.parse(JSON.stringify(file)), PASSWORD, { sourceSocietyId: "society_1", exportId: "export-1" });
assert.equal(opened.items[0].value, SECRETS.registry, "round trip");
assert.deepEqual(await checkSealedSecretsPassword(file, PASSWORD), { count: 1, items: [{ name: "Registry key", service: "Registry", credentialType: "registry_key", usedBy: 0 }] });
noSecretIn("password check", JSON.stringify(await checkSealedSecretsPassword(file, PASSWORD)));
await assert.rejects(openSealedSecrets(file, "wrong password entirely"), /password is wrong/, "a wrong password fails");
await assert.rejects(openSealedSecrets({ ...file, binding: { ...file.binding, exportId: "export-2" } }, PASSWORD), /password is wrong|changed/, "a changed export id fails the AAD");
await assert.rejects(openSealedSecrets({ ...file, binding: { ...file.binding, sourceSocietyId: "society_2" } }, PASSWORD), /password is wrong|changed/, "a changed workspace id fails the AAD");
await assert.rejects(openSealedSecrets(file, PASSWORD, { sourceSocietyId: "society_2" }), /different workspace/);
await assert.rejects(openSealedSecrets({ ...file, count: 2 }, PASSWORD), /header/, "a changed count is caught");
assert.throws(() => parseSealedSecretsFile({ ...file, kdf: { ...file.kdf, iterations: SEALED_SECRETS_MIN_ITERATIONS - 1 } }), /key derivation/);
await assert.rejects(sealSecretsPayload(payload, "short"), /at least 12/);
await assert.rejects(sealSecretsPayload(payload, PASSWORD, { iterations: 1000 }), /iterations/);

// ---------------------------------------------------------------- without a password (the Owner's choice)
const openFile = openSecretsFile(payload);
assert.equal(secretsFileNeedsPassword(openFile), false);
assert.equal(secretsFileNeedsPassword(file), true);
const reparsed = parseSealedSecretsFile(JSON.parse(JSON.stringify(openFile)));
assert.equal(reparsed.protection, "none");
assert.equal((await openSealedSecrets(reparsed, "", { sourceSocietyId: "society_1", exportId: "export-1" })).items[0].value, SECRETS.registry, "opens without a password");
assert.equal((await checkSealedSecretsPassword(reparsed, "")).count, 1);
await assert.rejects(openSealedSecrets(reparsed, "", { exportId: "export-2" }), /different export/, "still bound to its export");
assert.throws(() => parseSealedSecretsFile({ ...openFile, count: 2 }), /header/, "a changed count is caught");
assert.throws(() => parseSealedSecretsFile({ ...openFile, protection: "rot13" }), /unsupported/);

// ---------------------------------------------------------------- policy
assert.equal(actionPermission("exportsActions:sealSecrets", "action"), "settings:manage");
assert.deepEqual(["Owner", "Admin", "Director", "Member", "Viewer"].filter((role) => hasPermission(role, "settings:manage")), ["Owner"], "only Owners hold the permission");

// ---------------------------------------------------------------- source deployment
const modules = {
  "./_generated/api.js": () => import("../convex/_generated/api.js"),
  "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./authorization.js": () => import("../convex/authorization"),
  "./exports.js": () => import("../convex/exports"),
  "./exportsActions.js": () => import("../convex/exportsActions"),
  "./secrets.js": () => import("../convex/secrets"),
  "./users.js": () => import("../convex/users"),
  "./workspaceTransfer.js": () => import("../convex/workspaceTransfer"),
};
const src = convexTest(schema, modules);
const now = new Date().toISOString();
const credentialFieldSupported = (table: "paperlessConnections" | "financialConnections") =>
  JSON.stringify(schema.tables[table].validator.json).includes("credentialVaultItemId");
const fixture = await src.run(async (ctx) => {
  const societyId = await ctx.db.insert("societies", { name: "Sealed Society", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const users: Record<string, Id<"users">> = {};
  for (const role of ["Owner", "Admin", "Director"]) {
    users[role] = await ctx.db.insert("users", { societyId, email: `${role}@sealed.test`, displayName: role, role, status: "Active", authIssuer: issuer, authSubject: role, createdAtISO: now });
  }
  const vault = async (name: string, value: string, service: string) => ctx.db.insert("secretVaultItems", {
    societyId, name, service, credentialType: "api_key", storageMode: "stored_encrypted", ...(await sealVaultValue(value)),
    revealPolicy: name === "Registry key" ? "owner_only" : "owner_admin", status: "Active", sensitivity: "high", accessLevel: "restricted", createdAtISO: now, updatedAtISO: now,
  });
  const vaultIds = {
    paperless: await vault("Paperless token", SECRETS.paperless, "Paperless"),
    wave: await vault("Wave token", SECRETS.wave, "Wave"),
    openai: await vault("OpenAI key", SECRETS.openai, "OpenAI"),
    registry: await vault("Registry key", SECRETS.registry, "Registry"),
  };
  await ctx.db.insert("secretVaultItems", { societyId, name: "Bank login", service: "Bank", credentialType: "password", storageMode: "external_reference",
    externalLocation: "Treasurer's password manager", status: "Active", sensitivity: "high", accessLevel: "restricted", createdAtISO: now, updatedAtISO: now });
  const paperless = { societyId, status: "connected", baseUrl: "https://paperless.example.org", autoCreateTags: true, autoUpload: false, tagPrefix: "soc", connectedAtISO: now, demo: false };
  const paperlessId = credentialFieldSupported("paperlessConnections")
    ? await ctx.db.insert("paperlessConnections", { ...paperless, credentialVaultItemId: vaultIds.paperless, mode: "server" } as typeof paperless)
    : await ctx.db.insert("paperlessConnections", paperless);
  await ctx.db.insert("paperlessConnections", { ...paperless, baseUrl: "https://env-paperless.example.org" });
  const wave = { societyId, provider: "wave", status: "connected", externalBusinessId: "QnVzaW5lc3M6MQ==", syncMode: "public_api", accountLabel: "Wave", connectedAtISO: now, demo: false };
  if (credentialFieldSupported("financialConnections")) await ctx.db.insert("financialConnections", { ...wave, credentialVaultItemId: vaultIds.wave } as typeof wave);
  else await ctx.db.insert("financialConnections", wave);
  const aiSettingId = await ctx.db.insert("aiProviderSettings", { societyId, scope: "workspace", provider: "openai", label: "OpenAI", status: "active", modelId: "gpt-4.1-mini",
    secretVaultItemId: vaultIds.openai, createdAtISO: now, updatedAtISO: now });
  await ctx.db.insert("meetingTranscriptionConnections", { societyId, name: "Office GPU", keyHash: KEY_HASHES[0], enabled: true,
    settings: { model: "large-v3", language: "en", device: "cuda", batchSize: 8, diarize: true }, createdBy: users.Owner, updatedAt: 1 });
  await ctx.db.insert("procurementPublisherConnections", { societyId, keyHash: KEY_HASHES[1], createdBy: users.Owner, createdAt: 1, updatedAt: 1, enabled: true });
  await ctx.db.insert("grantPublisherConnections", { societyId, keyHash: KEY_HASHES[3], createdBy: users.Owner, createdAt: 1, updatedAt: 1, enabled: true, sourceIds: ["cihr"] });
  const clientId = await ctx.db.insert("apiClients", { societyId, name: "Zapier", kind: "integration", status: "active", createdAtISO: now, updatedAtISO: now });
  await ctx.db.insert("apiTokens", { societyId, clientId, name: "zap", tokenHash: KEY_HASHES[2], tokenStart: "soc_live", scopes: ["members:read"], status: "active", createdAtISO: now });
  await ctx.db.insert("webhookSubscriptions", { societyId, name: "Hook", targetUrl: "https://hooks.example.com/catch/123/secret-path", eventTypes: ["member.created"],
    secretEncrypted: "v1.cipher.text", status: "active", createdAtISO: now, updatedAtISO: now });
  return { societyId, users, vaultIds, paperlessId, aiSettingId };
});
const actor = (role: string) => src.withIdentity({ issuer, subject: role });
const sealArgs = { societyId: fixture.societyId, exportId: "export-abc", password: PASSWORD };

for (const role of ["Admin", "Director"]) {
  await assert.rejects(actor(role).action(api.exportsActions.sealSecrets, sealArgs), /settings:manage/, `${role} may not export passwords and tokens`);
}
await assert.rejects(src.action(api.exportsActions.sealSecrets, sealArgs), /Authentication|sign/i, "a signed-out caller is refused");
await assert.rejects(actor("Owner").action(api.exportsActions.sealSecrets, { ...sealArgs, password: "too short" }), /12 characters/);
const untouched = await src.run((ctx) => ctx.db.get(fixture.vaultIds.registry));
assert.equal(untouched?.secretLastRevealedAtISO, undefined, "a refused export reveals nothing");

const sealedResult = await actor("Owner").action(api.exportsActions.sealSecrets, sealArgs) as SealSecretsResult;
noSecretIn("seal action result", JSON.stringify(sealedResult));
assert.equal(sealedResult.sealed.count, 4, "every stored value, owner_only included; the external reference has none");
assert.deepEqual(new Set(sealedResult.sealedVaultItemIds), new Set(Object.values(fixture.vaultIds)));
const sourceOpened = await openSealedSecrets(sealedResult.sealed, PASSWORD, { sourceSocietyId: fixture.societyId, exportId: "export-abc" });
assert.deepEqual(Object.fromEntries(sourceOpened.items.map((item) => [item.name, item.value])),
  { "Paperless token": SECRETS.paperless, "Wave token": SECRETS.wave, "OpenAI key": SECRETS.openai, "Registry key": SECRETS.registry });
assert.deepEqual(sourceOpened.items.find((item) => item.name === "OpenAI key")?.usedBy, [{ table: "aiProviderSettings", id: fixture.aiSettingId, status: "active" }]);
const audit = await src.run(async (ctx) => ({
  vault: await ctx.db.query("secretVaultItems").withIndex("by_society", (q) => q.eq("societyId", fixture.societyId)).collect(),
  activity: await ctx.db.query("activity").withIndex("by_society", (q) => q.eq("societyId", fixture.societyId)).collect(),
}));
for (const row of audit.vault.filter((item) => item.secretEncrypted)) {
  assert.ok(row.secretLastRevealedAtISO, `${row.name} is recorded as revealed`);
  assert.equal(row.secretLastRevealedByUserId, fixture.users.Owner);
}
assert.equal(audit.activity.filter((entry) => entry.action === "exported" && entry.summary.includes("export-abc")).length, 4, "one activity entry per sealed value");
noSecretIn("activity", JSON.stringify(audit.activity));

// The exported records keep vault values redacted; nothing in them is plaintext.
const vaultPage = await actor("Owner").query(api.exports.exportTablePage, { societyId: fixture.societyId, table: "secretVaultItems", paginationOpts: { cursor: null, numItems: 100 } });
assert.ok(vaultPage.page.every((row: { secretEncrypted?: string }) => row.secretEncrypted === undefined || row.secretEncrypted === "[redacted]"));
noSecretIn("exported vault records", JSON.stringify(vaultPage));

// ---------------------------------------------------------------- connections manifest
await assert.rejects(src.query(api.exports.connectionsManifest, { societyId: fixture.societyId }), /Authentication|sign/i);
const connections = await actor("Owner").query(api.exports.connectionsManifest, { societyId: fixture.societyId, sealedVaultItemIds: sealedResult.sealedVaultItemIds }) as ConnectionsManifest;
noSecretIn("connections.json", JSON.stringify(connections));
noForbiddenKeys("connections.json", connections);
const entries = connections.workspaces[0].connections;
const byTable = (table: string) => entries.filter((entry) => entry.table === table);
assert.equal(byTable("paperlessConnections").length, 2);
const envPaperless = byTable("paperlessConnections").find((entry) => entry.settings.baseUrl === "https://env-paperless.example.org/")!;
assert.deepEqual(envPaperless.credential, { kind: "deployment-env", provider: "paperless", envNames: ["PAPERLESS_NGX_URL", "PAPERLESS_NGX_TOKEN"] });
assert.match(envPaperless.reconnect, /PAPERLESS_NGX_TOKEN/);
assert.equal(envPaperless.needsReentry, true);
if (credentialFieldSupported("paperlessConnections")) {
  const vaulted = byTable("paperlessConnections").find((entry) => entry.id === fixture.paperlessId)!;
  assert.equal(vaulted.credential.kind, "vault");
  assert.equal(vaulted.needsReentry, false, "a sealed token needs no re-entry");
}
const ai = byTable("aiProviderSettings")[0];
assert.deepEqual(ai.credential, { kind: "vault", vaultItemId: fixture.vaultIds.openai, vaultItemName: "OpenAI key", sealed: true, storedInVault: true });
assert.equal(ai.needsReentry, false);
assert.match(ai.reconnect, /sealed secrets/);
assert.equal(byTable("meetingTranscriptionConnections")[0].credential.kind, "key-hash");
assert.equal(byTable("procurementPublisherConnections")[0].credential.kind, "key-hash");
assert.deepEqual(byTable("grantPublisherConnections")[0].credential, { kind: "key-hash" });
assert.deepEqual(byTable("grantPublisherConnections")[0].settings, { enabled: true, sourceIds: ["cihr"] });
assert.equal(byTable("grantPublisherConnections")[0].needsReentry, true);
assert.equal(byTable("apiClients")[0].settings.activeTokens, 1);
assert.equal(byTable("webhookSubscriptions")[0].settings.targetOrigin, "https://hooks.example.com", "a webhook's path (often a secret) is left out");
assert.ok(!JSON.stringify(connections).includes("secret-path"));
const paperlessEnv = connections.deploymentCredentials.find((group) => group.provider === "paperless")!;
assert.deepEqual(paperlessEnv.names.find((name) => name.name === "PAPERLESS_NGX_TOKEN"), { name: "PAPERLESS_NGX_TOKEN", configured: true }, "presence only");
const unsealedManifest = await actor("Director").query(api.exports.connectionsManifest, { societyId: fixture.societyId }) as ConnectionsManifest;
assert.equal(unsealedManifest.workspaces[0].connections.find((entry) => entry.table === "aiProviderSettings")?.needsReentry, true, "without sealed secrets the key must be re-entered");
noSecretIn("connections.json (Director)", JSON.stringify(unsealedManifest));

// ---------------------------------------------------------------- external files
const collector = createExternalFilesCollector();
collector.observe("paperlessConnections", [{ _id: "pc", baseUrl: "https://paperless.example.org" }]);
collector.observe("documents", [
  { _id: "doc_paperless", title: "Bylaws", sourceExternalIds: ["paperless:42"] },
  { _id: "doc_link", title: "Drive link", url: "https://drive.example.com/open?id=abc" },
  { _id: "doc_sp", title: "SharePoint minutes" },
  { _id: "doc_saved", title: "Saved" },
]);
collector.observe("documentVersions", [{ _id: "ver_r2", documentId: "doc_saved", storageProvider: "r2", storageKey: "documents/ver_r2.pdf", fileName: "saved.pdf" }]);
collector.observe("paperlessDocumentSyncs", [{ _id: "sync", documentId: "doc_saved", versionId: "ver_r2", paperlessDocumentId: 7, paperlessDocumentUrl: "https://paperless.example.org/documents/7/?auth_token=leak", title: "Saved", tags: [] }]);
collector.observe("externalDocumentReferences", [{ _id: "ref", documentId: "doc_sp", sourceId: "src", locator: { tenantId: "t", siteId: "s", driveId: "d", itemId: "i" } }]);
const external = collector.build([
  { status: "included", fileName: "saved.pdf", documentId: "doc_saved", versionId: "ver_r2", provider: "r2", storageKey: "documents/ver_r2.pdf" },
  { status: "external", fileName: "Drive link", documentId: "doc_link", provider: "externalUrl", externalUrl: "https://drive.example.com/open?id=abc" },
  { status: "unavailable", fileName: "lost.pdf", documentId: "doc_saved", versionId: "ver_lost", provider: "rustfs", storageKey: "https://rustfs.example/x?X-Amz-Signature=sig", reason: "File download failed (403)." },
]);
assert.deepEqual(external.counts, { total: 5, paperless: 2, sharepoint: 1, externalUrl: 1, providerLocator: 0, unavailable: 1 });
assert.equal(external.files.find((entry) => entry.paperlessDocumentId === 7)?.bytesInArchive, true, "a Paperless copy of a saved file is also in the ZIP");
assert.equal(external.files.find((entry) => entry.paperlessDocumentId === 42)?.url, "https://paperless.example.org/documents/42/details");
assert.equal(external.files.find((entry) => entry.kind === "external-url")?.url, "https://drive.example.com/open?id=abc", "a typed link keeps the query that identifies the file");
assert.ok(!JSON.stringify(external).includes("auth_token") && !JSON.stringify(external).includes("X-Amz-Signature"), "signed queries never reach the manifest");
noForbiddenKeys("external-files.json", external);

// ---------------------------------------------------------------- ZIP round trip
const zip = await buildWorkspaceArchive(
  { kind: "societyer.workspaceExport", version: 2, generatedAtISO: now, society: { _id: fixture.societyId, name: "Sealed Society" },
    manifest: { societyId: fixture.societyId, exportId: "export-abc", sealedSecretsIncluded: true }, tables: { societies: [{ _id: fixture.societyId, name: "Sealed Society" }], secretVaultItems: vaultPage.page } },
  async () => undefined,
  undefined,
  { sidecars: async () => [
    { path: CONNECTIONS_MANIFEST_FILE, kind: connections.kind, value: connections },
    { path: EXTERNAL_FILES_MANIFEST_FILE, kind: external.kind, value: external },
    { path: SEALED_SECRETS_FILE, kind: sealedResult.sealed.format, value: sealedResult.sealed },
  ] },
);
const zipBytes = new Uint8Array(await zip.blob.arrayBuffer());
noSecretIn("backup ZIP", Buffer.from(zipBytes).toString("latin1"));
assert.deepEqual(zip.manifest.sidecars?.map((sidecar) => sidecar.path), [CONNECTIONS_MANIFEST_FILE, EXTERNAL_FILES_MANIFEST_FILE, SEALED_SECRETS_FILE]);
const readBack = await readWorkspaceArchiveFile(new File([zipBytes], "backup.zip", { type: "application/zip" }));
assert.deepEqual(readBack.sidecars[SEALED_SECRETS_FILE], JSON.parse(JSON.stringify(sealedResult.sealed)));
assert.equal((readBack.sidecars[CONNECTIONS_MANIFEST_FILE] as ConnectionsManifest).kind, "societyer.connectionsManifest");
await assert.rejects(buildWorkspaceArchive({ tables: {} }, async () => undefined, undefined, { sidecars: async () => [{ path: "../evil.json", kind: "x", value: {} }] }), /Unsupported backup file/);
const dir = mkdtempSync(join(tmpdir(), "sealed-secrets-"));
const zipPath = join(dir, "backup.zip");
writeFileSync(zipPath, zipBytes);
const fromZip: SealedSecretsFile = await readSealedSecretsFile(zipPath);
assert.equal(fromZip.count, 4, "the transfer CLI reads secrets.sealed.json from the in-app ZIP");

// ---------------------------------------------------------------- destination restore
process.env.SECRET_VAULT_ENCRYPTION_KEY = "destination-vault-key-0123456789";
const dst = convexTest(schema, modules);
const destination = await dst.run(async (ctx) => {
  const societyId = await ctx.db.insert("societies", { name: "Sealed Society", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const runId = await ctx.db.insert("workspaceTransferRuns", { label: "sealed-1", sourceDeployment: "source", sourceSocietyId: fixture.societyId, destSocietyId: societyId,
    status: "applied", planDigest: "p", exportDigest: "e", schemaDigest: "s", plannedRows: 0, plannedFiles: 0, insertedRows: 0, rewrittenRows: 0, uploadedFiles: 0, boundMemberships: 0,
    createdAtISO: now, updatedAtISO: now });
  const vaultIds: Record<string, Id<"secretVaultItems">> = {};
  for (const [key, sourceId] of Object.entries(fixture.vaultIds)) {
    // As the transfer writes them: ciphertext and preview stripped, Needs review.
    vaultIds[key] = await ctx.db.insert("secretVaultItems", { societyId, name: key, service: key, credentialType: "api_key", storageMode: "stored_encrypted",
      status: "NeedsReview", sensitivity: "high", accessLevel: "restricted", createdAtISO: now, updatedAtISO: now });
    await ctx.db.insert("workspaceTransferIdMap", { runId, sourceTable: "secretVaultItems", sourceId, destId: vaultIds[key] });
  }
  const aiSettingId = await ctx.db.insert("aiProviderSettings", { societyId, scope: "workspace", provider: "openai", label: "OpenAI", status: "needs_validation",
    modelId: "gpt-4.1-mini", secretVaultItemId: vaultIds.openai, createdAtISO: now, updatedAtISO: now });
  await ctx.db.insert("workspaceTransferIdMap", { runId, sourceTable: "aiProviderSettings", sourceId: fixture.aiSettingId, destId: aiSettingId });
  // Someone already re-entered the registry key on the destination: it is kept.
  await ctx.db.patch(vaultIds.registry, { ...(await sealVaultValue("re-entered-on-destination")), status: "Active" });
  return { societyId, runId, vaultIds, aiSettingId };
});
const dest: TransferDestination = {
  query: (name, args) => dst.query(makeFunctionReference<"query">(name), args),
  mutation: (name, args) => dst.mutation(makeFunctionReference<"mutation">(name), args),
  uploadFiles: () => Promise.reject(new Error("not used")),
};
await assert.rejects(restoreSealedSecrets(dest, "sealed-1", fromZip, PASSWORD), /finalize/, "secrets are restored only after finalize");
await dst.run((ctx) => ctx.db.patch(destination.runId, { status: "finalized" }));
await assert.rejects(restoreSealedSecrets(dest, "sealed-1", fromZip, "not the backup password"), /password is wrong/);
await assert.rejects(restoreSealedSecrets(dest, "sealed-1", file, PASSWORD), /different workspace/, "a sealed file from another workspace is refused");
const restored = await restoreSealedSecrets(dest, "sealed-1", fromZip, PASSWORD);
assert.deepEqual({ ...restored, connectionsReady: restored.connectionsReady.length }, { sealed: 4, restored: 3, kept: 1, unmapped: 0, settingsRestored: 1, connectionsReady: 1 });
const after = await dst.run(async (ctx) => ({
  vault: Object.fromEntries(await Promise.all(Object.entries(destination.vaultIds).map(async ([key, id]) => [key, await ctx.db.get(id)] as const))),
  ai: await ctx.db.get(destination.aiSettingId),
  activity: await ctx.db.query("activity").withIndex("by_society", (q) => q.eq("societyId", destination.societyId)).collect(),
}));
for (const key of ["paperless", "wave", "openai"] as const) {
  const row = after.vault[key]!;
  assert.equal(row.status, "Active", `${key} is Active again`);
  assert.equal(await openVaultValue(row.secretEncrypted!), SECRETS[key], `${key} is sealed with the destination's vault key`);
  assert.ok(!row.secretEncrypted!.includes(SECRETS[key]));
}
assert.equal(await openVaultValue(after.vault.registry!.secretEncrypted!), "re-entered-on-destination", "a value entered on the destination is kept");
assert.equal(after.ai?.status, "active", "the AI setting gets back the status it had when sealed");
assert.equal(after.activity.filter((entry) => entry.action === "restored").length, 3);
noSecretIn("destination activity", JSON.stringify(after.activity));
const again = await restoreSealedSecrets(dest, "sealed-1", fromZip, PASSWORD);
assert.equal(again.restored, 0, "a second restore changes nothing");
assert.equal(again.kept, 4);

rmSync(dir, { recursive: true, force: true });
console.log("sealed secrets export: round trip, wrong password, AAD binding, Owner-only sealing, no plaintext in records/manifests/ZIP, transfer re-seal OK");
