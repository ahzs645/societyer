import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import { issuer, portals } from "../shared/mcp/hostedPortals";
import { BOARD_DEFAULT_SCOPES } from "../shared/mcp/board";
import { fullOpenApi } from "../shared/mcp/openapi";

const root = process.argv[2] || "dist-plugins";
const site = "https://private.example.org";
for (const { host } of portals) {
  for (const mode of ["board", "full"]) {
    const dir = resolve(root, host, mode);
    const resource = issuer + "/mcp/" + mode + "/" + host;
    for (const platform of ["openai", "claude"]) {
      const zip = await JSZip.loadAsync(await readFile(`${dir}/societyer-${mode}-${platform}.zip`), { checkCRC32: true });
      const openai = platform === "openai";
      const manifest = JSON.parse(await zip.file(openai ? ".codex-plugin/plugin.json" : ".claude-plugin/plugin.json")!.async("text"));
      const server = JSON.parse(await zip.file(".mcp.json")!.async("text")).mcpServers.societyer;
      assert.equal(manifest.name, "societyer-" + mode);
      assert.equal(server.url, resource);
      if (openai) {
        const auth = server.extensions["com.openai"].auth;
        assert.equal(auth.resource, resource);
        assert.deepEqual(auth.defaultScopes, BOARD_DEFAULT_SCOPES);
        assert.equal(auth.client.mode, "cimd");
        if (mode === "full") assert.match(await zip.file(manifest.extensions["com.openai"].onboardingSkill.slice(2))!.async("text"), /get_profile/);
      } else assert.deepEqual(server, { type: "http", url: resource });
      const skills = zip.file(/^skills\/[^/]+\/SKILL.md$/);
      assert.equal(skills.length, mode === "full" && openai ? 3 : 2);
      for (const path of Object.keys(zip.files)) {
        const bytes = await zip.file(path)!.async("nodebuffer");
        assert.deepEqual(bytes, await readFile(`${dir}/${platform}/plugins/${manifest.name}/${path}`));
        if (!path.endsWith(".png")) assert.doesNotMatch(bytes.toString(), /soc_(?:mat|mcp|mrt|dcs)_|Bearer |BEGIN PRIVATE KEY/);
      }
    }
    if (mode === "full") await exerciseWeb(dir, resource);
  }
}
console.log("Both portals passed archive, web discovery, OAuth isolation, refresh, proposal and disconnect checks.");

