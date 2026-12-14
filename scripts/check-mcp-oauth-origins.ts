/**
 * AI connector OAuth on a shared deployment (several `SITE_URL` origins), end
 * to end through the real Convex HTTP routes and consent actions (convex-test):
 *
 *   - each origin's server URL (`<site>/mcp/<host>`) has its own RFC 9728
 *     metadata and 401 challenge, and its sign-in lands on that origin's
 *     consent page;
 *   - the completion is accepted only from the origin stored with the
 *     request: another trusted origin is refused and changes nothing;
 *   - an untrusted or malformed origin in the URL is refused everywhere;
 *   - no hint behaves as before (first `SITE_URL` origin);
 *     SOCIETYER_MCP_OAUTH_CONSENT_URL still wins;
 *   - an access token works only at the URL it was issued for (or anywhere
 *     when bound to `<site>/mcp`);
 *   - Settings → AI connectors shows the URL for the origin it's on;
 *   - one login can connect organizations on the same portal independently.
 *
 * Run: tsx scripts/check-mcp-oauth-origins.ts
 */
import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { BOARD_DEFAULT_SCOPES, BOARD_SCOPES, BOARD_TOOLS, boardUrl } from "../shared/mcp/board";
import { FULL_SCOPES, FULL_TOOLS, CONNECTOR_READ_SCOPES } from "../shared/mcp/connectorPolicy";
import { MCP_LATEST_LEGACY_PROTOCOL_VERSION } from "../shared/mcp/server";
import { consentOrigins, mcpOAuthConfig, mcpResource, mcpServerUrlFor, s256Challenge } from "../shared/mcp/oauth";

const SITE = "https://origins-test.convex.site";
const DDC = "https://portal.ddc.test";
const FF = "https://firstform.test";
const BASE = `${SITE}/mcp`;
const DDC_URL = `${SITE}/mcp/portal.ddc.test`;
const FF_URL = `${SITE}/mcp/firstform.test`;
const OVERRIDE = "https://consent.example.test/oauth/consent";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
Object.assign(process.env, {
  AUTH_MODE: "convex", CONVEX_SITE_URL: SITE, SITE_URL: `${DDC},${FF}`,
  BETTER_AUTH_SECRET: "fixture-only-societyer-secret-that-is-not-real", SOCIETYER_PORTABLE_ACCESS_ENFORCEMENT: "1",
});

// --- Pure rules --------------------------------------------------------------------------
{
  const config = mcpOAuthConfig(process.env);
  assert.ok(config);
  assert.deepEqual(config.appOrigins, [DDC, FF]);
  assert.deepEqual([config.consentUrl, config.appOrigin, config.resource, config.consentOverride], [`${DDC}/oauth/consent`, DDC, BASE, false], "no hint: the first origin, as before");
  assert.deepEqual(consentOrigins(config), [DDC, FF]);
  assert.deepEqual(mcpResource(config, FF_URL), { resource: FF_URL, resourceMetadataUrl: `${SITE}/.well-known/oauth-protected-resource/mcp/firstform.test`, consentUrl: `${FF}/oauth/consent`, appOrigin: FF });
  assert.equal(mcpResource(config, `${SITE}/MCP/FirstForm.test/`)?.resource, undefined, "the path is case-sensitive");
  assert.equal(mcpResource(config, `${SITE.toUpperCase()}/mcp/FirstForm.TEST/`)?.resource, FF_URL, "the host hint is case-insensitive; a trailing slash is ignored");
  assert.equal(mcpResource(config, SITE)?.resource, BASE, "the bare issuer is the default");
  for (const refused of [`${SITE}/mcp/evil.test`, `${SITE}/mcp/firstform.test/x`, `${SITE}/mcp/firstform.test?x=1`, `${SITE}/mcp/firstform%2Etest`, `${SITE}/mcp/firstform.test:443`, `${SITE}/mcpx`, "https://other.convex.site/mcp/firstform.test", "not a url"]) {
    assert.equal(mcpResource(config, refused), null, refused);
  }
  assert.equal(mcpServerUrlFor(config, FF), FF_URL);
  assert.equal(mcpServerUrlFor(config, DDC), DDC_URL);
  for (const other of [undefined, "https://evil.test", `${FF}/`, "http://firstform.test"]) assert.equal(mcpServerUrlFor(config, other), BASE, String(other));

  const single = mcpOAuthConfig({ ...process.env, SITE_URL: FF });
  assert.ok(single);
  assert.equal(mcpServerUrlFor(single, FF), BASE, "one origin: the URL stays /mcp");
  assert.equal(mcpResource(single, FF_URL)?.consentUrl, `${FF}/oauth/consent`, "and the per-origin URL still works");

  const overridden = mcpOAuthConfig({ ...process.env, SOCIETYER_MCP_OAUTH_CONSENT_URL: OVERRIDE });
  assert.ok(overridden);
  assert.deepEqual([mcpResource(overridden, FF_URL)?.consentUrl, mcpResource(overridden, FF_URL)?.appOrigin], [OVERRIDE, "https://consent.example.test"], "the override wins for every URL");
  assert.deepEqual(consentOrigins(overridden), ["https://consent.example.test"]);
  assert.equal(mcpServerUrlFor(overridden, FF), BASE);

  const ambiguous = mcpOAuthConfig({ ...process.env, SITE_URL: "http://localhost:5173,https://localhost:5173" });
  assert.equal(ambiguous && mcpResource(ambiguous, `${SITE}/mcp/localhost:5173`), null, "two origins with one host: refused");
  const withPath = mcpOAuthConfig({ ...process.env, SITE_URL: `${DDC},${FF}/app` });
  assert.deepEqual(withPath?.appOrigins, [DDC], "only bare origins can be named");
}

