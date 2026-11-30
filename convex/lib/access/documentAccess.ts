import { toPortableQueryCtx } from "../portable";
import type { AccessSubjectContext } from "./materialAccess";
import { documentAccessContextForActor as portableDocumentAccessContextForActor } from "../../../shared/functions/documents";
export { canAccessDocument } from "../../../shared/functions/documents";

/** The portable actor context (committees, payroll access) for a Convex ctx. */
export async function documentAccessContextForActor(
  ctx: any,
  societyId: any,
  actingUserId?: any,
): Promise<AccessSubjectContext | null> {
  return portableDocumentAccessContextForActor(await toPortableQueryCtx(ctx), String(societyId), actingUserId);
}
