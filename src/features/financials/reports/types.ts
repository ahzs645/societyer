import type { Id } from "../../../../convex/_generated/dataModel";
import type { AccountingBasis } from "../../../../shared/booksReports";
import type { FiscalPeriodLike } from "../../../../shared/fiscalYearWindow";
import type { FinanceTagsApi } from "../transactions/useFinanceTags";

/** The parts of `api.accounting.booksSettings` the reports read. */
export type BooksSettingsView = {
  accountingBasis: AccountingBasis;
  fiscalStartMonth: number;
  firstEntryDate: string | null;
  /** The society's "MM-DD" fiscal year end, which budget year labels follow. */
  fiscalYearEnd?: string | null;
  /** The fiscal-period records; where they exist they decide a fiscal year's dates (shared/fiscalYearWindow.ts). */
  fiscalPeriods?: FiscalPeriodLike[];
  /** Entries dated on or before it are locked. */
  closeDate?: string | null;
};

/** A row of `api.accounting.fundRestrictions`. */
export type FundOption = { _id: string; name: string; fundClass?: string | null; status?: string | null; linkedGrantId?: string | null };

/** A row of `api.accounting.chartAccounts`, as the ledger account picker uses it. */
export type ChartAccountOption = { _id: string; code?: string | null; name: string; accountType: string; currency?: string | null; archivedAtISO?: string | null };

/** Shared context every report body needs from the page. */
export type ReportContext = {
  societyId: Id<"societies">;
  societyName: string;
  funds: FundOption[];
  fundNames: Map<string, string>;
  /** The workspace's finance tags, for the tag filter and its summary. */
  tags: FinanceTagsApi;
  canExport: boolean;
};
