import { isLocalDataRuntime } from "../lib/staticRuntime";
import { useDeploymentCapabilities } from "../components/DeploymentCapabilities";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { catalogForOrganization, presentRecipe } from "../lib/workflowRecipePresentation";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Banner, Drawer, Field } from "../components/ui";
import { scheduledTriggerSupport } from "../../shared/workflows/scheduleTiming";
import { Select } from "../components/Select";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import {
  ExternalLink,
  Plus,
  Workflow as WorkflowIcon,
  Play,
  Pause,
  Trash2,
} from "lucide-react";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * Parse a simple "min hour * * dow" weekly cron into day-of-week +
 * 24h time, for the friendly picker. Returns null for anything more
 * complex (multiple days, day-of-month schedules, etc.) so the UI can
 * fall back to the raw cron input for those cases.
 */
function parseWeeklyCron(cron?: string): { dayOfWeek: string; time: string } | null {
  if (!cron) return null;
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const min = Number(minute);
  const hr = Number(hour);
  if (!Number.isFinite(min) || !Number.isFinite(hr)) return null;
  if (dayOfMonth !== "*" || month !== "*") return null;
  if (!/^[0-6]$/.test(dayOfWeek)) return null;
  return {
    dayOfWeek,
    time: `${String(hr).padStart(2, "0")}:${String(min).padStart(2, "0")}`,
  };
}

function buildWeeklyCron(dayOfWeek: string, time: string): string {
  const [hour, minute] = time.split(":");
  const hr = Number(hour) || 0;
  const min = Number(minute) || 0;
  return `${min} ${hr} * * ${dayOfWeek}`;
}

/**
 * Turn a simple cron expression ("min hour dom mon dow") into a plain-
 * English sentence for display, e.g. "Every Monday at 8:00 AM". Falls
 * back to the raw expression if it doesn't match a pattern we recognize
 * — this only needs to cover the schedules this app actually creates.
 */
function describeCron(cron?: string): string {
  if (!cron) return "Scheduled";
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `Scheduled (${cron})`;
  const [minute, hour, dayOfMonth, , dayOfWeek] = parts;

  const min = Number(minute);
  const hr = Number(hour);
  if (!Number.isFinite(min) || !Number.isFinite(hr)) return `Scheduled (${cron})`;

  const period = hr >= 12 ? "PM" : "AM";
  const displayHour = hr % 12 === 0 ? 12 : hr % 12;
  const time = `${displayHour}:${String(min).padStart(2, "0")} ${period}`;

  if (dayOfWeek !== "*") {
    const days = dayOfWeek
      .split(",")
      .map((d) => WEEKDAY_NAMES[Number(d)])
      .filter(Boolean);
    if (days.length === 1) return `Every ${days[0]} at ${time}`;
    if (days.length > 1) return `Every ${days.join(", ")} at ${time}`;
  }

  if (dayOfMonth !== "*") {
    return `Monthly on day ${dayOfMonth} at ${time}`;
  }

  return `Every day at ${time}`;
}

const triggerLabel = (trigger: any) =>
  trigger?.kind === "cron"
    ? describeCron(trigger.cron)
    : trigger?.kind === "date_offset"
      ? `${trigger.offset?.daysBefore}d before ${trigger.offset?.anchor}`
      : "Manual only";

type TriggerKind = "cron" | "manual" | "date_offset";

/**
 * Workflows management. Each row joins a `workflows` doc with the
 * recipe catalog (`recipeLabel`) and the derived `triggerLabel` from
 * the trigger config — both projected client-side since neither is a
 * real column. Inline edits for `name` and `status` route to
 * `workflows.update` (Director-gated, name/status only); richer
 * trigger / provider config still lives on the canvas page.
 */
