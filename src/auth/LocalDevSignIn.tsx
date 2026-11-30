import { useState } from "react";
import { isLoopbackUrl, parseLocalDevUsers, type LocalDevUser } from "../../shared/localDevSignIn";
import { loadSessionAuthClient } from "../lib/sessionAuthClient";
import { authFailureFromResponse } from "./authErrors";

/**
 * Local development sign-in panel (docs/local-dev-sign-in.md). Exists only in
 * the Vite dev server (`import.meta.env.DEV` is false in every build, so this
 * is stripped from production bundles), only with VITE_LOCAL_DEV_SIGN_IN=1,
 * and only against a loopback Convex backend. `npm run dev:local-users`
 * writes the user list and the shared local password to .env.development.local.
 */
export const localDevSignIn: { users: LocalDevUser[]; password: string } | null =
  import.meta.env.DEV
  && import.meta.env.VITE_LOCAL_DEV_SIGN_IN === "1"
  && isLoopbackUrl(import.meta.env.VITE_CONVEX_URL)
  && import.meta.env.VITE_LOCAL_DEV_PASSWORD
    ? { users: parseLocalDevUsers(decodeUsers(import.meta.env.VITE_LOCAL_DEV_USERS)), password: import.meta.env.VITE_LOCAL_DEV_PASSWORD }
    : null;

function decodeUsers(encoded: string | undefined): string | undefined {
  if (!encoded) return undefined;
  try {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** "Sign in as" buttons: the ordinary password sign-in, with the shared local password. */
export function LocalDevSignIn({
  config,
  callbackURL,
  disabled,
  onBusy,
  onError,
  onSecondFactor,
}: {
  config: { users: LocalDevUser[]; password: string };
  callbackURL: string;
  disabled: boolean;
  onBusy: (active: boolean) => void;
  onError: (cause: unknown, fallback: string) => void;
  onSecondFactor: () => void;
}) {
  const { users } = config;
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const onChoose = async (user: LocalDevUser) => {
    setBusyEmail(user.email);
    onBusy(true);
    try {
      const { authClient } = await loadSessionAuthClient();
      const result = await authClient.signIn.email({ email: user.email, password: config.password, callbackURL });
      if (result.error) throw authFailureFromResponse(result.error, `Couldn't sign in as ${user.name}. Run npm run dev:local-users again.`);
      if (result.data && "twoFactorRedirect" in result.data && result.data.twoFactorRedirect === true) onSecondFactor();
    } catch (cause: unknown) {
      onError(cause, `Couldn't sign in as ${user.name}.`);
    } finally {
      setBusyEmail(null);
      onBusy(false);
    }
  };
  const groups = new Map<string, LocalDevUser[]>();
  for (const user of users) groups.set(user.workspace, [...(groups.get(user.workspace) ?? []), user]);

  return (
    <section className="auth-local" aria-labelledby="auth-local-title">
      <header className="auth-local__header">
        <span className="auth__dev-tag">Local</span>
        <h2 id="auth-local-title" className="auth-local__title">Sign in as</h2>
      </header>
      {users.length === 0 ? (
        <p className="auth-local__empty">No local users yet. Run <code>npm run dev:local-users</code>, then restart Vite.</p>
      ) : (
        [...groups].map(([workspace, members]) => (
          <div key={workspace} className="auth-local__group" role="group" aria-label={workspace}>
            {groups.size > 1 && <p className="auth-local__workspace">{workspace}</p>}
            <ul className="auth-local__list">
              {members.map((user) => (
                <li key={`${workspace}:${user.email}`}>
                  <button
                    type="button"
                    className={`auth-local__user${busyEmail === user.email ? " is-busy" : ""}`}
                    disabled={disabled}
                    aria-busy={busyEmail === user.email || undefined}
                    onClick={() => void onChoose(user)}
                  >
                    <span className="auth-local__name">{user.name}</span>
                    <span className="auth-local__role">{user.role}</span>
                    <span className="auth-local__email">{user.email}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
