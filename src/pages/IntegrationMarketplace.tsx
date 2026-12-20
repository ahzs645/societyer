import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { useDirtyCloseGuard } from "../hooks/useDirtyCloseGuard";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { INTEGRATION_CATALOG } from "../../shared/integrationCatalog";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { usePaperlessConnected } from "../hooks/usePaperless";
import { PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Button, Drawer, Field, SettingsShell } from "../components/ui";
import { InfoPopover } from "../components/InfoPopover";
import { Select } from "../components/Select";
import { useToast } from "../components/Toast";
import {
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  FolderSync,
  HeartHandshake,
  PackageCheck,
  Plug,
  RefreshCw,
} from "lucide-react";

type CatalogItem = {
  slug: string;
  name: string;
  kind: string;
  category: string;
  summary: string;
  description: string;
  status: string;
  capabilities: string[];
  requiredSecrets: string[];
  dataMappings: string[];
  auditEvents: string[];
  healthChecks: string[];
  actions: Array<{ id: string; label: string; description: string; kind: string; scope: string }>;
  installed: boolean;
  installation?: { _id: string; name: string; slug: string; status: string; capabilities: string[]; configJson?: string };
  health: { status: string; checkedAtISO?: string; messages: string[] };
};

type Installation = NonNullable<CatalogItem["installation"]>;

const CATEGORY_ICONS: Record<string, JSX.Element> = {
  Governance: <PackageCheck size={14} />,
  Calendar: <CalendarDays size={14} />,
  Documents: <FolderSync size={14} />,
  CRM: <HeartHandshake size={14} />,
  Automation: <Plug size={14} />,
};

// Friendlier display labels for raw catalog "kind" enum values (e.g. "plugin_integration"
// becomes "Plugin integration") so admins configuring a connector don't see raw snake_case.
const KIND_LABELS: Record<string, string> = {
  plugin_integration: "Plugin integration",
  browser_connector: "Browser-based connector",
  api_integration: "API integration",
  calendar_sync: "Calendar sync",
};

function kindLabel(kind: string) {
  return KIND_LABELS[kind] ?? kind.replace(/_/g, " ");
}

