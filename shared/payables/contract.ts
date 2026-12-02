/**
 * Payables connectors: the small contract an outside service implements so
 * Societyer can line up "what we owe people" (articles, shifts, invoices,
 * stipends) with "what actually left the bank".
 *
 * An adapter only TRANSLATES. It turns whatever the service hands over (a
 * file, an API page, a webhook body) into `PayableItem`s. Storage, dedup,
 * matching against bank lines and the review screen are Societyer's job and
 * are the same for every adapter. See docs/payables-connectors/design.md.
 *
 * Everything here is plain data and pure functions so an adapter runs the
 * same in the browser (file import), in a Convex action (scheduled pull) and
 * in the check script.
 */

/** Where the item stands in the outside service. */
export type PayableSourceStatus = "owed" | "paid" | "void";

export const PAYABLE_SOURCE_STATUSES: readonly PayableSourceStatus[] = ["owed", "paid", "void"];

/** One part of an item's amount, as the service explains it ("Tier 2", "Research bonus"). */
export type PayableItemPart = { label: string; amountCents: number };

/**
 * One thing owed to one payee. `externalId` is the service's own id for it and
 * is what makes re-imports idempotent: the same id updates the same row.
 */
export type PayableItem = {
  externalId: string;
  /** Stable id of the payee in the service (author id, worker id). Falls back to a normalised name. */
  payeeKey: string;
  payeeName: string;
  /** Where the service sends money (e-transfer address). Optional; used only for matching. */
  payeeEmail?: string;
  amountCents: number;
  currency: string;
  /** What it's for, in the service's words ("Article: Where's our winter?"). */
  description: string;
  /** A grouping the service uses (an issue, a pay period, a project). */
  group?: string;
  /** When it was earned / approved (YYYY-MM-DD). Used for the period and the matching window. */
  earnedOn?: string;
  status: PayableSourceStatus;
  /** When the service says it was paid (YYYY-MM-DD). */
  paidOn?: string;
  /** The bank or Interac reference the service recorded for its payment. The strongest match signal. */
  paymentReference?: string;
  /** The service's own payment / batch id, so items paid together stay together. */
  paymentGroupId?: string;
  parts?: PayableItemPart[];
};

/** Rows the adapter read but did not turn into items, with the reason in plain words. */
export type PayableSkippedRow = { ref: string; reason: string };

export type PayableParseResult = {
  items: PayableItem[];
  skipped: PayableSkippedRow[];
  /** Things a person should know before importing ("3 rows had no date"). */
  warnings: string[];
  /** The service's id for this whole export, when it has one (a payment batch id). */
  batchExternalId?: string;
};

/** How a source can deliver items. */
export type PayableDelivery =
  /** A person exports a file from the service and drops it in. Always available. */
  | "file"
  /** Societyer calls the service's API on a schedule with a token kept in the workspace vault. */
  | "pull"
  /** The service calls Societyer (a signed webhook). */
  | "push";

/** Settings a pull adapter needs besides the vault credential (base address, account id). */
export type PayablePullConfig = { baseUrl: string; settings: Record<string, string> };

