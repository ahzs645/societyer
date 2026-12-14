// No network or account needed. Exercise both the signed-in display rules and the public helper.
import assert from "node:assert/strict";
import { claudeSetup, connectedTo, listingFor, type AssistantGrant } from "../shared/mcp/assistantSetup";
import worker from "../workers/board-setup/index";

const server = "https://industrious-cricket-610.convex.site/mcp/full/portal.ddcnorth.com";
const id = "plugin_asdk_app_0123456789";
const listings = { [server]: id };
assert.equal(listingFor(server, listings), "https://chatgpt.com/plugins/" + id);
assert.equal(listingFor(server.replace("/full/", "/board/"), listings), null);
assert.equal(listingFor(server.replace("portal.ddcnorth.com", "portal.1stform.ca"), listings), null);
for (const bad of ["", "plugin_asdk_app_sites_private", "https://untrusted.test", id + "?other", id + "/../other", true]) {
  assert.equal(listingFor(server, { [server]: bad }), null);
}
assert.equal(new URL(claudeSetup(server, "Societyer Full")).searchParams.get("connectorUrl"), server);
const now = Date.UTC(2026, 11, 14);
const expiresAtISO = new Date(now + 1000).toISOString();
const expired = new Date(now).toISOString();
const session = { redirectHost: "chatgpt.com", expiresAtISO };
const grant: AssistantGrant = { kind: "oauth", expiresAtISO, clientHost: "chatgpt.com", fullAccess: true, sessions: [session] };
const active = (patch: Partial<AssistantGrant>) => connectedTo({ ...grant, ...patch }, "chatgpt.com", "full", now);
assert.equal(active({}), true);
assert.equal(active({ clientHost: undefined }), true, "registered callback is present on a dynamic client");
const site = { ...grant, clientHost: undefined, sessions: [{ ...session, redirectHost: "societyer.user.chatgpt.site" }] };
assert.equal(active(site), true);
assert.equal(active({ ...site, sessions: [{ ...site.sessions[0], expiresAtISO: expired }] }), false);
assert.equal(active({ ...site, sessions: [{ ...session, redirectHost: "fake.chatgpt.site.example.org" }] }), false);
assert.equal(connectedTo(site, "claude.ai", "full", now), false);
assert.equal(connectedTo({ ...site, boardOnly: true }, "chatgpt.com", "board", now), false);
assert.equal(connectedTo(grant, "claude.ai", "full", now), false);
assert.equal(connectedTo(grant, "chatgpt.com", "board", now), false);
for (const patch of [
  { revokedAtISO: expired }, { expiresAtISO: expired }, { sessions: [] }, { kind: "token" as const },
  { clientHost: "untrusted.test" }, { sessions: [{ ...session, expiresAtISO: expired }] },
  { sessions: [{ ...session, redirectHost: "chatgpt.com.untrusted.test" }] }, { fullAccess: false },
]) assert.equal(active(patch), false);
const page = (suffix: string, method = "GET") => worker.fetch(new Request("https://setup.test/" + suffix, { method }));
assert.equal(page("oauth").status, 404);
assert.equal(page("", "POST").status, 405);
assert.equal(await page("", "HEAD").text(), "");
assert.doesNotMatch(await page("?portal=untrusted.test&mode=full").text(), /untrusted\.test|id="start"/);
const html = await page("?portal=portal.ddcnorth.com&mode=full").text();
assert.ok(html.includes(server));
assert.doesNotMatch(html, /<iframe|Cedar Harbour/);
assert.equal(page("").headers.get("referrer-policy"), "no-referrer");
console.log("Assistant connections passed for active sessions, expiry, provider and mode isolation, listing links and portal selection.");
