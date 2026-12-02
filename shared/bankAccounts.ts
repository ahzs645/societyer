/**
 * Money accounts (bank, credit card, payment processor, cash) as the Accounts
 * page shows them: where each one's transactions come from, whether anything
 * keeps it up to date, its current balance, and the chart-of-accounts code a
 * new account gets. Shared by the portable handlers and the Accounts screen.
 *
 * A money account is a `financialAccounts` row of type Bank or Credit. It is
 * its own ledger account when it has a chart code; an account without one can
 * be linked to another ledger account instead (bankAccountProfiles.ledgerAccountId).
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */

export type BankAccountKind = "bank" | "credit" | "payments" | "cash";
/**
 * Where an account's lines come from: a Wave connection, the demo feed, a CSV
 * file, another provider's import (a Vancity statement download, say), or
 * typed in by hand.
 */
export type BankAccountSource = "wave" | "demo" | "csv" | "import" | "manual";
/**
 * Whether anything keeps the account up to date. `live`: a connection that
 * can fetch new lines (Wave's public API, the demo feed). `snapshot`: a copy
 * taken once (a browser-backed Wave pull, a bank download, a CSV file) that
 * nothing refreshes until someone imports again. `none`: entered by hand.
 */
export type BankAccountFeed = "live" | "snapshot" | "none";
export type BankAccountStatus = "connected" | "imported" | "manual" | "needs_attention" | "disconnected";
/** Tabs split by what the account is. Where it came from is a column and a filter, not a tab. */
export type BankAccountTab = "all" | "bank" | "credit" | "payments";

export const BANK_ACCOUNT_TABS: ReadonlyArray<{ id: BankAccountTab; label: string }> = [
  { id: "all", label: "All" },
  { id: "bank", label: "Bank and cash" },
  { id: "credit", label: "Credit cards" },
  { id: "payments", label: "Payments" },
];

export const BANK_ACCOUNT_KIND_LABELS: Record<BankAccountKind, string> = {
  bank: "Bank account",
  credit: "Credit card",
  payments: "Payment processor",
  cash: "Cash",
};

export const BANK_ACCOUNT_SOURCE_LABELS: Record<Exclude<BankAccountSource, "import">, string> = {
  wave: "Wave",
  demo: "Demo feed",
  csv: "CSV file",
  manual: "Added by hand",
};

export const BANK_ACCOUNT_STATUS_LABELS: Record<BankAccountStatus, string> = {
  connected: "Connected",
  imported: "Imported",
  manual: "Manual",
  needs_attention: "Needs attention",
  disconnected: "Disconnected",
};

const PROVIDER_NAMES: Record<string, string> = { wave: "Wave", vancity: "Vancity", quickbooks: "QuickBooks", xero: "Xero", td: "TD", rbc: "RBC", bmo: "BMO", cibc: "CIBC" };

/** A provider's display name ("vancity" → "Vancity"). */
export function providerDisplayName(provider: string | null | undefined): string {
  const value = String(provider ?? "").trim();
  if (!value) return "Import";
  return PROVIDER_NAMES[value.toLowerCase()] ?? value.charAt(0).toUpperCase() + value.slice(1);
}

/** The Source column: "Wave", "Vancity", "CSV file", "Added by hand". */
export function bankAccountSourceLabel(source: BankAccountSource, provider?: string | null): string {
  return source === "import" ? providerDisplayName(provider) : BANK_ACCOUNT_SOURCE_LABELS[source];
}

type AccountLike = { accountType?: string | null; subtype?: string | null; name?: string | null; sourceSystem?: string | null };

const PAYMENT_PROCESSOR = /\b(stripe|square|paypal|donorloop|canadahelps|zeffy|tapline|helcim|moneris)\b/i;

export function isMoneyAccount(account: Pick<AccountLike, "accountType">): boolean {
  const type = String(account.accountType ?? "").toLowerCase();
  return type === "bank" || type === "credit" || type === "cash";
}

export function bankAccountKind(account: AccountLike): BankAccountKind {
  const type = String(account.accountType ?? "").toLowerCase();
  const subtype = String(account.subtype ?? "").toLowerCase();
  if (type === "credit") return "credit";
  if (subtype === "payments" || subtype === "payment_processor" || PAYMENT_PROCESSOR.test(String(account.name ?? ""))) return "payments";
  if (type === "cash" || subtype === "cash" || subtype === "petty_cash") return "cash";
  return "bank";
}