// --- Fixture ---------------------------------------------------------------------------------
const modules: Record<string, () => Promise<unknown>> = {
  "./_generated/api.js": () => import("../convex/_generated/api.js"),
  "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./http.js": () => import("../convex/http"),
  "./agentConnectors.js": () => import("../convex/agentConnectors"),
  "./aiAgents.js": () => import("../convex/aiAgents"),
  "./grants.js": () => import("../convex/grants"),
  "./insurance.js": () => import("../convex/insurance"),
  "./deadlines.js": () => import("../convex/deadlines"),
  "./documents.js": () => import("../convex/documents"),
  "./mcpOAuth.js": () => import("../convex/mcpOAuth"),
  "./authThrottle.js": () => import("../convex/authThrottle"),
  "./authorization.js": () => import("../convex/authorization"),
};
const test = convexTest(schema, modules);
const at = "2026-11-01T19:00:00.000Z";
const { ddcId, ffId } = await test.run(async (ctx) => {
  const ddcId = await ctx.db.insert("societies", { name: "DDC North", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const ffId = await ctx.db.insert("societies", { name: "First Form", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  for (const [societyId, subject] of [[ddcId, "ddc"], [ffId, "ff"]] as const) {
    await ctx.db.insert("users", { societyId, role: "Owner", status: "Active", email: `${subject}@origins.test`, displayName: subject, authIssuer: SITE, authSubject: subject, createdAtISO: at });
  }
  return { ddcId, ffId };
});
type Person = "ddc" | "ff";
const as = (person: Person) => test.withIdentity({ issuer: SITE, subject: person, email: `${person}@origins.test`, emailVerified: true });
await as("ddc").mutation(api.agentConnectors.setEnabled, { societyId: ddcId, enabled: true });
await as("ff").mutation(api.agentConnectors.setEnabled, { societyId: ffId, enabled: true });

const CIMD = "https://claude-client.example.com/oauth/client-metadata";
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url !== CIMD) return new Response("not found", { status: 404 });
  return new Response(JSON.stringify({ client_id: CIMD, client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }), {
    status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "max-age=3600" },
  });
}) as typeof fetch;

// --- HTTP helpers ---------------------------------------------------------------------------------
type Json = Record<string, unknown>;
const getJson = async (path: string) => {
  const response = await test.fetch(path, { method: "GET" });
  return { status: response.status, body: await response.json() as Json };
};
const rpc = async (path: string, token: string | null, method = "tools/list", params: Json = {}) => {
  const response = await test.fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "MCP-Protocol-Version": MCP_LATEST_LEGACY_PROTOCOL_VERSION, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, challenge: response.headers.get("www-authenticate") ?? "", text: await response.text() };
};

let flows = 0;
type Flow = { verifier: string; request: string; cookie: string; consent: URL };
async function authorize(resource: string | undefined) {
  const verifier = `verifier-${String(++flows).padStart(4, "0")}-${"x".repeat(40)}`;
  const query = new URLSearchParams({
    response_type: "code", client_id: CIMD, redirect_uri: CALLBACK, code_challenge: await s256Challenge(verifier), code_challenge_method: "S256",
    state: `s${flows}`, scope: CONNECTOR_READ_SCOPES.join(" "), ...(resource ? { resource } : {}),
  });
  const response = await test.fetch(`/oauth/authorize?${query}`, { method: "GET" });
  return { verifier, response, location: response.headers.get("location") };
}
async function startFlow(resource: string | undefined): Promise<Flow> {
  const { verifier, response, location } = await authorize(resource);
  assert.equal(response.status, 302, await response.text());
  const consent = new URL(location ?? "");
  return { verifier, request: consent.searchParams.get("request") ?? "", cookie: (response.headers.get("set-cookie") ?? "").split(";")[0], consent };
}
const consentPage = (flow: Flow) => `${flow.consent.origin}${flow.consent.pathname}`;
type Completion = { action: string; fields: Record<string, string> };
const approve = (person: Person, flow: Flow, societyId: Id<"societies">) =>
  as(person).action(api.mcpOAuth.approve, { request: flow.request, societyId, scopes: ["meetings:read"] }) as Promise<Completion>;
