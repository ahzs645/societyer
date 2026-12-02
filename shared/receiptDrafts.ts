/**
 * Turning what was read from a receipt or bill into drafts people finish:
 * a bill draft (vendor, number, dates, one line for the total) and the note
 * that carries the taxes read (claims and bills keep their own tax fields;
 * the reading's GST/HST/PST are recorded on the reading and quoted here).
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import type { ReceiptValues } from "./receiptExtraction";
import type { ReceiptCategorySuggestion } from "./receiptSuggestions";
import { merchantSimilarity } from "./receiptMatching";

function money(cents: number, currency: string | undefined): string {
  const body = `$${(cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
  return currency && currency !== "CAD" ? `${body} ${currency}` : body;
}

/** "From the receipt: Subtotal $44.98, GST $2.25, PST $3.15." or "" when no amounts were read. */
export function receiptTaxNote(values: ReceiptValues | undefined, fallbackCurrency?: string): string {
  if (!values) return "";
  const currency = values.currency ?? fallbackCurrency;
  const parts = ([["subtotalCents", "Subtotal"], ["gstCents", "GST"], ["hstCents", "HST"], ["pstCents", "PST"]] as const)
    .filter(([key]) => values[key] !== undefined)
    .map(([key, label]) => `${label} ${money(values[key]!, currency)}`);
  return parts.length ? `From the receipt: ${parts.join(", ")}.` : "";
}

export type DraftVendor = { _id: string; name: string; defaultAccountId?: string };

export type BillDraft = {
  vendorId?: string;
  billNumber?: string;
  billDate: string;
  currency?: string;
  lines: Array<{ key: string; amountCents: number; accountId?: string; memo?: string }>;
  notes?: string;
};

/**
 * A bill draft from a reading: the vendor when one on file has the same name,
 * the vendor's default account or else the suggested one (only expense or
 * asset accounts a bill line may use), one line for the total, and the taxes
 * in the notes. Anything not read stays empty for the person to fill in.
 */
export function billDraftFromReading(
  values: ReceiptValues,
  suggestion: ReceiptCategorySuggestion | null,
  vendors: readonly DraftVendor[],
  lineAccountIds: ReadonlySet<string>,
  today: string,
): BillDraft {
  const vendor = values.vendor
    ? vendors
        .map((row) => ({ row, similarity: merchantSimilarity(values.vendor, row.name) }))
        .filter((entry) => entry.similarity >= 0.99)
        .sort((a, b) => Math.abs(a.row.name.length - values.vendor!.length) - Math.abs(b.row.name.length - values.vendor!.length))[0]?.row
    : undefined;
  const accountId = [vendor?.defaultAccountId, suggestion?.accountingAccountId].find((id): id is string => Boolean(id && lineAccountIds.has(id)));
  const note = receiptTaxNote(values);
  return {
    ...(vendor ? { vendorId: vendor._id } : {}),
    ...(values.invoiceNumber ? { billNumber: values.invoiceNumber.slice(0, 60) } : {}),
    billDate: values.date ?? today,
    ...(values.currency ? { currency: values.currency } : {}),
    lines: values.totalCents && values.totalCents > 0
      ? [{ key: "read-1", amountCents: values.totalCents, ...(accountId ? { accountId } : {}), memo: values.vendor && !vendor ? `Total from ${values.vendor}` : "Total from the bill" }]
      : [],
    ...(note || (values.vendor && !vendor) ? { notes: [values.vendor && !vendor ? `Vendor on the bill: ${values.vendor}.` : "", note].filter(Boolean).join(" ") } : {}),
  };
}
