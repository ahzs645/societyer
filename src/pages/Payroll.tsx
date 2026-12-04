import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Calculator, CalendarClock, ClipboardCheck, FileText, FileUp, Landmark, Plus, Settings2, Users, Wallet } from "lucide-react";
import { api } from "@/lib/convexApi";
import { ObjectRecordTable, RecordTableEmpty, TableDate } from "@/platform/record-engine";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../hooks/useSociety";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useUrlTab } from "../hooks/useUrlTab";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, SkeletonRows } from "../components/ui";
import { Tabs } from "../components/primitives";
import { StatStrip, StatTile } from "../components/StatTile";
import { MobileFold } from "../components/MobileFold";
import { useIsMobile } from "../lib/useIsMobile";
import { Money } from "../components/Money";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { useToast } from "../components/Toast";
import { formatDate, pluralize } from "../lib/format";
import { isScheduledPayRun, periodLabel, REMITTANCE_STATUS_LABEL, ROE_REASONS, ROE_STATUS_LABEL, SLIP_STATUS_LABEL } from "../../shared/businessRegisters";
import { PayrollImportDrawer, PayRunDrawer, PayrollSettingsDrawer, RemittanceDrawer, RoeDrawer, SlipDrawer } from "../features/businessRegisters/PayrollDrawers";
import { useOnceWhen } from "../features/businessRegisters/formHelpers";
import type { PayrollWorkspace } from "../features/businessRegisters/types";
import { PayrollSetupPanel } from "../features/financials/planning/PayrollSetupPanel";
import { PAY_RUN_PARAM, REMITTANCE_PARAM } from "../features/businessRegisters/payrollLinks";
import { PAY_RUN_STATUS_LABELS, payRunAwaitingBooks, payRunSourceLabel, payRunStatus, payRunTypeLabel, type PayRunStatus } from "../../shared/payrollLabels";
import { StatusPill, type StatusMeaning } from "../components/StatusPill";

const PayrollHomePanel = lazy(() => import("../features/payrollCalculation/PayrollHomePanel").then((module) => ({ default: module.PayrollHomePanel })));
const PayrollReportsPanel = lazy(() => import("../features/payrollCalculation/PayrollReportsPanel").then((module) => ({ default: module.PayrollReportsPanel })));

const TABS = ["runs", "remittances", "slips", "roes", "reports"] as const;
type PayrollTab = (typeof TABS)[number];

/** Beside an open pay run the list keeps its period, pay date, gross and net pay, and its status. */
const PAY_RUN_KEEP_COLUMNS = ["period", "payDate", "grossCents", "netCents", "status"] as const;
/** What each pay run status means; its colour comes from StatusPill's one map. */
const PAY_RUN_STATUS_MEANING: Record<PayRunStatus, StatusMeaning> = {
  scheduled: "scheduled",
  recorded: "open",
  finalized: "open",
  partly_paid: "partial",
  paid: "paid",
  reversed: "void",
  reversal: "void",
};
const PAY_RUN_SUM_COLUMNS = ["grossCents", "deductionsCents", "employerCents", "netCents", "remittableCents"] as const;

type DrawerState =
  | { kind: "run"; id: string | null }
  | { kind: "remittance"; id: string }
  | { kind: "slip"; id: string | null }
  | { kind: "roe"; id: string | null }
  | { kind: "settings" }
  | { kind: "import" }
  | null;

const REMITTANCE_TONE = { paid: "success", partial: "warn", overdue: "danger", due: "warn", unscheduled: "neutral" } as const;
const SLIP_TONE: Record<string, "success" | "warn" | "neutral"> = { filed: "success", issued: "warn", draft: "neutral" };

/**
 * Payroll register: record-keeping for pay runs (entered or imported from a
 * payroll provider), the source deductions owed to the CRA and when, year-end
 * slips and records of employment. Payments are made outside Societyer.
 */