async function complete(completion: Completion, flow: Flow, origin: string) {
  const response = await test.fetch("/oauth/authorize/complete", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: origin, Cookie: flow.cookie },
    body: new URLSearchParams(completion.fields).toString(),
  });
  return { status: response.status, location: response.headers.get("location") };
}
async function tokensFor(flow: Flow, location: string | null, resource?: string) {
  const code = new URL(location ?? "").searchParams.get("code") ?? "";
  const response = await test.fetch("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: CIMD, code_verifier: flow.verifier, ...(resource ? { resource } : {}) }).toString(),
  });
  const body = await response.json() as Json;
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.access_token as string;
}
const requestRow = (flow: Flow) => test.run(async (ctx) => {
  const rows = await ctx.db.query("mcpOAuthRequests").collect();
  const { hashOpaque } = await import("../shared/mcp/oauth");
  const hash = await hashOpaque(flow.request);
  return rows.find((row) => row.requestHash === hash) ?? null;
});
const events = async (eventType: string) => (await test.run((ctx) => ctx.db.query("mcpOAuthEvents").collect())).filter((row) => row.eventType === eventType);

// --- Discovery: consistent for each resource URL ------------------------------------------------------
for (const [url, path] of [[BASE, "/mcp"], [DDC_URL, "/mcp/portal.ddc.test"], [FF_URL, "/mcp/firstform.test"]] as const) {
  const metadataUrl = `${SITE}/.well-known/oauth-protected-resource${path}`;
  const metadata = await getJson(`/.well-known/oauth-protected-resource${path}`);
  assert.equal(metadata.status, 200, path);
  assert.equal(metadata.body.resource, url, "the metadata names the URL the client connected to");
  assert.deepEqual(metadata.body.authorization_servers, [SITE], "one authorization server for every URL");
  const unauthenticated = await rpc(path, null, "ping");
  assert.equal(unauthenticated.status, 401, path);
  assert.ok(unauthenticated.challenge.includes(`resource_metadata="${metadataUrl}"`), `${path}: the 401 points at its own metadata: ${unauthenticated.challenge}`);
  const server = await getJson(`/.well-known/oauth-authorization-server${path}`);
  assert.deepEqual([server.status, server.body.issuer], [200, SITE]);
}
assert.equal((await getJson("/.well-known/oauth-protected-resource")).body.resource, BASE, "the root metadata is unchanged");
for (const path of ["/mcp/evil.test", "/mcp/firstform.test/x", "/mcp/firstform%2Etest"]) {
  assert.equal((await getJson(`/.well-known/oauth-protected-resource${path}`)).status, 404, `metadata ${path}`);
  assert.equal((await getJson(`/.well-known/oauth-authorization-server${path}`)).status, 404, `server metadata ${path}`);
  assert.equal((await rpc(path, null, "ping")).status, 404, `endpoint ${path}`);
}

// --- Each origin's flow lands on its own consent page; only that origin can finish it ---------------
const ffFlow = await startFlow(FF_URL);
assert.equal(consentPage(ffFlow), `${FF}/oauth/consent`, "First Form's URL: First Form's consent page");
assert.deepEqual([(await requestRow(ffFlow))?.resource, (await requestRow(ffFlow))?.consentOrigin], [FF_URL, FF], "the consent origin is stored with the request");
const ffDetails = await as("ff").action(api.mcpOAuth.consentDetails, { request: ffFlow.request }) as { consentOrigin: string };
assert.equal(ffDetails.consentOrigin, FF, "the page learns which origin may decide");
const ffApproval = await approve("ff", ffFlow, ffId);
const wrongOriginBefore = (await events("completion_wrong_origin")).length;
const fromDdc = await complete(ffApproval, ffFlow, DDC);
assert.deepEqual([fromDdc.status, fromDdc.location], [403, null], "an approval posted from the other trusted origin is refused");
assert.equal((await events("completion_wrong_origin")).length, wrongOriginBefore + 1, "and logged");
assert.deepEqual([(await requestRow(ffFlow))?.status, (await requestRow(ffFlow))?.decision?.kind], ["pending", "approve"], "and changes nothing");
assert.equal((await complete(ffApproval, ffFlow, "https://evil.test")).status, 403, "an untrusted origin is refused");
const fromFf = await complete(ffApproval, ffFlow, FF);
assert.equal(fromFf.status, 303, "its own origin finishes it");
const ffToken = await tokensFor(ffFlow, fromFf.location, FF_URL);
assert.equal((await rpc("/mcp/firstform.test", ffToken)).status, 200, "the token works at the URL it was issued for");
for (const path of ["/mcp", "/mcp/portal.ddc.test"]) {
  const elsewhere = await rpc(path, ffToken);
  assert.equal(elsewhere.status, 401, `and not at ${path}`);
  assert.match(elsewhere.text + elsewhere.challenge, /another resource/);
}