/** What a pull adapter receives at run time. The credential comes from the workspace vault, never from the row. */
export type PayablePullRequest = {
  config: PayablePullConfig;
  credential: string;
  /** Only items changed since this instant (ISO), when the service supports it. */
  sinceISO?: string;
  fetch: (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
};

export type PayableSourceAdapter = {
  /** Stable id stored on the source row. Never rename. */
  id: string;
  label: string;
  /** One sentence for the "Add a source" picker. */
  summary: string;
  delivery: readonly PayableDelivery[];
  /** What to export from the service, shown next to the file picker. */
  fileHelp: string;
  /** File types the picker accepts, e.g. ".json,.csv". */
  accept: string;
  parseFile: (text: string, fileName: string) => PayableParseResult;
  /** Present only on adapters that can fetch by themselves. */
  pull?: (request: PayablePullRequest) => Promise<PayableParseResult>;
};

/* ------------------------------------------------------------ validation */

export const PAYABLE_ITEM_LIMITS = {
  externalId: 200,
  payeeKey: 200,
  payeeName: 120,
  payeeEmail: 254,
  description: 500,
  group: 120,
  paymentReference: 120,
  paymentGroupId: 200,
  partLabel: 120,
  parts: 20,
  /** Most items one import may carry. */
  perImport: 2000,
  /** $1,000,000: a guard against a cents/dollars mix-up, not a business rule. */
  maxAmountCents: 100_000_000,
} as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The first problem with an item, in plain words, or null when it can be stored. */
export function payableItemProblem(item: PayableItem): string | null {
  const label = item.externalId ? `Item ${item.externalId}` : "An item";
  if (!item.externalId?.trim() || item.externalId.length > PAYABLE_ITEM_LIMITS.externalId) return `${label} has no usable id.`;
  if (!item.payeeKey?.trim() || item.payeeKey.length > PAYABLE_ITEM_LIMITS.payeeKey) return `${label} has no payee.`;
  if (!item.payeeName?.trim() || item.payeeName.length > PAYABLE_ITEM_LIMITS.payeeName) return `${label} has no payee name, or it is too long.`;
  if (item.payeeEmail && item.payeeEmail.length > PAYABLE_ITEM_LIMITS.payeeEmail) return `${label} has an email address that is too long.`;
  if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0 || item.amountCents > PAYABLE_ITEM_LIMITS.maxAmountCents) return `${label} needs an amount above zero.`;
  if (!/^[A-Z]{3}$/.test(item.currency)) return `${label} has an unknown currency.`;
  if (item.description.length > PAYABLE_ITEM_LIMITS.description) return `${label} has a description that is too long.`;
  if (item.group && item.group.length > PAYABLE_ITEM_LIMITS.group) return `${label} has a group name that is too long.`;
  if (!PAYABLE_SOURCE_STATUSES.includes(item.status)) return `${label} has an unknown status.`;
  if (item.earnedOn && !DATE.test(item.earnedOn)) return `${label} has a date that isn't YYYY-MM-DD.`;
  if (item.paidOn && !DATE.test(item.paidOn)) return `${label} has a paid date that isn't YYYY-MM-DD.`;
  if (item.paymentReference && item.paymentReference.length > PAYABLE_ITEM_LIMITS.paymentReference) return `${label} has a payment reference that is too long.`;
  if (item.paymentGroupId && item.paymentGroupId.length > PAYABLE_ITEM_LIMITS.paymentGroupId) return `${label} has a payment id that is too long.`;
  if (item.parts) {
    if (item.parts.length > PAYABLE_ITEM_LIMITS.parts) return `${label} has too many parts.`;
    for (const part of item.parts) {
      if (!part.label.trim() || part.label.length > PAYABLE_ITEM_LIMITS.partLabel || !Number.isSafeInteger(part.amountCents)) return `${label} has a part without a label or amount.`;
    }
  }
  return null;
}

/** Collapses spaces and trims; the shape every adapter should hand over. */
export function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

/** A payee key from a name when the service has no id: lower case, letters and digits only. */
export function payeeKeyFromName(name: string): string {
  return `name:${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim()}`;
}

/** YYYY-MM-DD from an ISO timestamp, a date, or a few common written forms; undefined when unreadable. */
export function dateOnlyFrom(value: unknown): string | undefined {
  const text = cleanText(value);
  if (!text) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (slash) return `${slash[1]}-${slash[2].padStart(2, "0")}-${slash[3].padStart(2, "0")}`;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  const date = new Date(parsed);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Cents from "$1,234.50", "1234.5", "(12.00)" or a number of dollars; null when unreadable. */
export function centsFromDollars(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) : null;
  const raw = cleanText(value).replace(/[$,\s]|CAD|USD/gi, "");
  if (!raw) return null;
  const signed = /^\(.*\)$/.test(raw) ? `-${raw.slice(1, -1)}` : raw;
  if (!/^-?\d+(\.\d{0,2})?$/.test(signed)) return null;
  return Math.round(Number(signed) * 100);
}

/** A content fingerprint for change detection (not security): FNV-1a over the stable JSON. */
export function payableItemFingerprint(item: PayableItem): string {
  const stable = JSON.stringify([
    item.payeeKey, item.payeeName, item.payeeEmail ?? "", item.amountCents, item.currency, item.description, item.group ?? "",
    item.earnedOn ?? "", item.status, item.paidOn ?? "", item.paymentReference ?? "", item.paymentGroupId ?? "",
    (item.parts ?? []).map((part) => [part.label, part.amountCents]),
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < stable.length; i += 1) {
    hash ^= stable.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
