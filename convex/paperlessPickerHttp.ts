import type { HttpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { hostedPrincipal } from "./lib/authIdentity";
import { pinnedSiteCors } from "./sharePointHttp";
import { paperlessServerAccess } from "./paperless";
import { serverTransport } from "./providers/paperless";
import { readPaperlessFile, searchPaperlessPage } from "../shared/paperless/picker";

export function registerPaperlessPicker(http: HttpRouter) {
  const path = "/paperless/picker";
  const cors = (req: Request) => pinnedSiteCors(req, "POST, OPTIONS");
  http.route({ path, method: "OPTIONS", handler: httpAction(async (_ctx, req) => {
    const headers = cors(req);
    return new Response(null, { status: headers ? 204 : 403, headers: headers ?? {} });
  }) });
  http.route({ path, method: "POST", handler: httpAction(async (ctx, req) => {
    const headers = cors(req);
    if (!headers) return new Response("Origin denied.", { status: 403 });
    if (hostedPrincipal(await ctx.auth.getUserIdentity()).kind !== "user") return new Response("Sign in to browse Paperless.", { status: 401, headers });
    const args = await req.json().catch(() => null);
    if (!args || typeof args.connectionDate !== "string" || !["search", "preview", "original", "link"].includes(args.kind)) {
      return new Response("Invalid picker request.", { status: 400, headers });
    }
    // This uses the archive-wide import permission: server mode reads with a shared vault token.
    try {
      await ctx.runQuery(api.paperless.authorizeMeetingImport, { societyId: args.societyId, actingUserId: args.actingUserId });
    } catch {
      return new Response("You do not have access to browse this archive.", { status: 403, headers });
    }
    try {
      const access = await paperlessServerAccess(ctx, args.societyId, args.connectionDate);
      if (access.demo) throw new Error("Choose a connected Paperless archive.");
      const transport = serverTransport(access.credential);
      if (args.kind === "search") {
        if (typeof args.search !== "string") throw new Error("Enter a search or document link.");
        return Response.json(await searchPaperlessPage(transport, args.search, args.page), { headers });
      }
      if (args.kind === "link") {
        if (!Number.isSafeInteger(args.id) || args.id < 1) throw new Error("Choose a Paperless document.");
        const { items: [item] } = await searchPaperlessPage(transport, String(args.id), 1);
        if (item?.id !== args.id) throw new Error("Paperless returned a different document. Choose it again.");
        const documentId = await ctx.runMutation(internal.paperless.recordPickerLink, {
          societyId: args.societyId, connectionDate: args.connectionDate, actingUserId: args.actingUserId,
          id: item.id, url: item.url, title: item.title, fileName: item.fileName, mimeType: item.mimeType, fields: args.fields,
        });
        return Response.json({ documentId }, { headers });
      }
      const file = await readPaperlessFile(transport, args.id, args.kind);
      headers.set("Content-Type", file.headers.get("Content-Type") || "application/octet-stream");
      headers.set("Content-Disposition", file.headers.get("Content-Disposition") || "attachment");
      return new Response(file.body, { headers });
    } catch (error) {
      return new Response(error instanceof Error ? error.message : "Paperless could not be reached.", { status: 400, headers });
    }
  }) });
}