/**
 * Where an account's lines come from. An account added by hand stays manual
 * even when lines are later imported into it; otherwise a Wave connection
 * means Wave, the demo feed means demo, CSV-imported lines (or a csv source)
 * mean CSV, and any other provider connection (a Vancity download) is that
 * provider's import.
 */
export function bankAccountSource(input: {
  profileOrigin?: string | null;
  connectionProvider?: string | null;
  sourceSystem?: string | null;
  hasCsvLines?: boolean;
}): BankAccountSource {
  const provider = String(input.connectionProvider ?? "").trim().toLowerCase();
  if (input.profileOrigin === "manual" || provider === "manual" || provider === "societyer") return "manual";
  if (provider === "wave" || input.sourceSystem === "wave") return "wave";
  if (provider === "demo") return "demo";
  if (input.sourceSystem === "csv" || input.hasCsvLines) return "csv";
  if (provider) return "import";
  return "manual";
}

/**
 * Whether a connection keeps its accounts up to date. Only Wave's public API
 * and the demo feed fetch new lines; a browser-backed Wave pull, a bank
 * download or a CSV file is a copy taken once.
 */
export function bankAccountFeed(input: { source: BankAccountSource; connectionSyncMode?: string | null; connectionAccountLabel?: string | null }): BankAccountFeed {
  if (input.source === "manual") return "none";
  if (input.source === "demo") return "live";
  if (input.source === "wave") {
    const browser = input.connectionSyncMode === "browser" || /wave browser/i.test(String(input.connectionAccountLabel ?? ""));
    return browser ? "snapshot" : "live";
  }
  return "snapshot";
}

export type BankAccountHealth = { status: BankAccountStatus; label: string; reasons: string[]; note: string };

/**
 * The Status column, told truthfully. A live connection reads Connected (or
 * Needs attention when its last sync failed, Disconnected once turned off).
 * An imported copy reads Imported, since nothing refreshes it. An account
 * typed in by hand reads Manual. Neither of those is a problem. Any account
 * whose reconciled statements no longer balance needs attention.
 */
export function bankAccountHealth(input: {
  source: BankAccountSource;
  feed?: BankAccountFeed;
  connectionStatus?: string | null;
  connectionError?: string | null;
  outOfBalanceCount?: number;
}): BankAccountHealth {
  const feed = input.feed ?? bankAccountFeed({ source: input.source });
  const reasons: string[] = [];
  let status: BankAccountStatus;
  let note: string;
  if (feed === "live") {
    if (input.connectionStatus === "connected") {
      status = "connected";
      note = input.source === "wave"
        ? "Wave refreshes account balances and invoice data. Import a statement to add bank transactions."
        : "New transactions come in each time the connection syncs.";
    } else if (input.connectionStatus === "error") {
      status = "needs_attention";
      note = "The connection's last sync failed.";
      reasons.push(input.connectionError ? `The last sync failed: ${input.connectionError}` : "The last sync failed.");
    } else {
      status = "disconnected";
      note = "The connection is turned off, so no new transactions arrive until you reconnect.";
    }
  } else if (feed === "snapshot") {
    status = "imported";
    note = "A copy taken once. Nothing updates it on its own; import again to bring in newer transactions.";
  } else {
    status = "manual";
    note = "Kept up to date by hand or by importing statements.";
  }
  if (input.outOfBalanceCount) {
    status = "needs_attention";
    reasons.push(`${input.outOfBalanceCount} reconciled statement${input.outOfBalanceCount === 1 ? " no longer balances" : "s no longer balance"}.`);
  }
  return { status, label: BANK_ACCOUNT_STATUS_LABELS[status], reasons, note };
}

export function bankAccountMatchesTab(row: { kind: BankAccountKind }, tab: BankAccountTab): boolean {
  switch (tab) {
    case "all": return true;
    case "bank": return row.kind === "bank" || row.kind === "cash";
    case "credit": return row.kind === "credit";
    case "payments": return row.kind === "payments";
  }
}

