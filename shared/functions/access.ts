/**
 * PORTABLE ACCESS CONTROL: role ranking + `requireRole`.
 *
 * `requireRolePortable` is a pure `ctx.db` reader, so it runs unchanged on
 * hosted Convex, the local Dexie runtime, and
 * the convex-test oracle. This is the seam that lets role-gated mutations be
 * ported to the portable contract: a portable handler calls
 * `requireRolePortable(ctx, ...)` directly, and the Convex `requireRole` wrapper
 * (convex/users.ts) delegates here so live and offline enforce the same rule.
 *
 * STAGE 2 TENANCY PATTERN (keep call sites boring and consistent):
 *   const user = await requireSocietyMembership(ctx, societyId);
 *   const row = await requireOwnedRow<Row>(ctx, "rows", id);
 *   const row = await getOwned<Row>(ctx, "rows", id, societyId);
 *   const child = await getOwnedChild<Child>(
 *     ctx, "children", childId, "parents", "parentId", societyId,
 *   );
 *   const createdByUserId = await principalUserId(ctx, societyId);
 *
 * `getOwned`/`getOwnedChild` deliberately throw the same table-scoped not-found
 * error for missing, wrong-table, and foreign-society IDs. Audit attribution
 * always comes from `principalUserId`; client actor fields are compatibility
 * inputs only and must not be copied into stored audit fields.
 */

import type {
  PortableDoc,
  PortableMutationCtx,
  PortablePrincipal,
  PortableQueryCtx,
  TableName,
} from "../portable/ctx";
import { assertExternalIdentityActive, linkedIdentityKeys, membershipsForIdentities } from "./identity";
import { PORTABLE_ACCESS_ENFORCEMENT } from "../portable/define";
import { matchesAuthBinding } from "./identity";
import { workspaceRequiresMfa, type WorkspaceMfaPolicy } from "../workspaceMfa";
import { evaluateWorkspaceSignIn, signInRequirementMessage, type SignInRequirement, type WorkspaceSignInPolicy } from "../workspaceSignInPolicy";
import { isDeletionPending, WorkspaceDeletionPendingError } from "../workspaceDeletionLock";
import { financeAccessEnded, financeAccessEndedMessage, financeAccessEndsOn } from "../financeAccessWindow";

export { WorkspaceDeletionPendingError };

export class WorkspaceMfaRequiredError extends Error {
  constructor() {
    super("This workspace requires two-factor authentication. Sign in with a second factor to continue.");
  }
}

/** The session is a member but didn't authenticate the way this workspace requires. */
export class WorkspaceSignInRequiredError extends Error {
  readonly requirement: SignInRequirement;
  constructor(requirement: SignInRequirement) {
    super(signInRequirementMessage(requirement));
    this.requirement = requirement;
  }
}

export async function workspaceSignInPolicy(ctx: PortableQueryCtx, societyId: string) {
  return ctx.db.query<PortableDoc & WorkspaceSignInPolicy>("workspaceSignInPolicies")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .unique();
}

export async function hasVerifiedSecondFactor(ctx: PortableQueryCtx): Promise<boolean> {
  const principal = ctx.principal;
  if (principal.kind !== "user" || principal.assurance !== "verified-jwt" || principal.gatewayService) return false;
  if (principal.secondFactorVerified === true) return true;
  if (principal.authProvider !== "clerk" || !principal.authSessionId || !principal.issuer) return false;
  const proof = await ctx.db.query("clerkMfaSessions")
    .withIndex("by_issuer_subject_sessionId", (q) => q
      .eq("issuer", principal.issuer)
      .eq("subject", principal.subject)
      .eq("sessionId", principal.authSessionId))
    .unique();
  return Boolean(proof && proof.expiresAt > Date.now());
}

export async function workspaceMfaPolicy(ctx: PortableQueryCtx, societyId: string) {
  return ctx.db.query<PortableDoc & { policy: WorkspaceMfaPolicy }>("workspaceMfaPolicies")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .unique();
}

/**
 * Workspace roles. The first five form the original ladder. The last three are
 * finance seats (shared/financeRoles.ts explains each): a Treasurer is a
 * director who also keeps the books, approves and closes them; a Bookkeeper
 * enters and categorizes; an outside Accountant reads the books, proposes
 * adjusting entries and exports, and sees no governance or member records.
 * What each role may do comes from ROLE_MATRIX (permissions.ts), never from
 * its rank.
 */
