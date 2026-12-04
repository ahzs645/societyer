/**
 * Every new audit-log (`activity`) row records who acted and how, filled on
 * the server from the authenticated principal, whatever handler wrote it:
 *
 * - `actorUserId`: the membership of the signed-in person in that workspace
 *   (for a service, the person it acts for);
 * - `via`: the channel (app, API token, AI connector, automation);
 * - `realActorUserId` / `realActorName`: on a local workspace where "Act as"
 *   previews someone else, the workspace's own user, so both people show.
 *
 * Values a handler already set are kept (a handler that knows better, such as
 * a deployment operator's merge, says so). Older rows have none of these
 * fields and read exactly as before.
 */
import type { PortableCapabilities } from "../portable/capabilities";
import type { PortableDbWriter, PortablePrincipal, PortableQueryCtx, TableName } from "../portable/ctx";
import { activityChannelFor } from "../activityChannel";
import { resolvePrincipalUser } from "./access";

type Stamp = { actorUserId?: string; realActorUserId?: string; realActorName?: string };

export function stampedActivityWriter<D extends PortableDbWriter>(db: D, principal: PortablePrincipal, capabilities: PortableCapabilities): D {
  const cache = new Map<string, Promise<Stamp>>();
  const readerCtx: PortableQueryCtx = {
    db,
    capabilities,
    principal,
    runQuery: async () => { throw new Error("Nested queries are not available while stamping the audit log."); },
  };
  const stampFor = (societyId: string): Promise<Stamp> => {
    let pending = cache.get(societyId);
    if (!pending) {
      pending = (async () => {
        if (principal.kind === "service") return principal.actorUserId ? { actorUserId: principal.actorUserId } : {};
        if (principal.kind !== "user") return {};
        try {
          const user = await resolvePrincipalUser(readerCtx, societyId);
          const stamp: Stamp = user && !String(user._id).startsWith("local-workspace-owner:") ? { actorUserId: String(user._id) } : {};
          if (principal.actingAsFromUserId && principal.actingAsFromUserId !== stamp.actorUserId) {
            const real = await db.get(principal.actingAsFromUserId, "users");
            if (real && String(real.societyId) === societyId) {
              stamp.realActorUserId = String(real._id);
              stamp.realActorName = String(real.displayName ?? real.email ?? "Workspace owner");
            }
          }
          return stamp;
        } catch {
          return {};
        }
      })();
      cache.set(societyId, pending);
    }
    return pending;
  };
  const insert = async (table: TableName, doc: Record<string, any>): Promise<string> => {
    if (table !== "activity" || typeof doc.societyId !== "string") return db.insert(table, doc);
    const stamp = await stampFor(doc.societyId);
    return db.insert(table, {
      ...doc,
      ...(doc.actorUserId === undefined && stamp.actorUserId ? { actorUserId: stamp.actorUserId } : {}),
      ...(doc.via === undefined ? { via: activityChannelFor(principal) } : {}),
      ...(doc.realActorUserId === undefined && stamp.realActorUserId ? { realActorUserId: stamp.realActorUserId, realActorName: stamp.realActorName } : {}),
    });
  };
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === "insert") return insert;
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
