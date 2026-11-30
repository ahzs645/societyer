/**
 * A self-hosted Paperless is often only reachable on its local network.
 * Societyer probes it from the browser before opening a Paperless link, and
 * the server labels a Paperless that didn't answer as "unreachable" rather
 * than a failed request.
 */
import assert from "node:assert/strict";
import { checkSourceReachable, paperlessOriginOf } from "../src/lib/sourceReachability";
import { isPaperlessUnreachableMessage } from "../convex/providers/paperless";

// Which links are Paperless links.
assert.equal(paperlessOriginOf("https://paperless.k8s.example.org/documents/12/details"), "https://paperless.k8s.example.org");
assert.equal(paperlessOriginOf("https://docs.example.org/documents/12/details"), "https://docs.example.org", "a Paperless document path on any host");
assert.equal(paperlessOriginOf("https://docs.example.org/api/documents/12/download/"), "https://docs.example.org");
assert.equal(paperlessOriginOf("https://archive.example.org/x.pdf", "https://archive.example.org/"), "https://archive.example.org", "the configured server");
assert.equal(paperlessOriginOf("https://drive.google.com/file/d/abc/view"), null);
assert.equal(paperlessOriginOf("https://example.org/paperless-guide"), null, "a path mentioning paperless is not the server");
assert.equal(paperlessOriginOf("imports/over-the-edge-paperless/a.pdf"), null, "relative paths are not links");
assert.equal(paperlessOriginOf("javascript:alert(1)"), null);
assert.equal(paperlessOriginOf(undefined), null);

// The probe: any answer is reachable, a network failure is not, and results are reused.
const calls: string[] = [];
let answer: "ok" | "fail" = "ok";
globalThis.fetch = (async (input: string | URL | Request) => {
  calls.push(String(input));
  if (answer === "fail") throw new TypeError("Failed to fetch");
  return new Response(null, { status: 200 });
}) as typeof fetch;

const up = "https://paperless.up.example.org";
assert.equal(await checkSourceReachable(up), true);
assert.equal(await checkSourceReachable(up), true);
assert.equal(calls.length, 1, "a recent answer is reused");
assert.match(calls[0], /^https:\/\/paperless\.up\.example\.org\/favicon\.ico\?/);

answer = "fail";
assert.equal(await checkSourceReachable(up), true, "still cached");
assert.equal(await checkSourceReachable(up, { force: true }), false, "a forced re-check sees it go down");
const down = "https://paperless.down.example.org";
const [a, b] = await Promise.all([checkSourceReachable(down), checkSourceReachable(down)]);
assert.equal(a, false);
assert.equal(b, false);
assert.equal(calls.filter((url) => url.startsWith(down)).length, 1, "concurrent checks share one probe");

// The server's wording for a Paperless that didn't answer.
assert.equal(isPaperlessUnreachableMessage("Paperless-ngx isn't reachable from the Societyer server (x: no connection)."), true);
assert.equal(isPaperlessUnreachableMessage("Paperless-ngx request failed with status 401."), false);
assert.equal(isPaperlessUnreachableMessage(undefined), false);

console.log("source reachability: ok");
