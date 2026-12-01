import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { KeyRound, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { useCurrentUserId } from "../../hooks/useCurrentUser";
import type { PaperlessConnectionRow } from "../../hooks/usePaperless";
import { useToast } from "../../components/Toast";
import { Badge, Field } from "../../components/ui";
import { Segmented } from "../../components/primitives";
import { SourceLink } from "../../components/SourceLink";
import { formatDateTime } from "../../lib/format";
import { openableExternalUrl } from "../../lib/externalUrl";
import { useBrowserPaperlessToken } from "../../lib/paperlessBrowser";
import { PAPERLESS_UNREACHABLE_TITLE, SourceUnavailableError, usePaperlessReachability } from "../../lib/sourceReachability";
import { isPaperlessConnectionActive, type PaperlessConnectionMode } from "../../../shared/paperless/connection";

/** Paperless-ngx page parts: connecting, browser-mode setup, this device's token and recent syncs. */

export type RecentSync = {
  _id: string;
  documentTitle: string;
  fileName?: string;
  queuedAtISO: string;
  status?: string;
  paperlessTaskId?: string;
  paperlessDocumentUrl?: string;
  tags: string[];
  lastError?: string;
};

const MODE_ITEMS: Array<{ id: PaperlessConnectionMode; label: string }> = [
  { id: "server", label: "Through the Societyer server" },
  { id: "browser", label: "From staff browsers" },
];

/**
 * Connects this workspace's own Paperless, or changes the connection.
 * Server mode sends the token once, to the access vault. Browser mode sends
 * no token: each person adds their own on their device afterwards.
 */
export function ConnectPaperlessForm({
  societyId,
  initial,
  canConfigure,
  onDone,
}: {
  societyId: string;
  initial: PaperlessConnectionRow | null;
  canConfigure: boolean;
  onDone: () => void;
}) {
  const connect = useMutation(api.paperless.connect);
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const hasOwnAddress = Boolean(initial && (initial.mode === "browser" || initial.credentialVaultItemId));
  const [mode, setMode] = useState<PaperlessConnectionMode>(initial?.mode === "browser" ? "browser" : "server");
  const [baseUrl, setBaseUrl] = useState(hasOwnAddress ? initial?.baseUrl ?? "" : "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A saved server token is reused only for the same address.
  const keepsToken = mode === "server" && Boolean(initial?.credentialVaultItemId) && initial?.mode !== "browser" && baseUrl.trim().replace(/\/+$/, "") === initial?.baseUrl;

  const submit = async () => {
    if (!canConfigure || busy) return;
    setBusy(true);
    setError(null);
    try {
      await connect({
        societyId,
        mode,
        baseUrl,
        token: mode === "server" && token.trim() ? token : undefined,
        autoCreateTags: initial?.autoCreateTags ?? true,
        tagPrefix: initial?.tagPrefix,
        actingUserId,
      });
      setToken("");
      toast.success("Paperless connected", mode === "browser" ? "Now add your own token on this device, then test it." : "Test the connection to check it works.");
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't connect Paperless.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <Field label="How Societyer reaches Paperless">
        <Segmented<PaperlessConnectionMode> aria-label="How Societyer reaches Paperless" value={mode} onChange={setMode} items={MODE_ITEMS} />
      </Field>
      <p className="muted" style={{ margin: 0 }}>
        {mode === "server"
          ? "Pick this when Paperless has a public HTTPS address. Societyer's server sends and pulls documents for everyone."
          : "Pick this when Paperless is only on your own network. Each person's browser talks to Paperless directly, and only works while they're on that network."}
      </p>
      <Field label="Paperless address" hint="The address you open Paperless at, like https://paperless.example.org">
        <input
          className="input"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://paperless.example.org"
          disabled={!canConfigure}
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </Field>
      {mode === "server" && (
        <Field
          label="API token"
          hint={keepsToken ? "Leave blank to keep the saved token." : "In Paperless: My profile → API token. Saved encrypted in the access vault; it isn't shown again."}
        >
          <input
            className="input"
            type="password"
            autoComplete="off"
            disabled={!canConfigure}
            value={token}
            placeholder={keepsToken ? "Saved" : undefined}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
      )}
      {mode === "browser" && <BrowserModeGuide />}
      {error && <div className="callout callout--danger" role="alert"><div className="callout__body">{error}</div></div>}
      <div className="row">
        <button className="btn-action btn-action--primary" disabled={busy || !canConfigure || !baseUrl.trim()} onClick={submit}>
          <Link2 size={12} /> {initial && isPaperlessConnectionActive(initial) ? "Save connection" : "Connect Paperless"}
        </button>
      </div>
    </div>
  );
}

/** What a Paperless administrator sets so browsers on the office network can use it. */
export function BrowserModeGuide() {
  const portal = typeof window === "undefined" ? "this site's address" : window.location.origin;
  return (
    <div className="col" style={{ gap: 8 }}>
      <strong>Your Paperless administrator needs to:</strong>
      <ol style={{ margin: 0, paddingLeft: 20 }}>
        <li>Serve Paperless over HTTPS. Browsers block plain http:// pages from Societyer.</li>
        <li>
          Add <code>{portal}</code> to <code>PAPERLESS_CORS_ALLOWED_HOSTS</code>, then restart Paperless.
        </li>
      </ol>
      <strong>Then each person:</strong>
      <ol style={{ margin: 0, paddingLeft: 20 }}>
        <li>Copies their API token from Paperless (My profile → API token) and pastes it on this page. It stays in that browser.</li>
        <li>The first time, Chrome asks to let this site reach devices on your local network. Choose Allow.</li>
      </ol>
      <p className="muted" style={{ margin: 0 }}>Off the office network, Paperless features show as not reachable. Records in Societyer stay available.</p>
    </div>
  );
}

/** Browser mode: this person's own Paperless token, kept only in this browser. */
export function DeviceTokenField({ societyId, baseUrl }: { societyId: string; baseUrl: string }) {
  const { token, save } = useBrowserPaperlessToken(societyId, baseUrl);
  const toast = useToast();
  const [value, setValue] = useState("");
  const store = (next: string) => {
    if (!save(next)) {
      toast.error("This browser won't save the token", "Allow site data for Societyer, or use a browser that isn't in private mode.");
      return;
    }
    setValue("");
    toast.success(next ? "Token saved on this device" : "Token removed from this device");
  };
  return (
    <Field label="Your Paperless token on this device" hint="Stays in this browser. It isn't sent to Societyer.">
      <div className="row" style={{ gap: 8 }}>
        <input
          className="input"
          type="password"
          autoComplete="off"
          placeholder={token ? "Saved on this device" : "Paste your API token"}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button className="btn" disabled={!value.trim()} onClick={() => store(value)}>
          <KeyRound size={12} /> Save
        </button>
        {token && <button className="btn btn--ghost" onClick={() => store("")}>Forget</button>}
      </div>
    </Field>
  );
}

export function RecentSyncs({
  syncs,
  canCheck,
  refresh,
}: {
  syncs: RecentSync[] | undefined;
  canCheck: boolean;
  refresh: (sync: { _id: string; paperlessTaskId?: string }) => Promise<unknown>;
}) {
  const toast = useToast();
  const [checking, setChecking] = useState<string | null>(null);
  const check = async (sync: RecentSync) => {
    setChecking(sync._id);
    try {
      await refresh(sync);
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error("Couldn't check the Paperless status", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setChecking(null);
    }
  };
  return (
    <div className="card">
      <div className="card__head">
        <h2 className="card__title">Recent syncs</h2>
        <span className="card__subtitle">Document uploads sent from the shared repository.</span>
      </div>
      <div className="card__body col" style={{ gap: 8 }}>
        {syncs === undefined && <div className="muted">Loading…</div>}
        {syncs?.length === 0 && <div className="muted">No documents have been sent to Paperless-ngx yet.</div>}
        {(syncs ?? []).map((sync) => {
          const url = openableExternalUrl(sync.paperlessDocumentUrl);
          const pending = sync.status !== "complete" && sync.status !== "failed" && Boolean(sync.paperlessTaskId);
          return (
            <div key={sync._id} className="panel" style={{ padding: 12 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div>
                  <strong>{sync.documentTitle}</strong>
                  <div className="muted mono" style={{ fontSize: "var(--fs-sm)" }}>
                    {sync.fileName ?? "No file name"} · {formatDateTime(sync.queuedAtISO)}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <Badge tone={sync.status === "complete" ? "success" : sync.status === "failed" ? "danger" : "info"}>
                    {sync.status ? sync.status.charAt(0).toUpperCase() + sync.status.slice(1) : "Queued"}
                  </Badge>
                  {pending && canCheck && (
                    <button className="btn btn--ghost btn--sm" disabled={checking === sync._id} onClick={() => void check(sync)}>
                      <RefreshCw size={12} /> {checking === sync._id ? "Checking…" : "Check"}
                    </button>
                  )}
                  {url && (
                    <SourceLink className="btn btn--ghost btn--sm" href={url}>
                      <ExternalLink size={12} /> Open
                    </SourceLink>
                  )}
                </div>
              </div>
              <div className="tag-list" style={{ marginTop: 8 }}>
                {sync.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}
              </div>
              {sync.lastError && <div className="callout callout--danger" role="status" style={{ marginTop: 8, marginBottom: 0 }}><div className="callout__body">{sync.lastError}</div></div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Whether this browser can reach Paperless; links to its documents only open when it can. */
export function DeviceReachabilityRow({ serverUrl }: { serverUrl: string }) {
  const { state, recheck } = usePaperlessReachability(serverUrl, serverUrl);
  return (
    <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
      <span className="muted">From this device</span>
      <span className="row" style={{ gap: 6 }}>
        <Badge tone={state === "reachable" ? "success" : state === "unreachable" ? "warn" : "info"}>
          {state === "reachable" ? "Reachable" : state === "unreachable" ? "Not reachable" : "Checking…"}
        </Badge>
        <button type="button" className="btn btn--ghost btn--sm" disabled={state === "checking"} onClick={() => void recheck()} title="Check again whether this device can reach Paperless">
          <RefreshCw size={12} /> Check
        </button>
      </span>
    </div>
  );
}
