/**
 * The one rule for every ledger-account picker in finance: an account
 * archived in the chart of accounts (`archivedAtISO`) is not offered for new
 * choices, but a record that already uses it still shows it, chosen and
 * named, so nothing on an existing bill, line or rule turns blank or reads
 * "Removed account". Reports and labels keep every account.
 *
 * Use `pickableAccounts(accounts, chosenIds)` for a picker's options and
 * `accountChoiceLabel` for its label; `usePickableAccounts` wraps the first
 * for React (src/features/financials/usePickableAccounts.ts). Server lists
 * that feed pickers carry `archivedAtISO` so the rule can be applied.
 */

export type ArchivableAccount = {
  _id: string;
  /** Set when the account was archived in the chart of accounts. */
  archivedAtISO?: string | null;
  /** Some lists carry a flag instead (bank account profiles). */
  archived?: boolean | null;
};

export function isArchivedAccount(account: Pick<ArchivableAccount, "archivedAtISO" | "archived"> | null | undefined): boolean {
  return Boolean(account && (account.archivedAtISO || account.archived === true));
}

type ChosenIds = string | null | undefined | Iterable<string | null | undefined>;

function chosenSet(chosen: ChosenIds): Set<string> {
  if (chosen == null) return new Set();
  if (typeof chosen === "string") return new Set(chosen ? [chosen] : []);
  const out = new Set<string>();
  for (const id of chosen) if (id) out.add(String(id));
  return out;
}

/**
 * The accounts a picker offers: every account not archived, plus any
 * archived account the record already uses (`chosen`), in the list's order.
 */
export function pickableAccounts<T extends ArchivableAccount>(accounts: readonly T[], chosen?: ChosenIds): T[] {
  const keep = chosenSet(chosen);
  return accounts.filter((account) => !isArchivedAccount(account) || keep.has(String(account._id)));
}

/** "5300 Rent", with "(archived)" after an archived account still in use. */
export function accountChoiceLabel(account: ArchivableAccount & { name?: string | null; code?: string | null }, label?: string): string {
  const base = label ?? `${account.code ? `${account.code} ` : ""}${account.name ?? ""}`.trim();
  return isArchivedAccount(account) ? `${base} (archived)` : base;
}

/**
 * For a "+ New account" form: an existing account with the same name
 * (ignoring case and spaces). An archived one is reported as archived, so the
 * person restores it in the chart of accounts instead of making a twin.
 */
export function sameNamedAccount<T extends ArchivableAccount & { name?: string | null }>(accounts: readonly T[], name: string): { account: T; archived: boolean } | null {
  const wanted = name.trim().replace(/\s+/g, " ").toLowerCase();
  if (!wanted) return null;
  const match = accounts.find((account) => String(account.name ?? "").trim().replace(/\s+/g, " ").toLowerCase() === wanted);
  return match ? { account: match, archived: isArchivedAccount(match) } : null;
}
