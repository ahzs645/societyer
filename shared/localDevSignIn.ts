/**
 * Local development sign-in: one-click sign-in as any membership on a
 * loopback development deployment. Every gate here is deliberately narrow:
 * the backend refuses unless the flag is set AND its own site URL is a
 * loopback address, and the browser panel only exists in the Vite dev server.
 */

/** Server flag (Convex deployment variable) that allows provisioning local logins. */
export const LOCAL_DEV_SIGN_IN_FLAG = "SOCIETYER_LOCAL_DEV_SIGN_IN";

export const LOCAL_DEV_PASSWORD_MIN_LENGTH = 16;

export type LocalDevUser = {
  email: string;
  name: string;
  role: string;
  workspace: string;
};

/** True only for http(s) URLs on this machine: localhost, 127.0.0.1 or [::1]. */
export function isLoopbackUrl(value: string | undefined): boolean {
  if (!value) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** Whether this deployment may provision one-click local logins. */
export function localDevSignInAllowed(env: Record<string, string | undefined>): boolean {
  return env[LOCAL_DEV_SIGN_IN_FLAG] === "1"
    && env.AUTH_MODE === "convex"
    && isLoopbackUrl(env.CONVEX_SITE_URL);
}

const ROLE_ORDER = ["Owner", "Admin", "Director", "Member", "Viewer"];

/** Strictly parse the user list the provisioning script writes; anything malformed is dropped. */
export function parseLocalDevUsers(json: string | undefined): LocalDevUser[] {
  if (!json) return [];
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const users: LocalDevUser[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const { email, name, role, workspace } = entry as Record<string, unknown>;
    if (typeof email !== "string" || typeof name !== "string" || typeof role !== "string" || typeof workspace !== "string") continue;
    users.push({ email, name, role, workspace });
  }
  return users.sort((a, b) =>
    a.workspace.localeCompare(b.workspace)
    || rank(a.role) - rank(b.role)
    || a.name.localeCompare(b.name));
}

function rank(role: string): number {
  const index = ROLE_ORDER.indexOf(role);
  return index === -1 ? ROLE_ORDER.length : index;
}
