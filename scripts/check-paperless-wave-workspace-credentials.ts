/**
 * Paperless-ngx and Wave are per-workspace connections.
 *
 * - A workspace without a Paperless connection gets nothing from the
 *   deployment's PAPERLESS_NGX_* settings, even when they are configured.
 * - Server mode reads the workspace's own token from the access vault; the
 *   token never sits on the connection row or reaches a client.
 * - Browser mode: the Societyer server never calls Paperless.
 * - Wave: a connection's own vault token wins over WAVE_ACCESS_TOKEN, which
 *   stays a fallback only for a legacy connection without its own credential.
 *
 * Real adapter HTTP against a loopback fixture; never a provider account.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { registerPaperlessPicker } from "../convex/paperlessPickerHttp";
import { validateFormationEvidence } from "../shared/entitySetup";
import { paperlessGateway, serverTransport } from "../convex/providers/paperless";
import { httpRouter, makeFunctionReference } from "convex/server";
import { createFixture } from "../experiments/offline-convex/fixture";
import { actionPermission } from "../shared/functions/actionPolicy";
import { normalizePaperlessBaseUrl, createPaperlessFetchTransport, listPaperlessDocumentsWith } from "../shared/paperless/client";
import { assertBrowserPaperlessUrl } from "../shared/paperless/connection";
import { buildPaperlessImportSession } from "../shared/paperless/importBundles";

const envNames = [
  "PAPERLESS_NGX_URL", "PAPERLESS_NGX_TOKEN", "PAPERLESS_SOCIETY_ID", "PAPERLESS_ACCESS_GATEWAYS",
  "WAVE_ACCESS_TOKEN", "WAVE_BUSINESS_ID", "WAVE_GRAPHQL_ENDPOINT", "SOCIETYER_WAVE_WORKSPACE_BINDINGS_JSON",
  "SOCIETYER_OUTBOUND_ALLOW_LOCAL_DEVELOPMENT", "NODE_ENV",
];
const previousEnv = new Map(envNames.map((name) => [name, process.env[name]]));
const envPaperlessToken = `env-paperless-${randomUUID()}`;
const workspacePaperlessToken = `ws-paperless-${randomUUID()}`;
const envWaveToken = `env-wave-${randomUUID()}`;
const workspaceWaveToken = `ws-wave-${randomUUID()}`;

type PaperlessHit = { archive: string; authorization: string | undefined; path: string };
type WaveHit = { authorization: string | undefined; businessId: unknown };
const paperlessHits: PaperlessHit[] = [];
const waveHits: WaveHit[] = [];
const cases: string[] = [];
const pass = (name: string) => { cases.push(name); console.log(`PASS ${name}`); };

const minutesDoc = {
  id: 7,
  title: "Board Meeting Minutes",
  content: "Meeting Minutes\nDate: 2024-01-15\nPresent: Ada Lovelace, Grace Hopper\nMotion: Approve the budget. Moved by Ada Lovelace. Seconded by Grace Hopper. Carried.",
  created: "2024-01-15",
  original_file_name: "minutes.pdf",
};

const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const url = new URL(request.url ?? "/", "http://fixture.invalid");
  response.setHeader("content-type", "application/json");
  if (url.pathname === "/wave") {
    const input = JSON.parse(body) as { variables?: { businessId?: unknown } };
    waveHits.push({ authorization: request.headers.authorization, businessId: input.variables?.businessId });
    const businessId = input.variables?.businessId ?? "unknown";
    const accounts = {
      pageInfo: { currentPage: 1, totalPages: 1, totalCount: 1 },
      edges: [{ node: { id: `acct-${String(businessId)}`, name: "Operating chequing", type: { value: "ASSET" }, subtype: { value: "CASH_AND_BANK" }, balance: "12.34", isArchived: false } }],
    };
    response.end(JSON.stringify({ data: { business: { id: businessId, name: "Fixture book", currency: { code: "CAD" }, accounts, invoices: { pageInfo: { currentPage: 1, totalPages: 1 }, edges: [] } } } }));
    return;
  }
  const match = url.pathname.match(/^\/(env|ws)(\/.*)$/);
  if (!match) { response.statusCode = 404; response.end("{}"); return; }
  const [, archive, path] = match;
  paperlessHits.push({ archive, authorization: request.headers.authorization, path });
  const expected = archive === "env" ? envPaperlessToken : workspacePaperlessToken;
  if (request.headers.authorization !== `Token ${expected}`) { response.statusCode = 401; response.end("{}"); return; }
  if (path === "/api/documents/") { response.end(JSON.stringify({ count: 1, next: null, results: [minutesDoc] })); return; }
  if (path === "/api/documents/7/") { response.end(JSON.stringify(minutesDoc)); return; }
  if (path === "/api/documents/post_document/" && request.method === "POST") {
    assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data;/);
    assert.match(body, /fixture proof/);
    response.end(JSON.stringify("fixture-upload-task"));
    return;
  }
  if (path === "/api/documents/7/preview/" || (path === "/api/documents/7/download/" && url.searchParams.get("original") === "true")) {
    response.setHeader("content-type", "application/pdf");
    response.end(path.endsWith("/preview/") ? "fixture preview" : "fixture original"); return;
  }
  if (path === "/api/tasks/") { response.end(JSON.stringify([{ status: "SUCCESS", related_document: 7 }])); return; }
  response.statusCode = 404;
  response.end("{}");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  assert.equal(new URL(raw).origin, base, "This check must never contact a real provider");
  return originalFetch(input, init);
};

try {
  for (const name of envNames) delete process.env[name];
  Object.assign(process.env, {
    NODE_ENV: "test",
    SOCIETYER_OUTBOUND_ALLOW_LOCAL_DEVELOPMENT: "true",
    PAPERLESS_NGX_URL: `${base}/env`,
    PAPERLESS_NGX_TOKEN: envPaperlessToken,
    WAVE_ACCESS_TOKEN: envWaveToken,
    WAVE_BUSINESS_ID: "business-env",
    WAVE_GRAPHQL_ENDPOINT: `${base}/wave`,
  });

  // Pure pieces shared by the server and the browser.
  assert.equal(normalizePaperlessBaseUrl(" https://paperless.example.test/api/ "), "https://paperless.example.test");
  assert.equal(normalizePaperlessBaseUrl("https://paperless.example.test/documents/12/details"), "https://paperless.example.test");
  assert.throws(() => assertBrowserPaperlessUrl("http://paperless.example.test"), /HTTPS/);
  assertBrowserPaperlessUrl("https://paperless.example.test");
  const fakeBrowser = createPaperlessFetchTransport({
    baseUrl: "https://paperless.example.test",
    token: "device-token",
    fetch: async (_input, init) => {
      assert.equal(new Headers(init?.headers).get("authorization"), "Token device-token");
      return new Response(JSON.stringify({ count: 1, next: null, results: [minutesDoc] }), { status: 200 });
    },
    unreachable: () => new Error("unreachable"),
  });
  const browserDocs = await listPaperlessDocumentsWith(fakeBrowser);
  const draft = buildPaperlessImportSession("meetingMinutes", browserDocs, undefined, "2026-01-01");
  const draftSources = draft.bundle.sources as Array<{ url?: string }>;
  assert.equal(draftSources[0]?.url, "https://paperless.example.test/documents/7/details");
  pass("shared client and import bundles link documents to the workspace's own Paperless");

  for (const name of ["paperless:connect", "paperless:upsertConnection"]) assert.equal(actionPermission(name, "mutation"), "documents:write");
  assert.equal(actionPermission("financialHub:saveWaveCredential", "mutation"), "financials:write");
  assert.equal(actionPermission("financialHub:markConnectionConnected", "mutation"), "financials:write");
  pass("connecting credentials needs the same permission as the existing connection settings");

  const fixture = await createFixture({
    "./http.js": async () => { const http = httpRouter(); registerPaperlessPicker(http); return { default: http }; },
    "./society.js": () => import("../convex/society"),
    "./authorization.js": () => import("../convex/authorization"),
    "./documents.js": () => import("../convex/documents"),
    "./paperless.js": () => import("../convex/paperless"),
    "./secrets.js": () => import("../convex/secrets"),
    "./importSessions.js": () => import("../convex/importSessions"),
    "./notifications.js": () => import("../convex/notifications"),
    "./financialHub.js": () => import("../convex/financialHub"),
    "./waveCache.js": () => import("../convex/waveCache"),
  });
  const { societyA, societyB } = fixture.ids;
  const owner = fixture.actor("owner-a");
  const viewer = fixture.actor("viewer-a");
  const ownerB = fixture.actor("owner-b");
  const ref = {
    connect: makeFunctionReference<"mutation">("paperless:connect"),
    listConnection: makeFunctionReference<"query">("paperless:listConnection"),
    connectionStatus: makeFunctionReference<"query">("paperless:connectionStatus"),
    testConnection: makeFunctionReference<"action">("paperless:testConnection"),
    syncDocument: makeFunctionReference<"action">("paperless:syncDocument"),
    pullSource: makeFunctionReference<"action">("paperless:pullSourceDocument"),
    importMinutes: makeFunctionReference<"action">("paperless:createMeetingMinutesImportSession"),
    importDiscovery: makeFunctionReference<"action">("paperless:createDiscoveryImportSession"),
    importTransposed: makeFunctionReference<"action">("paperless:createTransposedImportSession"),
    importBylaws: makeFunctionReference<"action">("paperless:createBylawsHistoryImportSession"),
    refreshSync: makeFunctionReference<"action">("paperless:refreshSync"),
    browserTest: makeFunctionReference<"mutation">("paperless:recordBrowserConnectionTest"),
    browserSync: makeFunctionReference<"mutation">("paperless:recordBrowserSyncResult"),
    browserRefresh: makeFunctionReference<"mutation">("paperless:recordBrowserSyncRefresh"),
    saveWave: makeFunctionReference<"mutation">("financialHub:saveWaveCredential"),
    waveSync: makeFunctionReference<"action">("financialHub:sync"),
    waveHealth: makeFunctionReference<"action">("waveCache:healthCheck"),
    waveCacheSync: makeFunctionReference<"action">("waveCache:sync"),
  };
  const documentId = await fixture.native.run((ctx) => ctx.db.insert("documents", {
    societyId: societyA, title: "Board minutes", category: "Minutes", createdAtISO: new Date().toISOString(),
    flaggedForDeletion: false, tags: ["paperless:7"],
  }));

  // 1. No connection row: the deployment archive never applies, even when assigned to this workspace.
  process.env.PAPERLESS_SOCIETY_ID = String(societyA);
  assert.equal(await owner.query(ref.listConnection, { societyId: societyA }), null);
  const hitsBefore = paperlessHits.length;
  await assert.rejects(owner.action(ref.testConnection, { societyId: societyA }), /Connect Paperless-ngx for this workspace first/);
  await assert.rejects(owner.action(ref.syncDocument, { societyId: societyA, documentId }), /Connect Paperless-ngx/);
  await assert.rejects(owner.action(ref.importMinutes, { societyId: societyA }), /Connect Paperless-ngx/);
  await assert.rejects(owner.action(ref.pullSource, { societyId: societyA, documentId, externalId: "paperless:7" }));
  assert.equal(paperlessHits.length, hitsBefore);
  // Import sessions are stored as documents: nothing was staged.
  assert.equal(await fixture.native.run((ctx) => ctx.db.query("documents").collect()).then((rows) => rows.length), 1);
  const statusB = await ownerB.query(ref.connectionStatus, { societyId: societyB });
  assert.equal(statusB.runtime.deploymentAssigned, false);
  assert.equal(JSON.stringify(statusB).includes(`${base}/env`), false, "another workspace never sees the deployment archive");
  pass("no connection row: deployment PAPERLESS_NGX_* never reaches the workspace, and other workspaces can't see it");

  // 2. Server mode: the workspace's own address and vault token.
  const wsUrl = `${base}/ws/`;
  await assert.rejects(viewer.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, token: workspacePaperlessToken, autoCreateTags: false }));
  await assert.rejects(ownerB.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, token: workspacePaperlessToken, autoCreateTags: false }));
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, autoCreateTags: false }), /API token/);
  delete process.env.SOCIETYER_OUTBOUND_ALLOW_LOCAL_DEVELOPMENT;
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: "https://10.0.0.5", token: workspacePaperlessToken, autoCreateTags: false }), /public HTTPS/);
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, token: workspacePaperlessToken, autoCreateTags: false }), /public HTTPS/);
  process.env.SOCIETYER_OUTBOUND_ALLOW_LOCAL_DEVELOPMENT = "true";
  assert.equal((await fixture.native.run((ctx) => ctx.db.query("paperlessConnections").collect())).length, 0);
  const gateway = "https://gateway.example.com";
  const archive = wsUrl.replace(/\/$/, "");
  process.env.PAPERLESS_ACCESS_GATEWAYS = JSON.stringify({
    [societyA]: { baseUrl: archive, gateway, clientId: "fixture", clientSecret: "fixture-secret", setupToken: workspacePaperlessToken },
  });
  assert.equal(paperlessGateway(societyB, archive), null);
  assert.equal(paperlessGateway(societyA, gateway), null);
  await assert.rejects(ownerB.mutation(ref.connect, { societyId: societyB, mode: "server", baseUrl: archive, autoCreateTags: false }), /API token/);
  await owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, autoCreateTags: false });
  const fixtureFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async (input, init) => {
      calls++;
      assert.equal(input, gateway + "/ws/api/documents/7/");
      assert.equal(init?.redirect, "manual");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("cf-access-client-id"), "fixture");
      assert.equal(headers.get("cf-access-client-secret"), "fixture-secret");
      assert.equal(headers.get("authorization"), "Token " + workspacePaperlessToken);
      return Response.json(minutesDoc);
    };
    const transport = serverTransport({ societyId: societyA, source: "workspace", baseUrl: archive, token: workspacePaperlessToken });
    assert.equal(transport.baseUrl, archive);
    await transport.request("/api/documents/7/");
    await assert.rejects(transport.request("/api/../login/"));
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = fixtureFetch;
    delete process.env.PAPERLESS_ACCESS_GATEWAYS;
  }
  pass("a protected gateway pins the workspace, archive and destination and keeps original document links");
  const serverRow = await owner.query(ref.listConnection, { societyId: societyA });
  assert.equal(serverRow.mode, "server");
  assert.equal(serverRow.baseUrl, `${base}/ws`);
  assert.ok(serverRow.credentialVaultItemId, "server mode links a vault item");
  assert.equal(JSON.stringify(serverRow).includes(workspacePaperlessToken), false, "the token is never on the connection row");
  const picker = (actor: typeof owner, body: Record<string, unknown>) => actor.fetch("/paperless/picker", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ societyId: societyA, actingUserId: fixture.ids.users["owner-a"], connectionDate: serverRow.connectedAtISO, ...body }),
  });
  for (const search of ["Board minutes", "7", `${base}/ws/documents/7/details`]) {
    const result = await picker(owner, { kind: "search", search, page: 1 });
    assert.equal(result.status, 200, await result.clone().text());
    const page = await result.json();
    assert.equal(page.items[0].url, `${base}/ws/documents/7/details`);
    assert.equal(page.items[0].content, undefined);
  }
  assert.equal(await (await picker(owner, { kind: "preview", id: 7 })).text(), "fixture preview");
  assert.equal(await (await picker(owner, { kind: "original", id: 7 })).text(), "fixture original");
  const link = { kind: "link", id: 7, fields: { category: "CertificateOfIncorporation", tags: ["certificate", "incorporation"] } };
  const createDocument = makeFunctionReference<"mutation">("documents:create");
  const browserLink = { societyId: societyA, title: "Board minutes", category: "Other", tags: [], url: archive + "/documents/7/details",
    paperlessSelection: { id: 7, connectionDate: serverRow.connectedAtISO } };
  await assert.rejects(owner.mutation(createDocument, browserLink), /connection changed/);
  const beforeLink = paperlessHits.length;
  const response = await picker(owner, link);
  assert.equal(response.status, 200, await response.clone().text());
  const linked = await response.json();
  assert.deepEqual(await (await picker(owner, link)).json(), linked, "retry reuses the reference");
  assert.ok(paperlessHits.slice(beforeLink).every(hit => hit.path === "/api/documents/7/"));
  const evidence = await fixture.native.run(ctx => ctx.db.get(linked.documentId));
  assert.equal(evidence?.url, archive + "/documents/7/details");
  assert.equal(evidence?.paperlessDocumentId, 7);
  assert.equal(evidence?.storageId, undefined);
  assert.deepEqual(await fixture.native.run(ctx => ctx.db.query("documentVersions").withIndex("by_document", q => q.eq("documentId", linked.documentId)).collect()), []);
  const formation = { formationStatus: "incorporated", certificateEvidenceDocumentId: linked.documentId, certificateReference: "test", certificateDate: "2026-01-01" };
  validateFormationEvidence(formation, societyA, evidence);
  assert.throws(() => validateFormationEvidence(formation, societyA, { ...evidence, paperlessDocumentId: undefined }), /uploaded file/);
  assert.throws(() => validateFormationEvidence(formation, societyA, { ...evidence, flaggedForDeletion: true }), /unavailable/);
  assert.equal((await picker(ownerB, link)).status, 403);
  assert.equal((await picker(owner, { ...link, connectionDate: "stale" })).status, 400);
  pass("linking a Paperless certificate reuses its source record, validates evidence and never creates a file version");
  const beforeDenied = paperlessHits.length;
  assert.equal((await picker(viewer, { actingUserId: fixture.ids.users["viewer-a"], kind: "original", id: 7 })).status, 403);
  assert.equal((await picker(ownerB, { kind: "preview", id: 7 })).status, 403);
  assert.equal((await picker(owner, { kind: "search", search: `${base}/env/documents/7/details`, page: 1 })).status, 400);
  assert.equal((await picker(owner, { kind: "original", id: 7, connectionDate: "stale" })).status, 400);
  assert.equal(paperlessHits.length, beforeDenied);
  const missingDocument = await picker(owner, { kind: "search", search: "2647", page: 1 });
  assert.equal(missingDocument.status, 400);
  assert.match(await missingDocument.text(), /#2647.*not visible.*View permissions/);
  pass("the picker searches, previews and reads originals only through the authorized workspace archive");
  const upload = (actor: typeof owner, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("document", new File(["fixture proof"], "proof.pdf", { type: "application/pdf" }));
    for (const [key, value] of Object.entries({ societyId: societyA, actingUserId: fixture.ids.users["owner-a"], connectionDate: serverRow.connectedAtISO, title: "Reimbursement evidence", ...fields })) form.set(key, value);
    return actor.fetch("/paperless/picker/upload", { method: "POST", body: form });
  };
  const beforeUpload = paperlessHits.length;
  assert.equal((await upload(viewer, { actingUserId: fixture.ids.users["viewer-a"] })).status, 403);
  assert.equal((await upload(ownerB)).status, 403);
  assert.equal((await upload(owner, { connectionDate: "stale" })).status, 400);
  assert.equal(paperlessHits.length, beforeUpload, "denied uploads never send a file to Paperless");
  const queuedOriginal = await upload(owner);
  assert.equal(queuedOriginal.status, 202, await queuedOriginal.clone().text());
  assert.deepEqual(await queuedOriginal.json(), { taskId: "fixture-upload-task" });
  assert.deepEqual(paperlessHits.at(-1), { archive: "ws", path: "/api/documents/post_document/", authorization: `Token ${workspacePaperlessToken}` });
  const originalStatus = await picker(owner, { kind: "uploadStatus", taskId: "fixture-upload-task" });
  assert.deepEqual(await originalStatus.json(), { status: "complete", documentId: 7 });
  const linkedOriginal = await picker(owner, { kind: "link", id: 7, fields: { category: "Other", title: "Claim evidence", tags: [], librarySection: "financial" } });
  assert.equal(linkedOriginal.status, 200, await linkedOriginal.clone().text());
  const { documentId: originalId } = await linkedOriginal.json();
  const originalRow = await fixture.native.run(ctx => ctx.db.get(originalId));
  assert.equal(originalRow?.paperlessDocumentId, 7);
  assert.equal(originalRow?.storageId, undefined);
  pass("configured Paperless accepts an authorized original and links it after processing without native storage");
  const vaultItem = await fixture.native.run((ctx) => ctx.db.get(serverRow.credentialVaultItemId));
  assert.equal(vaultItem?.service, "Paperless-ngx");
  assert.equal(vaultItem?.credentialType, "api_key");
  assert.equal(JSON.stringify(vaultItem).includes(workspacePaperlessToken), false, "the vault keeps it encrypted");
  const statusA = await owner.query(ref.connectionStatus, { societyId: societyA });
  assert.equal(JSON.stringify(statusA).includes(workspacePaperlessToken), false);
  const tested = await owner.action(ref.testConnection, { societyId: societyA });
  assert.equal(tested.ok, true);
  const session = await owner.action(ref.importMinutes, { societyId: societyA });
  assert.ok(session.sessionId);
  const newHits = paperlessHits.slice(hitsBefore);
  assert.ok(newHits.length >= 2);
  assert.ok(newHits.every((hit) => hit.archive === "ws" && hit.authorization === `Token ${workspacePaperlessToken}`), "only the workspace archive and token are used");
  const sources = await fixture.native.run((ctx) => ctx.db.query("documents").collect());
  assert.ok(JSON.stringify(sources).includes(`${base}/ws/documents/7/details`), "staged sources link to the workspace's own Paperless");
  assert.equal(JSON.stringify(sources).includes(`${base}/env/`), false);
  // Changing the address needs the token again; it is never reused for another host.
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: `${base}/env`, autoCreateTags: false }), /API token/);
  await owner.mutation(ref.connect, { societyId: societyA, mode: "server", baseUrl: wsUrl, autoCreateTags: true });
  assert.equal((await owner.query(ref.listConnection, { societyId: societyA })).credentialVaultItemId, serverRow.credentialVaultItemId);
  pass("server mode resolves the workspace's address and vault token; never the deployment's; the token stays off the row");

  // 3. Browser mode: the server never calls Paperless.
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "browser", baseUrl: "http://paperless.example.test", autoCreateTags: false }), /HTTPS/);
  await assert.rejects(owner.mutation(ref.connect, { societyId: societyA, mode: "browser", baseUrl: "https://paperless.office.example.test", token: "x", autoCreateTags: false }), /device/);
  await owner.mutation(ref.connect, { societyId: societyA, mode: "browser", baseUrl: "https://paperless.office.example.test", autoCreateTags: false });
  const browserRow = await owner.query(ref.listConnection, { societyId: societyA });
  assert.equal(browserRow.mode, "browser");
  assert.equal(browserRow.credentialVaultItemId, undefined);
  const revoked = await fixture.native.run((ctx) => ctx.db.get(serverRow.credentialVaultItemId));
  assert.equal(revoked?.status, "Revoked");
  assert.equal(revoked?.secretEncrypted, undefined, "switching to browser mode drops the stored server token");
  const office = await owner.query(ref.listConnection, { societyId: societyA });
  const deviceLink = { ...browserLink, url: office.baseUrl + "/documents/7/details", paperlessSelection: { id: 7, connectionDate: office.connectedAtISO } };
  const browserDocument = await owner.mutation(createDocument, deviceLink);
  assert.equal((await fixture.native.run(ctx => ctx.db.get(browserDocument)))?.url, deviceLink.url);
  await assert.rejects(owner.mutation(createDocument, { ...deviceLink, url: archive + "/documents/7/details" }), /workspace’s Paperless archive/);
  const browserHitsBefore = paperlessHits.length;
  for (const [reference, args] of [
    [ref.testConnection, { societyId: societyA }],
    [ref.syncDocument, { societyId: societyA, documentId }],
    [ref.importMinutes, { societyId: societyA }],
    [ref.importDiscovery, { societyId: societyA }],
    [ref.importTransposed, { societyId: societyA }],
    [ref.importBylaws, { societyId: societyA }],
  ] as const) {
    await assert.rejects(owner.action(reference, args), /staff browsers/);
  }
  assert.equal(paperlessHits.length, browserHitsBefore, "browser mode makes no server-side Paperless requests");
  await owner.mutation(ref.browserTest, { societyId: societyA, ok: true, apiVersion: "9", serverVersion: "2.15" });
  assert.equal((await owner.query(ref.listConnection, { societyId: societyA })).status, "connected");
  await owner.mutation(ref.browserSync, { societyId: societyA, documentId, status: "queued", paperlessTaskId: "task-browser-1" });
  const queued = (await fixture.native.run((ctx) => ctx.db.query("paperlessDocumentSyncs").collect()))[0];
  assert.equal(queued.status, "queued");
  assert.equal(queued.paperlessTaskId, "task-browser-1");
  await assert.rejects(owner.action(ref.refreshSync, { syncId: queued._id }), /staff browsers/);
  await owner.mutation(ref.browserRefresh, { syncId: queued._id, status: "complete", paperlessDocumentId: 7 });
  const completed = await fixture.native.run((ctx) => ctx.db.get(queued._id));
  assert.equal(completed?.paperlessDocumentUrl, "https://paperless.office.example.test/documents/7/details", "the link comes from the connection, not the request");
  await assert.rejects(viewer.mutation(ref.browserSync, { societyId: societyA, documentId, status: "queued" }));
  await assert.rejects(ownerB.mutation(ref.browserTest, { societyId: societyA, ok: true }));
  await assert.rejects(ownerB.mutation(ref.browserTest, { societyId: societyB, ok: true }), /Connect Paperless-ngx/);
  assert.equal(paperlessHits.length, browserHitsBefore);
  pass("browser mode: server actions refuse without calling Paperless; browsers record results the server shapes");

  // 4. Wave: the connection's vault token wins over WAVE_ACCESS_TOKEN.
  process.env.SOCIETYER_WAVE_WORKSPACE_BINDINGS_JSON = JSON.stringify({ [societyA]: "business-env", [societyB]: "business-env-b" });
  await assert.rejects(owner.action(ref.waveCacheSync, { societyId: societyA }), /Connect Wave/);
  await assert.rejects(viewer.mutation(ref.saveWave, { societyId: societyA, externalBusinessId: "business-ws", accessToken: workspaceWaveToken }));
  await assert.rejects(owner.mutation(ref.saveWave, { societyId: societyA, externalBusinessId: "business-ws" }), /access token/);
  const waveConnectionId = await owner.mutation(ref.saveWave, { societyId: societyA, externalBusinessId: "business-ws", accessToken: workspaceWaveToken });
  const waveRow = await fixture.native.run((ctx) => ctx.db.get(waveConnectionId));
  assert.ok(waveRow?.credentialVaultItemId);
  assert.equal(JSON.stringify(waveRow).includes(workspaceWaveToken), false);
  const waveBefore = waveHits.length;
  const synced = await owner.action(ref.waveSync, { connectionId: waveConnectionId });
  assert.equal(synced.accounts, 1);
  const health = await owner.action(ref.waveHealth, { societyId: societyA });
  assert.equal(health.ok, true);
  assert.equal(health.credentialSource, "workspace");
  const workspaceWaveHits = waveHits.slice(waveBefore);
  assert.ok(workspaceWaveHits.length > 0);
  assert.ok(workspaceWaveHits.every((hit) => hit.authorization === `Bearer ${workspaceWaveToken}` && hit.businessId === "business-ws"), "the vault token and the connection's business are used");
  await assert.rejects(owner.action(ref.waveHealth, { societyId: societyA, businessId: "business-env" }), /not assigned/);
  // Legacy: a connection without its own credential still uses the operator-bound deployment token.
  const legacyId = await fixture.native.run((ctx) => ctx.db.insert("financialConnections", {
    societyId: societyB, provider: "wave", status: "connected", externalBusinessId: "business-env-b", syncMode: "public_api",
    connectedAtISO: new Date().toISOString(), demo: false,
  }));
  const legacyBefore = waveHits.length;
  await ownerB.action(ref.waveSync, { connectionId: legacyId });
  const legacyHits = waveHits.slice(legacyBefore);
  assert.ok(legacyHits.length > 0 && legacyHits.every((hit) => hit.authorization === `Bearer ${envWaveToken}` && hit.businessId === "business-env-b"));
  pass("Wave: the connection's vault token comes before WAVE_ACCESS_TOKEN, which only serves a legacy connection");

  console.log(`Paperless/Wave workspace credentials: ${cases.length} checks passed; no external accounts contacted.`);
} finally {
  globalThis.fetch = originalFetch;
  server.close();
  for (const [name, value] of previousEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
