// Public discovery only. No credentials, registrations, customer sessions or records.
import { strict as assert } from "node:assert";

const issuer = "https://industrious-cricket-610.convex.site";
const hosts = ["portal.ddcnorth.com", "portal.1stform.ca"];
const read = (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(12000) });
const server = await (await read(issuer + "/.well-known/oauth-authorization-server")).json();
assert.equal(server.issuer, issuer);
assert.ok(server.code_challenge_methods_supported?.includes("S256"));

for (const host of hosts) {
  const path = "/mcp/full/" + host;
  const url = issuer + path;
  const metadataUrl = issuer + "/.well-known/oauth-protected-resource" + path;
  const response = await read(metadataUrl);
  if (!response.ok) {
    console.error(host, "Full discovery unavailable, HTTP", response.status);
    process.exitCode = 1;
    continue;
  }
  const metadata = await response.json();
  assert.equal(metadata.resource, url);
  assert.equal(metadata.resource_name, "Societyer Full");
  assert.deepEqual(metadata.authorization_servers, [issuer]);
  assert.ok(metadata.scopes_supported.includes("society:read"));
  assert.ok(metadata.scopes_supported.includes("tasks:write"));
  const spec = await (await read(url + "/openapi.json")).json();
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.servers[0].url, url);
  assert.equal(Object.keys(spec.paths).length, 21);
  assert.ok(spec.paths["/actions/create_deadline"].post.responses["202"]);
  const challenge = await read(url, {
    method: "POST",
    headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "societyer-smoke", version: "1" } } }),
  });
  assert.equal(challenge.status, 401);
  assert.ok(challenge.headers.get("www-authenticate")?.includes('resource_metadata="' + metadataUrl + '"'));
  console.log(host, "passed public discovery, PKCE and the anonymous sign-in challenge");
}