export function WorkflowsPage() {
  const society = useSociety();
  const capabilities = useDeploymentCapabilities();
  const canManage = usePermissions().can("tasks:write");
  const rawCatalog = useQuery(api.workflows.listCatalog, {});
  // Recipes worded for this entity; Societies Act-only recipes are not offered
  // to other workspaces (existing workflows keep their recipe label).
  const catalog = useMemo(() => catalogForOrganization(rawCatalog as any[] | undefined, society), [rawCatalog, society]);
  const rows = useQuery(api.workflows.list, society ? { societyId: society._id } : "skip");
  const create = useMutation(api.workflows.create);
  const setupGovernanceN8nRecipes = useMutation(api.workflows.setupGovernanceN8nRecipes);
  const update = useMutation(api.workflows.update);
  const setStatus = useMutation(api.workflows.setStatus);
  const remove = useMutation(api.workflows.remove);
  const run = useAction(api.workflows.run);
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const [nameError, setNameError] = useState("");
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{
    recipe: string;
    name: string;
    triggerKind: TriggerKind;
    cron: string;
    daysBefore: string;
    anchor: string;
    provider?: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [cronAdvanced, setCronAdvanced] = useState(false);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "workflow",
    viewId: currentViewId,
  });

  const recipeByKey = useMemo(
    () => new Map<string, any>(((rawCatalog ?? []) as any[]).map((c: any) => [c.key, presentRecipe(c, society)])),
    [rawCatalog, society],
  );

  const records = useMemo(
    () =>
      (rows ?? []).map((r: any) => ({
        ...r,
        recipeLabel: recipeByKey.get(r.recipe)?.label ?? r.recipe,
        triggerLabel: triggerLabel(r.trigger),
        provider: r.provider ?? "internal",
      })),
    [rows, recipeByKey],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openNew = (recipeKey?: string) => {
    if (!canManage) return;
    const first = recipeKey ?? catalog?.[0]?.key ?? "agm_prep";
    const selected = catalog?.find((c: any) => c.key === first);
    const defaultTriggerKind = selected?.config?.defaultTriggerKind;
    const triggerKind =
      defaultTriggerKind === "date_offset" || defaultTriggerKind === "cron" || defaultTriggerKind === "manual"
        ? defaultTriggerKind
        : selected?.provider === "n8n"
          ? "manual"
          : "cron";
    setForm({
      recipe: first,
      name: selected?.label ?? "New workflow",
      triggerKind,
      cron: triggerKind === "cron" ? "0 8 * * 1" : "",
      daysBefore: selected?.config?.daysBefore ? String(selected.config.daysBefore) : "30",
      anchor: selected?.config?.anchor ?? "insurancePolicies.renewalDate",
      provider: selected?.provider ?? "internal",
    });
    setCronAdvanced(false);
    setOpen(true);
  };

  const save = async () => {
    if (!canManage || !form || busyId === "create") return;
    const trigger: any = { kind: form.triggerKind };
    if (form.triggerKind === "cron") trigger.cron = form.cron;
    if (form.triggerKind === "date_offset") {
      trigger.offset = {
        anchor: form.anchor,
        daysBefore: Number(form.daysBefore) || 30,
      };
    }
    if (!String(form.name ?? "").trim()) {
      setNameError("Name the workflow so it can be found later.");
      return;
    }
    setNameError("");
    setBusyId("create");
    try {
      const id = await create({
        societyId: society._id,
        recipe: form.recipe,
        name: String(form.name).trim(),
        trigger,
        provider: form.provider,
        status: "active",
      });
      setOpen(false);
      toast.success(form.triggerKind === "manual" ? "Workflow created" : "Workflow created; review its schedule authorization");
      if (id) navigate(`/app/workflows/${id}`);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Could not create workflow");
    } finally {
      setBusyId(null);
    }
  };

  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  const { annualMeeting, annualMeetingTitle } = organizationVocabulary(society);

  return (
    <div className="page">
      <PageHeader
        title="Workflows"
        icon={<WorkflowIcon size={16} />}
        iconColor="orange"
        description={`Automations like ${annualMeeting} prep reminders and filing alerts.`}
        info={<p>Set up automations — like {annualMeeting} prep reminders or filing deadline alerts — and control when they run.</p>}
        actions={
          <>
            <MoreActionsMenu
              label="Templates"
              items={[
                {
                  id: "legal-packages",
                  label: "Legal packages",
                  icon: <WorkflowIcon size={14} />,
                  onSelect: () => navigate("/app/workflow-packages"),
                },
                // PDF-filling templates run on n8n, which this deployment may not have.
                ...(capabilities.n8nWorkflows ? [{
                  id: "unbc-example",
                  label: "UNBC example",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("unbc_affiliate_id_request"),
                },
                {
                  id: "key-request",
                  label: "Key request",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("unbc_key_access_request"),
                },
                {
                  id: "ote-access",
                  label: "OTE access",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("ote_keycard_access_request"),
                }] : []),
                {
                  id: "csj-orientation",
                  label: "CSJ orientation",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("csj_remote_worker_orientation"),
                },
                // These recipes run on n8n, which this deployment may not have.
                ...(capabilities.n8nWorkflows ? [{
                  id: "agm-deadlines",
                  label: `${annualMeetingTitle} deadlines`,
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("agm_date_deadlines"),
                },
                {
                  id: "filing-notice",
                  label: "Filing notice",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("filing_due_notify_officer"),
                },
                {
                  id: "conflict-agenda",
                  label: "Conflict agenda",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage,
                  onSelect: () => openNew("conflict_disclosed_agenda_item"),
                },
                {
                  id: "link-n8n-recipes",
                  label: setupBusy ? "Setting up..." : "Set up governance automations",
                  icon: <WorkflowIcon size={14} />,
                  disabled: !canManage || setupBusy,
                  onSelect: async () => {
                    if (!canManage) return;
                    setSetupBusy(true);
                    try {
                      const result = await setupGovernanceN8nRecipes({
                        societyId: society._id,
                      });
                      toast.success("Governance automations set up", `${result.created.length} created, ${result.updated.length} updated`);
                    } catch (error: any) {
                      toast.error("Could not set up governance automations", error?.message);
                    } finally {
                      setSetupBusy(false);
                    }
                  },
                }] : []),
              ]}
            />
            <button className="btn-action btn-action--primary" disabled={!canManage} onClick={() => openNew()}>
              <Plus size={12} /> New workflow
            </button>
          </>
        }
      />

      {isLocalDataRuntime() && (
        <p className="muted workflows-local-note" role="status">
          Running workflows needs a connected server; you can prepare and review them here.
        </p>
      )}
      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="workflow" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="workflows"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onRecordClick={(_, record) => navigate(`/app/workflows/${record._id}`)}
          onUpdate={canManage ? async ({ recordId, fieldName, value }) => {
            if (!canManage) return;
            // Only `name` and `status` are safe for inline edits — the
            // other visible columns are projected (recipeLabel,
            // triggerLabel) or Director-gated state (provider / run
            // timestamps). Provider switches go through
            // `updateProviderLink` from the canvas page.
            if (fieldName !== "name" && fieldName !== "status") return;
            const patch: any = {};
            patch[fieldName] = value;
            await update({
              id: recordId as Id<"workflows">,
              patch,
            });
          } : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<WorkflowIcon size={14} />}
            label="Configured workflows"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || rows === undefined}
            renderCell={({ field, value }) => {
              if (field.name === "provider") {
                return <span>{value === "n8n" ? "Our automation engine" : "Societyer"}</span>;
              }
              return undefined;
            }}
            renderRowActions={(r) => (
              <>
                <Link
                  className="btn btn--ghost btn--sm"
                  to={`/app/workflows/${r._id}`}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`Open canvas for ${r.name}`}
                >
                  <ExternalLink size={12} /> Canvas
                </Link>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={!canManage || isLocalDataRuntime() || busyId === r._id}
                  title={isLocalDataRuntime() ? "Running a workflow needs a connected server. You can still prepare and review it here." : !canManage ? "Your role cannot run workflows." : undefined}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!canManage) return;
                    setBusyId(r._id);
                    try {
                      if (isLocalDataRuntime()) return;
                      const result = await run({
                        societyId: society._id,
                        workflowId: r._id,
                        triggeredBy: "manual",
                      });
                      toast.success(
                        result?.status === "running"
                          ? "Workflow started — it's running now"
                          : "Workflow run complete",
                      );
                    } catch (err: any) {
                      toast.error(err?.message ?? "Run failed");
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Play size={12} /> Run now
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={!canManage}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!canManage) return;
                    const next = r.status === "active" ? "paused" : "active";
                    try {
                      await setStatus({ id: r._id, status: next });
                      toast.success(next === "paused" ? "Workflow paused" : "Workflow resumed", r.name);
                    } catch (error: any) {
                      toast.error("Could not change workflow status", error?.message);
                    }
                  }}
                >
                  <Pause size={12} /> {r.status === "active" ? "Pause" : "Resume"}
                </button>
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Remove ${r.name}`}
                  disabled={!canManage}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!canManage) return;
                    const approved = await confirm({
                      title: "Remove workflow?",
                      message: `"${r.name}" will be permanently removed. Past runs stay in the run history. To stop it from running without losing its setup, pause it instead.`,
                      confirmLabel: "Remove workflow",
                      tone: "danger",
                    });
                    if (!approved) return;
                    try {
                      await remove({ id: r._id });
                      toast.success("Workflow removed");
                    } catch (error: any) {
                      toast.error("Could not remove workflow", error?.message);
                    }
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="record-table__loading-row" />
          ))}
        </div>
      )}

      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="New workflow"
        footer={
          <>
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn--accent" disabled={!canManage || busyId === "create"} onClick={save}>{busyId === "create" ? "Creating…" : "Create"}</button>
          </>
        }
      >
        {form && (
          <>
            <Field label="Automation type">
              <Select
                value={form.recipe}
                onChange={(value) => {
                  const next = catalog?.find((c: any) => c.key === value);
                  const defaultTriggerKind = next?.config?.defaultTriggerKind;
                  const triggerKind =
                    defaultTriggerKind === "date_offset" || defaultTriggerKind === "cron" || defaultTriggerKind === "manual"
                      ? defaultTriggerKind
                      : next?.provider === "n8n"
                        ? "manual"
                        : form.triggerKind;
                  setForm({
                    ...form,
                    recipe: value,
                    name: next?.label ?? form.name,
                    provider: next?.provider ?? "internal",
                    triggerKind,
                    cron: triggerKind === "cron" ? (form.cron || "0 8 * * 1") : "",
                    daysBefore: next?.config?.daysBefore ? String(next.config.daysBefore) : form.daysBefore,
                    anchor: next?.config?.anchor ?? form.anchor,
                  });
                }}
                options={(catalog ?? []).map((c) => ({ value: c.key, label: c.label }))}
              />
            </Field>
            {catalog?.find((c) => c.key === form.recipe)?.description && (
              <div className="muted" style={{ marginBottom: 12, fontSize: "var(--fs-sm)" }}>
                {catalog.find((c) => c.key === form.recipe)?.description}
              </div>
            )}
            {catalog?.find((c) => c.key === form.recipe)?.config?.n8nOnly && (
              <div className="flag flag--info" style={{ marginBottom: 12 }}>
                <WorkflowIcon size={14} />
                <div>
                  This automation runs through our automation engine. Societyer keeps track of its setup
                  and status here, and records the response each time it runs.
                </div>
              </div>
            )}
            <Field label="Name" required error={nameError || undefined}>
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Runs via">
              <input
                className="input"
                value={form.provider === "n8n" ? "Our automation engine" : "Societyer"}
                readOnly
              />
            </Field>
            <Field label="When should this run?">
              <Select
                value={form.triggerKind}
                onChange={(value) => setForm({ ...form, triggerKind: value as TriggerKind })}
                options={[
                  { value: "cron", label: "On a schedule" },
                  { value: "date_offset", label: "Days before a date" },
                  { value: "manual", label: "Manual only" },
                ]}
              />
            </Field>
            {form.triggerKind === "cron" && (
              <>
                {!cronAdvanced ? (
                  (() => {
                    const weekly = parseWeeklyCron(form.cron) ?? { dayOfWeek: "1", time: "08:00" };
                    return (
                      <>
                        <Field label="Day of the week">
                          <Select
                            value={weekly.dayOfWeek}
                            onChange={(value) =>
                              setForm({ ...form, cron: buildWeeklyCron(value, weekly.time) })
                            }
                            options={WEEKDAY_NAMES.map((name, i) => ({
                              value: String(i),
                              label: name,
                            }))}
                          />
                        </Field>
                        <Field label="Time (UTC)" hint={`${describeCron(form.cron)} UTC`}>
                          <input
                            className="input"
                            type="time"
                            value={weekly.time}
                            onChange={(e) =>
                              setForm({ ...form, cron: buildWeeklyCron(weekly.dayOfWeek, e.target.value) })
                            }
                          />
                        </Field>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          style={{ marginBottom: 12 }}
                          onClick={() => setCronAdvanced(true)}
                        >
                          Use advanced schedule…
                        </button>
                      </>
                    );
                  })()
                ) : (
                  <>
                    <Field
                      label="Schedule (UTC)"
                      hint="Daily and weekly five-field cron; for Monday at 9am UTC enter: 0 9 * * 1"
                    >
                      <input
                        className="input mono"
                        value={form.cron}
                        onChange={(e) => setForm({ ...form, cron: e.target.value })}
                        placeholder="0 8 * * 1"
                      />
                    </Field>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      style={{ marginBottom: 12 }}
                      onClick={() => setCronAdvanced(false)}
                    >
                      Use simple day &amp; time picker…
                    </button>
                  </>
                )}
              </>
            )}
            {form.triggerKind === "date_offset" && (
              <>
                <Field label="Anchor">
                  <Select
                    value={form.anchor}
                    onChange={(value) => setForm({ ...form, anchor: value })}
                    options={[
                      { value: "insurancePolicies.renewalDate", label: "Insurance renewal date" },
                      { value: "meetings.scheduledAt", label: "Meeting scheduled date" },
                      { value: "filings.dueDate", label: "Filing due date" },
                    ]}
                  />
                </Field>
                <Field label="Days before">
                  <input
                    className="input"
                    type="number"
                    value={form.daysBefore}
                    onChange={(e) => setForm({ ...form, daysBefore: e.target.value })}
                  />
                </Field>
              </>
            )}
            {form.triggerKind !== "manual" && <Banner tone={scheduledTriggerSupport({ kind: form.triggerKind, cron: form.cron }).supported ? "info" : "warn"}>
              {scheduledTriggerSupport({ kind: form.triggerKind, cron: form.cron }).reason ?? "After creating this workflow, review its steps and explicitly authorize automatic runs. Due schedules are checked every 15 minutes."}
            </Banner>}
          </>
        )}
      </Drawer>
    </div>
  );
}