/** Why two money accounts can't be merged, or null when they can. */
export function bankAccountMergeError(
  source: { _id: string; name: string; accountType?: string | null; subtype?: string | null; currency?: string | null; mergedIntoAccountId?: string | null },
  target: { _id: string; name: string; accountType?: string | null; subtype?: string | null; currency?: string | null; mergedIntoAccountId?: string | null },
): string | null {
  if (String(source._id) === String(target._id)) return "Choose a different account to merge into.";
  if (!isMoneyAccount(source) || !isMoneyAccount(target)) return "Only bank, credit card and cash accounts can be merged here.";
  if (source.mergedIntoAccountId) return `${source.name} was already merged into another account.`;
  if (target.mergedIntoAccountId) return `${target.name} was merged into another account. Merge into that one instead.`;
  const sourceKind = bankAccountKind(source);
  const targetKind = bankAccountKind(target);
  // A credit card owes money and a bank account holds it: merging them would net a debt against cash.
  const family = (kind: BankAccountKind) => (kind === "credit" ? "credit" : "money");
  if (family(sourceKind) !== family(targetKind)) {
    return `${source.name} is a ${BANK_ACCOUNT_KIND_LABELS[sourceKind].toLowerCase()} and ${target.name} is a ${BANK_ACCOUNT_KIND_LABELS[targetKind].toLowerCase()}. Only the same kind of account can be merged.`;
  }
  if ((source.currency ?? "CAD").toUpperCase() !== (target.currency ?? "CAD").toUpperCase()) {
    return `${source.name} is in ${(source.currency ?? "CAD").toUpperCase()} and ${target.name} is in ${(target.currency ?? "CAD").toUpperCase()}. Accounts in different currencies can't be merged.`;
  }
  return null;
}

/**
 * The chart code for a new money account: the first free code counting by 10
 * in its range (bank and cash 1000–1090, payment processors 1050–1090 first,
 * credit cards 2110–2190), then any free code in the range.
 */
export function nextLedgerCode(existingCodes: Iterable<string | null | undefined>, kind: BankAccountKind): string {
  const used = new Set([...existingCodes].filter(Boolean).map(String));
  const [from, to, preferred] =
    kind === "credit" ? [2110, 2199, 2110] : kind === "payments" ? [1000, 1099, 1050] : [1000, 1099, 1000];
  for (let code = preferred; code <= to; code += 10) if (!used.has(String(code))) return String(code);
  for (let code = from; code <= to; code += 10) if (!used.has(String(code))) return String(code);
  for (let code = from; code <= to; code += 1) if (!used.has(String(code))) return String(code);
  throw new Error("Every chart code in this range is in use. Link the account to an existing ledger account instead.");
}

/**
 * Current balance. With an opening balance recorded on the account's profile,
 * it is the opening balance plus every line on or after the opening date;
 * otherwise the synced or imported balance stored on the account.
 */
export function bankAccountBalanceCents(
  account: { balanceCents?: number | null },
  profile: { openingBalanceCents?: number | null; openingDate?: string | null } | null | undefined,
  lines: ReadonlyArray<{ date: string; amountCents: number }>,
): number {
  if (profile && typeof profile.openingBalanceCents === "number") {
    const from = profile.openingDate ?? "";
    return profile.openingBalanceCents + lines.filter((line) => line.date >= from).reduce((sum, line) => sum + line.amountCents, 0);
  }
  return Math.round(account.balanceCents ?? 0);
}

/** Problems with a new manual account. */
export function validateNewBankAccount(input: { name?: string; kind?: string; openingBalanceCents?: number; openingDate?: string; lastFour?: string }): string[] {
  const errors: string[] = [];
  if (!String(input.name ?? "").trim()) errors.push("Name the account.");
  if (!["bank", "credit", "payments", "cash"].includes(String(input.kind))) errors.push("Choose the account type.");
  if (typeof input.openingBalanceCents !== "number" || !Number.isSafeInteger(input.openingBalanceCents)) errors.push("Enter the opening balance.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.openingDate ?? ""))) errors.push("Enter the opening balance date.");
  if (input.lastFour && !/^\d{4}$/.test(input.lastFour)) errors.push("Enter the last four digits of the account number.");
  return errors;
}