async function exerciseWeb(dir: string, resource: string) {
  const spec = JSON.parse(await readFile(dir + "/openapi.json", "utf8"));
  assert.deepEqual(spec, JSON.parse(JSON.stringify(fullOpenApi(resource))));
  const worker = (await import(pathToFileURL(dir + "/web/server/index.js").href)).default;
  const db = new DatabaseSync(":memory:");
  db.exec(await readFile(dir + "/web/drizzle/0000_connections.sql", "utf8"));
  const env = {
    APP_ORIGIN: site, CONNECTION_KEY: Buffer.alloc(32, 5).toString("base64"), CLIENT_ID: "test",
    DB: { prepare(sql: string) {
      const statement = db.prepare(sql);
      return { bind: (...args: string[]) => ({ first: () => statement.get(...args), run: () => ({ meta: statement.run(...args) }) }) };
    } },
  };
  function request(path: string, method = "GET", user = "first", body?: string, origin = site): Promise<Response> {
    const headers = new Headers();
    if (user) headers.set("oai-authenticated-user-id", user);
    if (method === "POST") headers.set("Origin", origin);
    if (body) headers.set("Content-Type", "application/json");
    return worker.fetch(new Request(site + path, { method, headers, body }), env);
  }
  const rpc = async (method: string, params = {}, user = "first") =>
    (await request("/mcp", "POST", user, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))).json();
  const invoke = async (name: string, user = "first") => (await rpc("tools/call", { name, arguments: {} }, user)).result;
  const actual = globalThis.fetch;
  const calls: string[] = [];
  let challenge = "";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    assert.equal(init?.redirect, "error");
    if (url === issuer + "/oauth/token") {
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("resource"), resource);
      assert.equal(form.get("client_id"), "test");
      const first = form.get("grant_type") === "authorization_code";
      if (first) {
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier")!));
        assert.equal(Buffer.from(hash).toString("base64url"), challenge);
      } else assert.equal(form.get("refresh_token"), "fixture-refresh");
      return Response.json({ access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: first ? 1 : 3600 });
    }
    if (url === issuer + "/oauth/revoke") return new Response(null);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-access");
    assert.ok(url.startsWith(resource + "/actions/"));
    if (url.endsWith("create_deadline")) return Response.json({ status: "pending_approval" }, { status: 202 });
    if (url.endsWith("create_governance_tasks")) throw Error("Unknown outcome");
    if (url.endsWith("list_tasks")) return new Response(null, { status: 403 });
    if (url.endsWith("list_meetings")) return new Response(null, { status: 401 });
    return Response.json({ nickname: "Fixture" });
  };
  try {
    assert.equal((await request("/", "GET", "")).status, 401);
    const landing = await request("/");
    // Suppressing Origin on the sign-in form would break the CSRF check.
    assert.equal(landing.headers.get("Referrer-Policy"), "same-origin");
    assert.match(await landing.text(), /Continue with Societyer/);
    assert.equal((await request("/connect", "POST", "first", undefined, "https://foreign.example")).status, 403);
    assert.equal((await request("/mcp", "POST", "first", "a".repeat(65537))).status, 413);
    assert.deepEqual((await rpc("server/discover")).result.supportedVersions, ["2026-07-28"]);
    const tools = (await rpc("tools/list")).result.tools;
    assert.equal(tools.filter(t => t.annotations.readOnlyHint).length, 14);
    assert.equal(tools.filter(t => !t.annotations.readOnlyHint).length, 7);
    assert.deepEqual(tools.map(t => "/actions/" + t.name), Object.keys(spec.paths));
    assert.equal((await invoke("get_profile")).isError, true);
    assert.equal((await invoke("get_profile", "")).isError, true);
    const start = await request("/connect", "POST");
    const consent = new URL(start.headers.get("Location")!);
    assert.equal(consent.origin + consent.pathname, issuer + "/oauth/authorize");
    assert.equal(consent.searchParams.get("resource"), resource);
    assert.equal(consent.searchParams.get("scope"), BOARD_DEFAULT_SCOPES.join(" "));
    challenge = consent.searchParams.get("code_challenge")!;
    const callback = "/oauth/callback?code=test&state=" + consent.searchParams.get("state") + "&iss=" + issuer;
    for (const invalid of [await request(callback, "GET", "second"), await request(callback + "x")]) {
      assert.equal(invalid.headers.get("Location"), site + "/?denied");
    }
    assert.equal(calls.length, 0);
    assert.equal((await request(callback)).headers.get("Location"), site + "/");
    assert.equal((await request(callback)).headers.get("Location"), site + "/?denied");
    assert.doesNotMatch(JSON.stringify(db.prepare("SELECT * FROM connections").all()), /fixture-/);
    assert.match(await (await request("/")).text(), /Workspace linked/);
    assert.doesNotMatch(await (await request("/", "GET", "second")).text(), /Workspace linked/);
    assert.equal((await invoke("get_profile", "second")).isError, true);
    assert.equal((await rpc("tools/call", { name: "../oauth/token" })).error.code, -32602);
    assert.equal(calls.length, 1);
    const racing = await Promise.all([invoke("get_profile"), invoke("get_profile")]);
    assert.ok(racing.some(item => item.structuredContent?.nickname === "Fixture"));
    assert.equal(calls.filter(url => url.endsWith("/oauth/token")).length, 2);
    assert.equal(calls.length, 3);
    assert.equal((await invoke("list_tasks")).isError, true);
    assert.equal((await invoke("create_deadline")).structuredContent.status, "pending_approval");
    assert.equal((await invoke("create_governance_tasks")).isError, true);
    assert.equal(calls.filter(s => s.endsWith("create_governance_tasks")).length, 1);
    assert.equal((await invoke("list_meetings")).isError, true);
    await request("/disconnect", "POST");
    assert.equal((await invoke("get_profile")).isError, true);
    assert.equal(calls.at(-1), issuer + "/oauth/revoke");
    assert.equal(db.prepare("SELECT * FROM connections").all().length, 0);
  } finally { globalThis.fetch = actual; db.close(); }
}