export function IntegrationMarketplacePage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canWriteSettings = loaded && can("settings:write");
  const canCreateBoardPack = loaded && can("tasks:write");
  const actingUserId = useCurrentUserId() ?? undefined;
  const installations = useQuery(api.apiPlatform.listPluginInstallations, society ? { societyId: society._id } : "skip") as Installation[] | undefined;
  const meetings = useQuery(api.meetings.list, society ? { societyId: society._id } : "skip") as any[] | undefined;
  const upsertPluginInstallation = usePermissionedMutation(api.apiPlatform.upsertPluginInstallation, canWriteSettings);
  const createBoardPack = usePermissionedMutation(api.workflowPackages.createBoardPack, canCreateBoardPack);
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") === "setup" ? "setup" : "catalog";
  const [selectedSlug, setSelectedSlug] = useState("board-pack-workflow");
  const [detailOpen, setDetailOpen] = useState(false);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [meetingId, setMeetingId] = useState("");
  const advanced = useInterfaceMode() === "advanced";
  const [healthDraft, setHealthDraft] = useState<Record<string, boolean>>({});
  const [savedHealth, setSavedHealth] = useState<Record<string, boolean>>({});
  const healthDirty = Object.keys(healthDraft).some(key => Boolean(healthDraft[key]) !== Boolean(savedHealth[key]));
  const discard = useDirtyCloseGuard(healthDirty, () => setDetailOpen(false), "checklist changes");
  const closeDetails = () => { if (!busySlug) void discard(); };

  const rows = useMemo(
    () => mergeCatalogWithInstallations(installations ?? []),
    [installations],
  );
  const selected = rows.find((item) => item.slug === selectedSlug) ?? rows[0];
  const meetingOptions = useMemo(
    () => (meetings ?? []).slice().sort((a, b) => String(b.scheduledAt).localeCompare(String(a.scheduledAt))),
    [meetings],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const install = async (item: CatalogItem) => {
    if (!canWriteSettings) return;
    setBusySlug(item.slug);
    try {
      await upsertPluginInstallation({
        id: item.installation?._id as any,
        societyId: society._id,
        name: item.name,
        slug: item.slug,
        status: "installed",
        capabilities: item.capabilities,
        configJson: JSON.stringify({
          ...parseConfigJson(item.installation?.configJson),
          ...catalogConfig(item),
        }, null, 2),
        installedByUserId: actingUserId as any,
      });
      toast.success("Integration installed", item.name);
    } catch (error: any) {
      toast.error("Could not install integration", error?.message);
    } finally {
      setBusySlug(null);
    }
  };

  const saveHealth = async (item: CatalogItem) => {
    if (!canWriteSettings) return;
    if (!item.installation) return;
    setBusySlug(item.slug);
    try {
      const config = parseConfigJson(item.installation.configJson);
      await upsertPluginInstallation({
        id: item.installation._id as any,
        societyId: society._id,
        name: item.name,
        slug: item.slug,
        status: item.installation.status,
        capabilities: item.capabilities,
        configJson: JSON.stringify({
          ...config,
          secretStatus: healthDraft,
          healthMessages: ["Manual setup checklist reviewed from Integration Marketplace."],
          healthCheckedAtISO: new Date().toISOString(),
        }, null, 2),
        installedByUserId: actingUserId as any,
      });
      setSavedHealth(healthDraft);
      toast.success("Health checklist updated");
    } catch (error: any) {
      toast.error("Could not update health checklist", error?.message);
    } finally {
      setBusySlug(null);
    }
  };

  const startBoardPack = async () => {
    if (!canCreateBoardPack) return;
    if (!meetingId) return;
    setBusySlug("board-pack-workflow");
    try {
      const result = await createBoardPack({
        societyId: society._id,
        meetingId: meetingId as any,
      });
      toast.success("Board pack created", `${result.taskIds.length} follow-up tasks opened`);
    } catch (error: any) {
      toast.error("Could not create board pack", error?.message);
    } finally {
      setBusySlug(null);
    }
  };

  const openItem = (item: CatalogItem) => {
    setSelectedSlug(item.slug);
    const saved = { ...(parseConfigJson(item.installation?.configJson).secretStatus ?? {}) };
    setHealthDraft(saved);
    setSavedHealth(saved);
    setDetailOpen(true);
  };

  // Keep installed connectors discoverable even if their catalog status changes.
  const visibleConnectors = rows.filter((item) => item.installed || (activeTab === "catalog" && item.status !== "planned"));
  const planned = rows.filter((item) => !item.installed && item.status === "planned");
  const renderCard = (item: CatalogItem) => (
    <button
      key={item.slug}
      type="button"
      className="card integration-card"
      data-installed={item.installed}
      onClick={() => openItem(item)}
    >
      <div className="card__body col">
        <div className="integration-card__head">
          <span className="integration-card__icon" aria-hidden="true">{CATEGORY_ICONS[item.category] ?? <Plug size={14} />}</span>
          <strong className="integration-card__title">{item.name}</strong>
          <span className="integration-card__status">
            <Badge tone={item.installed ? "success" : item.status === "planned" ? "warn" : "info"}>
              {item.installed ? "Installed" : statusLabel(item.status)}
            </Badge>
          </span>
        </div>
        <div className="muted integration-card__summary">{item.summary}</div>
        <div className="integration-card__facts">
          <Badge>{item.category}</Badge>
          {/* "Not installed" / "Coming soon" repeat the status badge; only
            * an installed integration has a setup state worth showing. */}
          {item.installed && <Badge tone={healthTone(item.health.status)}>{healthLabel(item.health.status)}</Badge>}
        </div>
      </div>
    </button>
  );

  return (
    <div className="page page--wide">
      <SettingsShell
        routeKey="/app/integrations"
        title="Integration marketplace"
        description="Install and configure third-party connectors."
        info={
          <InfoPopover label="About the integration marketplace">
            <p>
              Board packs, calendar sync, office documents, CRM bridges, and automation actions. This is a one-time
              setup step usually done by an administrator.
            </p>
          </InfoPopover>
        }
        tabs={[
          { id: "catalog", label: "Catalog", icon: <Plug size={14} /> },
          { id: "setup", label: "Setup" },
        ]}
        activeTab={activeTab}
        onTabChange={(tab) => setSearchParams((previous) => { const next = new URLSearchParams(previous); next.set("tab", tab); return next; })}
      >
        <div className="integration-catalog">
          {visibleConnectors.map(renderCard)}
          {activeTab === "setup" && installations === undefined && <p className="muted">Loading installed integrations…</p>}
          {activeTab === "setup" && installations !== undefined && !visibleConnectors.length && <p className="muted">No integrations installed. Open the Catalog to review available connectors and setup requirements.</p>}
        </div>
        {activeTab === "catalog" && planned.length > 0 && (
          <details className="integration-disclosure">
            <summary>Coming soon ({planned.length})</summary>
            <div className="integration-catalog">{planned.map(renderCard)}</div>
          </details>
        )}

        <Drawer
          open={detailOpen && Boolean(selected)}
          onClose={closeDetails}
          title={selected?.name ?? "Integration"}
          size="wide"
          footer={selected ? (
            <>
              <Button disabled={Boolean(busySlug)} onClick={closeDetails}>{healthDirty ? "Cancel" : "Close"}</Button>
              {selected.installed && selected.requiredSecrets.length ? (
                <Button variant="accent" disabled={!canWriteSettings || Boolean(busySlug)} onClick={() => saveHealth(selected)}>
                  <CheckCircle2 size={12} /> Save setup checklist
                </Button>
              ) : (
                <Button
                  variant={selected.installed ? "secondary" : "accent"}
                  disabled={!canWriteSettings || Boolean(busySlug) || selected.status === "planned"}
                  onClick={() => install(selected)}
                >
                  {selected.installed ? <RefreshCw size={12} /> : <Plug size={12} />}
                  {selected.status === "planned" ? "Coming soon" : selected.installed ? "Refresh setup" : "Install"}
                </Button>
              )}
            </>
          ) : undefined}
        >
          {selected && (
            <div key={selected.slug} className="col integration-details">
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <Badge>{selected.category}</Badge>
                <Badge tone={selected.installed ? "success" : selected.status === "planned" ? "warn" : "info"}>
                  {selected.installed ? "Installed" : statusLabel(selected.status)}
                </Badge>
                {selected.installation && <Badge tone={healthTone(selected.health.status)}>{healthLabel(selected.health.status)}</Badge>}
                <Badge>{kindLabel(selected.kind)}</Badge>
              </div>
              <p className="muted" style={{ margin: 0 }}>{selected.description}</p>

              {selected.slug === "board-pack-workflow" && (
                <section className="card">
                  <div className="card__head">
                    <h3 className="card__title">Board-pack quick start</h3>
                    <Badge tone="success">Uses existing workflow packages</Badge>
                  </div>
                  <div className="card__body col">
                    <Field label="Meeting">
                      <Select
                        value={meetingId}
                        onChange={(value) => setMeetingId(value)}
                        options={[
                          { value: "", label: "Select meeting" },
                          ...meetingOptions.map((meeting) => ({
                            value: meeting._id,
                            label: `${meeting.title} - ${String(meeting.scheduledAt).slice(0, 10)}`,
                          })),
                        ]}
                      />
                    </Field>
                    <Button variant="accent" disabled={!canCreateBoardPack || !meetingId || busySlug === selected.slug} onClick={startBoardPack}>
                      <PackageCheck size={12} /> Create board pack
                    </Button>
                  </div>
                </section>
              )}

              <IntegrationDeepLinks item={selected} />

              <div className="col" style={{ gap: 8 }}>
                <strong style={{ fontSize: "var(--fs-sm)" }}>Setup checklist</strong>
                {selected.requiredSecrets.length === 0 ? (
                  <div className="row muted" style={{ gap: 6 }}>
                    <CheckCircle2 size={14} /> No provider credentials required.
                  </div>
                ) : !selected.installed ? (
                  <ul className="integration-details__list">
                    {selected.requiredSecrets.map((secret) => <li key={secret} className="mono">{secret}</li>)}
                  </ul>
                ) : selected.requiredSecrets.map((secret) => (
                  <label key={secret} className="row" style={{ gap: 8 }}>
                    <input
                      type="checkbox"
                      disabled={!canWriteSettings || Boolean(busySlug)}
                      checked={Boolean(healthDraft[secret])}
                      onChange={(event) => setHealthDraft({ ...healthDraft, [secret]: event.target.checked })}
                    />
                    <span className="mono">{secret}</span>
                  </label>
                ))}
                <div className="col" style={{ gap: 4 }}>
                  {selected.health.messages.map((message) => (
                    <div key={message} className="muted">{message}</div>
                  ))}
                </div>
                {selected.installed && selected.requiredSecrets.length > 0 && selected.status !== "planned" && (
                  <Button disabled={!canWriteSettings || Boolean(busySlug) || healthDirty} onClick={() => install(selected)}>
                    <RefreshCw size={12} /> Refresh setup
                  </Button>
                )}
              </div>

              <details className="form-details" open={advanced}>
                <summary>Actions and synced data</summary>
                <Section
                  title={selected.status === "planned" ? "Planned actions" : "Available actions"}
                  values={selected.actions.map((action) => action.label + " — " + action.description)}
                />
                <Section title="Data it syncs" values={selected.dataMappings} />
              </details>
              <details className="integration-disclosure">
                <summary>Permissions and activity log</summary>
                <Section title="Capabilities" values={selected.capabilities} />
                <Section title="Activity log entries" values={selected.auditEvents} />
              </details>
            </div>
          )}
        </Drawer>
      </SettingsShell>
    </div>
  );
}