const ddcFlow = await startFlow(DDC_URL);
assert.equal(consentPage(ddcFlow), `${DDC}/oauth/consent`, "DDC's URL: DDC's consent page");
const ddcApproval = await approve("ddc", ddcFlow, ddcId);
assert.equal((await complete(ddcApproval, ddcFlow, FF)).status, 403, "the other way round too");
assert.equal((await complete(ddcApproval, ddcFlow, DDC)).status, 303);

// --- Untrusted hints are refused at /authorize and /token --------------------------------------------
for (const resource of [`${SITE}/mcp/evil.test`, `${SITE}/mcp/firstform.test/x`, `${SITE}/mcp?app=firstform.test`, `https://evil.test/mcp/firstform.test`]) {
  const { response, location } = await authorize(resource);
  assert.equal(response.status, 302, resource);
  assert.deepEqual([new URL(location ?? "").origin + new URL(location ?? "").pathname, new URL(location ?? "").searchParams.get("error")], [CALLBACK, "invalid_target"], resource);
}
{
  const flow = await startFlow(FF_URL);
  const done = await complete(await approve("ff", flow, ffId), flow, FF);
  const code = new URL(done.location ?? "").searchParams.get("code") ?? "";
  const response = await test.fetch("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: CIMD, code_verifier: flow.verifier, resource: `${SITE}/mcp/evil.test` }).toString(),
  });
  assert.deepEqual([response.status, ((await response.json()) as Json).error], [400, "invalid_target"], "an untrusted hint at the token endpoint");
}

// --- No hint: unchanged ------------------------------------------------------------------------------
for (const resource of [undefined, BASE, SITE]) {
  const flow = await startFlow(resource);
  assert.equal(consentPage(flow), `${DDC}/oauth/consent`, `${resource ?? "no resource"}: the first SITE_URL origin, as before`);
  assert.deepEqual([(await requestRow(flow))?.resource, (await requestRow(flow))?.consentOrigin], [BASE, DDC]);
  if (resource !== undefined) continue;
  const approval = await approve("ff", flow, ffId);
  assert.equal((await complete(approval, flow, FF)).status, 403, "only the first origin can finish it");
  const done = await complete(approval, flow, DDC);
  assert.equal(done.status, 303);
  const token = await tokensFor(flow, done.location);
  assert.equal((await rpc("/mcp/board/firstform.test", token)).status, 401, "a generic grant never opens Board");
  for (const path of ["/mcp", "/mcp/firstform.test"]) assert.equal((await rpc(path, token)).status, 200, `a token bound to /mcp (a client that sent no resource) works at ${path}`);
}

// Requests stored before the consent origin was: the default origin only.
{
  const flow = await startFlow(FF_URL);
  await test.run(async (ctx) => {
    const row = (await ctx.db.query("mcpOAuthRequests").collect()).find((entry) => entry.consentOrigin === FF && entry.status === "pending");
    if (row) await ctx.db.replace(row._id, { ...Object.fromEntries(Object.entries(row).filter(([key]) => !["_id", "_creationTime", "consentOrigin"].includes(key))) } as typeof row);
  });
  const approval = await approve("ff", flow, ffId);
  assert.equal((await complete(approval, flow, FF)).status, 403, "an older request falls back to the default origin");
  assert.equal((await complete(approval, flow, DDC)).status, 303);
}

// --- SOCIETYER_MCP_OAUTH_CONSENT_URL still wins ------------------------------------------------------
process.env.SOCIETYER_MCP_OAUTH_CONSENT_URL = OVERRIDE;
{
  const flow = await startFlow(FF_URL);
  assert.equal(consentPage(flow), OVERRIDE, "the override is the consent page for a per-origin URL too");
  const approval = await approve("ff", flow, ffId);
  assert.equal((await complete(approval, flow, FF)).status, 403, "and only its origin can finish");
  assert.equal((await complete(approval, flow, "https://consent.example.test")).status, 303);
  assert.equal(consentPage(await startFlow(undefined)), OVERRIDE);
}
delete process.env.SOCIETYER_MCP_OAUTH_CONSENT_URL;

