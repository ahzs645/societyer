import { useCreateIntent } from "@/hooks/useCreateIntent";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { CreateMenu } from "../components/CreateMenu";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { PiggyBank, TrendingUp, TrendingDown, DollarSign, Upload, Receipt } from "lucide-react";
import { Badge, Drawer, EmptyState, Field, Skeleton, SkeletonRows } from "../components/ui";
import { Select } from "../components/Select";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { centsToDollarInput, dollarInputToCents, formatDate } from "../lib/format";
import { StudentLevyIntakeDrawer } from "../components/StudentLevyIntakeDrawer";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { DatePicker } from "../components/DatePicker";
import { PeriodControl } from "../features/financials/reports/ReportToolbar";
import { REPORT_PRESETS, booksFiscalCalendar, presetRange, type DateRange, type RangePreset } from "../features/financials/reports/reportPeriods";
import { organizationTodayISO } from "../lib/dateRanges";
import { todayDateOnly } from "../../shared/dateOnly";
import { StatTile } from "../components/StatTile";
import { Money } from "../components/Money";
import { InfoPopover } from "../components/InfoPopover";
import { budgetVariance, formatMoney } from "../lib/money";
import { TreasurerPnlReport } from "../features/financials/components/TreasurerPnlReport";
import { ClaimEditorDrawer, type ClaimEditorDraft } from "../features/financials/approvals/ClaimEditorDrawer";
import { useDocumentPickerOptions } from "../features/financials/components/useDocumentPickerOptions";
import { ReimbursementHistory } from "../features/financials/approvals/ReimbursementHistory";
import { reimbursementBalances, type ExpenseReportLine, type ReimbursementImportEntry } from "../../shared/reimbursements";
import { VarianceCell, VARIANCE_HELP } from "../features/financials/components/VarianceCell";
import { inferBudgetKind } from "../features/financials/lib/budgetKind";
import { useSortableRows } from "../hooks/useSortableRows";
import { SortableTh } from "../components/SortableTh";
import { isSociety } from "../../shared/organizationDomain";
import { errorMessage } from "../features/financials/banking/types";
import {
  ExpenseClaimsTable,
  FundingEventsTable,
  FundingSourcesTable,
  type ExpenseClaim,
  type FundingSource,
} from "../features/financials/components/TreasurerRegisters";


function getFiscalYearBounds(fyEnd: string | undefined) {
  const now = new Date();
  const [monthRaw, dayRaw] = (fyEnd?.match(/^\d{4}-\d{2}-\d{2}$/)
    ? fyEnd.slice(5)
    : fyEnd ?? "12-31"
  ).split("-");
  const month = Math.min(12, Math.max(1, Number(monthRaw) || 12));
  const day = Math.min(31, Math.max(1, Number(dayRaw) || 31));
  let endYear = now.getFullYear();
  const thisYearEnd = new Date(endYear, month - 1, day, 23, 59, 59, 999);
  if (now.getTime() > thisYearEnd.getTime()) endYear += 1;
  const end = new Date(endYear, month - 1, day);
  const start = new Date(endYear - 1, month - 1, day + 1);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  return { from: iso(start), to: iso(end), fy: String(endYear) };
}

const SOURCE_TYPES = [
  { value: "Member dues", label: "Member dues" },
  { value: "Donor", label: "Donor" },
  { value: "Grant funder", label: "Grant funder" },
  { value: "Sponsor", label: "Sponsor" },
  { value: "Government", label: "Government" },
  { value: "Program revenue", label: "Program revenue" },
  { value: "Other", label: "Other" },
];

const SOURCE_STATUSES = [
  { value: "Active", label: "Active" },
  { value: "Prospect", label: "Prospect" },
  { value: "Paused", label: "Paused" },
  { value: "Ended", label: "Ended" },
];

const COLLECTION_MODELS = [
  { value: "direct", label: "Direct" },
  { value: "third_party", label: "Third-party collector" },
  { value: "unknown", label: "Unknown" },
];

const COLLECTION_FREQUENCIES = [
  { value: "semester", label: "Semester / term" },
  { value: "annual", label: "Annual" },
  { value: "monthly", label: "Monthly" },
  { value: "one_time", label: "One-time" },
  { value: "irregular", label: "Irregular" },
  { value: "unknown", label: "Unknown" },
];

const MEMBER_DISCLOSURE_LEVELS = [
  { value: "named_members", label: "Named members" },
  { value: "aggregate_count", label: "Aggregate count" },
  { value: "aggregate_amount", label: "Aggregate amount only" },
  { value: "unknown", label: "Unknown" },
];

const ATTRIBUTION_STATUSES = [
  { value: "named", label: "Named" },
  { value: "aggregate", label: "Aggregate" },
  { value: "unknown", label: "Unknown" },
];

const FUNDING_EVENT_KINDS = [
  { value: "Received", label: "Received" },
  { value: "Pledged", label: "Pledged" },
  { value: "Agreement", label: "Agreement" },
  { value: "Report", label: "Report" },
  { value: "Renewal", label: "Renewal" },
  { value: "Contact", label: "Contact" },
  { value: "Other", label: "Other" },
];

const EXPENSE_STATUSES = ["Draft", "Submitted", "Approved", "Paid", "Rejected", "Recalled"];

const EXPENSE_CATEGORIES = [
  "Program",
  "Travel",
  "Meals",
  "Supplies",
  "Software",
  "Facility",
  "Professional services",
  "Other",
];

// Quick entry posts straight to the ledger without asking the user to think in
// debits/credits — each category maps to the matching account in the standard
// chart of accounts (see SOCIETY_COA_TEMPLATE in shared/functions/accounting.ts),
// so we can infer the right account automatically from a plain-language choice.
const QUICK_ENTRY_INCOME_CATEGORIES = [
  { value: "donations", label: "Donations and fundraising" },
  { value: "grants", label: "Grant revenue" },
  { value: "dues", label: "Membership dues" },
  { value: "program_revenue", label: "Program fees" },
];

const QUICK_ENTRY_EXPENSE_CATEGORIES = [
  { value: "program", label: "Program supplies" },
  { value: "payroll", label: "Wages and benefits" },
  { value: "facilities", label: "Facilities and utilities" },
  { value: "insurance", label: "Insurance" },
  { value: "professional_fees", label: "Professional fees" },
];

function newQuickEntryDraft() {
  return {
    type: "expense" as "income" | "expense",
    date: todayISO(),
    amountDollars: "",
    category: QUICK_ENTRY_EXPENSE_CATEGORIES[0].value,
    description: "",
    cashAccountId: "",
  };
}

function todayISO() {
  return todayDateOnly();
}

