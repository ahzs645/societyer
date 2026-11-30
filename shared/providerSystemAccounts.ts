/**
 * Accounting providers create some "system" accounts per document rather than
 * once: Wave adds a zero-balance "Accounts Payable" (subtype PAYABLE_BILLS) for
 * each vendor bill and a "Transfer Clearing" (TRANSFERS) for each transfer, so
 * a synced chart of accounts filled with hundreds of identical rows.
 *
 * The rule: within one provider connection, system accounts with the same
 * provider subtype, name, type and currency are one account. The first one
 * stored keeps its row; every other provider id is recorded on it as an alias
 * (`aliasExternalIds`), so later syncs and imports resolve those ids to the
 * same account instead of adding rows again. Ordinary accounts are never
 * merged, even when two share a name (two "Chequing" accounts are real).
 */

/** Provider subtypes that are created per document, not chosen by the bookkeeper. */
export const PROVIDER_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set([
  "PAYABLE_BILLS", // Wave: "System Payable Bill", one per vendor bill
  "TRANSFERS", // Wave: "System Transfer" clearing, one per transfer
  "RECEIVABLE_INVOICES", // Wave: "System Receivable Invoice", one per invoice
]);

export type SystemAccountFacts = {
  providerSubtype?: string | null;
  name: string;
  accountType: string;
  currency: string;
};

/** The merge key of a provider system account, or null for an ordinary account. */
export function systemAccountKey(account: SystemAccountFacts): string | null {
  const subtype = String(account.providerSubtype ?? "").trim().toUpperCase();
  if (!PROVIDER_SYSTEM_SUBTYPES.has(subtype)) return null;
  const name = account.name.trim().replace(/\s+/g, " ").toLowerCase();
  return [subtype, name, account.accountType.trim().toLowerCase(), account.currency.trim().toUpperCase()].join("|");
}