// --- Settings → AI connectors shows the URL for the origin it's on ------------------------------------
const shown = async (origin?: string) => ((await as("ff").query(api.agentConnectors.overview, { societyId: ffId, ...(origin ? { origin } : {}) })) as { endpointUrl: string }).endpointUrl;
assert.equal(await shown(FF), FF_URL);
assert.equal(await shown(DDC), DDC_URL);
assert.equal(await shown("https://evil.test"), BASE);
assert.equal(await shown(), BASE);

{
  const path = "/.well-known/openai-apps-challenge";
  delete process.env.SOCIETYER_OPENAI_APPS_CHALLENGE;
  assert.equal((await test.fetch(path)).status, 404);
  process.env.SOCIETYER_OPENAI_APPS_CHALLENGE = "fixture-proof";
  assert.equal(await (await test.fetch(path)).text(), "fixture-proof");
  delete process.env.SOCIETYER_OPENAI_APPS_CHALLENGE;
}

// Board is an independent OAuth audience even for an existing connection.
{
  const url = boardUrl(FF_URL);
  const path = new URL(url).pathname;
  assert.equal(path, "/mcp/board/firstform.test");
  assert.equal((await as("ff").query(api.agentConnectors.overview, { societyId: ffId, origin: FF })).boardEndpointUrl, url);
  assert.equal((await rpc("/mcp/board/untrusted.test", null)).status, 404);
  for (const endpoint of ["/mcp/board", path]) {
    const metadata = await getJson("/.well-known/oauth-protected-resource" + endpoint);
    assert.equal(metadata.body.resource, SITE + endpoint);
    assert.deepEqual(metadata.body.scopes_supported, BOARD_SCOPES);
    assert.ok((await rpc(endpoint, null)).challenge.includes(BOARD_DEFAULT_SCOPES.join(" ")));
  }
  const pat = await as("ff").action(api.agentConnectors.mintToken, { societyId: ffId, name: "Test personal token" });
  assert.equal((await rpc(path, pat.token)).status, 401);
  assert.equal((await rpc("/mcp/firstform.test", pat.token)).status, 200);
  const flow = await startFlow(url);
  assert.equal(consentPage(flow), FF + "/oauth/consent");
  await test.run(async ctx => {
    const personAccountId = await ctx.db.insert("personAccounts", { status: "Active", createdAtISO: at, updatedAtISO: at });
    for (const subject of ["ff", "alternate"]) {
      const identity = { issuer: SITE, subject, status: "Active" as const };
      const externalIdentityId = await ctx.db.insert("externalIdentities", { ...identity, createdAtISO: at });
      await ctx.db.insert("personIdentityLinks", { personAccountId, externalIdentityId, ...identity, linkedAtISO: at });
    }
  });
  const linked = test.withIdentity({ issuer: SITE, subject: "alternate", "societyer_session.id": "test-session" });
  const linkedDetails = await linked.action(api.mcpOAuth.consentDetails, { request: flow.request });
  assert.deepEqual(linkedDetails.workspaces.map((w: { societyId: string }) => w.societyId), [ffId], "verified linked sign-in");
  const details = await as("ff").action(api.mcpOAuth.consentDetails, { request: flow.request });
  assert.deepEqual(new Set(details.requestedScopes), new Set(BOARD_DEFAULT_SCOPES));
  assert.ok(details.workspaces[0].scopeOptions.every((option: { kind: string }) => option.kind === "read"));
  const decide = (scopes: string[]) => as("ff").action(api.mcpOAuth.approve, { request: flow.request, societyId: ffId, scopes });
  await assert.rejects(decide(["meetings:read", "tasks:write"]), /only supports read/);
  const consent = await decide(BOARD_SCOPES) as Completion;
  const token = await tokensFor(flow, (await complete(consent, flow, FF)).location, url);
  for (const other of ["/mcp", "/mcp/board", "/mcp/firstform.test", "/mcp/board/portal.ddc.test"]) {
    assert.equal((await rpc(other, token)).status, 401, other);
  }
  assert.equal((await rpc("/mcp/full/firstform.test", token)).status, 401);
  const list = JSON.parse((await rpc(path, token)).text).result.tools;
  assert.deepEqual(new Set(list.map((tool: { name: string }) => tool.name)), new Set(BOARD_TOOLS));
  assert.equal(list.filter((entry: any) => entry._meta?.["openai/profile"]).length, 1);
  const getProfile = async (args = {}) => JSON.parse((await rpc(path, token, "tools/call", { name: "get_profile", arguments: args })).text).result;
  const profile = (await getProfile()).structuredContent;
  assert.deepEqual(Object.keys(profile).sort(), ["id", "nickname"]);
  assert.equal(profile.nickname, "First Form");
  assert.match(profile.id, /^[0-9a-f]{64}$/);
  assert.equal((await getProfile({ userId: "other" })).isError, true);
  await test.run(ctx => ctx.db.patch(ffId, { name: "Updated label" }));
  assert.deepEqual((await getProfile()).structuredContent, { id: profile.id, nickname: "Updated label" });
  const uri = list.find((tool: { name: string }) => tool.name === "get_governance_snapshot")._meta.ui.resourceUri;
  assert.match((await rpc(path, token, "resources/read", { uri })).text, /Board brief/);
  assert.match((await rpc(path, token, "tools/call", { name: "create_governance_tasks" })).text, /Unknown tool/);
  const meetingId = await test.run(ctx => ctx.db.insert("meetings", {
    societyId: ffId, type: "Board", title: "Board meeting", electronic: false, scheduledAt: "2025-01-01", status: "Held", attendeeIds: [],
  }));
  const meeting = JSON.parse((await rpc(path, token, "tools/call", { name: "get_meeting", arguments: { meetingId } })).text).result;
  assert.equal(meeting.isError, false, JSON.stringify(meeting));
  assert.deepEqual(meeting.structuredContent.restricted, [], "meeting and minutes can share a single budget");
  const brief = async () => {
    const result = JSON.parse((await rpc(path, token, "tools/call", { name: "get_governance_snapshot" })).text).result;
    assert.equal(result.isError, false, JSON.stringify(result).slice(0,300));
    return result.structuredContent;
  };
  await test.run(async ctx => {
    for (let i = 0; i < 120; i++) {
      await ctx.db.insert("filings", { societyId: ffId, dueDate: "2099-01-01", kind: "Outside window", status: "Open" });
    }
    await ctx.db.insert("filings", { societyId: ffId, dueDate: "2020-01-01", kind: "Annual filing", status: "Open" });
  });
  const within = await brief();
  assert.deepEqual(within.unavailableResources, [], "indexed date bound excludes distant records");
  assert.equal(within.attention.overdueFilings.length, 1);
  assert.deepEqual(within.summaryCounts, {});
  assert.match(within.notice, /Compliance rules were not evaluated/);
  const oversized = await test.run(async ctx => {
    return ctx.db.insert("filings", { societyId: ffId, dueDate: "2010-01-01", kind: "Oversized", status: "Open", notes: "X".repeat(530000) });
  });
  assert.deepEqual((await brief()).unavailableResources, ["filings"], "one large record triggers the byte limit");
  await test.run(ctx => ctx.db.delete(oversized));
  await test.run(async ctx => {
    for (let i = 0; i < 110; i++) {
      await ctx.db.insert("filings", { societyId: ffId, dueDate: "2021-01-01", kind: "Large section", status: "Open" });
    }
  });
  const limited = await brief();
  assert.deepEqual(limited.unavailableResources, ["filings"]);
  assert.deepEqual(limited.attention.overdueFilings, [], "an oversized section cannot leak partial results");
  await test.run(async ctx => {
    for (let i = 0; i < 50; i++) {
      await ctx.db.insert("meetings", { societyId: ffId, title: "問".repeat(200), location: "字".repeat(200), type: "Board",
        electronic: false, scheduledAt: "2023-05-15", status: "Held", attendeeIds: [] });
    }
  });
  const meetings = async (limit: number) => JSON.parse((await rpc(path, token, "tools/call",
    { name: "list_meetings", arguments: { limit } })).text).result;
  assert.match((await meetings(50)).content[0].text, /result is too large/, "UTF-8 result byte limit");
  assert.equal((await meetings(1)).isError, false);
  const grants = await test.run(ctx => ctx.db.query("agentGrants").collect());
  assert.ok(grants.some((grant) => grant.societyId === ffId && grant.kind === "oauth" && !grant.boardResource && !grant.revokedAtISO));
  const board = grants.find((grant) => grant.boardResource === url)!;
  await test.run(ctx => ctx.db.patch(board._id, { rateWindowCount: 20, rateWindowStartMs: Math.floor(Date.now()/60000)*60000 }));
  assert.equal((await rpc(path, token)).status, 429);
}