function newSourceDraft() {
  return {
    id: undefined,
    name: "",
    sourceType: "Donor",
    status: "Active",
    contactName: "",
    email: "",
    phone: "",
    website: "",
    collectionAgentName: "",
    collectionModel: "direct",
    memberDisclosureLevel: "named_members",
    estimatedMemberCount: "",
    collectionFrequency: "unknown",
    collectionScheduleNotes: "",
    nextExpectedCollectionDate: "",
    reconciliationCadence: "",
    expectedAnnualDollars: "",
    committedDollars: "",
    receivedToDateDollars: "",
    currency: "CAD",
    startDate: todayISO(),
    endDate: "",
    restrictedPurpose: "",
    notes: "",
  };
}

function sourceDraftFromRow(row: any) {
  return {
    id: row._id,
    name: row.name ?? "",
    sourceType: row.sourceType ?? "Donor",
    status: row.status ?? "Active",
    contactName: row.contactName ?? "",
    email: row.email ?? "",
    phone: row.phone ?? "",
    website: row.website ?? "",
    collectionAgentName: row.collectionAgentName ?? "",
    collectionModel: row.collectionModel ?? "direct",
    memberDisclosureLevel: row.memberDisclosureLevel ?? "named_members",
    estimatedMemberCount: row.estimatedMemberCount != null ? String(row.estimatedMemberCount) : "",
    collectionFrequency: row.collectionFrequency ?? "unknown",
    collectionScheduleNotes: row.collectionScheduleNotes ?? "",
    nextExpectedCollectionDate: row.nextExpectedCollectionDate ?? "",
    reconciliationCadence: row.reconciliationCadence ?? "",
    expectedAnnualDollars: centsToDollarInput(row.expectedAnnualCents),
    committedDollars: centsToDollarInput(row.committedCents),
    receivedToDateDollars: centsToDollarInput(row.receivedToDateCents),
    currency: row.currency ?? "CAD",
    startDate: row.startDate ?? "",
    endDate: row.endDate ?? "",
    restrictedPurpose: row.restrictedPurpose ?? "",
    notes: row.notes ?? "",
  };
}

function newEventDraft(source: any) {
  return {
    id: undefined,
    sourceId: source?._id ?? "",
    sourceName: source?.name ?? "",
    eventDate: todayISO(),
    kind: "Received",
    label: "",
    amountDollars: "",
    memberCount: "",
    periodStart: "",
    periodEnd: "",
    attributionStatus: "aggregate",
    notes: "",
  };
}

function newExpenseDraft(): ClaimEditorDraft {
  return {
    id: undefined,
    claimantName: "",
    claimantUserId: "",
    title: "",
    category: "Program",
    amountDollars: "",
    currency: "CAD",
    incurredAtISO: todayISO(),
    submittedAtISO: "",
    status: "Draft",
    receiptDocumentId: "",
    paymentReference: "",
    notes: "",
  };
}

function expenseDraftFromRow(row: any): ClaimEditorDraft {
  return {
    id: row._id,
    claimantName: row.claimantName ?? "",
    claimantUserId: row.claimantUserId ?? "",
    title: row.title ?? "",
    category: row.category ?? "Program",
    amountDollars: centsToDollarInput(row.originalExpense?.amountCents ?? row.amountCents),
    lines: (row.lines as ExpenseReportLine[] | undefined)?.map(({ amountCents, ...line }, index) => ({ ...line, key: `saved-${index}`, amountDollars: centsToDollarInput(amountCents) })),
    currency: row.originalExpense?.currency ?? row.currency ?? "CAD",
    conversion: row.originalExpense ? { currency: row.currency, rate: row.originalExpense.rate } : undefined,
    incurredAtISO: row.incurredAtISO ?? todayISO(),
    submittedAtISO: row.submittedAtISO ?? "",
    status: row.status ?? "Draft",
    receiptDocumentId: row.receiptDocumentId ?? "",
    paymentReference: row.paymentReference ?? "",
    notes: row.notes ?? "",
    claimType: row.claimType === "mileage" ? "mileage" : "expense",
    distanceKm: row.mileage ? String(row.mileage.distanceKm) : "",
    fromLocation: row.mileage?.fromLocation ?? "",
    toLocation: row.mileage?.toLocation ?? "",
    tripDescription: row.mileage?.tripDescription ?? "",
    spendBudgetId: row.spendBudgetId ?? "",
    taxCode: row.taxCode ?? "",
    noItc: row.noItc ?? false,
  };
}

function draftFromReimbursementHistory(entry: ReimbursementImportEntry): ClaimEditorDraft {
  const category = EXPENSE_CATEGORIES.find((value) => value.toLowerCase() === entry.category?.toLowerCase()) ?? "Other";
  const amountDollars = centsToDollarInput(Math.abs(entry.amountCents));
  return {
    ...newExpenseDraft(),
    historyEntryId: entry._id,
    claimantName: entry.claimantName,
    claimantUserId: entry.claimantUserId ?? "",
    title: entry.description,
    category,
    amountDollars,
    currency: entry.currency,
    incurredAtISO: entry.date,
    lines: [{ key: entry._id, description: entry.description, merchant: entry.merchant, category, incurredAtISO: entry.date, amountDollars, receiptDocumentId: entry.receiptDocumentId }],
  };
}

function eventDraftFromRow(event: any, source: any) {
  return {
    id: event._id,
    sourceId: event.sourceId,
    sourceName: source?.name ?? "",
    eventDate: event.eventDate ?? todayISO(),
    kind: event.kind ?? "Received",
    label: event.label ?? "",
    amountDollars: centsToDollarInput(event.amountCents),
    memberCount: event.memberCount != null ? String(event.memberCount) : "",
    periodStart: event.periodStart ?? "",
    periodEnd: event.periodEnd ?? "",
    attributionStatus: event.attributionStatus ?? "aggregate",
    notes: event.notes ?? "",
  };
}

type VarianceRow = { category: string; plannedCents: number; actualCents: number };
type RestrictedFundRow = {
  grantId: string;
  title: string;
  funder?: string;
  purpose?: string;
  inflowCents: number;
  outflowCents: number;
  balanceCents: number;
};

