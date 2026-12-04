/**
 * Server-side CSV pages for an auditor: the books change log and the general
 * audit (activity) log. Each export call reads one bounded page and returns
 * it as CSV text; the caller keeps calling with the cursor until the export
 * is done and joins the pages, so every matching row is exported, not only
 * what a screen loaded. Pure and dependency-free.
 */

/** A spreadsheet-safe CSV cell: formula-looking text is defused, quotes doubled. */
export function auditCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = String.fromCharCode(0x200c) + text;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditCsvLines(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return rows.map((row) => row.map(auditCsvCell).join(",")).join("\n") + (rows.length ? "\n" : "");
}

/** Rows read per export call, and the most pages one export may take before asking for a narrower range. */
export const AUDIT_EXPORT_PAGE_SIZE = 250;
export const AUDIT_EXPORT_MAX_PAGES = 400;
export const AUDIT_LIST_PAGE_SIZE = 50;

/** "2026-01-01" → the first instant of that day; a full ISO value passes through. */
export function rangeStartISO(date: string | undefined | null): string | undefined {
  const text = String(date ?? "").trim();
  if (!text) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00.000Z` : text;
}

/** "2026-12-31" → the last instant of that day. */
export function rangeEndISO(date: string | undefined | null): string | undefined {
  const text = String(date ?? "").trim();
  if (!text) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T23:59:59.999Z` : text;
}

export function assertDateFilter(value: string | undefined | null, label: string) {
  if (value === undefined || value === null || value === "") return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw new Error(`${label} must be a date (YYYY-MM-DD).`);
}

/* ------------------------------------------------------- books change log */

/** What kind of record a change log row is about, in plain words. */
export const LEDGER_RECORD_LABELS: Readonly<Record<string, string>> = {
  journalEntries: "Journal entry",
  financialTransactions: "Bank transaction",
  financialAccounts: "Account",
  accountingFiscalPeriods: "Fiscal period",
  booksSettings: "Books settings",
  adjustingEntries: "Adjusting entry",
  yearEndCloses: "Year-end close",
  booksImports: "Books import",
  bills: "Bill",
  invoices: "Invoice",
};

export function ledgerRecordLabel(table: string | null | undefined): string {
  return LEDGER_RECORD_LABELS[String(table ?? "")] ?? "Record";
}

export const LEDGER_CHANGE_CSV_HEADER = [
  "changed_at", "changed_by", "record_type", "record", "record_id", "business_record", "action", "reason", "summary",
  "changed_fields", "ledger_dates", "after_close", "closed_or_reported", "before", "after",
] as const;

export type LedgerChangeCsvRow = {
  atISO: string;
  actorName: string;
  recordTable: string;
  recordLabel?: string | null;
  recordId: string;
  subjectTable?: string | null;
  subjectId?: string | null;
  action: string;
  reason?: string | null;
  summary: string;
  changedFields?: readonly string[] | null;
  ledgerDates?: readonly string[] | null;
  afterClose?: boolean | null;
  closedContext?: readonly string[] | null;
  /** The stored JSON snapshots, as stored (already size-capped). */
  before?: string | null;
  after?: string | null;
};

export function ledgerChangeCsvRow(row: LedgerChangeCsvRow): unknown[] {
  return [
    row.atISO,
    row.actorName,
    ledgerRecordLabel(row.recordTable),
    row.recordLabel ?? "",
    row.recordId,
    row.subjectTable ? `${ledgerRecordLabel(row.subjectTable)} ${row.subjectId ?? ""}`.trim() : "",
    row.action,
    row.reason ?? "",
    row.summary,
    (row.changedFields ?? []).join("; "),
    (row.ledgerDates ?? []).join("; "),
    row.afterClose ? "yes" : "no",
    (row.closedContext ?? []).join("; "),
    row.before ?? "",
    row.after ?? "",
  ];
}

/* ------------------------------------------------------- general audit log */

export const ACTIVITY_CSV_HEADER = [
  "timestamp", "actor", "actor_user_id", "real_person_using_act_as", "channel", "record_type", "record_id", "action", "summary", "previous_role", "new_role",
] as const;

export type ActivityCsvRow = {
  createdAtISO: string;
  actor: string;
  actorUserId?: string | null;
  realActorName?: string | null;
  via?: string | null;
  entityType: string;
  subjectId?: string | null;
  entityId?: string | null;
  action: string;
  summary: string;
  previousRole?: string | null;
  newRole?: string | null;
};

export const ACTIVITY_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  app: "App",
  api_token: "API token",
  ai_connector: "AI connector",
  automation: "Automation",
};

export function activityChannelLabel(via: string | null | undefined): string {
  if (!via) return "Not recorded";
  return ACTIVITY_CHANNEL_LABELS[via] ?? via;
}

export function activityCsvRow(row: ActivityCsvRow): unknown[] {
  return [
    row.createdAtISO,
    row.actor,
    row.actorUserId ?? "",
    row.realActorName ?? "",
    activityChannelLabel(row.via),
    row.entityType,
    row.subjectId ?? row.entityId ?? "",
    row.action,
    row.summary,
    row.previousRole ?? "",
    row.newRole ?? "",
  ];
}
