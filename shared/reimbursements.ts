import { isDateOnly } from "./dateOnly";
import { claimPartyKey } from "./expensePolicy";

export const MAX_EXPENSE_REPORT_LINES = 50;

export type ExpenseReportLine = {
  description: string;
  merchant?: string;
  category: string;
  incurredAtISO: string;
  amountCents: number;
  receiptDocumentId?: string;
};

export function cleanExpenseReportLines(lines: readonly ExpenseReportLine[]): ExpenseReportLine[] {
  if (lines.length > MAX_EXPENSE_REPORT_LINES) throw new Error(`Use at most ${MAX_EXPENSE_REPORT_LINES} expense items per claim.`);
  return lines.map((line, index) => {
    const description = line.description.trim();
    const category = line.category.trim();
    const merchant = line.merchant?.trim();
    if (!description || !category || !isDateOnly(line.incurredAtISO) || !Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) {
      throw new Error(`Item ${index + 1} needs a description, category, purchase date and positive amount.`);
    }
    return {
      description: description.slice(0, 240),
      category: category.slice(0, 120),
      incurredAtISO: line.incurredAtISO,
      amountCents: line.amountCents,
      ...(merchant && { merchant: merchant.slice(0, 160) }),
      ...(line.receiptDocumentId && { receiptDocumentId: line.receiptDocumentId }),
    };
  });
}

export function expenseLineSummary(lines: readonly ExpenseReportLine[], incurredAtISO: string) {
  const amountCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  if (!Number.isSafeInteger(amountCents)) throw new Error("The itemized expense total is too large.");
  const category = lines.every((line) => line.category === lines[0]?.category) ? lines[0]?.category : "Multiple categories";
  const date = lines.map((line) => line.incurredAtISO).sort()[0] ?? incurredAtISO;
  return { amountCents, category, incurredAtISO: date };
}

export function claimReceiptId(claim: { receiptDocumentId?: string | null; lines?: readonly ExpenseReportLine[] }) {
  if (claim.receiptDocumentId) return claim.receiptDocumentId;
  if (claim.lines?.length && claim.lines.every((line) => line.receiptDocumentId)) return claim.lines[0].receiptDocumentId;
  return undefined;
}

export const REIMBURSEMENT_HISTORY_STATES = ["review", "dismissed", "linked"] as const;
export type ReimbursementHistoryState = typeof REIMBURSEMENT_HISTORY_STATES[number];

export type ReimbursementImportEntry = {
  _id: string;
  societyId: string;
  accountName: string;
  sourceTransactionId: string;
  claimantName: string;
  claimantUserId?: string;
  date: string;
  description: string;
  merchant?: string;
  category?: string;
  amountCents: number;
  currency: string;
  receiptDocumentId?: string;
  state: ReimbursementHistoryState;
  claimId?: string;
};

type BalanceClaim = {
  claimantName: string;
  claimantUserId?: string;
  currency?: string;
  amountCents?: number;
  status: string;
};

export function reimbursementBalances(claims: readonly BalanceClaim[]) {
  const balances = new Map<string, { key: string; name: string; currency: string; owedCents: number; paidCents: number }>();
  for (const claim of claims) {
    if ((claim.status !== "Approved" && claim.status !== "Paid") || !claim.amountCents || claim.amountCents < 0) continue;
    const currency = claim.currency || "CAD";
    const key = `${claimPartyKey(claim)}:${currency}`;
    const row = balances.get(key) ?? { key, name: claim.claimantName, currency, owedCents: 0, paidCents: 0 };
    if (claim.status === "Paid") row.paidCents += claim.amountCents;
    else row.owedCents += claim.amountCents;
    balances.set(key, row);
  }
  return [...balances.values()].sort((a, b) => a.name.localeCompare(b.name) || a.currency.localeCompare(b.currency));
}