function IntegrationDeepLinks({ item }: { item: CatalogItem }) {
  const society = useSociety();
  // Paperless is opt-in per workspace: until it's connected, only offer to connect it.
  const paperlessConnected = usePaperlessConnected(society?._id, item.slug === "paperless-ngx");
  const links = integrationLinksFor(item.slug, paperlessConnected);
  if (links.length === 0) return null;
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {links.map((link) => (
          <Link key={link.to} className={`btn btn--sm${link.primary ? " btn--accent" : ""}`} to={link.to}>
            <ExternalLink size={12} /> {link.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

function integrationLinksFor(slug: string, paperlessConnected: boolean) {
  const links: Record<string, Array<{ label: string; to: string; primary?: boolean }>> = {
    "board-pack-workflow": [
      { label: "Review board-pack packages", to: "/app/workflow-packages", primary: true },
      { label: "Follow-up tasks", to: "/app/tasks" },
    ],
    "paperless-ngx": paperlessConnected
      ? [
          { label: "Paperless setup", to: "/app/paperless", primary: true },
          { label: "Review imports", to: "/app/imports?source=Paperless" },
        ]
      : [{ label: "Connect Paperless", to: "/app/paperless", primary: true }],
    "wave-browser": [
      { label: "Wave workspace", to: "/app/browser-connectors?connector=wave", primary: true },
      { label: "Staged imports", to: "/app/imports?source=Wave%20browser%20connector" },
      { label: "Connector runs", to: "/app/workflow-runs?provider=browser-connector&triggeredBy=connector" },
    ],
    "bc-registry-browser": [
      { label: "BC Registry workspace", to: "/app/browser-connectors?connector=bc-registry", primary: true },
      { label: "Registry imports", to: "/app/imports?source=BC%20Registry%20browser%20connector" },
      { label: "Connector runs", to: "/app/workflow-runs?provider=browser-connector&triggeredBy=connector" },
    ],
    "gcos-browser": [
      { label: "GCOS workspace", to: "/app/browser-connectors?connector=gcos", primary: true },
      { label: "Grant imports", to: "/app/imports?source=GCOS%20browser%20connector" },
      { label: "Connector runs", to: "/app/workflow-runs?provider=browser-connector&triggeredBy=connector" },
    ],
    "google-calendar": [
      { label: "Calendar setup and imports", to: "/app/calendar-sync", primary: true },
      { label: "Calendar sync history", to: "/app/workflow-runs?provider=calendar-sync" },
    ],
    "microsoft-365": [
      { label: "Calendar setup and imports", to: "/app/calendar-sync", primary: true },
      { label: "Calendar sync history", to: "/app/workflow-runs?provider=calendar-sync" },
    ],
  };
  return links[slug] ?? [];
}

function Section({ title, values }: { title: string; values: string[] }) {
  if (!values.length) return null;
  return (
    <section>
      <h3 className="card__title">{title}</h3>
      <ul className="integration-details__list">
        {values.map((value) => <li key={value}>{value}</li>)}
      </ul>
    </section>
  );
}

function healthTone(status: string) {
  if (status === "ready") return "success";
  if (status === "needs_setup" || status === "planned") return "warn";
  if (status === "not_installed") return "neutral";
  return "info";
}

// Friendlier display text for raw status/health enum values shown in badges.
const STATUS_LABELS: Record<string, string> = {
  planned: "Coming soon",
  available: "Available",
  ready: "Available",
  browser_backed: "Browser-based",
};

function statusLabel(status: string) {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

const HEALTH_LABELS: Record<string, string> = {
  ready: "Checklist complete",
  needs_setup: "Needs setup",
  not_installed: "Not installed",
  planned: "Coming soon",
};

function healthLabel(status: string) {
  return HEALTH_LABELS[status] ?? status.replace(/_/g, " ");
}

function mergeCatalogWithInstallations(installations: Installation[]): CatalogItem[] {
  const bySlug = new Map((installations ?? []).map((row) => [row.slug, row]));
  return INTEGRATION_CATALOG.map((manifest) => {
    const installation = bySlug.get(manifest.slug);
    const config = parseConfigJson(installation?.configJson);
    const missingSecrets = manifest.requiredSecrets.filter((key) => !config.secretStatus?.[key] && !config.envStatus?.[key]);
    return {
      ...manifest,
      installation,
      installed: installation?.status === "installed",
      health: {
        status: !installation
          ? "not_installed"
          : installation.status !== "installed"
            ? installation.status
            : missingSecrets.length
              ? "needs_setup"
              : manifest.status === "planned" ? "planned" : "ready",
        checkedAtISO: config.healthCheckedAtISO,
        messages: !installation
          ? (manifest.status === "planned" ? [] : ["Install this integration to configure it."])
          : [
              missingSecrets.length ? `Still needs setup: ${missingSecrets.join(", ")}` : "Setup checklist complete. Provider connectivity has not been tested here.",
              ...(Array.isArray(config.healthMessages) ? config.healthMessages : []),
            ],
      },
    };
  });
}

function catalogConfig(item: CatalogItem) {
  return {
    manifestVersion: 1,
    kind: item.kind,
    category: item.category,
    requiredSecrets: item.requiredSecrets,
    dataMappings: item.dataMappings,
    auditEvents: item.auditEvents,
    healthChecks: item.healthChecks,
    actions: item.actions,
    healthMessages: [`Installed from integration catalog at ${new Date().toISOString()}.`],
  };
}

function parseConfigJson(value?: string) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed as any : {};
  } catch {
    return {};
  }
}
