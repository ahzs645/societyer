import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { SalesTaxOverview, SalesTaxWorksheet } from "../../../../shared/functions/salesTax";

export type { SalesTaxOverview, SalesTaxWorksheet };
export type ReturnKind = "gst_hst" | "bc_pst" | "psb_rebate";
export type OverviewPeriod = SalesTaxOverview["periods"]["gst_hst"][number];
export type WorksheetFact = SalesTaxWorksheet["facts"][number];
export type WorksheetLine = SalesTaxWorksheet["lines"][number];

/** The sales tax page's settings, periods and filed returns (the Convex wrapper is typed `any`). */
export function useSalesTaxOverview(societyId: string | undefined): SalesTaxOverview | undefined {
  return useQuery(api.salesTax.overview, societyId ? { societyId } : "skip") as SalesTaxOverview | undefined;
}

/** One return's lines and the documents behind them. */
export function useSalesTaxWorksheet(
  societyId: string | undefined,
  kind: ReturnKind,
  period: { start: string; end: string } | undefined,
  excludedRebateKeys: string[],
): SalesTaxWorksheet | undefined {
  return useQuery(
    api.salesTax.worksheet,
    societyId && period ? { societyId, kind, periodStart: period.start, periodEnd: period.end, excludedRebateKeys } : "skip",
  ) as SalesTaxWorksheet | undefined;
}

/** Directors file returns and record payments; owners and admins reopen (the server checks the same). */
export function canFileReturns(role: string | null): boolean {
  return role === "Owner" || role === "Admin" || role === "Director";
}
export function canReopenReturns(role: string | null): boolean {
  return role === "Owner" || role === "Admin";
}

export const RETURN_TITLE: Record<ReturnKind, string> = {
  gst_hst: "GST/HST return",
  bc_pst: "B.C. PST return",
  psb_rebate: "Public service bodies' rebate",
};

/** The form each worksheet lines up with. */
export const RETURN_FORM: Record<ReturnKind, string> = {
  gst_hst: "GST34 (or GST/HST NETFILE)",
  bc_pst: "FIN 400 (or eTaxBC)",
  psb_rebate: "GST66",
};

export const SOURCE_LABEL: Record<WorksheetFact["source"], string> = {
  invoice: "Invoice",
  bill: "Bill",
  expense_claim: "Expense claim",
  bank: "Bank transaction",
  ledger: "Books",
};
