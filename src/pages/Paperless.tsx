import { isLocalDataRuntime, isStaticDemoRuntime } from "../lib/staticRuntime";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { usePaperless, type PaperlessConnectionRow } from "../hooks/usePaperless";
import { useToast } from "../components/Toast";
import { Badge, Banner, Drawer, Field } from "../components/ui";
import { Toggle } from "../components/Controls";
import { formatDateTime } from "../lib/format";
import { Database, Link2, RefreshCw, Tags, UploadCloud } from "lucide-react";
import { SourceUnavailableError, PAPERLESS_UNREACHABLE_TITLE } from "../lib/sourceReachability";
import { useEffect, useState, type ReactNode } from "react";
import { InfoPopover } from "../components/InfoPopover";
import { testPaperlessFromBrowser } from "../lib/paperlessBrowser";
import { isPaperlessConnectionActive, usesDeploymentPaperless } from "../../shared/paperless/connection";
import {
  BrowserModeGuide,
  ConnectPaperlessForm,
  DeviceReachabilityRow,
  DeviceTokenField,
  RecentSyncs,
  type RecentSync,
} from "../features/paperless/PaperlessSetupParts";

type ConnectionStatus = {
  connection: PaperlessConnectionRow | null;
  runtime: { live: boolean; configured: boolean; baseUrl?: string; deploymentAssigned: boolean };
};

type TagProfile = { scope: string; tags: string[]; usage: string };