export function PayrollPage() {
  const society = useSociety();
  const toast = useToast();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { canWrite } = useFinancePermissions();
  const workspace = useQuery(api.payroll.workspace, society ? { societyId: society._id } : "skip") as PayrollWorkspace | undefined;
  // Which runs have their payroll journal in the books.
  const ledger = useQuery(api.payroll.ledgerStatus, society ? { societyId: society._id } : "skip") as { runs: Record<string, string>; calculations: Record<string, string> } | undefined;
  const generateSlips = usePermissionedMutation(api.payroll.generateSlips, canWrite);
  const linkProviderDraws = usePermissionedMutation(api.payroll.linkProviderDraws, canWrite);
  // Imported provider runs, paid by now, whose bank draw isn't linked yet.
  const unlinkedDraws = (workspace?.runs ?? []).filter((run) => run.source === "import" && run.providerName?.trim() && !run.transactionId && (run.drawCents ?? 0) > 0 && run.payDate <= (workspace?.today ?? "")).length;
  const linkDraws = async () => {
    if (!society) return;
    try {
      const result = await linkProviderDraws({ societyId: society._id });
      const parts = [
        result.linked ? `${pluralize(result.linked, "run")} linked to its bank draw` : "No new bank draws linked",
        result.clearingEntries ? `${pluralize(result.clearingEntries, "clearing entry", "clearing entries")} matched` : "",
        result.ambiguous ? `${pluralize(result.ambiguous, "run")} with more than one possible draw (link those from the transaction)` : "",
        result.unmatched ? `${pluralize(result.unmatched, "run")} with no draw found yet` : "",
      ].filter(Boolean);
      toast.success("Bank draws checked", `${parts.join(". ")}.`);
    } catch (error) {
      toast.error("Couldn't link bank draws", error instanceof Error ? error.message : String(error));
    }
  };
  const syncDeadlines = useMutation(api.payroll.syncDeadlines);
  const [tab, setTab] = useUrlTab(TABS, "runs");
  const [searchParams, setSearchParams] = useSearchParams();
  const [drawer, setDrawer] = useState<DrawerState>(() => searchParams.get("setup") === "1" ? { kind: "settings" } : null);
  // A pay run or remittance opened from its row, or linked from elsewhere,
  // lives in the URL (?run=<id>, ?remittance=<id>); new records stay local.
  const runParam = searchParams.get(PAY_RUN_PARAM);
  const remittanceParam = searchParams.get(REMITTANCE_PARAM);
  const linkedDrawer: DrawerState = runParam ? { kind: "run", id: runParam } : remittanceParam ? { kind: "remittance", id: remittanceParam } : null;
  const openDrawer = drawer ?? linkedDrawer;
  const openLinked = (param: typeof PAY_RUN_PARAM | typeof REMITTANCE_PARAM, id: string) => {
    setDrawer(null);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete(PAY_RUN_PARAM);
      next.delete(REMITTANCE_PARAM);
      next.set(param, id);
      return next;
    });
  };
  const missingLinked = Boolean(
    workspace &&
      ((runParam && !workspace.runs.some((row) => row._id === runParam)) ||
        (remittanceParam && !workspace.remittances.some((row) => row._id === remittanceParam))),
  );
  useEffect(() => {
    if (!missingLinked) return;
    toast.info(runParam ? "That pay run isn't available" : "That remittance isn't available", "It may have been removed, or it belongs to another workspace.");
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete(PAY_RUN_PARAM);
      next.delete(REMITTANCE_PARAM);
      return next;
    }, { replace: true });
    // Only when a linked record turns out to be missing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingLinked]);

  const runSync = useCallback(() => {
    if (society) void syncDeadlines({ societyId: society._id }).catch(() => undefined);
  }, [society, syncDeadlines]);
  useOnceWhen(Boolean(canWrite && workspace && workspace.deadlineChanges > 0), runSync);

  const runRecords = useMemo(() => (workspace?.runs ?? []).map((run) => ({
    ...run,
    period: periodLabel(run.periodStart, run.periodEnd),
    deductionsCents: run.cppEmployeeCents + (run.cpp2EmployeeCents ?? 0) + run.eiEmployeeCents + run.incomeTaxCents + (run.otherDeductionsCents ?? 0),
    employerCents: run.cppEmployerCents + (run.cpp2EmployerCents ?? 0) + run.eiEmployerCents,
    balanced: run.differenceCents === 0,
    status: payRunStatus(run, workspace?.today ?? ""),
    runType: run.runType || "regular",
    // Unknown (null) until the ledger status loads.
    posted: ledger ? Boolean(run.calculationId ? ledger.calculations[run.calculationId] : ledger.runs[run._id]) : null,
  })), [workspace?.runs, workspace?.today, ledger]);
  const slipRecords = workspace?.slips ?? [];
  const roeRecords = useMemo(() => (workspace?.roes ?? []).map((roe) => ({
    ...roe,
    reason: ROE_REASONS.find((reason) => reason.value === roe.reasonCode)?.label ?? roe.reasonCode,
  })), [workspace?.roes]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const summary = workspace?.summary;
  const employees = workspace?.employees ?? null;
  const slipYear = summary?.slipYear ?? new Date().getFullYear() - 1;
  const currentYear = summary?.year ?? slipYear + 1;
  // In January and February the slips being prepared are last year's.
  const prepYear = workspace && Number(workspace.today.slice(5, 7)) <= 2 ? currentYear - 1 : currentYear;
  const close = () => {
    setDrawer(null);
    if (searchParams.has("setup") || searchParams.has(PAY_RUN_PARAM) || searchParams.has(REMITTANCE_PARAM)) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("setup");
      nextParams.delete(PAY_RUN_PARAM);
      nextParams.delete(REMITTANCE_PARAM);
      setSearchParams(nextParams, { replace: true });
    }
  };

  const generate = async (year: number) => {
    try {
      const result = await generateSlips({ societyId: society._id, year });
      toast.success(`T4 slips for ${year} prepared`, [result.created && `${pluralize(result.created, "new draft")}`, result.updated && `${pluralize(result.updated, "draft")} refreshed`, result.kept && `${pluralize(result.kept, "filed slip")} left as is`].filter(Boolean).join(", ") || undefined);
      setTab("slips");
    } catch (error) {
      toast.error("Couldn't prepare the slips", error instanceof Error ? error.message.split("\n")[0].replace(/^.*Uncaught Error:\s*/, "") : undefined);
    }
  };

  const primary =
    tab === "slips" ? { label: "New slip", open: () => setDrawer({ kind: "slip", id: null }) }
    : tab === "roes" ? { label: "New record of employment", open: () => setDrawer({ kind: "roe", id: null }) }
    : { label: "New pay run", open: () => setDrawer({ kind: "run", id: null }) };

  const next = summary?.nextRemittance;
  const activeRun = openDrawer?.kind === "run" && openDrawer.id ? workspace?.runs.find((row) => row._id === openDrawer.id) ?? null : null;
  const activeRemittance = openDrawer?.kind === "remittance" ? workspace?.remittances.find((row) => row._id === openDrawer.id) ?? null : null;
  const activeSlip = openDrawer?.kind === "slip" && openDrawer.id ? workspace?.slips.find((row) => row._id === openDrawer.id) ?? null : null;
  const activeRoe = openDrawer?.kind === "roe" && openDrawer.id ? workspace?.roes.find((row) => row._id === openDrawer.id) ?? null : null;

  return (
    <div className="page business-register-page">
      <PageHeader
        title="Payroll"
        icon={<Wallet size={16} />}
        iconColor="green"
        subtitle="Pay runs, CRA source deductions, year-end slips and records of employment."
        info={
          <>
            <p>
              Enter pay runs manually, import a register from CSV, or use the payroll calculator for supported B.C. payroll. Record payments here after making them through your bank or CRA My Business Account.
              Remittances, slip filing and records of employment show on the Deadlines page.
            </p>
            <p>
              Regular remitters owe each month's deductions by the 15th of the next month. Quarterly and accelerated remitters set the schedule from their CRA notice under Payroll settings.
              T4, T4A and RL-1 slips for a year are due on the last day of the following February.
            </p>
          </>
        }
        actions={
          <>
            <Link className="btn-action" to="/app/payroll/calculator" aria-label="Payroll calculator">{isMobile ? "Calculator" : "Payroll calculator"}</Link>
            {/* Phones: these two move into the menu so the header keeps to the title's row. */}
            {!isMobile && <Link className="btn-action" to="/app/payroll/calculator?tab=tools">Payroll tools</Link>}
            {!isMobile && <Link className="btn-action" to="/app/financials/planning"><CalendarClock size={12} aria-hidden="true" /> Semester cost planner</Link>}
            <MoreActionsMenu
              items={[
                ...(isMobile
                  ? [
                      { id: "tools", label: "Payroll tools", icon: <Calculator size={14} />, onSelect: () => navigate("/app/payroll/calculator?tab=tools") },
                      { id: "planner", label: "Semester cost planner", icon: <CalendarClock size={14} />, onSelect: () => navigate("/app/financials/planning") },
                    ]
                  : []),
                { id: "import", label: "Import pay runs from CSV", icon: <FileUp size={14} />, disabled: !canWrite, onSelect: () => setDrawer({ kind: "import" }) },
                ...(unlinkedDraws || workspace?.settings.clearingAccountId
                  ? [{ id: "draws", label: unlinkedDraws ? `Link bank draws (${unlinkedDraws} unlinked)` : "Link bank draws", icon: <Landmark size={14} />, disabled: !canWrite, onSelect: () => void linkDraws() }]
                  : []),
                { id: "slips", label: `Prepare T4 slips for ${prepYear}`, icon: <FileText size={14} />, disabled: !canWrite || !workspace?.runs.some((run) => run.payDate.startsWith(String(prepYear)) && run.lines.length), onSelect: () => void generate(prepYear) },
                { id: "settings", label: "Payroll settings", icon: <Settings2 size={14} />, onSelect: () => setDrawer({ kind: "settings" }) },
              ]}
            />
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite || !workspace} onClick={primary.open}>
              <Plus size={12} aria-hidden="true" /> {primary.label}
            </button>
          </>
        }
      />

      <Suspense fallback={<SkeletonRows rows={3} columns={3} />}>
        <PayrollHomePanel societyId={society._id} workspace={workspace} />
      </Suspense>

      <StatStrip className="payroll-stats" ariaLabel="Payroll summary">
        <StatTile
          label={`Gross pay, ${currentYear}`}
          icon={<Wallet size={14} />}
          value={<Money variant="hero" trimWholeCents cents={summary ? summary.ytdGrossCents : null} />}
          sub={summary ? `${pluralize(summary.ytdRunCount, "pay run")}${summary.scheduledRunCount ? ` + ${summary.scheduledRunCount} scheduled` : ""}` : undefined}
          onClick={() => setTab("runs")}
          pressed={tab === "runs"}
          actionLabel="Show pay runs"
        />
        <StatTile
          label="Owed to the CRA"
          icon={<Landmark size={14} />}
          value={<Money variant="hero" trimWholeCents cents={summary ? summary.outstandingCents : null} />}
          tone={summary?.overdueRemittanceCount ? "danger" : "neutral"}
          sub={next ? `Next due ${formatDate(next.dueDate)}` : summary ? "Nothing due" : undefined}
          subTone={summary?.overdueRemittanceCount ? "danger" : undefined}
          onClick={() => setTab("remittances")}
          pressed={tab === "remittances"}
          actionLabel="Show remittances"
        />
        <StatTile
          label={`${slipYear} slips`}
          icon={<FileText size={14} />}
          compact
          value={summary ? (summary.slipCount ? `${summary.slipsFiled} of ${summary.slipCount} filed` : "None yet") : "—"}
          sub={summary ? `Due ${formatDate(summary.slipDeadline)}` : undefined}
          subTone={summary && workspace && summary.slipsFiled < summary.slipCount && summary.slipDeadline < workspace.today ? "warn" : undefined}
          onClick={() => setTab("slips")}
          pressed={tab === "slips"}
          actionLabel="Show year-end slips"
        />
        <StatTile
          label={`Source deductions, ${currentYear}`}
          icon={<CalendarClock size={14} />}
          value={<Money variant="hero" trimWholeCents cents={summary ? summary.ytdRemittableCents : null} />}
          sub={summary?.scheduledRunCount ? "CPP, CPP2, EI and income tax, paid runs only" : "CPP, CPP2, EI and income tax"}
        />
        <StatTile
          label={`CPP2, ${currentYear}`}
          icon={<Landmark size={14} />}
          value={<Money variant="hero" trimWholeCents cents={summary ? summary.ytdCpp2EmployeeCents + summary.ytdCpp2EmployerCents : null} />}
          sub="Employee and employer additional CPP"
          onClick={() => setTab("runs")}
          actionLabel="Show CPP2 pay run amounts"
        />
      </StatStrip>

      {employees && employees.length === 0 && (
        <p className="register-hint register-hint--banner">
          <Users size={14} aria-hidden="true" /> You can enter totals for the whole pay run. Add staff in <Link to="/app/employees">Employees</Link> to track individual amounts and prepare T4 slips.
        </p>
      )}

      <PayrollSetupPanel
        societyId={society._id}
        context="payroll"
        onOpenSettings={() => setDrawer({ kind: "settings" })}
        frame={(panel, summary) => <MobileFold title="Payroll setup" summary={summary}>{panel}</MobileFold>}
      />

      <Tabs<PayrollTab>
        value={tab}
        onChange={setTab}
        tabRoles
        ariaLabel="Payroll records"
        items={[
          { id: "runs", label: "Pay runs", count: workspace?.runs.length ?? null },
          { id: "remittances", label: "Remittances", count: summary?.openRemittanceCount || null },
          { id: "slips", label: "Year-end slips", count: workspace?.slips.length ?? null },
          { id: "roes", label: "Records of employment", count: workspace?.roes.length ?? null },
          { id: "reports", label: "Reports" },
        ]}
      />

      {tab === "runs" && (
        <ObjectRecordTable
          societyId={society._id}
          nameSingular="payRun"
          label="All pay runs"
          objectLabel="pay run"
          icon={<Wallet size={14} />}
          records={runRecords}
          loading={workspace === undefined}
          onRecordClick={(id) => openLinked(PAY_RUN_PARAM, id)}
          openRecordId={openDrawer?.kind === "run" && activeRun ? activeRun._id : null}
          keepColumns={PAY_RUN_KEEP_COLUMNS}
          sumColumns={PAY_RUN_SUM_COLUMNS}
          renderCell={({ record, field }) => {
            if (field.name === "payDate") return <span className="num"><TableDate value={record.payDate} />{workspace && isScheduledPayRun(record, workspace.today) && <> <Badge tone="info">Scheduled</Badge></>}</span>;
            if (field.name === "balanced") return record.balanced ? <Badge tone="success">Adds up</Badge> : <Badge tone="warn">Check amounts</Badge>;
            if (field.name === "status") return <StatusPill meaning={PAY_RUN_STATUS_MEANING[record.status as PayRunStatus]}>{PAY_RUN_STATUS_LABELS[record.status as PayRunStatus]}</StatusPill>;
            if (field.name === "runType") return <span>{payRunTypeLabel(record.runType)}</span>;
            if (field.name === "posted") {
              if (record.posted === null) return <span className="muted">…</span>;
              if (record.posted) return <Badge tone="success">Posted</Badge>;
              // A scheduled run isn't due in the books yet; a reversal follows its
              // original; a run reversed before posting needs nothing. The payroll
              // home's to-do counts the same runs.
              return payRunAwaitingBooks(record.status, false) ? <Badge tone="warn">Not posted</Badge> : <span className="muted">—</span>;
            }
            if (field.name === "source") return <Badge tone={record.source === "import" ? "info" : "neutral"}>{payRunSourceLabel(record)}</Badge>;
            if (field.name === "remittableCents" && record.providerHandles?.remittances) return <span className="muted">Remitted by {record.providerName ?? "provider"}</span>;
            return undefined;
          }}
          emptyState={
            <RecordTableEmpty
              title="No pay runs yet"
              description="Enter the dates and amounts from your payroll records, or import a payroll register from CSV."
              action={canWrite ? <button type="button" className="btn btn--accent btn--sm" onClick={primary.open}><Plus size={12} aria-hidden="true" />Enter pay run manually</button> : undefined}
            />
          }
        />
      )}

      {tab === "remittances" && (
        <>
          {workspace && !workspace.scheduleComplete && (
            <p className="register-hint register-hint--banner">
              <Settings2 size={14} aria-hidden="true" /> Set your remittance schedule in <button className="link-button" onClick={() => setDrawer({ kind: "settings" })}>Payroll settings</button> to get due dates.
            </p>
          )}
          <ObjectRecordTable
            societyId={society._id}
            nameSingular="payrollRemittance"
            label="All remittances"
            objectLabel="remittance"
            icon={<Landmark size={14} />}
            records={workspace?.remittances ?? []}
            loading={workspace === undefined}
            onRecordClick={(id) => openLinked(REMITTANCE_PARAM, id)}
            renderCell={({ record, field }) => {
              if (field.name === "status") return <Badge tone={REMITTANCE_TONE[record.status as keyof typeof REMITTANCE_TONE] ?? "neutral"}>{REMITTANCE_STATUS_LABEL[record.status as keyof typeof REMITTANCE_STATUS_LABEL] ?? record.status}</Badge>;
              if (field.name === "dueDate") return record.dueDate ? <span className="num"><TableDate value={record.dueDate} /></span> : <span className="muted">—</span>;
              return undefined;
            }}
            emptyState={<RecordTableEmpty title="No remittances yet" description="Each month with pay runs gets a remittance with its CRA due date." />}
          />
        </>
      )}

      {tab === "slips" && (
        <ObjectRecordTable
          societyId={society._id}
          nameSingular="payrollSlip"
          label="All slips"
          objectLabel="slip"
          icon={<FileText size={14} />}
          records={slipRecords}
          loading={workspace === undefined}
          onRecordClick={(id) => setDrawer({ kind: "slip", id })}
          renderCell={({ record, field }) => {
            if (field.name === "status") return <Badge tone={SLIP_TONE[record.status] ?? "neutral"}>{SLIP_STATUS_LABEL[record.status as keyof typeof SLIP_STATUS_LABEL] ?? record.status}</Badge>;
            if (field.name === "year") return <span className="num">{record.year}</span>;
            return undefined;
          }}
          emptyState={
            <RecordTableEmpty
              title="No slips yet"
              description={`Prepare draft T4 slips from the ${prepYear} pay runs, or add a slip by hand.`}
              action={canWrite ? <button className="btn btn--accent btn--sm" onClick={() => void generate(prepYear)}><FileText size={12} /> Prepare T4 slips</button> : undefined}
            />
          }
        />
      )}

      {tab === "roes" && (
        <ObjectRecordTable
          societyId={society._id}
          nameSingular="recordOfEmployment"
          label="All records of employment"
          objectLabel="record of employment"
          icon={<ClipboardCheck size={14} />}
          records={roeRecords}
          loading={workspace === undefined}
          onRecordClick={(id) => setDrawer({ kind: "roe", id })}
          renderCell={({ record, field }) => {
            if (field.name === "status") return <Badge tone={record.status === "issued" ? "success" : "warn"}>{ROE_STATUS_LABEL[record.status as keyof typeof ROE_STATUS_LABEL] ?? record.status}</Badge>;
            return undefined;
          }}
          emptyState={<RecordTableEmpty title="No records of employment" description="When someone stops working or has an interruption in earnings, record the ROE you issue and its due date." />}
        />
      )}

      {tab === "reports" && (
        <Suspense fallback={<SkeletonRows rows={6} columns={4} />}>
          <PayrollReportsPanel societyId={society._id} workspace={workspace} />
        </Suspense>
      )}

      <PayRunDrawer open={openDrawer?.kind === "run" && (!openDrawer.id || Boolean(activeRun))} onClose={close} societyId={society._id} run={activeRun} employees={employees} canWrite={canWrite} today={workspace?.today ?? ""} clearingAccount={workspace?.clearingAccount ?? null} />
      <RemittanceDrawer open={openDrawer?.kind === "remittance"} onClose={close} remittance={activeRemittance} defaultPayrollAccount={workspace?.settings.payrollAccountNumber} canWrite={canWrite} today={workspace?.today ?? ""} />
      <SlipDrawer open={openDrawer?.kind === "slip"} onClose={close} societyId={society._id} slip={activeSlip} employees={employees} canWrite={canWrite} defaultYear={slipYear} />
      <RoeDrawer open={openDrawer?.kind === "roe"} onClose={close} societyId={society._id} roe={activeRoe} employees={employees} canWrite={canWrite} />
      {workspace && <PayrollSettingsDrawer open={openDrawer?.kind === "settings"} onClose={close} societyId={society._id} settings={workspace.settings} today={workspace.today} canWrite={canWrite} />}
      <PayrollImportDrawer open={openDrawer?.kind === "import"} onClose={close} societyId={society._id} canWrite={canWrite} defaultProvider={workspace?.settings.providerName} />
    </div>
  );
}