// Full uses the same catalog for JSON actions and MCP. Test through real HTTP routes.
{
  const path = "/mcp/full/firstform.test";
  const url = SITE + path;
  const openapi = await getJson(path + "/openapi.json");
  assert.equal(openapi.status, 200);
  assert.equal(openapi.body.openapi, "3.1.0");
  const operations = openapi.body.paths as Record<string, any>;
  assert.deepEqual(new Set(Object.keys(operations)), new Set(FULL_TOOLS.map(name => "/actions/" + name)));
  assert.equal(operations["/actions/create_deadline"].post.responses["202"].content["application/json"].schema.properties.status.const, "pending_approval");
  assert.equal((await getJson("/mcp/board/firstform.test/openapi.json")).status, 404);
  assert.equal((await getJson("/mcp/full/other.test/openapi.json")).status, 404);
  assert.equal((await rpc(path, ffToken)).status, 401);
  const flow = await startFlow(url);
  assert.equal(consentPage(flow), FF + "/oauth/consent");
  const details = await as("ff").action(api.mcpOAuth.consentDetails, { request: flow.request });
  assert.ok(details.requestedScopes.every((s: string) => s.endsWith(":read")));
  assert.ok(details.workspaces[0].scopeOptions.some((s: { permission: string }) => s.permission === "financials:write"));
  const decision = await as("ff").action(api.mcpOAuth.approve, {
    request: flow.request, societyId: ffId, scopes: FULL_SCOPES.map(s => s.permission),
  }) as Completion;
  const token = await tokensFor(flow, (await complete(decision, flow, FF)).location, url);
  for (const other of ["/mcp", "/mcp/firstform.test", "/mcp/board/firstform.test", "/mcp/full/portal.ddc.test"]) {
    assert.equal((await rpc(other, token)).status, 401);
  }
  const tools = JSON.parse((await rpc(path, token)).text).result.tools;
  assert.deepEqual(new Set(tools.map((tool: any) => tool.name)), new Set(FULL_TOOLS));
  for (const tool of tools) {
    const operation = operations["/actions/" + tool.name].post;
    assert.deepEqual(operation.requestBody.content["application/json"].schema, tool.inputSchema);
    assert.deepEqual(operation.security[0].societyer, tool.securitySchemes[0].scopes);
  }
  const action = async (name: string, args = {}, credential = token) => {
    const res = await test.fetch(path + "/actions/" + name, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + credential }, body: JSON.stringify(args),
    });
    return { code: res.status, data: await res.json() as any };
  };
  assert.equal((await action("get_profile")).data.nickname, "Updated label");
  assert.equal((await action("create_deadline", { societyId: ddcId })).code, 400);
  assert.equal((await action("approve_tool_draft")).code, 403);
  const { grantId, policyId, foreignPolicy } = await test.run(async ctx => {
    const grantId = await ctx.db.insert("grants", { societyId: ffId, title: "Grant A", status: "Active", funder: "Funder", createdAtISO: at });
    const policy = { status: "Active", kind: "GeneralLiability", insurer: "Example insurance", policyNumber: "HIDDEN-POLICY-NUMBER",
      startDate: "2026-01-01", endDate: "2027-01-01", renewalDate: "2026-12-01", createdAtISO: at, updatedAtISO: at };
    const policyId = await ctx.db.insert("insurancePolicies", { societyId: ffId, ...policy });
    const foreignPolicy = await ctx.db.insert("insurancePolicies", { societyId: ddcId, ...policy });
    return { grantId, policyId, foreignPolicy };
  });
  assert.equal((await action("list_grants")).data.items[0].id, grantId);
  const insurance = await action("list_insurance_policies");
  assert.equal(insurance.data.items[0].id, policyId);
  assert.doesNotMatch(JSON.stringify(insurance.data), /HIDDEN-POLICY-NUMBER/);
  const term = { policyNumber: "TEST-RENEWAL", startDate: "2027-01-01", endDate: "2028-01-01" };
  assert.equal((await action("create_insurance_renewal", { policyId: foreignPolicy, ...term })).code, 400);
  const proposed = await action("create_deadline", { title: "AGM package", category: "Other", dueDate: "2027-03-10" });
  assert.equal(proposed.code, 202, JSON.stringify(proposed.data));
  assert.ok(proposed.data.approveUrl.startsWith(FF + "/app/agent-tools?"));
  assert.equal(proposed.data.status, "pending_approval");
  const count = async () => (await test.run(ctx => ctx.db.query("deadlines").collect())).length;
  assert.equal(await count(), 0);
  const approveDraft = (id: Id<"aiToolDrafts">) => as("ff").mutation(api.aiAgents.approveToolDraft, { societyId: ffId, id });
  const director = test.withIdentity({ issuer: SITE, subject: "director" });
  const meeting = await test.run(async ctx => {
    await ctx.db.insert("users", { societyId: ffId, role: "Director", status: "Active", email: "director@origins.test",
      displayName: "Director", authIssuer: SITE, authSubject: "director", createdAtISO: at });
    return ctx.db.insert("meetings", { societyId: ffId, type: "Board", title: "Board meeting",
      electronic: false, status: "Held", scheduledAt: "2026-05-01", attendeeIds: [] });
  });
  const notes = await action("add_meeting_action_items", { meetingId: meeting, items: [{ text: "Confirm the venue" }] });
  assert.equal(notes.code, 202);
  const visible = await director.query(api.aiAgents.listToolDrafts, { societyId: ffId, status: "draft", focus: proposed.data.draftId });
  assert.deepEqual(visible.map((draft: any) => draft._id), [notes.data.draftId], "director sees meeting changes but not a restricted deadline");
  await assert.rejects(director.mutation(api.aiAgents.rejectToolDraft, { societyId: ffId, id: proposed.data.draftId }), /restricted/);
  await director.mutation(api.aiAgents.rejectToolDraft, { societyId: ffId, id: notes.data.draftId });
  await approveDraft(proposed.data.draftId);
  assert.equal(await count(), 1);
  await assert.rejects(approveDraft(proposed.data.draftId), /executed/);
  for (const [name, input] of [
    ["create_grant_report", { grantId, title: "Annual grantee report", dueDate: "2027-05-30" }],
    ["create_document", { title: "Proposed agenda", content: "Example agenda" }],
    ["create_insurance_renewal", { policyId, ...term }],
  ] as const) {
    const response = JSON.parse((await rpc(path, token, "tools/call", { name, arguments: input })).text).result;
    assert.equal(response.isError, false, JSON.stringify(response));
    const id = response.structuredContent.draftId;
    const result = name === "create_document"
      ? await director.mutation(api.aiAgents.approveToolDraft, { societyId: ffId, id })
      : await approveDraft(id);
    assert.equal(result.status, "executed");
  }
  assert.equal((await action("list_grant_reports")).data.items[0].grantId, grantId);
  await test.run(ctx => ctx.db.patch(ffId, { disabledModules: ["insurance"] }));
  assert.equal((await action("list_insurance_policies")).code, 403);
  await test.run(ctx => ctx.db.patch(ffId, { disabledModules: [] }));
  const restricted = await startFlow(url);
  const readOnly = await approve("ff", restricted, ffId);
  const reader = await tokensFor(restricted, (await complete(readOnly, restricted, FF)).location, url);
  assert.equal((await action("list_meetings", {}, token)).code, 401, "replaced grant cannot inherit other permissions");
  assert.equal((await action("create_deadline", {}, reader)).code, 403, "Full requires explicit write permissions");
  assert.equal((await action("list_meetings", { limit: 1 }, reader)).code, 200);
}
// Same identity, client and Board URL. Only the organization changes.
{
  const owner = as("ddc");
  const secondId = await test.run(async (ctx) => {
    const societyId = await ctx.db.insert("societies", {
      name: "Example Society", isCharity: false, isMemberFunded: false, updatedAt: 0,
    });
    await ctx.db.insert("users", {
      societyId, role: "Owner", status: "Active", email: "ddc@origins.test",
      displayName: "ddc", authIssuer: SITE, authSubject: "ddc", createdAtISO: at,
    });
    return societyId;
  });
  const url = boardUrl(DDC_URL);
  const path = new URL(url).pathname;
  const connect = async (flow: Flow, societyId: Id<"societies">) => {
    const decision = await owner.action(api.mcpOAuth.approve, {
      request: flow.request, societyId, scopes: ["society:read"],
    });
    return tokensFor(flow, (await complete(decision, flow, DDC)).location, url);
  };
  const profile = async (token: string) => {
    const result = await rpc(path, token, "tools/call", { name: "get_profile", arguments: {} });
    assert.equal(result.status, 200);
    return JSON.parse(result.text).result.structuredContent.nickname;
  };
  const first = await startFlow(url);
  const details = await owner.action(api.mcpOAuth.consentDetails, { request: first.request });
  assert.deepEqual(details.workspaces.map(({ societyId, connectorsEnabled }) => [societyId, connectorsEnabled]),
    [[ddcId, true], [secondId, false]], "a new organization does not inherit account access");
  await assert.rejects(connect(first, secondId), /turned off/);
  const tokenA = await connect(first, ddcId);
  await owner.mutation(api.agentConnectors.setEnabled, { societyId: secondId, enabled: true });
  const tokenB = await connect(await startFlow(url), secondId);
  assert.equal(await profile(tokenA), "DDC North", "the second consent cannot switch the first connection");
  assert.equal(await profile(tokenB), "Example Society");
  await owner.mutation(api.agentConnectors.setEnabled, { societyId: ddcId, enabled: false });
  assert.equal((await rpc(path, tokenA)).status, 403);
  assert.equal(await profile(tokenB), "Example Society", "pausing one organization leaves the other connected");
}
console.log("One login, two organizations on the same portal: separate consent, reads and opt-out passed.");
console.log("Full OAuth, OpenAPI parity, bounded reads, proposal approvals and workspace isolation passed.");
console.log("Societyer Board isolation, read budgets and OAuth checks passed.");
console.log("MCP OAuth origin checks passed: per-origin metadata and challenges, each origin's own consent page, completion only from the bound origin, untrusted hints refused, no-hint and override unchanged, token audience per URL, Settings URL per origin.");