export function PaperlessPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const localOnly = isLocalDataRuntime() && !isStaticDemoRuntime();
  const canConfigure = can("settings:write") && can("documents:write") && !localOnly;
  const status = useQuery(api.paperless.connectionStatus, society ? { societyId: society._id } : "skip") as ConnectionStatus | undefined;
  const paperless = usePaperless(society?._id);
  const recentSyncs = useQuery(api.paperless.recentSyncs, society && paperless.active ? { societyId: society._id, limit: 12 } : "skip") as RecentSync[] | undefined;
  const tagProfiles = useQuery(api.paperless.tagProfiles, {}) as TagProfile[] | undefined;
  const upsertConnection = useMutation(api.paperless.upsertConnection);
  const disconnect = useMutation(api.paperless.disconnect);
  const testOnServer = useAction(api.paperless.testConnection);
  const convex = useConvex();
  const toast = useToast();
  const [autoCreateTags, setAutoCreateTags] = useState(true);
  const [tagPrefix, setTagPrefix] = useState("societyer");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const connection = status?.connection;
    if (!connection) return;
    setAutoCreateTags(connection.autoCreateTags);
    setTagPrefix(connection.tagPrefix ?? "societyer");
  }, [status?.connection]);

  if (society === undefined || (society && status === undefined)) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const connection = status?.connection ?? null;
  const runtime = status?.runtime;
  const active = isPaperlessConnectionActive(connection);
  const browserMode = active && connection?.mode === "browser";
  const legacy = active && usesDeploymentPaperless(connection);
  const demoAvailable = society.demoMode === true || isStaticDemoRuntime();
  const deploymentOption = runtime?.deploymentAssigned === true && runtime.live;
  const connected = connection?.status === "connected";
  const unreachable = connection?.status === "unreachable";
  // Demo adapters report placeholder addresses (demo://…) and versions ("demo").
  const serverUrl = connection?.baseUrl && /^https?:\/\//i.test(connection.baseUrl) ? connection.baseUrl : null;
  const showVersion = Boolean(connection?.apiVersion && connection.apiVersion !== "demo");

  const saveTagging = async () => {
    if (!canConfigure || busy) return;
    setBusy(true);
    try {
      await upsertConnection({ societyId: society._id, autoCreateTags, autoUpload: false, tagPrefix });
      toast.success("Paperless tagging saved");
    } catch (error) {
      toast.error("Couldn't save Paperless tagging", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const enableDeploymentArchive = async () => {
    if (!canConfigure || busy) return;
    setBusy(true);
    try {
      await upsertConnection({ societyId: society._id, autoCreateTags, autoUpload: false, tagPrefix });
      toast.success(demoAvailable ? "Paperless demo connection enabled" : "Paperless-ngx connection enabled");
    } catch (error) {
      toast.error("Couldn't enable Paperless-ngx", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (browserMode && paperless.browserTarget) {
        const probe = await testPaperlessFromBrowser(convex, paperless.browserTarget);
        toast.success("Paperless-ngx works from this browser", `${probe.documentCount.toLocaleString()} documents.`);
      } else {
        const result = await testOnServer({ societyId: society._id });
        if (result.ok) toast.success(result.demo ? "Paperless demo adapter is ready" : "Paperless-ngx connection works");
        else toast.error(result.error ?? "Paperless-ngx connection failed");
      }
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error("Could not test Paperless-ngx", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!canConfigure || busy) return;
    setBusy(true);
    try {
      await disconnect({ societyId: society._id });
      toast.success("Paperless-ngx connection turned off");
    } catch (error) {
      toast.error("Could not turn off Paperless-ngx", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const connectForm = (
    <ConnectPaperlessForm
      societyId={society._id}
      initial={connection}
      canConfigure={canConfigure}
      onDone={() => setEditing(false)}
    />
  );

  return (
    <div className="page">
      <PageHeader
        title="Paperless-ngx"
        icon={<Database size={16} />}
        iconColor="gray"
        description="Connect this workspace's Paperless-ngx archive for OCR and tagging."
        info={
          <p>
            Paperless is optional and set up per workspace. Once connected, documents can be sent to Paperless and
            Paperless files can be pulled into Societyer.
          </p>
        }
        actions={active ? (
          <>
            <button className="btn-action" disabled={busy || !(canConfigure || (browserMode && can("documents:write") && !localOnly))} onClick={runTest}>
              <RefreshCw size={12} /> {browserMode ? "Test from this browser" : "Test"}
            </button>
            {!demoAvailable && (
              <button className="btn-action" disabled={busy || !canConfigure} onClick={() => setEditing(true)}>
                <Link2 size={12} /> Change connection
              </button>
            )}
          </>
        ) : undefined}
      />

      {localOnly && <p className="muted" role="status">Paperless connections need a connected workspace. Local document records and files remain available in Documents and Library.</p>}

      {!active && !localOnly && (
        <>
          {connection?.status === "disconnected" && (
            <Banner tone="info" title="Paperless is turned off for this workspace">
              Connect it again below. Documents already linked to Paperless keep their links.
            </Banner>
          )}
          {demoAvailable ? (
            <div className="card">
              <div className="card__head"><h2 className="card__title">Connect Paperless</h2></div>
              <div className="card__body col" style={{ gap: 12 }}>
                <p className="muted">This demo workspace uses a simulated Paperless archive.</p>
                <div className="row">
                  <button className="btn-action btn-action--primary" disabled={busy || !canConfigure} onClick={enableDeploymentArchive}>
                    <UploadCloud size={12} /> Enable demo connection
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Connect Paperless</h2>
                <span className="card__subtitle">Until it's connected, Paperless features stay hidden in this workspace.</span>
              </div>
              <div className="card__body col" style={{ gap: 12 }}>
                {connectForm}
                {deploymentOption && (
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span className="muted">Or use the archive your hosting administrator set up for this workspace.</span>
                    <button className="btn btn--sm" disabled={busy || !canConfigure} onClick={enableDeploymentArchive}>Use it</button>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {active && connection && (
        <>
          {browserMode && serverUrl && !paperless.hasDeviceToken && (
            <Banner tone="warn" title="Add your Paperless token on this device">
              In this workspace your browser talks to Paperless directly. Paste your own Paperless API token below to use it here.
            </Banner>
          )}
          <div className="grid two" style={{ marginBottom: 16 }}>
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Connection</h2>
                <InfoPopover label="About the Paperless connection">
                  {browserMode ? (
                    <p>Societyer's server never contacts this Paperless. Browsers on your network do, each with its own token.</p>
                  ) : legacy ? (
                    <p>This archive was set up by your hosting administrator (<code>PAPERLESS_NGX_URL</code> and <code>PAPERLESS_NGX_TOKEN</code>).</p>
                  ) : (
                    <p>The Societyer server calls Paperless with the API token saved in this workspace's access vault.</p>
                  )}
                </InfoPopover>
              </div>
              <div className="card__body col" style={{ gap: 12 }}>
                <Row label="Reached">
                  <Badge tone="info">{browserMode ? "From staff browsers" : legacy ? "Hosting administrator's archive" : "Through the Societyer server"}</Badge>
                </Row>
                <Row label={browserMode ? "Last check" : "Server check"}>
                  <Badge tone={connected ? "success" : connection.status === "error" ? "danger" : "warn"}>
                    {connected ? connection.demo ? "Demo connection" : "Connected" : unreachable ? browserMode ? "Not reachable" : "Not reachable from the server" : connection.status === "error" ? "Error" : "Not checked yet"}
                  </Badge>
                </Row>
                {serverUrl && <DeviceReachabilityRow serverUrl={serverUrl} />}
                {connection.lastCheckedAtISO && <Row label="Last checked">{formatDateTime(connection.lastCheckedAtISO)}</Row>}
                {serverUrl && (
                  <Row label="Address">
                    <span className="mono" style={{ overflowWrap: "anywhere", textAlign: "right" }}>{serverUrl}</span>
                  </Row>
                )}
                {!browserMode && (
                  <Row label="API token">
                    {connection.demo ? "Not needed for the demo" : legacy ? "Set by the hosting administrator" : "Saved in the access vault"}
                  </Row>
                )}
                {showVersion && (
                  <Row label="Paperless version">
                    {connection.apiVersion}
                    {connection.serverVersion ? ` · ${connection.serverVersion}` : ""}
                  </Row>
                )}
                {connection.lastError && <div className={unreachable ? "callout callout--warn" : "callout callout--danger"} role="status"><div className="callout__body">{connection.lastError}</div></div>}
                {browserMode && serverUrl && <DeviceTokenField societyId={society._id} baseUrl={serverUrl} />}
                <div className="row">
                  <button className="btn" disabled={busy || !canConfigure || isLocalDataRuntime()} onClick={disable}>
                    Turn off
                  </button>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Tagging</h2>
                <InfoPopover label="About tagging">
                  <p>Controls how Societyer's document categories are labeled once they reach Paperless.</p>
                </InfoPopover>
              </div>
              <div className="card__body col" style={{ gap: 12 }}>
                <Toggle
                  disabled={!canConfigure}
                  checked={autoCreateTags}
                  onChange={setAutoCreateTags}
                  label="Create missing Paperless tags"
                  hint="Creates tags that don't exist in Paperless yet before uploading."
                />
                <Toggle
                  disabled
                  checked={false}
                  onChange={() => undefined}
                  label="Auto-upload new document versions"
                  hint="Not available yet — use Sync on a document."
                />
                <Field label="Tag prefix">
                  <input
                    disabled={!canConfigure}
                    className="input"
                    style={{ maxWidth: 320 }}
                    value={tagPrefix}
                    onChange={(event) => setTagPrefix(event.target.value)}
                    placeholder="societyer"
                  />
                </Field>
                <div className="row">
                  <button className="btn" disabled={busy || !canConfigure} onClick={saveTagging}>Save tagging</button>
                </div>
              </div>
            </div>
          </div>

          {browserMode && (
            <div className="card">
              <div className="card__head"><h2 className="card__title">Setting up browser access</h2></div>
              <div className="card__body"><BrowserModeGuide /></div>
            </div>
          )}

          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Cross-app tag profiles</h2>
              <InfoPopover label="About tag profiles">
                <p>These are inferred from existing document references across modules.</p>
              </InfoPopover>
            </div>
            <div className="card__body grid two">
              {(tagProfiles ?? []).map((profile) => (
                <div key={profile.scope} className="panel" style={{ padding: 12 }}>
                  <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                    <Tags size={14} />
                    <strong>{profile.scope}</strong>
                  </div>
                  <div className="tag-list" style={{ marginBottom: 8 }}>
                    {profile.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}
                  </div>
                  <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>{profile.usage}</div>
                </div>
              ))}
            </div>
          </div>

          <RecentSyncs syncs={recentSyncs} canCheck={can("documents:write") && !localOnly} refresh={paperless.refreshSync} />
        </>
      )}

      <Drawer open={editing} onClose={() => setEditing(false)} title="Change Paperless connection">
        {connectForm}
      </Drawer>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row" style={{ justifyContent: "space-between", gap: 12 }}>
      <span className="muted">{label}</span>
      <span>{children}</span>
    </div>
  );
}
