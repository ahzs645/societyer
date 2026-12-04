/**
 * Payment files other than CPA-005 (shared/cpa005.ts): a plain CSV some banks
 * and payment services accept for bulk EFT. One row per payment, a header row,
 * amounts in dollars with two decimals, cells quoted when needed and guarded
 * against spreadsheet formulas. Pure; bank details are passed in and returned
 * only in the file text.
 */
import { bankingIssues, cpaText, type Cpa005Banking } from "./cpa005";

export const PAYMENT_FILE_FORMATS = ["cpa005", "csv"] as const;
export type PaymentFileFormat = (typeof PAYMENT_FILE_FORMATS)[number];

export const PAYMENT_FILE_FORMAT_LABELS: Record<PaymentFileFormat, string> = {
  cpa005: "CPA-005 bank file (PaymentStream AFT)",
  csv: "Spreadsheet (CSV)",
};

/**
 * How a batch is paid: a bank file (CPA-005 or CSV) for EFT, or a manual
 * run of e-Transfers and cheques sent one by one, with no bank file. A
 * manual run goes through the same approvals; "Confirm sent" records each
 * payment's cheque number or e-Transfer confirmation.
 */
export const PAYMENT_BATCH_FORMATS = [...PAYMENT_FILE_FORMATS, "manual"] as const;
export type PaymentBatchFormat = (typeof PAYMENT_BATCH_FORMATS)[number];

export const PAYMENT_BATCH_FORMAT_LABELS: Record<PaymentBatchFormat, string> = {
  ...PAYMENT_FILE_FORMAT_LABELS,
  manual: "e-Transfers and cheques (no bank file)",
};

export const MANUAL_PAYMENT_METHODS = ["e_transfer", "cheque"] as const;
export type ManualPaymentMethod = (typeof MANUAL_PAYMENT_METHODS)[number];
export const MANUAL_PAYMENT_METHOD_LABELS: Record<ManualPaymentMethod, string> = { e_transfer: "e-Transfer", cheque: "Cheque" };

export function isPaymentFileFormat(value: unknown): value is PaymentFileFormat {
  return (PAYMENT_FILE_FORMATS as readonly unknown[]).includes(value);
}
export function isPaymentBatchFormat(value: unknown): value is PaymentBatchFormat {
  return (PAYMENT_BATCH_FORMATS as readonly unknown[]).includes(value);
}
export function isManualPaymentMethod(value: unknown): value is ManualPaymentMethod {
  return (MANUAL_PAYMENT_METHODS as readonly unknown[]).includes(value);
}

/** The reference a manual payment needs: a cheque number (digits) or an e-Transfer confirmation. Null when it's fine. */
export function manualReferenceProblem(method: string, reference: string | undefined): string | null {
  const value = String(reference ?? "").trim();
  if (!value) return method === "cheque" ? "Enter the cheque number." : "Enter the e-Transfer confirmation or reference.";
  if (value.length > 60) return "Keep the reference under 60 characters.";
  if (method === "cheque" && !/^\d{1,12}$/.test(value)) return "A cheque number is digits only.";
  return null;
}

export type CsvPayment = {
  payeeName: string;
  banking: Cpa005Banking;
  amountCents: number;
  reference: string;
  email?: string;
};

export const PAYMENT_CSV_COLUMNS = ["Payee name", "Institution", "Transit", "Account", "Amount", "Currency", "Payment date", "Reference", "Email"] as const;

function cell(value: string): string {
  // A cell a spreadsheet would read as a formula is prefixed with a quote.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function dollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function buildPaymentCsv(input: { currency: string; paymentDate: string; payments: readonly CsvPayment[] }): { content: string; totalCents: number } {
  if (!input.payments.length) throw new Error("Add at least one payment.");
  input.payments.forEach((payment) => {
    const problem = bankingIssues(payment.banking)[0];
    if (problem) throw new Error(`${payment.payeeName}: ${problem.message}`);
    if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) throw new Error(`${payment.payeeName}: the amount must be more than $0.`);
  });
  const rows = [PAYMENT_CSV_COLUMNS.join(",")];
  for (const payment of input.payments) {
    rows.push([
      cell(payment.payeeName.trim()),
      payment.banking.institution,
      payment.banking.transit,
      payment.banking.account,
      dollars(payment.amountCents),
      input.currency,
      input.paymentDate,
      cell(cpaText(payment.reference)),
      cell(payment.email?.trim() ?? ""),
    ].join(","));
  }
  return { content: `${rows.join("\r\n")}\r\n`, totalCents: input.payments.reduce((sum, payment) => sum + payment.amountCents, 0) };
}
