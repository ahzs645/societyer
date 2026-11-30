import { FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "../lib/convexApi";
import { useAuth } from "../auth/AuthProvider";
import { AuthPending, AuthShell, BusyLabel } from "../auth/AuthShell";
import { AppBootScreen } from "../components/AppBootScreen";
import { CheckEmailBody, checkEmailShell, type SentState } from "../auth/CheckEmail";
import { authEmailDomainHint, useAuthCapabilities, useGatewayAuthProviders } from "../auth/authCapabilities";
import { AuthFailure, authFailureFromResponse, toAuthFailure } from "../auth/authErrors";
import { PasswordField } from "../auth/PasswordField";
import { getSafeAuthRedirect } from "../lib/authRedirect";
import { loadSessionAuthClient } from "../lib/sessionAuthClient";
import { authEmailAllowed, authEmailPolicyMessage } from "../../shared/authEmailPolicy";
import { appUrl, startMicrosoftSignIn } from "../auth/microsoftSignIn";
import { MicrosoftLogo } from "../auth/MicrosoftLogo";
import { isAccountLinkSignIn, signInOptions } from "../auth/signInOptions";
import { LocalDevSignIn, localDevSignIn } from "../auth/LocalDevSignIn";

const ClerkLogin = lazy(() => import("../auth/ClerkLogin"));
const SecondFactorPrompt = lazy(() => import("../auth/SecondFactorPrompt"));

type Mode = "sign-in" | "sign-up" | "forgot";

const SIGN_UP_UNAVAILABLE = "Public sign-up is closed. Contact your workspace administrator for an account.";

export function LoginPage() {
  const auth = useAuth();
  const [searchParams] = useSearchParams();
  const [needsSecondFactor, setNeedsSecondFactor] = useState(false);

  if (auth.mode === "none") {
    return <Navigate to="/app" replace />;
  }
  const redirect = searchParams.get("redirect");
  const safeRedirect = getSafeAuthRedirect(redirect);
  if (auth.isAuthenticated) {
    return <Navigate to={safeRedirect} replace />;
  }
  if (auth.fatalError) {
    return (
      <AuthShell
        title={auth.fatalError.kind === "expired-session" ? "Session expired" : "Sign-in unavailable"}
        lede={auth.fatalError.message}
        help="Trouble signing in?"
      >
        {auth.fatalError.retryable && (
          <button className="btn btn--primary auth__submit" type="button" onClick={auth.retryAuthentication}>
            Try again
          </button>
        )}
        {auth.fatalError.kind === "expired-session" && (
          <button className="btn btn--primary auth__submit" type="button" onClick={() => void auth.signOut()}>
            Sign in again
          </button>
        )}
      </AuthShell>
    );
  }
  if (needsSecondFactor && !auth.session) {
    return (
      <Suspense fallback={<AuthShell title="Verify your sign-in"><AuthPending>Loading verification…</AuthPending></AuthShell>}>
        <SecondFactorPrompt onCancel={() => setNeedsSecondFactor(false)} />
      </Suspense>
    );
  }
  if (auth.isPending) {
    return <AppBootScreen label="Checking your secure workspace access…" />;
  }
  if (auth.session && redirect && auth.membershipState === "ready") {
    return <Navigate to={safeRedirect} replace />;
  }
  if (
    auth.session &&
    auth.convexAuthStatus === "authenticated" &&
    auth.membershipState === "ready" &&
    (auth.membershipStatus === "needs-invitation" || auth.membershipStatus === "mfa-required" || auth.membershipStatus === "sign-in-required")
  ) {
    return <Navigate to={safeRedirect} replace />;
  }

  if (auth.mode === "clerk") {
    if (auth.sessionStatus === "loading") {
      return <AppBootScreen label="Checking your session…" />;
    }
    if (auth.session) {
      return <Navigate to={safeRedirect} replace />;
    }
    return (
      <AuthShell title="Sign in to Societyer" lede="Use your account to access your workspace." variant="plain">
        <Suspense fallback={<AuthPending>Loading sign-in…</AuthPending>}>
          <ClerkLogin redirect={safeRedirect} />
        </Suspense>
      </AuthShell>
    );
  }

  // Wait for this origin's workspace, so a Microsoft-only domain never shows
  // the password form first. Unmapped or failed lookups settle as null.
  if (auth.mode === "convex" && auth.domainWorkspace === undefined) {
    return <AuthShell title="Sign in"><AuthPending>Loading sign-in…</AuthPending></AuthShell>;
  }

  return <EmailSignIn safeRedirect={safeRedirect} onSecondFactor={() => setNeedsSecondFactor(true)} />;
}

function EmailSignIn({ safeRedirect, onSecondFactor }: { safeRedirect: string; onSecondFactor: () => void }) {
  const auth = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  // `?mode=sign-up` / `?mode=forgot` select the form, as in ClerkLogin, so a
  // link (e.g. "Send a new link" on a dead reset link) can open the right one.
  const requestedMode = parseMode(searchParams.get("mode"));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const invitationToken = /^\/invite\/([A-Za-z0-9_-]+)$/.exec(safeRedirect)?.[1];
  const invitation = useQuery(api.invitations.getByToken, invitationToken ? { token: invitationToken } : "skip");
  const prefilledInvitation = useRef<string | null>(null);
  useEffect(() => {
    if (!invitation?.email || !invitationToken || prefilledInvitation.current === invitationToken) return;
    prefilledInvitation.current = invitationToken;
    setEmail(current => current || invitation.email);
  }, [invitation, invitationToken]);
  const [busy, setBusy] = useState<"email" | "microsoft" | "resend" | "local" | null>(null);
  const [error, setError] = useState<AuthFailure | null>(() =>
    searchParams.get("sso") === "failed"
      ? new AuthFailure("other", "Microsoft sign-in was not completed. Please try again.")
      : null,
  );
  const [notice, setNotice] = useState<string | null>(() =>
    searchParams.get("verified") === "1"
      ? "Your email is verified. Sign in to continue."
      : searchParams.get("reset") === "1"
        ? "Your password was changed. Sign in with the new password."
        : null,
  );
  // After a link is emailed, the form gives way to a "Check your email" state.
  const [sent, setSent] = useState<SentState | null>(null);
  const [resent, setResent] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const gatewayMicrosoftEnabled = useGatewayAuthProviders()?.microsoft?.enabled === true;
  // Convex-hosted sign-in can only verify emails and reset passwords when the
  // deployment has a mail sender configured.
  const capabilities = useAuthCapabilities();
  const domain = auth.domainWorkspace;
  const domainRequiresMicrosoft = domain?.signIn.requiredMethod === "microsoft";
  const microsoftEnabled = gatewayMicrosoftEnabled || capabilities?.microsoft?.enabled === true || domainRequiresMicrosoft;
  // The second half of "Link an existing account": sign in as the other login.
  const linking = searchParams.get("linkAccount") === "1";
  // On a Microsoft-only domain the password form appears only to link a
  // password login; the backend still never opens that workspace for it.
  const options = signInOptions({
    domainRequiresMicrosoft,
    deploymentRequiresMicrosoft: capabilities ? capabilities.microsoft?.required === true : undefined,
    linking: isAccountLinkSignIn(searchParams.get("linkAccount"), safeRedirect),
  });
  const microsoftRequired = options.microsoftRequired;
  const emailDelivery = capabilities?.emailDelivery === true;
  const allowedEmailDomains = useMemo(() => capabilities?.allowedEmailDomains ?? [], [capabilities]);
  const signUpUnavailable = auth.mode === "convex" && (!capabilities || !capabilities.signUpEnabled);
  const canResetByEmail = auth.mode === "convex" && emailDelivery;
  // Hold `?mode=forgot` until capabilities load, then fall back if there is no mail.
  const mode: Mode = microsoftRequired ? "sign-in" : requestedMode === "forgot" && (auth.mode !== "convex" || capabilities?.emailDelivery === false)
    ? "sign-in"
    : requestedMode;
  const passwordMinLength = auth.mode === "convex" && mode === "sign-up" ? 10 : 8;

  const errorRef = useRef<HTMLDivElement>(null);
  const focusAfterError = useRef(false);

  // `verified`, `reset` and `sso` are one-shot messages, read into state
  // above; drop them so a reload or a bookmark doesn't repeat a stale notice.
  useEffect(() => {
    if (!ONE_SHOT_PARAMS.some((key) => searchParams.has(key))) return;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ONE_SHOT_PARAMS) next.delete(key);
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  // Fields are disabled while busy, so focus moves only once the form is live again.
  useEffect(() => {
    if (busy || !error || !focusAfterError.current) return;
    focusAfterError.current = false;
    errorRef.current?.focus();
  }, [busy, error]);

  const resendAt = sent ? sent.at + RESEND_COOLDOWN_MS : 0;
  const resendWait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  useEffect(() => {
    if (!sent || Date.now() >= resendAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [sent, resendAt]);

  const setMode = (next: Mode) =>
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (next === "sign-in") params.delete("mode");
      else params.set("mode", next);
      return params;
    }, { replace: true });

  // The email carries over between modes; the AuthShell moves focus to the new title.
  const switchMode = (next: Mode) => {
    setError(null);
    setNotice(null);
    setSent(null);
    setMode(next);
  };

  const showSent = (kind: SentState["kind"]) => {
    const at = Date.now();
    setPassword("");
    setNow(at);
    setResent(0);
    setSent({ kind, email: email.trim(), at });
  };

  const fail = (cause: unknown, fallback: string) => {
    focusAfterError.current = true;
    setError(toAuthFailure(cause, fallback));
  };

  // Where the email verification link lands; the auth server is on another origin.
  const verifyCallbackURL = () => appUrl(`/login?verified=1&redirect=${encodeURIComponent(safeRedirect)}`);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy("email");
    setError(null);
    setNotice(null);
    try {
      if (mode !== "forgot" && !authEmailAllowed(email, allowedEmailDomains)) throw new Error(authEmailPolicyMessage(allowedEmailDomains));
      if (mode === "sign-up" && signUpUnavailable) throw new Error(SIGN_UP_UNAVAILABLE);
      const { authClient } = await loadSessionAuthClient();
      if (mode === "forgot") {
        const result = await authClient.requestPasswordReset({ email, redirectTo: appUrl("/reset-password") });
        if (result.error) throw authFailureFromResponse(result.error, "The reset email could not be sent.");
        showSent("reset");
        return;
      }
      // A successful sign-in returns to the app; verification messages belong only to emailed links.
      const callbackURL = mode === "sign-in" ? appUrl(safeRedirect) : verifyCallbackURL();
      const result = mode === "sign-in"
        ? await authClient.signIn.email({ email, password, callbackURL })
        : await authClient.signUp.email({ name, email, password, callbackURL });
      if (result.error?.code === "EMAIL_NOT_VERIFIED") {
        // Sign-in sends a fresh verification link when the email isn't verified.
        showSent("unverified");
        return;
      }
      if (result.error) {
        throw authFailureFromResponse(result.error, mode === "sign-in" ? "Sign-in failed. Try again." : "The account could not be created.", {
          minPasswordLength: passwordMinLength,
        });
      }
      if (mode === "sign-in" && result.data && "twoFactorRedirect" in result.data && result.data.twoFactorRedirect === true) {
        setPassword("");
        onSecondFactor();
        return;
      }
      if (mode === "sign-up" && auth.mode === "convex" && emailDelivery && !(result.data && "token" in result.data && result.data.token)) {
        showSent("verify");
      }
    } catch (err: unknown) {
      fail(err, "Sign-in failed. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const resend = async () => {
    if (busy || !sent || resendWait > 0) return;
    setBusy("resend");
    setError(null);
    try {
      const { authClient } = await loadSessionAuthClient();
      const result = sent.kind === "reset"
        ? await authClient.requestPasswordReset({ email: sent.email, redirectTo: appUrl("/reset-password") })
        : await authClient.sendVerificationEmail({ email: sent.email, callbackURL: verifyCallbackURL() });
      if (result.error) throw authFailureFromResponse(result.error, "The email could not be sent.");
      const at = Date.now();
      setNow(at);
      setSent({ ...sent, at });
      setResent((count) => count + 1);
    } catch (err: unknown) {
      const failure = toAuthFailure(err, "The email could not be sent.");
      // The error replaces the last "sent another link" line; a throttled
      // request also restarts the wait instead of inviting another try.
      setResent(0);
      if (failure.kind === "rate-limit") {
        const at = Date.now();
        setNow(at);
        setSent({ ...sent, at });
      }
      fail(failure, "The email could not be sent.");
    } finally {
      setBusy(null);
    }
  };

  const signInWithMicrosoft = async () => {
    if (busy || !microsoftEnabled) return;
    setBusy("microsoft");
    setError(null);
    try {
      await startMicrosoftSignIn({ redirect: safeRedirect });
    } catch (err: unknown) {
      fail(err, "Microsoft sign-in failed. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const errorNotice = error && (
    <div ref={errorRef} role="alert" tabIndex={-1} className="notice notice--danger auth__notice auth__error">
      <p className="auth__error-text">{error.message}</p>
      {error.kind === "account-exists" && (
        <p className="auth__error-actions">
          <button type="button" className="auth__link" onClick={() => switchMode("sign-in")}>Sign in instead</button>
          {canResetByEmail && (
            <>
              <span aria-hidden="true">·</span>
              <button type="button" className="auth__link" onClick={() => switchMode("forgot")}>Reset password</button>
            </>
          )}
        </p>
      )}
    </div>
  );

  if (sent) {
    return (
      <AuthShell
        {...checkEmailShell(sent)}
        after={
          <p>
            <button type="button" className="auth__link" onClick={() => switchMode("sign-in")}>Back to sign in</button>
          </p>
        }
      >
        <CheckEmailBody
          sent={sent}
          busy={busy}
          resendWait={resendWait}
          resent={resent}
          onResend={() => void resend()}
          error={errorNotice}
        />
        {import.meta.env.DEV && capabilities?.developmentMail === true && <DevMailNotice />}
      </AuthShell>
    );
  }

  const copy = MODE_COPY[mode];
  // Either half of "Link an existing account" isn't about this domain's
  // workspace: the other login can belong to any workspace on the deployment.
  const relinking = !linking && isAccountLinkSignIn(searchParams.get("linkAccount"), safeRedirect);
  const title = mode !== "sign-in" ? copy.title
    : linking ? "Sign in to your other account"
    : relinking ? "Confirm it’s you"
    : domain ? `Sign in to ${domain.workspaceName}` : copy.title;
  const lede = linking && mode === "sign-in"
    ? `Use the login you want to link, even if it belongs to another workspace${domain ? ` than ${domain.workspaceName}` : ""}.`
    : relinking && mode === "sign-in"
      ? "Sign in again with the account you're linking from, then continue the link."
      : microsoftRequired ? "Use your work Microsoft account to continue." : mode === "sign-up" && canResetByEmail
        ? "Use your work email. We'll send you a link to confirm it."
        : copy.lede;
  const domainHint = authEmailDomainHint(allowedEmailDomains);

  return (
    <AuthShell
      title={title}
      lede={lede}
      stateKey={mode}
      after={!microsoftRequired && !(linking && mode === "sign-in") && (
        <ModeSwitch
          mode={mode}
          busy={busy !== null}
          signUpPaused={capabilities?.signUpEnabled === false}
          signUpUnavailable={signUpUnavailable}
          onSwitch={switchMode}
        />
      )}
      help={mode === "sign-in" && !canResetByEmail ? "Trouble signing in?" : undefined}
    >
      {invitation && <p className="notice auth__notice">You’re invited to <strong>{invitation.workspaceName}</strong>. {invitation.email ? `Use ${invitation.email}. ` : ""}Sign in or verify a new account to join directly. You don’t need to create an organization.</p>}
      {notice && <div role="status" className="notice notice--success auth__notice">{notice}</div>}
      {mode === "sign-up" && capabilities?.signUpEnabled === false && (
        <p role="status" className="notice notice--warn auth__notice">{SIGN_UP_UNAVAILABLE}</p>
      )}

      <form onSubmit={onSubmit} className="auth__form">
        <fieldset className="auth__fieldset" disabled={busy !== null}>
          {localDevSignIn && mode === "sign-in" && !linking && (
            <>
              <LocalDevSignIn
                config={localDevSignIn}
                callbackURL={appUrl(safeRedirect)}
                disabled={busy !== null}
                onBusy={(active) => { setBusy(active ? "local" : null); if (active) { setError(null); setNotice(null); } }}
                onError={(cause, fallback) => fail(cause, fallback)}
                onSecondFactor={onSecondFactor}
              />
              <div className="auth__divider" role="separator"><span>or</span></div>
            </>
          )}
          {microsoftEnabled && mode !== "forgot" && (
            <>
              <button
                type="button"
                className={`btn auth__submit auth__sso${busy === "microsoft" ? " is-busy" : ""}`}
                onClick={() => void signInWithMicrosoft()}
              >
                <BusyLabel busy={busy === "microsoft"} busyText="Opening Microsoft…">
                  <MicrosoftLogo /> Continue with Microsoft
                </BusyLabel>
              </button>
              {options.password && <div className="auth__divider" role="separator"><span>or</span></div>}
            </>
          )}
          {options.passwordForLinking && <p className="auth__hint">Linking a password login? Sign in with it here.</p>}

          {options.password && <>
          {mode === "sign-up" && (
            <label className="field auth-field">
              <span className="field__label">Full name</span>
              <input
                className="input auth-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                autoCapitalize="words"
                enterKeyHint="next"
                required
              />
            </label>
          )}

          <label className="field auth-field">
            <span className="field__label">Email</span>
            <input
              className="input auth-input"
              type="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete={mode === "sign-in" ? "username" : "email"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint={mode === "forgot" ? "send" : "next"}
              aria-describedby={domainHint ? "auth-email-hint" : undefined}
              required
            />
            {domainHint && <span id="auth-email-hint" className="field__hint auth-field__hint">{domainHint}</span>}
          </label>

          {mode !== "forgot" && (
            <PasswordField
              label="Password"
              labelAction={mode === "sign-in" && canResetByEmail && !microsoftRequired && (
                <button type="button" className="auth__link auth__link--quiet" onClick={() => switchMode("forgot")}>
                  Forgot password?
                </button>
              )}
              hint={mode === "sign-up" ? `At least ${passwordMinLength} characters.` : undefined}
              minLength={passwordMinLength}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
              enterKeyHint="go"
              required
            />
          )}

          <button
            type="submit"
            className={`btn btn--primary auth__submit${busy === "email" ? " is-busy" : ""}`}
            disabled={mode === "sign-up" && signUpUnavailable}
          >
            <BusyLabel busy={busy === "email"} busyText="Please wait…">{copy.submit}</BusyLabel>
          </button>
          </>}
          {errorNotice}
        </fieldset>
      </form>

      {import.meta.env.DEV && capabilities?.developmentMail === true && <DevMailNotice />}
    </AuthShell>
  );
}

const RESEND_COOLDOWN_MS = 60_000;
const ONE_SHOT_PARAMS = ["verified", "reset", "sso"] as const;

function parseMode(value: string | null): Mode {
  return value === "sign-up" || value === "forgot" ? value : "sign-in";
}

const MODE_COPY: Record<Mode, { title: string; lede: string; submit: string }> = {
  "sign-in": { title: "Sign in", lede: "Welcome back. Enter your email and password to continue.", submit: "Sign in" },
  "sign-up": { title: "Create your account", lede: "Set up your sign-in for this workspace.", submit: "Create account" },
  forgot: { title: "Reset your password", lede: "Enter your email and we'll send you a link to choose a new password.", submit: "Send reset link" },
};

function ModeSwitch({
  mode,
  busy,
  signUpPaused,
  signUpUnavailable,
  onSwitch,
}: {
  mode: Mode;
  busy: boolean;
  signUpPaused: boolean;
  signUpUnavailable: boolean;
  onSwitch: (mode: Mode) => void;
}) {
  if (mode === "sign-in" && signUpPaused) return <p>{SIGN_UP_UNAVAILABLE}</p>;
  const [prompt, action, target]: [string, string, Mode] =
    mode === "sign-in"
      ? ["New here?", "Create an account", "sign-up"]
      : mode === "sign-up"
        ? ["Already have an account?", "Sign in", "sign-in"]
        : ["Remembered it?", "Back to sign in", "sign-in"];
  return (
    <p>
      {prompt}{" "}
      <button
        type="button"
        className="auth__link"
        disabled={busy || (mode === "sign-in" && signUpUnavailable)}
        onClick={() => onSwitch(target)}
      >
        {action}
      </button>
    </p>
  );
}

function DevMailNotice() {
  return (
    <p className="auth__dev" role="note">
      <span className="auth__dev-tag">Dev</span>
      <span>
        No real email is sent. Open messages in the{" "}
        <a href="http://127.0.0.1:4599" target="_blank" rel="noopener noreferrer">local test inbox</a>.
      </span>
    </p>
  );
}
