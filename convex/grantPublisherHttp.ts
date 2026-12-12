import type { HttpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { GRANT_LIMITS, object, onlyKeys, sha256 } from "../shared/grantDiscovery/protocol";

const headers = { "Cache-Control": "no-store" };
async function readRequest(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing request.");
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > GRANT_LIMITS.requestBytes) { await reader.cancel(); throw new Error("Request too large."); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const body = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  onlyKeys(body, ["operation", "data"]);
  if (typeof body.operation !== "string" || body.operation.length > 40) throw new Error("Invalid operation.");
  return { operation: body.operation, ...(body.data !== undefined ? { data: body.data } : {}) };
}

/** Host-held bearer key; no CORS or browser credentials. Never logs request contents. */
export function registerGrantPublisherRoutes(http: HttpRouter) {
  http.route({ path: "/grant-publisher", method: "POST", handler: httpAction(async (ctx, request) => {
    const key = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!key) return Response.json({ error: "Access denied." }, { status: 403, headers });
    const keyHash = await sha256(key);
    if (!await ctx.runQuery(internal.grantPublisher.authenticate, { keyHash })) return Response.json({ error: "Access denied." }, { status: 403, headers });
    let body: Awaited<ReturnType<typeof readRequest>>;
    try { body = await readRequest(request); }
    catch { return Response.json({ error: "Invalid grants request or request exceeds 256 KiB." }, { status: 400, headers }); }
    try {
      // dispatch checks the key again in the same transaction as the writes.
      const outcome = await ctx.runMutation(internal.grantPublisher.dispatch, { keyHash, ...body });
      if (outcome.status === "denied") return Response.json({ error: "Access denied." }, { status: 403, headers });
      return Response.json(outcome.result, { headers });
    } catch {
      return Response.json({ error: "Grant publication rejected. Check the source subscription, publication counts and digests, and whether another publication has committed. An interrupted upload can be retried with the same publication." }, { status: 409, headers });
    }
  }) });
}