export const ROLES = ["Owner", "Admin", "Director", "Member", "Viewer", "Treasurer", "Bookkeeper", "Accountant"] as const;
export type Role = (typeof ROLES)[number];

/**
 * Rank only answers the older `requireRole` checks ("at least a Director").
 * A Treasurer sits with Directors. Bookkeepers sit with Viewers and the
 * outside Accountant below them, so neither passes a governance role check;
 * finance handlers check finance permissions instead (financeAccess.ts).
 */
const ROLE_RANK: Record<Role, number> = {
  Owner: 100,
  Admin: 80,
  Director: 60,
  Treasurer: 60,
  Member: 40,
  Viewer: 20,
  Bookkeeper: 20,
  Accountant: 10,
};

export function canActAs(actual: Role | undefined | null, required: Role): boolean {
  if (!actual || !Object.prototype.hasOwnProperty.call(ROLE_RANK, actual)) return false;
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export type PortableAuthenticatedPrincipal = Exclude<PortablePrincipal, { kind: "anonymous" }>;

export type PortableUserRow = PortableDoc & {
  societyId: string;
  role?: string;
  status?: string;
  authSubject?: string;
  authIssuer?: string;
  authProvider?: string;
  externalIdentityId?: string;
};

export type OwnedPortableRow = PortableDoc & { societyId: string };

export function requireAuthenticated(ctx: PortableQueryCtx): PortableAuthenticatedPrincipal {
  if (ctx.principal.kind === "anonymous") throw new Error("Authentication required.");
  return ctx.principal;
}

/**
 * Resolve a runtime-derived user/service actor against the current user row.
 * A workspace scheduled for deletion refuses everyone (shared/workspaceDeletion.ts):
 * this is the one gate every membership, permission and role check passes.
 */
export async function resolvePrincipalUser(
  ctx: PortableQueryCtx,
  societyId: string,
): Promise<PortableUserRow | null> {
  const user = await resolvePrincipalMembership(ctx, societyId);
  if (user) {
    await assertWorkspaceNotPendingDeletion(ctx, societyId);
    // A finance seat with an "access ends on" date stops working the day after (shared/financeAccessWindow.ts).
    const endsOn = financeAccessEndsOn(user);
    if (endsOn && financeAccessEnded(user, await ctx.db.get<PortableDoc>(societyId, "societies"))) throw new Error(financeAccessEndedMessage(endsOn));
  }
  return user;
}

/** Refuse a workspace that is scheduled for deletion. */
export async function assertWorkspaceNotPendingDeletion(ctx: PortableQueryCtx, societyId: string): Promise<void> {
  const society = await ctx.db.get<PortableDoc>(societyId, "societies");
  if (isDeletionPending(society)) throw new WorkspaceDeletionPendingError();
}

/**
 * The membership alone, also in a workspace scheduled for deletion. Only the
 * deletion functions (status, restore, purge now) may use it directly.
 */
export async function resolvePrincipalMembership(
  ctx: PortableQueryCtx,
  societyId: string,
): Promise<PortableUserRow | null> {
  const principal = ctx.principal;
  if (principal.kind === "anonymous") return null;
  if (principal.societyId && principal.societyId !== societyId) {
    if (principal.kind !== "user" || principal.assurance !== "trusted-workspace") return null;
    const localMemberships = await ctx.db
      .query<PortableUserRow>("users")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect();
    return localMemberships.find((user) => user.role === "Owner") ?? localMemberships[0] ?? null;
  }

  const directUserId = principal.kind === "user" ? principal.userId : principal.actorUserId;
  if (directUserId && !(principal.kind === "user" && principal.assurance === "verified-jwt")) {
    const direct = await ctx.db.get<PortableUserRow>(directUserId, "users");
    if (direct?.societyId !== societyId) return null;
    if (principal.assurance !== "trusted-workspace") await assertExternalIdentityActive(ctx.db, direct);
    return direct;
  }

  if (principal.kind !== "user") return null;
  // A verified session reaches memberships bound to its own exact identity or
  // to an identity proven to belong to the same person. Any status counts
  // toward ambiguity, so a Disabled row can't be bypassed by a linked one.
  const bindings = principal.assurance === "trusted-workspace"
    ? (await ctx.db.query<PortableUserRow>("users")
      .withIndex("by_auth_subject", (q) => q.eq("authSubject", principal.subject))
      .collect()).filter((user) => user.societyId === societyId)
    : (await membershipsForIdentities<PortableUserRow>(ctx.db, await linkedIdentityKeys(ctx)))
      .filter((user) => user.societyId === societyId);
  if (bindings.length !== 1 || (principal.userId && principal.userId !== bindings[0]._id)) return null;
  if (principal.assurance === "verified-jwt") {
    const membership = bindings[0];
    await assertExternalIdentityActive(ctx.db, membership);
    if (!principal.gatewayService && !principal.sessionChecksDeferred && isActiveMembership(membership)) {
      // Requirements always come from the current session, never from the
      // identity the membership happens to be bound to.
      const signIn = evaluateWorkspaceSignIn(await workspaceSignInPolicy(ctx, societyId), principal);
      if (!signIn.ok) throw new WorkspaceSignInRequiredError(signIn.requirement);
      const policy = await workspaceMfaPolicy(ctx, societyId);
      if (workspaceRequiresMfa(policy?.policy, membership.role) && !await hasVerifiedSecondFactor(ctx)) {
        throw new WorkspaceMfaRequiredError();
      }
    }
  }
  return bindings[0];
}

export function isActiveMembership(user: Record<string, any> & { status?: string }): boolean {
  return !user.status || user.status === "Active";
}

export function assertMembershipStatus(user: PortableUserRow): void {
  // Older local/demo rows predate the status field and remain active for
  // compatibility. New rows must be explicitly Active.
  if (user.status && user.status !== "Active") {
    if (user.status === "Disabled") throw new Error("User is disabled.");
    throw new Error("Society membership is not active.");
  }
}

/** Resolve and validate the current principal's membership in one society. */
export async function requireSocietyMembership(
  ctx: PortableQueryCtx,
  societyId: string,
): Promise<PortableUserRow> {
  const user = await resolvePrincipalUser(ctx, societyId);
  if (user) {
    assertMembershipStatus(user);
    return user;
  }
  // A `trusted-workspace` principal is minted by the local client from the
  // local database itself, so that file is the trust boundary — every society
  // in it belongs to the person holding it. Legacy and freshly-imported
  // workspaces routinely have societies with no `users` row yet; requiring one
  // would lock the owner out of their own offline data. Hosted principals get
  // no such fallback.
  if (ctx.principal.kind !== "anonymous" && ctx.principal.assurance === "trusted-workspace") {
    const society = await ctx.db.get(societyId, "societies");
    if (isDeletionPending(society)) throw new WorkspaceDeletionPendingError();
    if (society) {
      return { _id: `local-workspace-owner:${societyId}`, societyId, role: "Owner", status: "Active" };
    }
  }
  throw new Error("Society membership not found.");
}

function ownedRowNotFound(table: TableName): Error {
  return new Error(`${table} not found.`);
}

type StorageOwnershipRow = OwnedPortableRow & {
  storageId: string;
};

/**
 * Claim a Convex storage id for one society when it is first attached.
 * Inline local-runtime data URLs are self-contained and have no `_storage`
 * ownership row to claim.
 */
export async function claimStorageId(
  ctx: PortableMutationCtx,
  storageId: string,
  societyId: string,
): Promise<void> {
  if (storageId.startsWith("data:")) return;
  const claims = await ctx.db
    .query<StorageOwnershipRow>("storageOwnership")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .collect();
  if (claims.some((claim) => claim.societyId !== societyId)) {
    throw ownedRowNotFound("storageOwnership");
  }
  if (claims.length > 0) return;
  await ctx.db.insert("storageOwnership", {
    storageId,
    societyId,
    createdAtISO: new Date().toISOString(),
  });
}

/** Fetch a same-society row without revealing whether a foreign row exists. */
export async function getOwned<T extends OwnedPortableRow = OwnedPortableRow>(
  ctx: PortableQueryCtx,
  table: TableName,
  id: string,
  societyId: string,
): Promise<T> {
  const row = await ctx.db.get<T>(id, table);
  if (!row || row.societyId !== societyId) throw ownedRowNotFound(table);
  return row;
}

/** Fetch a row, derive its society, and authorize the principal against it. */
export async function requireOwnedRow<T extends OwnedPortableRow = OwnedPortableRow>(
  ctx: PortableQueryCtx,
  table: TableName,
  id: string,
): Promise<T> {
  const row = await ctx.db.get<T>(id, table);
  if (!row || typeof row.societyId !== "string") throw ownedRowNotFound(table);
  try {
    await requireSocietyMembership(ctx, row.societyId);
  } catch {
    throw ownedRowNotFound(table);
  }
  return row;
}

/** Fetch an authenticated global row or a row owned by one of the principal's societies. */
export async function getGlobalOrOwned<T extends PortableDoc = PortableDoc>(
  ctx: PortableQueryCtx,
  table: TableName,
  id: string,
  societyId?: string,
): Promise<T> {
  const row = await ctx.db.get<T>(id, table);
  if (!row) throw ownedRowNotFound(table);
  if (typeof row.societyId !== "string") {
    if (ctx.principal.kind === "anonymous") throw ownedRowNotFound(table);
    return row;
  }
  if (societyId && row.societyId !== societyId) throw ownedRowNotFound(table);
  try {
    await requireSocietyMembership(ctx, row.societyId);
  } catch {
    throw ownedRowNotFound(table);
  }
  return row;
}

/**
 * Fetch a child and verify its parent belongs to the society in the same
 * handler transaction. The child may omit `societyId`; when present it must
 * agree with the parent.
 */
export async function getOwnedChild<
  TChild extends PortableDoc = PortableDoc,
  TParent extends OwnedPortableRow = OwnedPortableRow,
>(
  ctx: PortableQueryCtx,
  childTable: TableName,
  childId: string,
  parentTable: TableName,
  parentIdField: keyof TChild & string,
  societyId: string,
): Promise<TChild> {
  const child = await ctx.db.get<TChild>(childId, childTable);
  const parentId = child?.[parentIdField];
  if (!child || typeof parentId !== "string") throw ownedRowNotFound(childTable);
  const parent = await ctx.db.get<TParent>(parentId, parentTable);
  if (
    !parent ||
    parent.societyId !== societyId ||
    (typeof child.societyId === "string" && child.societyId !== societyId)
  ) {
    throw ownedRowNotFound(childTable);
  }
  return child;
}

async function authorizeUserRole(
  ctx: PortableQueryCtx,
  user: PortableUserRow,
  societyId: string,
  required: Role,
): Promise<{ user: PortableUserRow }> {
  if (user.societyId !== societyId) throw new Error("User is not part of this society.");
  if (!canActAs(user.role as Role, required)) {
    throw new Error(`Role ${required} required — you have ${user.role}.`);
  }
  return { user };
}

async function requireLegacyRole(
  ctx: PortableQueryCtx,
  args: { actingUserId?: string | null; societyId: string; required: Role },
): Promise<{ user: PortableUserRow | null }> {
  if (!args.actingUserId) {
    const firstUser = await ctx.db
      .query<PortableUserRow>("users")
      .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
      .first();
    if (!firstUser) return { user: null };
    throw new Error(`Role ${args.required} required — no authenticated actor.`);
  }
  const user = await ctx.db.get<PortableUserRow>(args.actingUserId);
  if (!user) throw new Error("Unknown user.");
  await assertWorkspaceNotPendingDeletion(ctx, args.societyId);
  return authorizeUserRole(ctx, user, args.societyId, args.required);
}

export async function requirePrincipalRole(
  ctx: PortableQueryCtx,
  args: { actingUserId?: string | null; societyId: string; required: Role },
): Promise<{ user: PortableUserRow | null }> {
  const principalUser = ctx.principal.kind !== "anonymous" && ctx.principal.assurance === "trusted-workspace"
    ? await requireSocietyMembership(ctx, args.societyId)
    : await resolvePrincipalUser(ctx, args.societyId);
  if (principalUser) {
    assertMembershipStatus(principalUser);
    if (args.actingUserId && args.actingUserId !== principalUser._id) {
      throw new Error("Authenticated actor does not match the current principal.");
    }
    return authorizeUserRole(ctx, principalUser, args.societyId, args.required);
  }
  if (ctx.principal.kind !== "anonymous" || PORTABLE_ACCESS_ENFORCEMENT) {
    throw new Error("Society membership not found.");
  }
  // Pre-flip compatibility is reachable only when there is no runtime
  // principal at all. An authenticated-but-unbound or wrong-society principal
  // must never regain authority through a client-supplied actor ID.
  return requireLegacyRole(ctx, args);
}

export async function principalUserId(ctx: PortableQueryCtx, societyId: string): Promise<string> {
  const user = await requireSocietyMembership(ctx, societyId);
  return user._id;
}

export async function requireRolePortable(
  ctx: PortableQueryCtx,
  args: { actingUserId?: string | null; societyId: string; required: Role },
): Promise<{ user: PortableUserRow | null }> {
  return requirePrincipalRole(ctx, args);
}
