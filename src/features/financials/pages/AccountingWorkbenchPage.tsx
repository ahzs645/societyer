import { ContextHelp } from "@/components/ContextHelp";
import { FinancialVersionCard } from "../../../components/FinancialVersionCard";
import { AccountingStatementsCard } from "../components/AccountingStatementsCard";
import { humanise } from "../registers/registerModel";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useCreateIntent } from "@/hooks/useCreateIntent";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { pickableAccounts } from "../../../../shared/accountPicker";
import type { GridAccount } from "../registers/JournalEntryEditor";
import { CreateMenu } from "../../../components/CreateMenu";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Download, FileSpreadsheet, GitCompareArrows, Landmark, Loader2, Lock, PlusCircle, Scale, Split, Unlock } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSociety } from "../../../hooks/useSociety";
import { useCurrentUserId } from "../../../hooks/useCurrentUser";
import { useToast } from "../../../components/Toast";
import { Badge, Banner, Drawer, Field, Skeleton } from "../../../components/ui";
import { InfoPopover } from "../../../components/InfoPopover";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { formatDate } from "../../../lib/format";
import { Money } from "../../../components/Money";
import { StatTile } from "../../../components/StatTile";
import { TrialBalanceReport } from "../components/TrialBalanceReport";
import { usePostedLedgerLines } from "../lib/usePostedLedgerLines";
import { ChartOfAccountsCard } from "../components/ChartOfAccountsCard";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { BackfillReviewDrawer } from "../components/BackfillReviewDrawer";
import { BooksNav } from "../components/BooksNav";
import { CloseDateExplainer, booksErrorMessage, useBooksSettings } from "../settings/booksSettings";
import { JournalLinesGrid, useJournalLinesGrid } from "../components/JournalLinesGrid";
import { useConfirm } from "../../../components/Modal";
import { GridDrawer, useBeforeUnloadGuard } from "../../../components/EditableGrid";
import {
  hasErrors,
  validateCounterpartyInput,
  validateFiscalPeriodInput,
  type FieldErrors,
} from "../../../../shared/recordValidation";
import { addDaysToDateOnly, todayDateOnly } from "../../../../shared/dateOnly";
import { organizationTodayISO } from "../../../lib/dateRanges";
import { currentFiscalYearLabel, fiscalYearOfDate, fiscalYearWindowForDate, type FiscalCalendar, type FiscalPeriodLike } from "../../../../shared/fiscalYearWindow";
import { FUND_CLASS_LABELS, RESTRICTED_FUND_CLASSES, fundClassOf } from "../../../../shared/fundStatements";
import { Segmented } from "../../../components/primitives";
import { downloadXlsx } from "@/lib/xlsx";
import { readLastExportFormat, rememberExportFormat } from "@/lib/tableExport";
import { accountingExportSheet, accountingWorkbook, baseFileName, type AccountingExportKind } from "../lib/accountingXlsx";
import { CloseReadinessList } from "../reconciliation/CloseReadinessList";
import { JournalNumber } from "../components/JournalNumber";

type DrawerKind = "period" | "closePeriod" | "opening" | "journal" | "candidate" | "counterparty" | "fundRestriction" | "backfill" | null;

/** The fiscal period being closed, whether to lock the books through its end too, and the reason to close past open items. */
type ClosingPeriod = { id: string; periodLabel: string; startDate: string; endDate: string; lockBooks: boolean; reason: string; warnings?: number };

/** An earlier ledger reconciliation (accounting.reconciliationRuns), kept readable. */
type LedgerRun = { _id: string; statementDate: string; accountLabel: string; statementBalanceCents: number; bookBalanceCents: number | null; status: string; reconciledAtISO: string | null };
const LEDGER_RUN_STATUS: Record<string, string> = { draft: "Difference", ready: "Balanced", reconciled: "Reconciled", reopened: "Reopened" };

const EXPORT_KINDS = [
  ["chart_of_accounts", "Chart of accounts"],
  ["trial_balance", "Trial balance"],
  ["journal_entries", "Journal entries"],
  ["general_ledger", "General ledger"],
] as const satisfies ReadonlyArray<readonly [AccountingExportKind, string]>;

type AccountingExportFormat = "xlsx" | "csv";
const EXPORT_FORMATS: { id: AccountingExportFormat; label: string }[] = [
  { id: "xlsx", label: "Excel" },
  { id: "csv", label: "CSV" },
];

const today = () => todayDateOnly();
const currentYear = () => new Date().getFullYear().toString();

function centsFromInput(value: string) {
  return Math.round(Number(value || "0") * 100);
}

function dollarsFromCents(value: number) {
  return (value / 100).toFixed(2);
}

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16(bytes: number[], value: number) {
  bytes.push(value & 0xff, (value >>> 8) & 0xff);
}

