// Offline interaction check. No popups, network requests or system clipboard.
import assert from "node:assert/strict";
import React from "react";
import { create, act, type ReactTestRenderer } from "react-test-renderer";
import { AssistantConnections } from "../src/features/aiConnectors/AssistantConnections";
import listings from "../shared/mcp/chatgptListings.json";
import { CHATGPT_DIRECTORY, type AssistantGrant } from "../shared/mcp/assistantSetup";

const workspace = "Example Society";
const full = "https://example.convex.site/mcp/full/example.org";
const board = "https://example.convex.site/mcp/board/example.org";
const clipboard: string[] = [];
const details = { open: false };
let blocked = false;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  clipboard: { async writeText(address: string) {
    if (blocked) throw Error("Clipboard access denied");
    clipboard.push(address);
  } },
} });
Object.assign(globalThis, { window: {
  isSecureContext: true, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
} });

const view = (grants: AssistantGrant[] = []) =>
  <AssistantConnections workspace={workspace} grants={grants} full={full} board={board} />;
let ui!: ReactTestRenderer;
act(() => { ui = create(view(), { createNodeMock: node => node.type === "details" ? details : null }); });
const chat = () => ui.root.findAllByType("a").find(a => a.props.href.startsWith("https://chatgpt.com/"))!;
const mode = (name: string) => ui.root.findAllByType("button").find(b => b.children.includes(name))!;
const contents = () => JSON.stringify(ui.toJSON());
try {
  assert.equal(chat().props.href, CHATGPT_DIRECTORY);
  assert.equal(chat().props.target, "_blank");
  assert.match(chat().props.rel, /noreferrer/);
  assert.ok(chat().children.includes("Connect to ChatGPT"));
  await act(async () => { chat().props.onClick(); });
  assert.equal(details.open, true);
  assert.deepEqual(clipboard, [full]);
  assert.match(contents(), /Server URL copied/);

  act(() => mode("Read only").props.onClick());
  assert.doesNotMatch(contents(), /Server URL copied/);
  assert.equal(ui.root.findByType("code").children[0], board);
  blocked = true;
  await act(async () => { chat().props.onClick(); });
  assert.match(contents(), /copy it manually/);
  blocked = false;
  await act(async () => { mode(" Copy URL").props.onClick(); });
  assert.deepEqual(clipboard, [full, board]);

  const expiresAtISO = new Date(Date.now() + 60000).toISOString();
  const grant: AssistantGrant = { kind: "oauth", expiresAtISO, fullAccess: true,
    sessions: [{ redirectHost: "chatgpt.com", expiresAtISO }] };
  act(() => ui.update(view([grant])));
  assert.equal(chat().props.href, CHATGPT_DIRECTORY, "Full cannot mark Board connected");
  act(() => mode("Read and propose changes").props.onClick());
  assert.ok(chat().children.includes("Open ChatGPT"));
  assert.equal(chat().props.onClick, undefined);
  assert.equal(ui.root.findAllByType("details").length, 0);

  const id = "plugin_asdk_app_fixture";
  Object.assign(listings, { [full]: id });
  act(() => ui.update(view([{ ...grant, revokedAtISO: new Date().toISOString() }])));
  assert.equal(chat().props.href, CHATGPT_DIRECTORY + "/" + id);
  assert.equal(chat().props.onClick, undefined, "a listing needs no clipboard write");
  assert.equal(ui.root.findAllByType("details").length, 0);
} finally {
  act(() => ui.unmount());
  Reflect.deleteProperty(listings, full);
}
console.log("ChatGPT Settings passed for direct links, clipboard fallback, grant changes and access levels.");
