/**
 * Local development sign-in (see shared/localDevSignIn.ts and
 * docs/local-dev-sign-in.md). Gives every active membership on a loopback
 * development deployment a password login with one shared local password, so
 * the sign-in page can offer "sign in as" buttons. Refuses everywhere else.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { createAuth } from "./hostedAuth";
import { LOCAL_DEV_PASSWORD_MIN_LENGTH, LOCAL_DEV_SIGN_IN_FLAG, localDevSignInAllowed } from "../shared/localDevSignIn";

const provisioned = v.object({ email: v.string(), name: v.string(), role: v.string(), workspace: v.string() });
const skipped = v.object({ email: v.string(), workspace: v.string(), reason: v.string() });

export const provision = internalMutation({
  args: { password: v.string() },
  returns: v.object({ users: v.array(provisioned), skipped: v.array(skipped) }),
  handler: async (ctx, { password }) => {
    if (!localDevSignInAllowed(process.env)) {
      throw new Error(`Local sign-in needs ${LOCAL_DEV_SIGN_IN_FLAG}=1, AUTH_MODE=convex and a loopback CONVEX_SITE_URL.`);
    }
    if (password.length < LOCAL_DEV_PASSWORD_MIN_LENGTH) throw new Error(`Use a local password of at least ${LOCAL_DEV_PASSWORD_MIN_LENGTH} characters.`);
    const issuer = process.env.CONVEX_SITE_URL as string;
    const auth = await createAuth(ctx).$context;
    const hash = await auth.password.hash(password);
    const now = new Date().toISOString();

    const workspaces = new Map<Id<"societies">, string>();
    for (const society of await ctx.db.query("societies").collect()) workspaces.set(society._id, society.name);

    const users: { email: string; name: string; role: string; workspace: string }[] = [];
    const skips: { email: string; workspace: string; reason: string }[] = [];
    const loginIds = new Map<string, string>();
    const boundWorkspaces = new Set<string>();

    for (const membership of await ctx.db.query("users").collect()) {
      const workspace = workspaces.get(membership.societyId);
      const email = membership.email.trim().toLowerCase();
      if (!workspace) continue;
      if (membership.status !== "Active" || membership.mergedIntoUserId) continue;
      if (!email.includes("@")) { skips.push({ email, workspace, reason: "No usable email address." }); continue; }

      const subject = loginIds.get(email) ?? await ensureLogin(auth, email, membership.displayName, hash);
      loginIds.set(email, subject);

      const bound = await bindMembership(ctx, membership, issuer, subject, now);
      if (bound !== "ok") { skips.push({ email, workspace, reason: bound }); continue; }
      const key = `${membership.societyId}:${subject}`;
      if (boundWorkspaces.has(key)) continue;
      boundWorkspaces.add(key);
      users.push({ email, name: membership.displayName, role: membership.role, workspace });
    }
    return { users, skipped: skips };
  },
});

type AuthContext = Awaited<ReturnType<typeof createAuth>["$context"]>;

/** Find or create the Better Auth login for this address and set the shared local password. */
async function ensureLogin(auth: AuthContext, email: string, name: string, hash: string): Promise<string> {
  const found = await auth.internalAdapter.findUserByEmail(email);
  const user = found?.user ?? await auth.internalAdapter.createUser({ email, name: name.trim() || email, emailVerified: true }, { method: "admin" });
  if (!user) throw new Error(`Could not create a local login for ${email}.`);
  if (!user.emailVerified) await auth.internalAdapter.updateUser(user.id, { emailVerified: true });
  if (await auth.internalAdapter.findCredentialAccount(user.id)) await auth.internalAdapter.updatePassword(user.id, hash);
  else await auth.internalAdapter.createAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  return user.id;
}

/** Bind an unbound membership to the local login, as workspace transfer's bind does. */
async function bindMembership(
  ctx: MutationCtx,
  membership: Doc<"users">,
  issuer: string,
  subject: string,
  now: string,
): Promise<"ok" | string> {
  if (membership.authIssuer === issuer && membership.authSubject === subject) return "ok";
  if (membership.authSubject || membership.authIssuer || membership.externalIdentityId) {
    if (membership.authIssuer === issuer) return "Already bound to a different local login.";
    // Bound to an identity from another deployment (e.g. a restored backup): rebind locally.
  }
  const sameLogin = await ctx.db.query("users").withIndex("by_auth_identity", (q) => q.eq("authIssuer", issuer).eq("authSubject", subject)).take(500);
  if (sameLogin.some((row) => row.societyId === membership.societyId && row._id !== membership._id)) {
    return "That login already has another membership in this workspace.";
  }
  const identities = await ctx.db.query("externalIdentities").withIndex("by_issuer_subject", (q) => q.eq("issuer", issuer).eq("subject", subject)).collect();
  if (identities.length > 1 || (identities[0] && identities[0].status !== "Active")) return "The login's identity is disabled or ambiguous.";
  const externalIdentityId = identities[0]?._id ?? await ctx.db.insert("externalIdentities", { issuer, subject, status: "Active", createdAtISO: now });
  await ctx.db.patch(membership._id, { authIssuer: issuer, authSubject: subject, authProvider: "convex", externalIdentityId });
  await ctx.db.insert("activity", {
    societyId: membership.societyId, actor: "Local development sign-in", entityType: "user", entityId: membership._id, subjectId: membership._id,
    action: "local-dev-login-bound", summary: "Bound this membership to a local development login.", createdAtISO: now,
  });
  return "ok";
}