export function TreasurerPage() {
  const { canWrite } = useFinancePermissions();
  const society = useSociety();
  const { from: defaultFrom, to: defaultTo, fy: defaultFy } = useMemo(
    () => getFiscalYearBounds(society?.fiscalYearEnd),
    [society?.fiscalYearEnd],
  );
  // The period is the reports' one control: a preset (this fiscal year by
  // default), or Custom with its own From and To.
  const today = organizationTodayISO(society ?? null);
  const fiscal = useMemo(() => booksFiscalCalendar({ fiscalYearEnd: society?.fiscalYearEnd ?? null }), [society?.fiscalYearEnd]);
  const [preset, setPreset] = useState<RangePreset>("this-fy");
  const [customRange, setCustomRange] = useState<DateRange>({ from: defaultFrom, to: defaultTo });
  const { from, to } = preset === "custom" ? customRange : presetRange(preset, today, fiscal);
  // Default to the budget year Financials shows for today (the budget whose
  // window holds today, so it matches the From/To period above); then the
  // latest statement's label (e.g. "2025-2026"); then the calendar end year of
  // the current fiscal year. Typing overrides it.
  // Only the budget year (not the whole-books summary it used to come from).
  const hubSummary = useQuery(api.financeHome.budgetYear, society ? { societyId: society._id } : "skip") as { budgetFiscalYear?: string | null } | undefined;
  const financials = useQuery(api.financials.list, society ? { societyId: society._id } : "skip") as Array<{ fiscalYear: string }> | undefined;
  const latestFinancialFy = useMemo(
    () => (financials ?? []).map((row) => row.fiscalYear).filter(Boolean).sort((a, b) => b.localeCompare(a))[0],
    [financials],
  );
  const [fyOverride, setFy] = useState<string | null>(null);
  const fy = fyOverride ?? hubSummary?.budgetFiscalYear ?? latestFinancialFy ?? defaultFy;

  const pnl = useQuery(
    api.treasury.profitAndLoss,
    society ? { societyId: society._id, from, to } : "skip",
  );
  const variance = useQuery(
    api.treasury.budgetVariance,
    society ? { societyId: society._id, fiscalYear: fy } : "skip",
  );
  const restricted = useQuery(
    api.treasury.restrictedFunds,
    society ? { societyId: society._id } : "skip",
  );
  const fundingRollup = useQuery(
    api.fundingSources.rollup,
    society ? { societyId: society._id, from, to } : "skip",
  );
  const fundingSources = useQuery(
    api.fundingSources.list,
    society ? { societyId: society._id } : "skip",
  );
  const expenseReports = useQuery(
    api.expenseReports.list,
    society ? { societyId: society._id } : "skip",
  );
  const financialAccounts = useQuery(
    api.financialHub.accounts,
    society ? { societyId: society._id } : "skip",
  );
  const users = useQuery(
    api.users.list,
    society ? { societyId: society._id } : "skip",
  );
  const upsertFundingSource = useMutation(api.fundingSources.upsertSource);
  const removeFundingSource = useMutation(api.fundingSources.removeSource);
  const upsertFundingEvent = useMutation(api.fundingSources.upsertEvent);
  const removeFundingEvent = useMutation(api.fundingSources.removeEvent);
  const setExpenseStatus = useMutation(api.expenseReports.setStatus);
  const removeExpenseReport = useMutation(api.expenseReports.remove);
  const upsertJournalEntry = useMutation(api.accounting.upsertJournalEntry);
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const [payingReport, setPayingReport] = useState<{ report: any; expenseAccountId: string; bankAccountId: string } | null>(null);
  const [sourceDraft, setSourceDraft] = useState<any>(null);
  const [eventDraft, setEventDraft] = useState<any>(null);
  const [expenseDraft, setExpenseDraft] = useState<ClaimEditorDraft | null>(null);
  // The claim drawer's receipt picker: ids and titles, loaded only while the drawer is open.
  const receiptOptions = useDocumentPickerOptions(society?._id, Boolean(expenseDraft), {
    includeIds: [expenseDraft?.receiptDocumentId, ...(expenseDraft?.lines ?? []).map((line) => line.receiptDocumentId)],
  });
  useCreateIntent("new-claim", "financials:write", () => setExpenseDraft(newExpenseDraft()));
  const [levyImportOpen, setLevyImportOpen] = useState(false);
  const [quickEntryDraft, setQuickEntryDraft] = useState<ReturnType<typeof newQuickEntryDraft> | null>(null);
  const [quickEntryBusy, setQuickEntryBusy] = useState(false);

  // Finance summary tables sort client-side (they are small and fully loaded).
  const varianceKind = (row: { category: string }) =>
    inferBudgetKind(row, {
      accounts: (financialAccounts ?? []) as any[],
      incomeCategories: (pnl?.incomeByCategory ?? []).map(({ category }) => category),
      expenseCategories: (pnl?.expenseByCategory ?? []).map(({ category }) => category),
    });
  const fundingSort = useSortableRows(fundingRollup?.rows as any[] | undefined, {
    name: (row: any) => row.name,
    type: (row: any) => row.sourceType,
    received: (row: any) => row.receivedCents,
    expected: (row: any) => row.plannedCents || null,
  });
  const varianceSort = useSortableRows(variance as VarianceRow[] | undefined, {
    category: (row) => row.category,
    budget: (row) => row.plannedCents,
    actual: (row) => row.actualCents,
    variance: (row) => budgetVariance(row.plannedCents, row.actualCents, varianceKind(row)).cents,
  });
  const restrictedSort = useSortableRows(restricted as RestrictedFundRow[] | undefined, {
    fund: (row) => row.title,
    inflow: (row) => row.inflowCents,
    outflow: (row) => row.outflowCents,
    balance: (row) => row.balanceCents,
  });

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  const expenseTotals = (expenseReports ?? []).reduce(
    (acc: any, report: any) => {
      acc.total += report.amountCents ?? 0;
      if (report.status === "Submitted") acc.submitted += report.amountCents ?? 0;
      if (report.status === "Approved") acc.approved += report.amountCents ?? 0;
      if (report.status === "Paid") acc.paid += report.amountCents ?? 0;
      return acc;
    },
    { total: 0, submitted: 0, approved: 0, paid: 0 },
  );
  const balances = reimbursementBalances(expenseReports ?? []);

  const chartAccounts = financialAccounts ?? [];
  // Cash/bank accounts only — `accountType === "Asset"` also covers receivable,
  // prepaid, and capital assets, which don't belong in a cash-entry picker.
  const cashAccounts = chartAccounts.filter((account: any) => account.subtype === "cash");
  const defaultCashAccountId = chartAccounts.find((account: any) => account.subtype === "cash")?._id ?? cashAccounts[0]?._id ?? "";

  const openQuickEntry = () => setQuickEntryDraft({ ...newQuickEntryDraft(), cashAccountId: defaultCashAccountId });

  const saveQuickEntry = async () => {
    if (!quickEntryDraft) return;
    const amountCents = dollarInputToCents(quickEntryDraft.amountDollars);
    if (!amountCents || amountCents <= 0) {
      toast.warn("Enter an amount greater than zero.");
      return;
    }
    if (!quickEntryDraft.cashAccountId) {
      toast.warn("No cash/bank account found — seed your chart of accounts on the Accounting page first.");
      return;
    }
    const categoryAccount = chartAccounts.find((account: any) => account.subtype === quickEntryDraft.category);
    if (!categoryAccount) {
      toast.warn("Couldn't find a matching ledger account for that category — seed your chart of accounts on the Accounting page first.");
      return;
    }
    const categoryLabel =
      (quickEntryDraft.type === "income" ? QUICK_ENTRY_INCOME_CATEGORIES : QUICK_ENTRY_EXPENSE_CATEGORIES).find(
        (option) => option.value === quickEntryDraft.category,
      )?.label ?? quickEntryDraft.category;
    const isIncome = quickEntryDraft.type === "income";
    setQuickEntryBusy(true);
    try {
      await upsertJournalEntry({
        societyId: society._id,
        date: quickEntryDraft.date,
        memo: quickEntryDraft.description.trim() || categoryLabel,
        source: "manual",
        status: "posted",
        fiscalYear: quickEntryDraft.date.slice(0, 4),
        lines: [
          { accountId: quickEntryDraft.cashAccountId as any, side: isIncome ? "debit" : "credit", amountCents },
          { accountId: categoryAccount._id, side: isIncome ? "credit" : "debit", amountCents },
        ],
      } as any);
      toast.success("Recorded to your ledger");
      setQuickEntryDraft(null);
    } catch (error: any) {
      toast.error(error?.message ?? "Couldn't record that entry");
    } finally {
      setQuickEntryBusy(false);
    }
  };

  return (
    <div className="page page--wide treasurer-page">
      <PageHeader
        title="Treasurer's report"
        icon={<PiggyBank size={16} />}
        iconColor="green"
        subtitle="The treasurer's report: income and spending for a period, where the money comes from, budget variance and restricted grants."
        info={
          <p>
            Income and spending here are summed from bank transactions for the dates you choose (cash basis), the way a
            treasurer's report to the board usually reads. Funding sources, expense claims and restricted grants are
            tracked here too.
          </p>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                { disabled: !canWrite, id: "import-levy", label: "Import levy", icon: <Upload size={14} />, onSelect: () => setLevyImportOpen(true) },
              ]}
            />
            <button className="btn-action" onClick={openQuickEntry} disabled={!canWrite}>
              <DollarSign size={12} /> Quick entry
            </button>
            <CreateMenu
              disabled={!canWrite}
              items={[
                { id: "source", label: "Funding source", onSelect: () => setSourceDraft(newSourceDraft()) },
                { id: "expense", label: "Expense claim", icon: <Receipt size={14} />, onSelect: () => setExpenseDraft(newExpenseDraft()) },
              ]}
            />
          </>
        }
      />

      <div className="treasurer-overview-grid">
        <div className="card treasurer-period-card">
          <div className="card__body treasurer-period-card__body">
            <PeriodControl
              presets={REPORT_PRESETS}
              preset={preset}
              range={{ from, to }}
              onPreset={(next) => {
                // Custom starts from the range on show, so the dates don't jump.
                if (next === "custom") setCustomRange({ from, to });
                setPreset(next);
              }}
              onRange={setCustomRange}
            />
            <label className="treasurer-period-field treasurer-period-field--fy">
              <span className="muted">Budget FY</span>
              <input
                className="input"
                value={fy}
                onChange={(e) => setFy(e.target.value)}
                aria-label="Fiscal year"
                style={{ width: 110, maxWidth: "100%" }}
              />
            </label>
          </div>
        </div>

        <SummaryCard label="Income" value={pnl?.totalIncomeCents} icon={<TrendingUp size={14} />} tone="in" />
        <SummaryCard label="Expenses" value={pnl?.totalExpenseCents} icon={<TrendingDown size={14} />} tone="out" />
        <SummaryCard label="Net" value={pnl?.netCents} icon={<DollarSign size={14} />} tone={!pnl || pnl.netCents === 0 ? "neutral" : pnl.netCents < 0 ? "unfavourable" : "favourable"} />
      </div>
      <div className="card treasurer-pnl-card">
        <div className="card__head">
          <div>
            <h2 className="card__title">Profit and loss</h2>
            <span className="card__subtitle">Income and expenses by category for the selected dates. Select an amount to see its transactions.</span>
          </div>
        </div>
        <div className="card__body">
          <TreasurerPnlReport societyId={society._id} from={from} to={to} pnl={pnl as any} accounts={financialAccounts as any} />
        </div>
      </div>

      <div className="card treasurer-expense-card">
        <div className="card__head">
          <div>
            <h2 className="card__title">Expense reports</h2>
            <span className="card__subtitle">
              Reimbursement claims with receipt evidence and approval status.{" "}
              <Link className="approvals-queue-link" to="/app/approvals">Open approvals queue</Link>
            </span>
          </div>
          <div className="finance-workflow__actions treasurer-card-head-action">
            <ReimbursementHistory societyId={society._id} users={users} claims={expenseReports} canWrite={canWrite}
              onStartClaim={(entry) => setExpenseDraft(draftFromReimbursementHistory(entry))} />
            {canWrite && <Link className="btn btn--ghost btn--sm" to="/app/financials/recurring-schedules?new=reimbursement">Recurring reimbursement</Link>}
            <button className="btn btn--ghost btn--sm" onClick={() => setExpenseDraft(newExpenseDraft())} disabled={!canWrite}>
              <Receipt size={12} /> New claim
            </button>
          </div>
        </div>
        <div className="card__body">
          <div className="stat-grid treasurer-claim-stats">
            <StatTile label="Total claims" value={<Money variant="hero" cents={expenseTotals.total} />} sub={<>{expenseReports?.length ?? 0} report{(expenseReports?.length ?? 0) === 1 ? "" : "s"}</>} />
            <StatTile label="Submitted" value={<Money variant="hero" cents={expenseTotals.submitted} />} sub="awaiting approval" />
            <StatTile label="Approved" value={<Money variant="hero" cents={expenseTotals.approved} />} sub="ready for payment" />
            <StatTile label="Paid" value={<Money variant="hero" cents={expenseTotals.paid} />} sub="closed reimbursements" />
          </div>
          {balances.length > 0 && <div className="table-wrap">
            <table className="table table--report reimbursement-balances">
              <caption>Reimbursements by person</caption>
              <thead><tr><th scope="col">Person</th><th scope="col">Currency</th><th scope="col" className="num">Repaid</th><th scope="col" className="num">Still owed</th></tr></thead>
              <tbody>
                {balances.map((row) => <tr key={row.key}>
                  <th scope="row">{row.name}</th><td>{row.currency}</td>
                  <td className="num"><Money cents={row.paidCents} currency={row.currency} /></td>
                  <td className="num"><Money cents={row.owedCents} currency={row.currency} /></td>
                </tr>)}
              </tbody>
            </table>
          </div>}
          <ExpenseClaimsTable
            claims={expenseReports as ExpenseClaim[] | undefined}
            canWrite={canWrite}
            onSubmit={(report) => setExpenseStatus({ id: report._id, status: "Submitted" })}
            onApprove={(report) => setExpenseStatus({ id: report._id, status: "Approved" }).catch((error: unknown) => toast.error("Could not approve", errorMessage(error)))}
            onMarkPaid={(report) =>
              (report.taxCode || (financialAccounts ?? []).length > 0)
                ? setPayingReport({ report, expenseAccountId: "", bankAccountId: "" })
                : setExpenseStatus({ id: report._id, status: "Paid" })
            }
            onEdit={(report) => setExpenseDraft(expenseDraftFromRow(report))}
            onDelete={async (report) => {
              const approved = await confirm({
                title: "Delete expense report?",
                message: `"${report.title}" (${report.status}) will be permanently removed with its line items and receipt links. Journal entries already posted for it are not removed.`,
                confirmLabel: "Delete report",
                tone: "danger",
              });
              if (!approved) return;
              try {
                await removeExpenseReport({ id: report._id });
                toast.success("Expense report removed");
              } catch (error: unknown) {
                toast.error("Could not delete expense report", errorMessage(error));
              }
            }}
          />
        </div>
      </div>

      <div className="treasurer-register-grid">
        <div className="card treasurer-funding-mix-card">
          <div className="card__head">
            <div>
              <h2 className="card__title">Funding mix</h2>
              <span className="card__subtitle">
                <Money cents={fundingRollup?.totalReceivedCents ?? 0} /> received in the selected period
              </span>
            </div>
          </div>
          <div className="card__body">
            <div className="table-wrap">
            <table className="table table--report treasurer-funding-table">
              <thead>
                <tr>
                  <SortableTh column="name" sort={fundingSort.sort} onSort={fundingSort.toggle}>Source</SortableTh>
                  <SortableTh column="type" sort={fundingSort.sort} onSort={fundingSort.toggle}>Type</SortableTh>
                  <SortableTh column="received" sort={fundingSort.sort} onSort={fundingSort.toggle} className="num">Received</SortableTh>
                  <SortableTh column="expected" sort={fundingSort.sort} onSort={fundingSort.toggle} className="num">Expected</SortableTh>
                </tr>
              </thead>
              <tbody>
                {fundingSort.rows.slice(0, 8).map((row: any) => (
                  <tr key={row.key}>
                    <td>
                      <strong>{row.name}</strong>
                      <div className="table__sub">
                        {row.observedFrom?.join(", ") || "register"}
                        {row.collectionAgents?.length ? ` · via ${row.collectionAgents.join(", ")}` : ""}
                        {row.collectionFrequencies?.length ? ` · ${row.collectionFrequencies.join(", ")}` : ""}
                        {row.nextExpectedCollectionDate ? ` · next ${formatDate(row.nextExpectedCollectionDate)}` : ""}
                        {row.estimatedMemberCount ? ` · ${row.estimatedMemberCount} est. members` : ""}
                      </div>
                    </td>
                    <td><Badge tone={row.sourceType === "Member dues" ? "info" : "neutral"}>{row.sourceType}</Badge></td>
                    <td className="num"><Money cents={row.receivedCents} /></td>
                    <td className="num"><Money cents={row.plannedCents || null} /></td>
                  </tr>
                ))}
                {(!fundingRollup || fundingRollup.rows.length === 0) && (
                  <tr className="table__empty-row">
                    <td colSpan={4} className="muted">
                      {fundingRollup === undefined ? "Loading funding sources…" : "No funding sources recorded for this period. Add one from New → Funding source."}
                    </td>
                  </tr>
                )}
              </tbody>
              {(fundingRollup?.rows ?? []).length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>Total{(fundingRollup?.rows ?? []).length > 8 ? " (all sources)" : ""}</th>
                    <td className="num"><Money cents={(fundingRollup?.rows ?? []).reduce((sum: number, row: any) => sum + (row.receivedCents ?? 0), 0)} /></td>
                    <td className="num"><Money cents={(fundingRollup?.rows ?? []).reduce((sum: number, row: any) => sum + (row.plannedCents ?? 0), 0)} /></td>
                  </tr>
                </tfoot>
              )}
            </table>
            </div>
          </div>
        </div>

        <div className="card treasurer-source-register-card">
          <div className="card__head">
            <div>
              <h2 className="card__title">Source register</h2>
              <span className="card__subtitle">{(fundingSources ?? []).length} tracked sources</span>
            </div>
          </div>
          <div className="card__body">
            <FundingSourcesTable
              sources={fundingSources as FundingSource[] | undefined}
              canWrite={canWrite}
              emptyDescription={isSociety(society) ? "Add donors, funders and dues collectors from New → Funding source." : "Add funders and other income sources from New → Funding source."}
              onAddEvent={(source) => setEventDraft(newEventDraft(source))}
              onEdit={(source) => setSourceDraft(sourceDraftFromRow(source))}
              onDelete={async (source) => {
                const eventCount = (source.events ?? []).length;
                const approved = await confirm({
                  title: "Delete funding source?",
                  message: `"${source.name}" will be permanently removed${eventCount ? `, together with its ${eventCount} funding event${eventCount === 1 ? "" : "s"}` : ""}. To keep the history, set its status to Ended instead.`,
                  confirmLabel: "Delete funding source",
                  tone: "danger",
                });
                if (!approved) return;
                try {
                  await removeFundingSource({ id: source._id });
                  toast.success("Funding source removed");
                } catch (error: unknown) {
                  toast.error("Could not delete funding source", errorMessage(error));
                }
              }}
            />
          </div>
        </div>
      </div>

      <div className="card treasurer-timeline-card">
        <div className="card__head">
          <h2 className="card__title">Funding source timeline</h2>
          <span className="card__subtitle">Manual funding events, including aggregate third-party remittances.</span>
        </div>
        <div className="card__body">
          <FundingEventsTable
            sources={fundingSources as FundingSource[] | undefined}
            canWrite={canWrite}
            onEdit={(event, source) => setEventDraft(eventDraftFromRow(event, source))}
            onDelete={async (event) => {
              const approved = await confirm({
                title: "Delete funding event?",
                message: `"${event.label}"${event.amountCents != null ? ` (${formatMoney(event.amountCents)})` : ""} will be permanently removed from this funding source's history.`,
                confirmLabel: "Delete event",
                tone: "danger",
              });
              if (!approved) return;
              try {
                await removeFundingEvent({ id: event._id });
                toast.success("Funding event removed");
              } catch (error: unknown) {
                toast.error("Could not delete funding event", errorMessage(error));
              }
            }}
          />
        </div>
      </div>

      {/* Budget variance */}
      <div className="card treasurer-budget-card">
        <div className="card__head">
          <h2 className="card__title">Budget variance — FY {fy}</h2>
          <span className="card__subtitle">Budget line vs. actual; positive variance is favourable</span>
        </div>
        <div className="card__body">
          {variance === undefined && <SkeletonRows rows={3} columns={4} />}
          {variance && variance.length === 0 && (
            <EmptyState
              size="sm"
              align="start"
              title={`No budgets for FY ${fy}`}
              description="Add budget lines on Financials, or change the FY above to a year that has a budget."
              action={<Link className="btn-action" to="/app/financials">Add budgets in Financials</Link>}
            />
          )}
          {variance && variance.length > 0 && (
            <div className="table-wrap">
            <table className="table table--report">
              <thead>
                <tr>
                  <SortableTh column="category" sort={varianceSort.sort} onSort={varianceSort.toggle}>Category</SortableTh>
                  <SortableTh column="budget" sort={varianceSort.sort} onSort={varianceSort.toggle} className="num">Budget</SortableTh>
                  <SortableTh column="actual" sort={varianceSort.sort} onSort={varianceSort.toggle} className="num">Actual</SortableTh>
                  <SortableTh
                    column="variance"
                    sort={varianceSort.sort}
                    onSort={varianceSort.toggle}
                    className="num"
                    extra={<InfoPopover label="About variance">{VARIANCE_HELP}</InfoPopover>}
                  >
                    Variance
                  </SortableTh>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {varianceSort.rows.map((row) => {
                  const kind = varianceKind(row);
                  const result = budgetVariance(row.plannedCents, row.actualCents, kind);
                  return (
                    <tr key={row.category}>
                      <td>
                        {row.category}
                        {kind === "revenue" && <span className="table__sub"> · revenue</span>}
                      </td>
                      <td className="num"><Money cents={row.plannedCents} /></td>
                      <td className="num"><Money cents={row.actualCents} /></td>
                      <td className="num"><VarianceCell variance={result} /></td>
                      <td>
                        {result.cents === 0 ? (
                          <Badge tone="neutral">On budget</Badge>
                        ) : result.favourable ? (
                          <Badge tone="success">{kind === "revenue" ? "Above target" : "Under budget"}</Badge>
                        ) : (
                          <Badge tone="danger">{kind === "revenue" ? "Below target" : "Over budget"}</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {variance.length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td className="num"><Money cents={variance.reduce((sum, row) => sum + row.plannedCents, 0)} /></td>
                    <td className="num"><Money cents={variance.reduce((sum, row) => sum + row.actualCents, 0)} /></td>
                    <td />
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
            </div>
          )}
        </div>
      </div>

      {/* Restricted funds */}
      <div className="card treasurer-restricted-card">
        <div className="card__head">
          <h2 className="card__title">Restricted grants</h2>
          <span className="card__subtitle">Awarded or active grants with a restricted purpose: received, spent and left.</span>
          <InfoPopover label="About restricted grants">
            <p>
              Money from grants given for a set purpose, from each grant's linked transactions. Restricted bank accounts
              are on <Link to="/app/financials">Financials</Link>; fund balances from the ledger are
              under <Link to="/app/financials/accounting">Accounting</Link>.
            </p>
          </InfoPopover>
        </div>
        <div className="card__body">
          {restricted === undefined && <SkeletonRows rows={2} columns={4} />}
          {restricted && restricted.length === 0 && (
            <EmptyState
              size="sm"
              align="start"
              title="No restricted funds"
              description="Awarded or active grants with a restricted purpose appear here with their inflows, outflows and balance."
              action={<Link className="btn-action" to="/app/grants">Open grants</Link>}
            />
          )}
          {restricted && restricted.length > 0 && (
            <div className="table-wrap">
              <table className="table table--report">
                <thead>
                  <tr>
                    <SortableTh column="fund" sort={restrictedSort.sort} onSort={restrictedSort.toggle}>Fund</SortableTh>
                    <SortableTh column="inflow" sort={restrictedSort.sort} onSort={restrictedSort.toggle} className="num">In</SortableTh>
                    <SortableTh column="outflow" sort={restrictedSort.sort} onSort={restrictedSort.toggle} className="num">Out</SortableTh>
                    <SortableTh column="balance" sort={restrictedSort.sort} onSort={restrictedSort.toggle} className="num">Balance</SortableTh>
                  </tr>
                </thead>
                <tbody>
                  {restrictedSort.rows.map((r) => (
                    <tr key={r.grantId}>
                      <td>
                        <strong>{r.title}</strong>
                        <div className="table__sub">{[r.funder, r.purpose].filter(Boolean).join(" · ")}</div>
                      </td>
                      <td className="num"><Money cents={r.inflowCents} /></td>
                      <td className="num"><Money cents={r.outflowCents} /></td>
                      <td className="num"><Money cents={r.balanceCents} negativeStyle="parentheses" /></td>
                    </tr>
                  ))}
                </tbody>
                {restricted.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td className="num"><Money cents={restricted.reduce((sum, r) => sum + r.inflowCents, 0)} /></td>
                      <td className="num"><Money cents={restricted.reduce((sum, r) => sum + r.outflowCents, 0)} /></td>
                      <td className="num"><Money cents={restricted.reduce((sum, r) => sum + r.balanceCents, 0)} negativeStyle="parentheses" /></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      </div>

      <Drawer
        open={!!sourceDraft}
        onClose={() => setSourceDraft(null)}
        title={sourceDraft?.id ? "Edit funding source" : "New funding source"}
        footer={
          <>
            <button className="btn" onClick={() => setSourceDraft(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              disabled={!sourceDraft?.name}
              onClick={async () => {
                await upsertFundingSource({
                  id: sourceDraft.id,
                  societyId: society._id,
                  name: sourceDraft.name,
                  sourceType: sourceDraft.sourceType,
                  status: sourceDraft.status,
                  contactName: sourceDraft.contactName || undefined,
                  email: sourceDraft.email || undefined,
                  phone: sourceDraft.phone || undefined,
                  website: sourceDraft.website || undefined,
                  collectionAgentName: sourceDraft.collectionAgentName || undefined,
                  collectionModel: sourceDraft.collectionModel || undefined,
                  memberDisclosureLevel: sourceDraft.memberDisclosureLevel || undefined,
                  estimatedMemberCount: sourceDraft.estimatedMemberCount === "" ? undefined : Number(sourceDraft.estimatedMemberCount),
                  collectionFrequency: sourceDraft.collectionFrequency || undefined,
                  collectionScheduleNotes: sourceDraft.collectionScheduleNotes || undefined,
                  nextExpectedCollectionDate: sourceDraft.nextExpectedCollectionDate || undefined,
                  reconciliationCadence: sourceDraft.reconciliationCadence || undefined,
                  expectedAnnualCents: dollarInputToCents(sourceDraft.expectedAnnualDollars),
                  committedCents: dollarInputToCents(sourceDraft.committedDollars),
                  receivedToDateCents: dollarInputToCents(sourceDraft.receivedToDateDollars),
                  currency: sourceDraft.currency || "CAD",
                  startDate: sourceDraft.startDate || undefined,
                  endDate: sourceDraft.endDate || undefined,
                  restrictedPurpose: sourceDraft.restrictedPurpose || undefined,
                  notes: sourceDraft.notes || undefined,
                });
                toast.success("Funding source saved");
                setSourceDraft(null);
              }}
            >
              Save
            </button>
          </>
        }
      >
        {sourceDraft && (
          <div>
            <Field label="Name">
              <input className="input" value={sourceDraft.name} onChange={(e) => setSourceDraft({ ...sourceDraft, name: e.target.value })} />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Type">
                <Select value={sourceDraft.sourceType} onChange={(v) => setSourceDraft({ ...sourceDraft, sourceType: v })} options={SOURCE_TYPES} />
              </Field>
              <Field label="Status">
                <Select value={sourceDraft.status} onChange={(v) => setSourceDraft({ ...sourceDraft, status: v })} options={SOURCE_STATUSES} />
              </Field>
            </div>
            <Field label="Contact name">
              <input className="input" value={sourceDraft.contactName ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, contactName: e.target.value })} />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Email">
                <input className="input" type="email" value={sourceDraft.email ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, email: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input className="input" value={sourceDraft.phone ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, phone: e.target.value })} />
              </Field>
            </div>
            <Field label="Website">
              <input className="input" value={sourceDraft.website ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, website: e.target.value })} />
            </Field>
            <Field label="Collection agent">
              <input
                className="input"
                placeholder="e.g. university finance office"
                value={sourceDraft.collectionAgentName ?? ""}
                onChange={(e) => setSourceDraft({ ...sourceDraft, collectionAgentName: e.target.value })}
              />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Collection model">
                <Select value={sourceDraft.collectionModel} onChange={(v) => setSourceDraft({ ...sourceDraft, collectionModel: v })} options={COLLECTION_MODELS} />
              </Field>
              <Field label="Member disclosure">
                <Select value={sourceDraft.memberDisclosureLevel} onChange={(v) => setSourceDraft({ ...sourceDraft, memberDisclosureLevel: v })} options={MEMBER_DISCLOSURE_LEVELS} />
              </Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Collection frequency">
                <Select value={sourceDraft.collectionFrequency} onChange={(v) => setSourceDraft({ ...sourceDraft, collectionFrequency: v })} options={COLLECTION_FREQUENCIES} />
              </Field>
              <Field label="Next expected collection">
                <DatePicker
                  value={sourceDraft.nextExpectedCollectionDate ?? ""}
                  onChange={(value) => setSourceDraft({ ...sourceDraft, nextExpectedCollectionDate: value })}
                />
              </Field>
            </div>
            <Field label="Collection schedule" hint="Example: Fall and Winter semesters only; Summer excluded.">
              <MarkdownEditor
                rows={4}
                value={sourceDraft.collectionScheduleNotes ?? ""}
                onChange={(markdown) => setSourceDraft({ ...sourceDraft, collectionScheduleNotes: markdown })}
              />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Estimated member count">
                <input
                  className="input"
                  type="number"
                  min="0"
                  value={sourceDraft.estimatedMemberCount ?? ""}
                  onChange={(e) => setSourceDraft({ ...sourceDraft, estimatedMemberCount: e.target.value })}
                />
              </Field>
              <Field label="Reconciliation cadence">
                <input className="input" value={sourceDraft.reconciliationCadence ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, reconciliationCadence: e.target.value })} />
              </Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
              <Field label="Expected / year">
                <input className="input" type="number" min="0" step="0.01" value={sourceDraft.expectedAnnualDollars ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, expectedAnnualDollars: e.target.value })} />
              </Field>
              <Field label="Committed">
                <input className="input" type="number" min="0" step="0.01" value={sourceDraft.committedDollars ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, committedDollars: e.target.value })} />
              </Field>
              <Field label="Received to date">
                <input className="input" type="number" min="0" step="0.01" value={sourceDraft.receivedToDateDollars ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, receivedToDateDollars: e.target.value })} />
              </Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Start date">
                <DatePicker value={sourceDraft.startDate ?? ""} onChange={(value) => setSourceDraft({ ...sourceDraft, startDate: value })} />
              </Field>
              <Field label="End date">
                <DatePicker value={sourceDraft.endDate ?? ""} onChange={(value) => setSourceDraft({ ...sourceDraft, endDate: value })} />
              </Field>
            </div>
            <Field label="Restricted purpose">
              <input className="input" value={sourceDraft.restrictedPurpose ?? ""} onChange={(e) => setSourceDraft({ ...sourceDraft, restrictedPurpose: e.target.value })} />
            </Field>
            <Field label="Notes">
              <MarkdownEditor rows={4} value={sourceDraft.notes ?? ""} onChange={(markdown) => setSourceDraft({ ...sourceDraft, notes: markdown })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!eventDraft}
        onClose={() => setEventDraft(null)}
        title={eventDraft?.id ? "Edit funding event" : "New funding event"}
        footer={
          <>
            <button className="btn" onClick={() => setEventDraft(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              disabled={!eventDraft?.sourceId || !eventDraft?.label || !eventDraft?.eventDate}
              onClick={async () => {
                await upsertFundingEvent({
                  id: eventDraft.id,
                  societyId: society._id,
                  sourceId: eventDraft.sourceId,
                  eventDate: eventDraft.eventDate,
                  kind: eventDraft.kind,
                  label: eventDraft.label,
                  amountCents: dollarInputToCents(eventDraft.amountDollars),
                  memberCount: eventDraft.memberCount === "" ? undefined : Number(eventDraft.memberCount),
                  periodStart: eventDraft.periodStart || undefined,
                  periodEnd: eventDraft.periodEnd || undefined,
                  attributionStatus: eventDraft.attributionStatus || undefined,
                  notes: eventDraft.notes || undefined,
                });
                toast.success("Funding event saved");
                setEventDraft(null);
              }}
            >
              Save
            </button>
          </>
        }
      >
        {eventDraft && (
          <div>
            <Field label="Funding source">
              <Select value={eventDraft.sourceId ?? ""} onChange={(value) => setEventDraft({ ...eventDraft, sourceId: value })}
                options={[{ value: "", label: "Select source" }, ...(fundingSources ?? []).map((source: any) => ({ value: source._id, label: source.name }))]} />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Date">
                <DatePicker value={eventDraft.eventDate} onChange={(value) => setEventDraft({ ...eventDraft, eventDate: value })} />
              </Field>
              <Field label="Kind">
                <Select value={eventDraft.kind} onChange={(v) => setEventDraft({ ...eventDraft, kind: v })} options={FUNDING_EVENT_KINDS} />
              </Field>
            </div>
            <Field label="Label">
              <input className="input" value={eventDraft.label} onChange={(e) => setEventDraft({ ...eventDraft, label: e.target.value })} />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Amount">
                <input className="input" type="number" min="0" step="0.01" value={eventDraft.amountDollars ?? ""} onChange={(e) => setEventDraft({ ...eventDraft, amountDollars: e.target.value })} />
              </Field>
              <Field label="Member count">
                <input className="input" type="number" min="0" value={eventDraft.memberCount ?? ""} onChange={(e) => setEventDraft({ ...eventDraft, memberCount: e.target.value })} />
              </Field>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Period start">
                <DatePicker value={eventDraft.periodStart ?? ""} onChange={(value) => setEventDraft({ ...eventDraft, periodStart: value })} />
              </Field>
              <Field label="Period end">
                <DatePicker value={eventDraft.periodEnd ?? ""} onChange={(value) => setEventDraft({ ...eventDraft, periodEnd: value })} />
              </Field>
            </div>
            <Field label="Attribution">
              <Select value={eventDraft.attributionStatus} onChange={(v) => setEventDraft({ ...eventDraft, attributionStatus: v })} options={ATTRIBUTION_STATUSES} />
            </Field>
            <Field label="Notes">
              <MarkdownEditor rows={4} value={eventDraft.notes ?? ""} onChange={(markdown) => setEventDraft({ ...eventDraft, notes: markdown })} />
            </Field>
          </div>
        )}
      </Drawer>

      <ClaimEditorDrawer
        draft={expenseDraft}
        onChange={setExpenseDraft}
        onClose={() => setExpenseDraft(null)}
        societyId={society._id}
        users={users}
        documents={receiptOptions}
        claims={expenseReports}
        categories={EXPENSE_CATEGORIES}
        statuses={EXPENSE_STATUSES}
      />

      <Drawer
        open={!!payingReport}
        onClose={() => setPayingReport(null)}
        title={payingReport ? `Mark paid: ${payingReport.report.title}` : "Mark paid"}
        footer={
          payingReport && (
            <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
              {!payingReport.report.taxCode && (
                <button
                  className="btn btn--ghost"
                  onClick={async () => {
                    await setExpenseStatus({ id: payingReport.report._id, status: "Paid" });
                    setPayingReport(null);
                    toast.success("Marked paid");
                  }}
                >
                  Mark paid without posting
                </button>
              )}
              <button
                className="btn btn--accent"
                disabled={!payingReport.expenseAccountId || !payingReport.bankAccountId}
                onClick={async () => {
                  try {
                    await setExpenseStatus({
                      id: payingReport.report._id,
                      status: "Paid",
                      expenseAccountId: payingReport.expenseAccountId as any,
                      bankAccountId: payingReport.bankAccountId as any,
                    });
                    setPayingReport(null);
                    toast.success("Paid and posted to the ledger");
                  } catch (error) {
                    toast.error("Could not record payment", errorMessage(error));
                  }
                }}
              >
                Post to ledger &amp; mark paid
              </button>
            </div>
          )
        }
      >
        {payingReport && (
          <div className="col" style={{ gap: 12 }}>
            <p className="muted">
              {payingReport.report.taxCode
                ? "Choose expense and bank accounts to record this reimbursement and its tax."
                : "Choose both accounts to post the reimbursement to the ledger."}
            </p>
            <Field label="Expense account (debit)">
              <Select
                value={payingReport.expenseAccountId}
                onChange={(v) => setPayingReport({ ...payingReport, expenseAccountId: v })}
                options={[
                  { value: "", label: "Choose account…" },
                  ...(financialAccounts ?? []).map((a: any) => ({ value: a._id, label: a.name })),
                ]}
              />
            </Field>
            <Field label="Paid from (credit)">
              <Select
                value={payingReport.bankAccountId}
                onChange={(v) => setPayingReport({ ...payingReport, bankAccountId: v })}
                options={[
                  { value: "", label: "Choose account…" },
                  ...(financialAccounts ?? []).map((a: any) => ({ value: a._id, label: a.name })),
                ]}
              />
            </Field>
          </div>
        )}
      </Drawer>

      <StudentLevyIntakeDrawer
        open={levyImportOpen}
        onClose={() => setLevyImportOpen(false)}
        societyId={society._id}
        societyName={society.name}
      />

      <Drawer
        open={!!quickEntryDraft}
        onClose={() => setQuickEntryDraft(null)}
        title="Quick entry"
        footer={
          <>
            <button className="btn" onClick={() => setQuickEntryDraft(null)}>Cancel</button>
            <button className="btn btn--accent" disabled={!canWrite || (quickEntryBusy)} onClick={saveQuickEntry}>Record</button>
          </>
        }
      >
        {quickEntryDraft && (
          <div className="col" style={{ gap: 12 }}>
            <p className="muted">
              Record money in or out without picking debits and credits — this posts a balanced entry to your
              ledger automatically. For journal entries with more than two lines, use{" "}
              <Link to="/app/financials/accounting">Accounting</Link>.
            </p>
            <Field label="Type">
              <Select
                value={quickEntryDraft.type}
                onChange={(value) =>
                  setQuickEntryDraft({
                    ...quickEntryDraft,
                    type: value as "income" | "expense",
                    category: value === "income" ? QUICK_ENTRY_INCOME_CATEGORIES[0].value : QUICK_ENTRY_EXPENSE_CATEGORIES[0].value,
                  })
                }
                options={[
                  { value: "expense", label: "Money out (expense)" },
                  { value: "income", label: "Money in (income)" },
                ]}
              />
            </Field>
            <Field label="Date">
              <DatePicker value={quickEntryDraft.date} onChange={(value) => setQuickEntryDraft({ ...quickEntryDraft, date: value })} />
            </Field>
            <Field label="Amount">
              <input
                className="input"
                type="number"
                min="0"
                step="0.01"
                value={quickEntryDraft.amountDollars}
                onChange={(e) => setQuickEntryDraft({ ...quickEntryDraft, amountDollars: e.target.value })}
                placeholder="0.00"
              />
            </Field>
            <Field label="Category">
              <Select
                value={quickEntryDraft.category}
                onChange={(value) => setQuickEntryDraft({ ...quickEntryDraft, category: value })}
                options={quickEntryDraft.type === "income" ? QUICK_ENTRY_INCOME_CATEGORIES : QUICK_ENTRY_EXPENSE_CATEGORIES}
              />
            </Field>
            <Field label="Cash / bank account">
              <Select
                value={quickEntryDraft.cashAccountId}
                onChange={(value) => setQuickEntryDraft({ ...quickEntryDraft, cashAccountId: value })}
                options={[
                  { value: "", label: cashAccounts.length ? "Choose account…" : "No accounts — seed your chart of accounts first" },
                  ...cashAccounts.map((account: any) => ({ value: account._id, label: account.name })),
                ]}
              />
            </Field>
            <Field label="Description" hint="Optional — defaults to the category name.">
              <input
                className="input"
                value={quickEntryDraft.description}
                onChange={(e) => setQuickEntryDraft({ ...quickEntryDraft, description: e.target.value })}
                placeholder="e.g. Venue deposit for spring fundraiser"
              />
            </Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number | undefined;
  icon: React.ReactNode;
  tone: "in" | "out" | "favourable" | "unfavourable" | "neutral";
}) {
  return (
    <div className="card treasurer-summary-card">
      <div className="treasurer-summary-card__label">
        <span className={`treasurer-summary-card__icon money--${tone}`}>{icon}</span>
        <span className="muted">{label}</span>
      </div>
      <div className="treasurer-summary-card__value">
        {value === undefined
          ? <Skeleton variant="line" width="60%" height={18} />
          : <Money cents={value} variant="hero" tone={tone === "favourable" || tone === "unfavourable" ? tone : "auto"} />}
      </div>
    </div>
  );
}
