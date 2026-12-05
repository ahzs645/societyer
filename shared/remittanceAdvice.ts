/**
 * Remittance advice: what a payee is told when they are paid. Who paid, the
 * date, how (and the cheque number, e-Transfer confirmation or EFT trace),
 * the total, and each bill or claim item it covers with its number and
 * amount. Sent as an email with the same content as a PDF.
 *
 * Bank details never appear beyond the last few digits of the payee's own
 * account, which the payee already knows. An advice for a reimbursement
 * reads as a reimbursement of expenses: it never mentions payroll or pay.
 */
import type { BrandedReportData } from "./brandedReportTypes";

export const REMITTANCE_SETTINGS = ["auto", "ask", "never"] as const;
export type RemittanceSetting = (typeof REMITTANCE_SETTINGS)[number];
export const REMITTANCE_SETTING_LABEL: Record<RemittanceSetting, string> = {
  auto: "Send automatically",
  ask: "Ask each time",
  never: "Never send",
};
export const DEFAULT_REMITTANCE_SETTING: RemittanceSetting = "ask";

export function isRemittanceSetting(value: unknown): value is RemittanceSetting {
  return (REMITTANCE_SETTINGS as readonly unknown[]).includes(value);
}

/** The vendor's own choice, else the workspace default, else "ask". */
export function effectiveRemittanceSetting(vendorSetting: unknown, workspaceDefault: unknown): RemittanceSetting {
  if (isRemittanceSetting(vendorSetting)) return vendorSetting;
  if (isRemittanceSetting(workspaceDefault)) return workspaceDefault;
  return DEFAULT_REMITTANCE_SETTING;
}

const METHOD_LABEL: Record<string, string> = {
  eft: "Direct deposit (EFT)",
  e_transfer: "Interac e-Transfer",
  cheque: "Cheque",
  pre_authorized_debit: "Pre-authorized debit",
  card: "Card",
  cash: "Cash",
  other: "Payment",
};

export function remittanceMethodLabel(method: string): string {
  return METHOD_LABEL[method] ?? "Payment";
}

/** What the reference is called for each method. */
export function referenceLabel(method: string): string {
  if (method === "cheque") return "Cheque number";
  if (method === "e_transfer") return "e-Transfer confirmation";
  if (method === "eft") return "Trace number";
  return "Reference";
}

/** At most the last four digits of an account, as "ending 1234"; anything else is dropped. */
export function accountEnding(masked: unknown): string | undefined {
  const digits = String(masked ?? "").replace(/\D/g, "");
  if (!digits) return undefined;
  return digits.slice(-4);
}

export type RemittanceLine = { kind: "bill" | "claim_item" | "claim" | "payment"; label: string; number?: string; date?: string; amountCents: number };

export type RemittanceContent = {
  organizationName: string;
  payeeName: string;
  payeeKind: "vendor" | "claimant" | "payee";
  paymentDate: string;
  method: string;
  reference?: string;
  totalCents: number;
  currency: string;
  lines: RemittanceLine[];
  accountLastDigits?: string;
};

function money(cents: number, currency: string) {
  const amount = (Math.abs(cents) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? "-" : ""}$${amount}${currency && currency !== "CAD" ? ` ${currency}` : ""}`;
}

function longDate(date: string) {
  const parsed = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** The email: subject and plain text. */
export function remittanceEmail(content: RemittanceContent): { subject: string; text: string } {
  const reimbursement = content.payeeKind === "claimant";
  const what = reimbursement ? "reimbursement" : "payment";
  const subject = `${reimbursement ? "Reimbursement" : "Payment"} from ${content.organizationName}: ${money(content.totalCents, content.currency)}`;
  const how = `${remittanceMethodLabel(content.method)}${content.reference ? ` (${referenceLabel(content.method).toLowerCase()} ${content.reference})` : ""}${content.accountLastDigits ? `, to the account ending ${content.accountLastDigits}` : ""}`;
  const lines = [
    `Hello ${content.payeeName},`,
    "",
    `${content.organizationName} sent you a ${what} of ${money(content.totalCents, content.currency)} on ${longDate(content.paymentDate)} by ${how}.`,
    "",
    reimbursement ? "It reimburses:" : "It pays:",
    ...content.lines.map((line) => `- ${[line.number, line.label].filter(Boolean).join(" · ")}${line.date ? ` (${line.date})` : ""}: ${money(line.amountCents, content.currency)}`),
    "",
    `Total: ${money(content.totalCents, content.currency)}`,
    "",
    "The attached PDF has the same details. Please contact us if anything doesn't match your records.",
    "",
    "Thank you,",
    content.organizationName,
  ];
  return { subject, text: lines.join("\n") };
}

/** The PDF's content, laid out like the organization's other documents. */
export function remittanceReport(content: RemittanceContent): BrandedReportData {
  const reimbursement = content.payeeKind === "claimant";
  return {
    title: "Remittance advice",
    subtitle: `${content.organizationName} to ${content.payeeName}`,
    currency: content.currency,
    filterSummary: [
      `${reimbursement ? "Reimbursement" : "Payment"} date: ${longDate(content.paymentDate)}`,
      `Paid by: ${remittanceMethodLabel(content.method)}${content.reference ? ` · ${referenceLabel(content.method)} ${content.reference}` : ""}`,
      ...(content.accountLastDigits ? [`To the account ending ${content.accountLastDigits}`] : []),
      `Total: ${money(content.totalCents, content.currency)}`,
    ],
    blocks: [{
      kind: "table",
      section: {
        title: reimbursement ? "Expenses reimbursed" : "Bills paid",
        columns: [
          { key: "number", label: reimbursement ? "Item" : "Bill", width: 1 },
          { key: "label", label: "Description", width: 3 },
          { key: "date", label: "Date", width: 1 },
          { key: "amount", label: "Amount", width: 1, align: "right" },
        ],
        rows: [
          ...content.lines.map((line, index) => ({ key: `line-${index}`, cells: [line.number ?? "", line.label, line.date ?? "", money(line.amountCents, content.currency)] })),
          { key: "total", kind: "total" as const, cells: ["", "Total", "", money(content.totalCents, content.currency)] },
        ],
      },
    }],
  };
}