function writeU32(bytes: number[], value: number) {
  bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function downloadZip(filename: string, files: Array<{ path: string; content: string }>) {
  const encoder = new TextEncoder();
  const output: number[] = [];
  const central: number[] = [];
  for (const file of files) {
    const name = encoder.encode(file.path);
    const content = encoder.encode(file.content);
    const crc = crc32(content);
    const offset = output.length;
    writeU32(output, 0x04034b50);
    writeU16(output, 20);
    writeU16(output, 0);
    writeU16(output, 0);
    writeU16(output, 0);
    writeU16(output, 0);
    writeU32(output, crc);
    writeU32(output, content.length);
    writeU32(output, content.length);
    writeU16(output, name.length);
    writeU16(output, 0);
    output.push(...name, ...content);
    writeU32(central, 0x02014b50);
    writeU16(central, 20);
    writeU16(central, 20);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU32(central, crc);
    writeU32(central, content.length);
    writeU32(central, content.length);
    writeU16(central, name.length);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU16(central, 0);
    writeU32(central, 0);
    writeU32(central, offset);
    central.push(...name);
  }
  const centralOffset = output.length;
  output.push(...central);
  writeU32(output, 0x06054b50);
  writeU16(output, 0);
  writeU16(output, 0);
  writeU16(output, files.length);
  writeU16(output, files.length);
  writeU32(output, central.length);
  writeU32(output, centralOffset);
  writeU16(output, 0);
  const blob = new Blob([new Uint8Array(output)], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function AccountingWorkbenchPage() {
  const { canWrite, canExport } = useFinancePermissions();
  const society = useSociety();
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const [searchParams] = useSearchParams();
  const focusedEntryId = searchParams.get("entry");
  const navigate = useNavigate();
  const [drawer, setDrawerState] = useState<DrawerKind>(null);
  const [formErrors, setFormErrors] = useState<FieldErrors>({});
  const setDrawer = (next: DrawerKind) => {
    setFormErrors({});
    setDrawerState(next);
  };
  useCreateIntent("new-journal", "financials:write", () => setDrawer("journal"));
  const [busy, setBusy] = useState(false);
  // Excel unless CSV/TSV was the last format chosen anywhere in the app.
  const [exportFormat, setExportFormat] = useState<AccountingExportFormat>(() => (readLastExportFormat("xlsx") === "xlsx" ? "xlsx" : "csv"));
  // Which export is being prepared ("all", "package" or a report kind), and the last failure.
  const [exporting, setExportingKind] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [periodForm, setPeriodForm] = useState({
    fiscalYear: currentYear(),
    periodLabel: `FY ${currentYear()}`,
    startDate: `${currentYear()}-01-01`,
    endDate: `${currentYear()}-12-31`,
  });
  const [journalForm, setJournalForm] = useState({
    date: today(),
    memo: "",
    allowClosed: false,
  });
  const [candidateForm, setCandidateForm] = useState({
    candidateId: "",
    cashAccountId: "",
    allocationAccountId: "",
    programCode: "",
    amount: "",
    description: "",
    counterpartyId: "",
    fundRestrictionId: "",
    grantId: "",
  });
  const [counterpartyForm, setCounterpartyForm] = useState({ name: "", kind: "vendor", email: "", taxIdentifier: "" });
  const BLANK_FUND = { id: "", name: "", purpose: "", status: "active", fundClass: "externally_restricted", startDate: "", endDate: "" };
  const [fundForm, setFundForm] = useState(BLANK_FUND);
  const [closingPeriod, setClosingPeriod] = useState<ClosingPeriod | null>(null);

  const accounts = useQuery(api.accounting.chartAccounts, society ? { societyId: society._id } : "skip");
  const periods = useQuery(api.accounting.fiscalPeriods, society ? { societyId: society._id } : "skip");
  const booksSettings = useBooksSettings(society?._id);
  const closeDate = booksSettings?.closeDate ?? null;
  const journalEntries = useQuery(api.accounting.journalEntries, society ? { societyId: society._id, limit: 25 } : "skip");
  // The totals and fund balances come from the shared books snapshot the trial
  // balance and statements below read anyway, not two more whole-ledger queries.
  const { lines: postedLines } = usePostedLedgerLines(society?._id ?? "");
  const counterparties = useQuery(api.accounting.counterparties, society ? { societyId: society._id } : "skip");
  const fundRestrictions = useQuery(api.accounting.fundRestrictions, society ? { societyId: society._id } : "skip");
  const grants = useQuery(api.grants.list, society ? { societyId: society._id } : "skip");
  const transactionCandidates = useQuery(api.evidenceRegisters.overview, society ? { societyId: society._id } : "skip");
  const seedChart = useMutation(api.accounting.seedSocietyChartOfAccounts);
  const upsertPeriod = useMutation(api.accounting.upsertFiscalPeriod);
  const closePeriod = useMutation(api.accounting.closeFiscalPeriod);
  const reopenPeriod = useMutation(api.accounting.reopenFiscalPeriod);
  const postOpening = useMutation(api.accounting.postOpeningBalances);
  const upsertJournal = useMutation(api.accounting.upsertJournalEntry);
  const postAllocation = useMutation(api.accounting.postTransactionCandidateAllocation);
  const ledgerRuns = useQuery(api.accounting.reconciliationRuns, society ? { societyId: society._id } : "skip") as LedgerRun[] | undefined;
  const upsertCounterparty = useMutation(api.accounting.upsertCounterparty);
  const upsertFundRestriction = useMutation(api.accounting.upsertFundRestriction);
  // Exports and the auditor package are read when their button is pressed, not
  // held open from page load: each rebuilds the whole ledger.
  const convex = useConvex();
  // Fiscal years by date: the fiscal-period records, else the organization's year end (shared/fiscalYearWindow.ts).
  const fiscalCalendar = useMemo<FiscalCalendar | null>(
    () => (society && periods !== undefined ? { periods: periods as FiscalPeriodLike[], fiscalYearEnd: typeof society.fiscalYearEnd === "string" ? society.fiscalYearEnd : null } : null),
    [society, periods],
  );
  // The auditor package covers the fiscal year today is in (with a March year end, December 2026 is in 2026-2027).
  const auditorFiscalYear = fiscalCalendar && society ? currentFiscalYearLabel(organizationTodayISO(society), fiscalCalendar) : null;
  const journalFiscalYear = fiscalCalendar && journalForm.date ? fiscalYearOfDate(journalForm.date, fiscalCalendar).label : null;

  const counterpartyOptions = useMemo(() => (counterparties ?? []).map((row: any) => ({ value: String(row._id), label: row.name })), [counterparties]);
  const fundOptions = useMemo(() => (fundRestrictions ?? []).map((row: any) => ({ value: String(row._id), label: row.name })), [fundRestrictions]);
  const grantOptions = useMemo(() => (grants ?? []).map((row: any) => ({ value: String(row._id), label: row.title })), [grants]);
  // Pickers leave out accounts archived in the chart of accounts; reports still show their activity.
  const chartAccounts = useMemo(() => pickableAccounts<GridAccount & { currency?: string }>(accounts ?? []), [accounts]);
  const journalGrid = useJournalLinesGrid({ accounts: chartAccounts, counterparties: counterpartyOptions, fundRestrictions: fundOptions, grants: grantOptions });
  const openingGrid = useJournalLinesGrid({ accounts: chartAccounts, variant: "opening", fundRestrictions: fundOptions });
  useBeforeUnloadGuard((drawer === "journal" && journalGrid.changeset.dirty) || (drawer === "opening" && openingGrid.changeset.dirty));

  const candidates = transactionCandidates?.transactionCandidates ?? [];
  const cashAccounts = chartAccounts.filter((account: any) => ["Asset", "Bank", "Credit"].includes(account.accountType));
  const totalDebit = (postedLines ?? []).reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : 0), 0);
  const totalCredit = (postedLines ?? []).reduce((sum, line) => sum + (line.side === "credit" ? line.amountCents : 0), 0);
  const postedEntryCount = useMemo(() => new Set((postedLines ?? []).map((line) => line.journalEntryId)).size, [postedLines]);
  const restrictedBalances = useMemo(() => {
    if (!postedLines || !fundRestrictions) return undefined;
    const totals = new Map<string, number>();
    for (const line of postedLines) {
      if (!line.fundRestrictionId) continue;
      const key = String(line.fundRestrictionId);
      totals.set(key, (totals.get(key) ?? 0) + (line.side === "debit" ? line.amountCents : line.side === "credit" ? -line.amountCents : 0));
    }
    return (fundRestrictions as Array<{ _id: string; name: string; purpose?: string }>).map((row) => ({ ...row, balanceCents: totals.get(String(row._id)) ?? 0 }));
  }, [postedLines, fundRestrictions]);

  // "Open in ledger" from a report drilldown lands on ?entry=<id>: the entry opens in its
  // panel on Journal entries, the one place an entry is read and edited.
  useEffect(() => {
    if (focusedEntryId) navigate(`/app/financials/journal-entries?entry=${encodeURIComponent(focusedEntryId)}`, { replace: true });
  }, [focusedEntryId, navigate]);

  if (society === undefined) return <div className="page">Loading…</div>;
  if (society === null) return <SeedPrompt />;

  /** The close date only moves forward, and never past today. */
  const canLockThrough = (endDate: string) => endDate <= today() && (!closeDate || endDate > closeDate);
  const journalLockedReason = closeDate && journalForm.date && journalForm.date <= closeDate
    ? `The books are closed through ${formatDate(closeDate)}. Choose a later date, or ask an admin to move the close date in Books settings.`
    : null;

  const run = async (fn: () => Promise<void>, success?: string) => {
    setBusy(true);
    try {
      await fn();
      if (success) toast.success(success);
    } catch (error) {
      // Close-date refusals (posting or reopening inside the lock) carry their own explanation.
      toast.error("Accounting action failed", booksErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  /**
   * A new fiscal period defaults to the organization's fiscal year (its year
   * end, else December 31): the year after the latest period, or the current one.
   */
  const startNewPeriod = () => {
    const yearEndSetting = typeof society.fiscalYearEnd === "string" ? society.fiscalYearEnd : null;
    const latestEnd = (periods ?? []).map((period: { endDate: string }) => period.endDate).sort().at(-1);
    const window = fiscalYearWindowForDate((latestEnd ? addDaysToDateOnly(latestEnd, 1) : null) ?? today(), [], yearEndSetting);
    setPeriodForm({ fiscalYear: window.label, periodLabel: `FY ${window.label}`, startDate: window.startDate, endDate: window.endDate });
    setDrawer("period");
  };

  const startClosePeriod = (period: { _id: string; periodLabel: string; startDate: string; endDate: string }) => {
    setClosingPeriod({ id: String(period._id), periodLabel: period.periodLabel, startDate: period.startDate, endDate: period.endDate, lockBooks: false, reason: "" });
    setDrawer("closePeriod");
  };
  // Closing past the readiness list's warnings needs a reason.
  const closeNeedsReason = Boolean(closingPeriod && (closingPeriod.warnings === undefined || (closingPeriod.warnings > 0 && closingPeriod.reason.trim().length < 3)));

  const saveClosePeriod = () => {
    if (!closingPeriod) return;
    const lockBooks = closingPeriod.lockBooks && canLockThrough(closingPeriod.endDate);
    return run(async () => {
      await closePeriod({
        id: closingPeriod.id as Id<"accountingFiscalPeriods">,
        lockBooks,
        ...(closingPeriod.warnings ? { overrideReason: closingPeriod.reason.trim() } : {}),
      });
      setDrawer(null);
      setClosingPeriod(null);
    }, lockBooks ? `${closingPeriod.periodLabel} closed and books locked through ${formatDate(closingPeriod.endDate)}` : `${closingPeriod.periodLabel} closed`);
  };

  const savePeriod = () => {
    const errors = validateFiscalPeriodInput(periodForm, periods ?? []);
    setFormErrors(errors);
    if (hasErrors(errors)) return;
    return run(async () => {
      await upsertPeriod({ societyId: society._id, ...periodForm, fiscalYear: periodForm.fiscalYear.trim(), periodLabel: periodForm.periodLabel.trim(), status: "open" });
      setDrawer(null);
    }, "Fiscal period created");
  };

  // Closing a lines drawer with pending lines asks first; confirming discards them.
  const closeLinesDrawer = async (grid: typeof journalGrid) => {
    if (grid.changeset.dirty) {
      const discard = await confirm({
        title: "Discard these lines?",
        message: "The lines you entered have not been posted. Closing discards them.",
        confirmLabel: "Discard lines",
        tone: "warn",
      });
      if (!discard) return;
    }
    grid.reset();
    setDrawer(null);
  };

  const saveOpening = () => {
    if (openingGrid.blockedReason) {
      toast.warn("Opening balances not posted", openingGrid.blockedReason);
      return;
    }
    return run(async () => {
      await postOpening({
        societyId: society._id,
        date: periodForm.startDate || today(),
        fiscalYear: periodForm.fiscalYear,
        lines: openingGrid.toLines().map((line) => ({
          accountId: line.accountId as any,
          side: line.side,
          amountCents: line.amountCents,
          description: line.description,
          fundRestrictionId: line.fundRestrictionId as any,
        })),
      });
      openingGrid.reset();
      setDrawer(null);
    }, "Opening balances posted");
  };

  const saveJournal = () => {
    if (journalGrid.blockedReason) {
      toast.warn("Journal entry not posted", journalGrid.blockedReason);
      return;
    }
    return run(async () => {
      await upsertJournal({
        societyId: society._id,
        date: journalForm.date,
        memo: journalForm.memo || "Manual journal entry",
        source: journalForm.allowClosed ? "adjustment" : "manual",
        status: "posted",
        allowClosedPeriodAdjustment: journalForm.allowClosed,
        lines: journalGrid.toLines().map((line) => ({
          accountId: line.accountId as any,
          side: line.side,
          amountCents: line.amountCents,
          description: line.description,
          programCode: line.programCode,
          counterpartyId: line.counterpartyId as any,
          fundRestrictionId: line.fundRestrictionId as any,
          grantId: line.grantId as any,
        })),
      });
      journalGrid.reset();
      setDrawer(null);
    }, "Journal entry posted");
  };

  const saveCandidateAllocation = () =>
    run(async () => {
      await postAllocation({
        transactionCandidateId: candidateForm.candidateId as any,
        cashAccountId: candidateForm.cashAccountId as any,
        allocations: [
          {
            accountId: candidateForm.allocationAccountId as any,
            programCode: candidateForm.programCode.trim() || undefined,
            amountCents: centsFromInput(candidateForm.amount),
            description: candidateForm.description || undefined,
            counterpartyId: (candidateForm.counterpartyId || undefined) as any,
            fundRestrictionId: (candidateForm.fundRestrictionId || undefined) as any,
            grantId: (candidateForm.grantId || undefined) as any,
          },
        ],
        fiscalYear: currentYear(),
      });
      setDrawer(null);
    }, "Candidate posted to journal");

  const saveCounterparty = () => {
    const errors = validateCounterpartyInput(counterpartyForm);
    setFormErrors(errors);
    if (hasErrors(errors)) return;
    return run(async () => {
      await upsertCounterparty({
        societyId: society._id,
        name: counterpartyForm.name.trim(),
        kind: counterpartyForm.kind,
        email: counterpartyForm.email.trim() || undefined,
        taxIdentifier: counterpartyForm.taxIdentifier.trim() || undefined,
      } as any);
      setCounterpartyForm({ name: "", kind: "vendor", email: "", taxIdentifier: "" });
      setDrawer(null);
    }, "Counterparty saved");
  };

  const saveFundRestriction = () =>
    run(async () => {
      if (!fundForm.name.trim() || !fundForm.purpose.trim()) {
        toast.warn("Name and purpose are required");
        return;
      }
      await upsertFundRestriction({
        id: (fundForm.id || undefined) as Id<"fundRestrictions"> | undefined,
        societyId: society._id,
        fundClass: fundForm.fundClass,
        name: fundForm.name.trim(),
        purpose: fundForm.purpose.trim(),
        status: fundForm.status,
        startDate: fundForm.startDate || undefined,
        endDate: fundForm.endDate || undefined,
      } as any);
      setFundForm(BLANK_FUND);
      setDrawer(null);
    }, "Fund restriction saved");

  type CsvExport = { filename: string; csv: string };
  const fetchCsv = (kind: AccountingExportKind) =>
    convex.query(api.accounting.exportCsv, { societyId: society._id, kind }) as Promise<CsvExport>;

  const chooseExportFormat = (format: AccountingExportFormat) => {
    setExportFormat(format);
    rememberExportFormat(format);
  };

  /** One export at a time: the button shows it is working, and a failure stays on the card until the next try. */
  const runExport = async (kind: string, work: () => Promise<void>) => {
    if (!canExport || exporting) return;
    setExportingKind(kind);
    setExportError(null);
    try {
      await work();
    } catch (error) {
      const message = error instanceof Error ? error.message : "The export could not be prepared.";
      setExportError(message);
      toast.error("Export failed", message);
    } finally {
      setExportingKind(null);
    }
  };

  const doExport = (kind: AccountingExportKind) =>
    runExport(kind, async () => {
      const result = await fetchCsv(kind);
      if (exportFormat === "csv") {
        downloadCsv(result.filename, result.csv);
        return;
      }
      const sheet = accountingExportSheet(kind, result.csv);
      await downloadXlsx(`${society.name} ${sheet.name} ${today()}`, { title: `${society.name} ${sheet.name}`, sheets: [sheet] });
    });

  /** Every report at once: one workbook with a sheet per report, or a ZIP of the CSVs. */
  const doExportAll = () =>
    runExport("all", async () => {
      const reports = await Promise.all(EXPORT_KINDS.map(async ([kind]) => ({ kind, result: await fetchCsv(kind) })));
      if (exportFormat === "csv") {
        downloadZip(`accounting-reports-${today()}.zip`, reports.map((report) => ({ path: `${baseFileName(report.result.filename)}.csv`, content: report.result.csv })));
        return;
      }
      await downloadXlsx(`${society.name} accounting reports ${today()}`, accountingWorkbook(`${society.name} accounting reports`, reports.map((report) => ({ kind: report.kind, csv: report.result.csv }))));
    });

  const doPackageExport = () =>
    runExport("package", async () => {
      if (!auditorFiscalYear) throw new Error("The fiscal year is still loading. Try again in a moment.");
      const pack = (await convex.query(api.accounting.boardAuditorPackage, { societyId: society._id, fiscalYear: auditorFiscalYear, packageKind: "board_auditor" })) as { filename: string; files: Array<{ path: string; content: string }> };
      downloadZip(pack.filename, pack.files);
    });

  const exportIcon = (kind: string) =>
    exporting === kind ? <Loader2 size={12} className="spin" aria-hidden="true" /> : exportFormat === "xlsx" ? <FileSpreadsheet size={12} aria-hidden="true" /> : <Download size={12} aria-hidden="true" />;

  return (
    <div className="page page--wide accounting-workbench">
      <PageHeader
        title="Accounting"
        icon={<Landmark size={16} />}
        iconColor="green"
        description="Ledger setup, journal posting, reconciliation and audit exports."
        info={
          <>
            <p>
              Reconcile each bank statement on <Link to="/app/reconciliation">Reconciliation</Link> (under Banking): it ticks off the bank
              lines and compares the statement with the books, listing outstanding cheques and deposits in transit.
            </p>
            <p>
              Use <strong>Post bank transactions to journal</strong> (under More) to post synced or manual bank
              transactions into the journal so both agree.
            </p>
          </>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                {
                  id: "seed-chart",
                  label: "Set up standard chart of accounts",
                  icon: <Landmark size={14} />,
                  disabled: !canWrite || busy,
                  onSelect: () => run(async () => { await seedChart({ societyId: society._id }); }, "Chart of accounts seeded"),
                },
                { id: "period", label: "Add fiscal period", icon: <PlusCircle size={14} />, disabled: !canWrite, onSelect: startNewPeriod },
                { id: "opening", label: "Opening balances", icon: <FileSpreadsheet size={14} />, disabled: !canWrite, onSelect: () => setDrawer("opening") },
                { id: "backfill", label: "Post bank transactions to journal", icon: <FileSpreadsheet size={14} />, disabled: !canWrite || busy, onSelect: () => setDrawer("backfill") },
              ]}
            />
            <CreateMenu
              disabled={!canWrite}
              minWidth={220}
              items={[
                { id: "journal", label: "Journal entry", icon: <GitCompareArrows size={14} />, onSelect: () => setDrawer("journal") },
                // Opening balances post a journal entry too, so they belong with
                // the other entries as well as with the setup tools under More.
                { id: "opening", label: "Opening balances", icon: <FileSpreadsheet size={14} />, onSelect: () => setDrawer("opening") },
                { id: "candidate", label: "Allocate imported transaction", icon: <Split size={14} />, onSelect: () => setDrawer("candidate") },
              ]}
            />
          </>
        }
      />
      <BooksNav />

      <div className="stat-grid">
        <StatTile label="Chart accounts" value={accounts?.length ?? 0} />
        {/* Every posted entry on the books' basis, from the complete ledger (the recent-entries list below holds only 25). */}
        <StatTile label="Posted entries" value={postedLines ? postedEntryCount : <Skeleton variant="text" width={48} />} />
        <StatTile label="Debit total" value={postedLines ? <Money variant="hero" trimWholeCents cents={totalDebit} /> : <Skeleton variant="text" width={96} />} />
        <StatTile label="Credit total" value={postedLines ? <Money variant="hero" trimWholeCents cents={totalCredit} /> : <Skeleton variant="text" width={96} />} />
      </div>

      {/* Reports follow the tools and totals: the posting actions used to sit
          below a full balance sheet, income statement and budget form. */}
      <AccountingStatementsCard societyId={society._id} />
      <FinancialVersionCard societyId={society._id} />

      <div className="accounting-grid">
        <section className="card" id="fiscal-periods">
          <div className="card__head">
            <h2 className="card__title">Fiscal periods</h2>
            <InfoPopover label="Closing a period and the books close date">
              <CloseDateExplainer short>
                <p>Set or move the close date in <Link to="/app/financials/books-settings">Books settings</Link>.</p>
              </CloseDateExplainer>
            </InfoPopover>
            <span className="card__subtitle">Close periods before year-end exports.</span>
          </div>
          <div className="accounting-list">
            {(periods ?? []).map((period: any) => (
              <div className="accounting-row accounting-row--period" key={period._id}>
                <div>
                  <strong>{period.periodLabel}</strong>
                  <div className="muted">{formatDate(period.startDate)} to {formatDate(period.endDate)}</div>
                </div>
                <div className="accounting-row__actions">
                  {closeDate && period.startDate <= closeDate && (
                    <span title={`The books are closed through ${formatDate(closeDate)}`}>
                      <Badge tone="neutral"><Lock size={10} aria-hidden="true" /> {period.endDate <= closeDate ? "Locked" : `Locked to ${formatDate(closeDate)}`}</Badge>
                    </span>
                  )}
                  <Badge tone={period.status === "open" ? "success" : "warn"}>{period.status === "open" ? "Open" : period.status === "closed" ? "Closed" : period.status}</Badge>
                  {period.status === "open" ? (
                    <button className="btn btn--ghost btn--sm" onClick={() => startClosePeriod(period)} disabled={!canWrite || busy}><Lock size={12} /> Close</button>
                  ) : (
                    <button className="btn btn--ghost btn--sm" onClick={() => run(async () => { await reopenPeriod({ id: period._id }); }, "Period reopened")} disabled={!canWrite}><Unlock size={12} /> Reopen</button>
                  )}
                </div>
              </div>
            ))}
            {(periods ?? []).length === 0 && <div className="muted accounting-empty">No fiscal periods yet.</div>}
          </div>
        </section>

        <section className="card" id="reconciliation">
          <div className="card__head">
            <h2 className="card__title">Reconciliation</h2>
            <span className="card__subtitle">
              <ContextHelp label="About reconciliation">
                Compare bank and card statements with the books. Each report lists outstanding cheques and deposits in transit.
              </ContextHelp>
            </span>
            <Link className="btn-action books-card-link" to="/app/reconciliation"><Scale size={12} aria-hidden="true" /> Open Reconciliation</Link>
          </div>
          {ledgerRuns === undefined ? (
            <div className="muted accounting-empty" role="status">Loading earlier reconciliations…</div>
          ) : ledgerRuns.length > 0 ? (
            <div className="accounting-list" aria-label="Earlier ledger reconciliations">
              <div className="muted accounting-note">Earlier ledger reconciliations</div>
              {ledgerRuns.map((runRow) => (
                <div className="accounting-row" key={runRow._id}>
                  <div>
                    <strong>{runRow.accountLabel}</strong>
                    <div className="muted">Statement {formatDate(runRow.statementDate)}{runRow.reconciledAtISO ? ` · reconciled ${formatDate(runRow.reconciledAtISO)}` : ""}</div>
                  </div>
                  <div className="accounting-row__actions">
                    <span className="accounting-run__amount"><Money cents={runRow.statementBalanceCents} /></span>
                    <Badge tone={runRow.status === "reconciled" ? "success" : runRow.status === "draft" ? "warn" : "neutral"}>{LEDGER_RUN_STATUS[runRow.status] ?? runRow.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="muted accounting-empty">
              No earlier ledger reconciliations.
            </div>
          )}
        </section>

        <section className="card">
          <div className="card__head">
            <h2 className="card__title">Exports</h2>
          </div>
          <div className="accounting-export-format" role="group" aria-label="Export format">
            <span className="accounting-export-format__label" aria-hidden="true">Format</span>
            <Segmented value={exportFormat} onChange={chooseExportFormat} items={EXPORT_FORMATS} />
          </div>
          <div className="accounting-export-grid" aria-busy={exporting ? true : undefined}>
            {EXPORT_KINDS.map(([kind, label]) => (
              <button key={kind} className="btn-action" onClick={() => void doExport(kind)} disabled={!canExport || exporting !== null}>
                {exportIcon(kind)} {label}
              </button>
            ))}
            <button className="btn-action" onClick={() => void doExportAll()} disabled={!canExport || exporting !== null}>
              {exportIcon("all")} {exportFormat === "xlsx" ? "All reports workbook" : "All reports ZIP"}
            </button>
            <button className="btn-action btn-action--primary" onClick={() => void doPackageExport()} disabled={!canExport || exporting !== null || !auditorFiscalYear}>
              {exporting === "package" ? <Loader2 size={12} className="spin" aria-hidden="true" /> : <Download size={12} aria-hidden="true" />} Board and auditor ZIP
            </button>
          </div>
          {exporting && <div className="muted accounting-note" role="status">Preparing the export from the whole ledger. Large books can take a few seconds.</div>}
          {exportError && !exporting && <Banner tone="danger">The export could not be prepared: {exportError}</Banner>}
          <div className="muted accounting-note">
            {exportFormat === "xlsx"
              ? "Excel preserves currency and date formats. The board and auditor ZIP always includes CSV files and attachment references."
              : "CSV exports include attachment references."}
          </div>
        </section>
      </div>

      <ChartOfAccountsCard accounts={accounts as any} canWrite={canWrite} />

      <section className="card">
        <div className="card__head">
          <h2 className="card__title">Trial balance</h2>
          <span className="card__subtitle">Select a total to see posted entries.</span>
          <Link className="btn-action books-card-link" to="/app/financials/reports/operations">Monthly reports</Link>
        </div>
        <div className="card__body">
          <TrialBalanceReport societyId={society._id} />
        </div>
      </section>

      <section className="card">
        <div className="card__head">
          <h2 className="card__title">Journal entries</h2>
          <span className="card__subtitle">Recent drafts and posted entries.</span>
          <Link className="btn-action books-card-link" to="/app/financials/journal-entries">All journal entries</Link>
        </div>
        <RecentJournalTable
          entries={journalEntries as RecentJournalEntry[] | undefined}
          onOpen={(id) => navigate(`/app/financials/journal-entries?entry=${encodeURIComponent(id)}`)}
        />
      </section>

      {(restrictedBalances ?? []).length > 0 && (
        <section className="card">
          <div className="card__head">
            <h2 className="card__title">Fund balances (ledger)</h2>
            <span className="card__subtitle">
              Posted entries by fund. Grant and bank balances may differ.{" "}
              <ContextHelp label="How to compare restricted balances">
                The ledger uses entries tagged to each fund. Compare these totals with restricted grants and bank accounts on the Financials overview.
              </ContextHelp>
            </span>
          </div>
          <div className="accounting-list">
            {(restrictedBalances ?? []).map((row: any) => (
              <div className="accounting-row" key={row._id}>
                <div><strong>{row.name}</strong><div className="muted">{row.purpose}</div></div>
                <Money cents={row.balanceCents} negativeStyle="parentheses" />
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card__head">
          <h2 className="card__title">Fund restrictions register</h2>
          <button className="btn-action" onClick={() => { setFundForm(BLANK_FUND); setDrawer("fundRestriction"); }} disabled={!canWrite}><PlusCircle size={12} /> Add restriction</button>
        </div>
        <div className="accounting-list">
          {(fundRestrictions ?? []).map((row: any) => (
            <div className="accounting-row" key={row._id}>
              <div><strong>{row.name}</strong><div className="muted">{FUND_CLASS_LABELS[fundClassOf(row)]} · {row.purpose}</div></div>
              <div className="row">
                <Badge tone={row.status === "active" ? "success" : "neutral"}>{row.status}</Badge>
                <button
                  className="btn btn--sm btn--ghost"
                  disabled={!canWrite}
                  onClick={() => {
                    setFundForm({ id: String(row._id), name: row.name ?? "", purpose: row.purpose ?? "", status: row.status ?? "active", fundClass: fundClassOf(row) === "unrestricted" ? "externally_restricted" : fundClassOf(row), startDate: row.startDate ?? "", endDate: row.endDate ?? "" });
                    setDrawer("fundRestriction");
                  }}
                >
                  Edit
                </button>
              </div>
            </div>
          ))}
          {(fundRestrictions ?? []).length === 0 && <div className="muted accounting-empty">No restriction terms recorded. Add one to track donor/grant-restricted purposes.</div>}
        </div>
      </section>

      <section className="card">
        <div className="card__head">
          <h2 className="card__title">Counterparties</h2>
          <button className="btn-action" onClick={() => setDrawer("counterparty")} disabled={!canWrite}><PlusCircle size={12} /> Add counterparty</button>
        </div>
        <div className="accounting-list">
          {(counterparties ?? []).map((row: any) => (
            <div className="accounting-row" key={row._id}>
              <div><strong>{row.name}</strong><div className="muted">{row.email ?? row.externalId ?? "—"}</div></div>
              <Badge tone="neutral">{row.kind}</Badge>
            </div>
          ))}
          {(counterparties ?? []).length === 0 && <div className="muted accounting-empty">No counterparties yet. Add vendors and customers to categorize transactions.</div>}
        </div>
      </section>

      <Drawer open={drawer === "fundRestriction"} onClose={() => setDrawer(null)} title={fundForm.id ? "Edit fund" : "Add fund restriction"} footer={<><button className="btn" onClick={() => setDrawer(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || (busy)} onClick={saveFundRestriction}>Save</button></>}>
        <div className="col">
          <Field label="Name"><input className="input" value={fundForm.name} onChange={(e) => setFundForm({ ...fundForm, name: e.target.value })} placeholder="e.g. Capital campaign 2026" /></Field>
          <Field label="Purpose"><input className="input" value={fundForm.purpose} onChange={(e) => setFundForm({ ...fundForm, purpose: e.target.value })} placeholder="What the funds are restricted to" /></Field>
          <Field label="Kind of fund" hint="Sets the column the fund reports in on the statements by fund."><Select value={fundForm.fundClass} onChange={(value) => setFundForm({ ...fundForm, fundClass: value })} options={RESTRICTED_FUND_CLASSES.map((value) => ({ value, label: FUND_CLASS_LABELS[value], hint: value === "internally_restricted" ? "Set aside by the board; the board can release it." : value === "externally_restricted" ? "Restricted by a donor or funder." : "Held permanently; only its earnings can be spent." }))} aria-label="Kind of fund" /></Field>
          <Field label="Status"><Select value={fundForm.status} onChange={(value) => setFundForm({ ...fundForm, status: value })} options={[{ value: "active", label: "Active" }, { value: "released", label: "Released" }, { value: "closed", label: "Closed" }]} /></Field>
          <Field label="Start date"><DatePicker value={fundForm.startDate} onChange={(value) => setFundForm({ ...fundForm, startDate: value })} /></Field>
          <Field label="End date"><DatePicker value={fundForm.endDate} onChange={(value) => setFundForm({ ...fundForm, endDate: value })} /></Field>
        </div>
      </Drawer>

      <Drawer open={drawer === "counterparty"} onClose={() => setDrawer(null)} title="Add counterparty" footer={<><button className="btn" onClick={() => setDrawer(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || (busy)} onClick={saveCounterparty}>Save</button></>}>
        <div className="col">
          <Field label="Name" required error={formErrors.name}><input className="input" value={counterpartyForm.name} onChange={(e) => setCounterpartyForm({ ...counterpartyForm, name: e.target.value })} /></Field>
          <Field label="Kind"><Select value={counterpartyForm.kind} onChange={(value) => setCounterpartyForm({ ...counterpartyForm, kind: value })} options={[{ value: "vendor", label: "Vendor" }, { value: "customer", label: "Customer" }, { value: "other", label: "Other" }]} /></Field>
          <Field label="Email" error={formErrors.email}><input className="input" type="email" value={counterpartyForm.email} onChange={(e) => setCounterpartyForm({ ...counterpartyForm, email: e.target.value })} /></Field>
          <Field label="Tax identifier"><input className="input" value={counterpartyForm.taxIdentifier} onChange={(e) => setCounterpartyForm({ ...counterpartyForm, taxIdentifier: e.target.value })} /></Field>
        </div>
      </Drawer>

      <Drawer
        open={drawer === "closePeriod" && closingPeriod != null}
        onClose={() => setDrawer(null)}
        title={closingPeriod ? `Close ${closingPeriod.periodLabel}` : "Close fiscal period"}
        footer={<><button className="btn" onClick={() => setDrawer(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || busy || closeNeedsReason} onClick={saveClosePeriod}>{closingPeriod?.lockBooks && canLockThrough(closingPeriod.endDate) ? "Close and lock" : "Close period"}</button></>}
      >
        {closingPeriod && (
          <div className="col">
            <p className="muted">
              Closing is a soft close: the period stops taking ordinary entries, but directors can still post an approved closed-period adjustment into it.
            </p>
            {canLockThrough(closingPeriod.endDate) ? (
              <label className="checkbox">
                <input type="checkbox" checked={closingPeriod.lockBooks} onChange={(e) => setClosingPeriod({ ...closingPeriod, lockBooks: e.target.checked })} />{" "}
                Also lock the books through {formatDate(closingPeriod.endDate)}
              </label>
            ) : (
              <p className="muted">
                {closeDate && closingPeriod.endDate <= closeDate
                  ? `The books are already locked through ${formatDate(closeDate)}, which covers this period.`
                  : `The books can be locked through ${formatDate(closingPeriod.endDate)} once that date has passed.`}
              </p>
            )}
            {closingPeriod.lockBooks && canLockThrough(closingPeriod.endDate) && (
              <Banner tone="warn">
                Entries dated on or before {formatDate(closingPeriod.endDate)} can't be posted, edited or voided, adjustments included, until an admin moves the close date in Books settings.
              </Banner>
            )}
            <CloseReadinessList
              societyId={society._id}
              startDate={closingPeriod.startDate}
              endDate={closingPeriod.endDate}
              reason={closingPeriod.reason}
              onReasonChange={(reason) => setClosingPeriod((current) => (current ? { ...current, reason } : current))}
              onWarningsChange={(warnings) => setClosingPeriod((current) => (current && current.warnings !== warnings ? { ...current, warnings } : current))}
            />
          </div>
        )}
      </Drawer>

      <Drawer open={drawer === "period"} onClose={() => setDrawer(null)} title="Create fiscal period" footer={<><button className="btn" onClick={() => setDrawer(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || (busy)} onClick={savePeriod}>Create</button></>}>
        <FormGrid>
          <Field label="Fiscal year" required error={formErrors.fiscalYear}><input className="input" value={periodForm.fiscalYear} onChange={(e) => setPeriodForm({ ...periodForm, fiscalYear: e.target.value })} /></Field>
          <Field label="Period label" required error={formErrors.periodLabel}><input className="input" value={periodForm.periodLabel} onChange={(e) => setPeriodForm({ ...periodForm, periodLabel: e.target.value })} /></Field>
          <Field label="Start date" required error={formErrors.startDate}><DatePicker value={periodForm.startDate} onChange={(value) => setPeriodForm({ ...periodForm, startDate: value })} /></Field>
          <Field label="End date" required error={formErrors.endDate}><DatePicker value={periodForm.endDate} onChange={(value) => setPeriodForm({ ...periodForm, endDate: value })} /></Field>
        </FormGrid>
      </Drawer>

      <GridDrawer
        open={drawer === "opening"}
        onClose={() => void closeLinesDrawer(openingGrid)}
        title="Post opening balances"
        footer={<LinesDrawerFooter blockedReason={openingGrid.changeset.dirty ? openingGrid.blockedReason : null} onCancel={() => void closeLinesDrawer(openingGrid)} onPost={saveOpening} disabled={!canWrite || busy || Boolean(openingGrid.blockedReason)} />}
      >
        <p className="muted grid-drawer__intro">One line per account. Debits and credits must balance before you can post; paste lines straight from a spreadsheet.</p>
        <JournalLinesGrid grid={openingGrid} label="Opening balance lines" readOnly={!canWrite} onSaveShortcut={saveOpening} />
      </GridDrawer>

      <GridDrawer
        open={drawer === "journal"}
        onClose={() => void closeLinesDrawer(journalGrid)}
        title="Post journal entry"
        footer={<LinesDrawerFooter blockedReason={journalLockedReason ?? (journalGrid.changeset.dirty ? journalGrid.blockedReason : null)} onCancel={() => void closeLinesDrawer(journalGrid)} onPost={saveJournal} disabled={!canWrite || busy || Boolean(journalGrid.blockedReason) || Boolean(journalLockedReason)} />}
      >
        {journalLockedReason && <Banner tone="warn" title="This date is inside the books close date">{journalLockedReason}</Banner>}
        <FormGrid>
          <Field label="Date"><DatePicker value={journalForm.date} onChange={(value) => setJournalForm({ ...journalForm, date: value })} /></Field>
          <Field label="Fiscal year" hint="Set by the date">
            <input className="input" value={journalFiscalYear ?? ""} placeholder={journalForm.date ? "Loading…" : "Choose a date"} readOnly aria-readonly="true" tabIndex={-1} />
          </Field>
          <Field label="Memo"><input className="input" value={journalForm.memo} onChange={(e) => setJournalForm({ ...journalForm, memo: e.target.value })} /></Field>
          <label className="checkbox"><input type="checkbox" checked={journalForm.allowClosed} onChange={(e) => setJournalForm({ ...journalForm, allowClosed: e.target.checked })} /> Closed-period adjustment</label>
        </FormGrid>
        <JournalLinesGrid grid={journalGrid} label="Journal lines" readOnly={!canWrite} onSaveShortcut={saveJournal} />
      </GridDrawer>

      <Drawer open={drawer === "candidate"} onClose={() => setDrawer(null)} title="Post transaction candidate" footer={<><button className="btn" onClick={() => setDrawer(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || (busy || !candidateForm.candidateId)} onClick={saveCandidateAllocation}>Post</button></>}>
        <div className="col">
          <Field label="Candidate"><Select value={candidateForm.candidateId} onChange={(value) => {
            const candidate = candidates.find((row: any) => row._id === value);
            setCandidateForm({ ...candidateForm, candidateId: value, amount: candidate?.amountCents ? dollarsFromCents(Math.abs(candidate.amountCents)) : candidateForm.amount, description: candidate?.description ?? candidateForm.description });
          }} options={[{ value: "", label: "Select candidate" }, ...candidates.map((row: any) => ({ value: row._id, label: `${row.transactionDate} · ${row.description}` }))]} /></Field>
          <Field label="Cash account"><AccountSelect accounts={cashAccounts} value={candidateForm.cashAccountId} onChange={(cashAccountId) => setCandidateForm({ ...candidateForm, cashAccountId })} /></Field>
          <Field label="Offset account"><AccountSelect accounts={chartAccounts} value={candidateForm.allocationAccountId} onChange={(allocationAccountId) => setCandidateForm({ ...candidateForm, allocationAccountId })} /></Field>
          <Field label="Amount"><input className="input" type="number" value={candidateForm.amount} onChange={(e) => setCandidateForm({ ...candidateForm, amount: e.target.value })} /></Field>
          <Field label="Description"><input className="input" value={candidateForm.description} onChange={(e) => setCandidateForm({ ...candidateForm, description: e.target.value })} /></Field>
          <Field label="Program / project code"><input className="input" value={candidateForm.programCode} onChange={(e) => setCandidateForm({ ...candidateForm, programCode: e.target.value })} /></Field>
          <Field label="Counterparty" hint="Optional — tag the vendor/customer for reporting."><LinkSelect placeholder="No counterparty" value={candidateForm.counterpartyId} onChange={(counterpartyId) => setCandidateForm({ ...candidateForm, counterpartyId })} options={(counterparties ?? []).map((row: any) => ({ value: row._id, label: row.name }))} /></Field>
          <Field label="Restricted fund" hint="Optional — track against a donor/grant restriction."><LinkSelect placeholder="No fund restriction" value={candidateForm.fundRestrictionId} onChange={(fundRestrictionId) => setCandidateForm({ ...candidateForm, fundRestrictionId })} options={(fundRestrictions ?? []).map((row: any) => ({ value: row._id, label: row.name }))} /></Field>
          <Field label="Grant" hint="Optional — link to a grant."><LinkSelect placeholder="No grant" value={candidateForm.grantId} onChange={(grantId) => setCandidateForm({ ...candidateForm, grantId })} options={(grants ?? []).map((row: any) => ({ value: row._id, label: row.title }))} /></Field>
        </div>
      </Drawer>

      <BackfillReviewDrawer
        open={drawer === "backfill"}
        onClose={() => setDrawer(null)}
        societyId={society._id}
        accounts={chartAccounts}
        fiscalYear={currentYear()}
        canWrite={canWrite}
      />

    </div>
  );
}

function FormGrid({ children }: { children: ReactNode }) {
  return <div className="accounting-form-grid">{children}</div>;
}

function AccountSelect({ accounts, value, onChange }: { accounts: any[]; value: string; onChange: (value: string) => void }) {
  return (
    <Select
      value={value}
      onChange={(next) => onChange(next)}
      options={[
        { value: "", label: "Select account" },
        ...accounts.map((account) => ({ value: account._id, label: (account.code ? `${account.code} · ` : "") + account.name })),
      ]}
    />
  );
}

function LinkSelect({ value, onChange, options, placeholder }: { value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }>; placeholder: string }) {
  return (
    <Select
      value={value}
      onChange={(next) => onChange(next)}
      options={[{ value: "", label: placeholder }, ...options]}
    />
  );
}

function LinesDrawerFooter({ blockedReason, onCancel, onPost, disabled }: { blockedReason: string | null; onCancel: () => void; onPost: () => void; disabled: boolean }) {
  return (
    <>
      {blockedReason && <span className="accounting-lines-blocked" role="status">{blockedReason}</span>}
      <button className="btn" onClick={onCancel}>Cancel</button>
      <button className="btn btn--accent" disabled={disabled} onClick={onPost} title={blockedReason ?? undefined}>Post</button>
    </>
  );
}

type RecentJournalEntry = {
  _id: string;
  date: string;
  entryNumber?: string;
  memo?: string;
  status: string;
  reviewFlags?: string[];
  lines?: Array<{ side: string; amountCents: number }>;
};

const RECENT_JOURNAL_TABLE = staticRecordTable({
  id: "accounting-recent-journal",
  nameSingular: "recentJournalEntry",
  namePlural: "recentJournalEntries",
  labelSingular: "Journal entry",
  labelPlural: "Journal entries",
  labelIdentifierFieldName: "memo",
  fields: [
    { name: "memo", label: "Entry", fieldType: FIELD_TYPES.TEXT, size: 320, config: { shrinkToFit: true } },
    { name: "entryNumber", label: "Number", fieldType: FIELD_TYPES.TEXT, size: 118 },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 200 },
  ],
});

type RecentJournalRecord = { _id: string; memo: string; entryNumber: string; date: string; amountCents: number; status: string; rawStatus: string; flags: string[] };

/**
 * The workbench's recent journal entries on the shared record table; an entry
 * opens in its panel on Journal entries, where its lines are read and edited.
 */
function RecentJournalTable({ entries, onOpen }: { entries: RecentJournalEntry[] | undefined; onOpen: (id: string) => void }) {
  const records: RecentJournalRecord[] = (entries ?? []).map((entry) => ({
    _id: String(entry._id),
    memo: entry.memo || "Journal entry",
    entryNumber: entry.entryNumber ?? "",
    date: entry.date,
    amountCents: (entry.lines ?? []).reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : 0), 0),
    status: humanise(String(entry.status)),
    rawStatus: String(entry.status),
    flags: entry.reviewFlags ?? [],
  }));
  const statusOf = (record: RecentJournalRecord) => (
    <span className="row" style={{ gap: 4 }}>
      <Badge tone={record.rawStatus === "posted" ? "success" : record.rawStatus === "void" ? "neutral" : "warn"}>{record.status}</Badge>
      {record.flags.includes("before_opening_balance") && <Badge tone="warn">Before opening balances</Badge>}
      {record.flags.includes("unmapped_suspense") && <Badge tone="warn">Suspense</Badge>}
    </span>
  );
  return (
    <RecordListTable<RecentJournalRecord>
      table={RECENT_JOURNAL_TABLE}
      tableId="accounting-recent-journal"
      label="Recent journal entries"
      variant="card"
      loading={entries === undefined}
      records={records}
      onOpen={(record) => onOpen(record._id)}
      renderCell={({ record, field }) => {
        if (field.name === "entryNumber") return record.entryNumber ? <JournalNumber number={record.entryNumber} /> : <span className="muted">—</span>;
        if (field.name === "date") return formatDate(record.date);
        if (field.name === "status") return statusOf(record);
        return undefined;
      }}
      renderPhoneCard={(record) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.memo}</span><Money cents={record.amountCents} /></span>}
          recordName={record.memo}
          meta={[record.entryNumber ? <JournalNumber key="number" number={record.entryNumber} /> : "", formatDate(record.date)]}
          badge={statusOf(record)}
        />
      )}
      emptyState={<div className="muted accounting-empty">No journal entries yet.</div>}
    />
  );
}
