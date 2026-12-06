/**
 * PORTABLE FUNCTIONS: where a record came from, and what it links to.
 *
 * sourceRecords: the provenance rows (`sourceEvidence`) for one record, for
 *   the "Source record" panel: the system it came from (Wave, Vancity…), its
 *   id there, the source document, review status and the raw payload. Gated
 *   by the target record's own read rule (finance read for bills, vendors,
 *   bank lines and pay runs; employee read for employees; document access
 *   for documents). Restricted excerpts are withheld unless the reader may
 *   open payroll records (shared/functions/payrollRecordAccess.ts), and a
 *   source document is named only when the reader may open it.
 * transactionLinks: what a bank line is matched to (a bill, a pay run or an
 *   employee), named for the transaction panel. Finance read.
 * documentLinks: what a document is attached to: the bank lines it is the
 *   receipt for (finance read) and, for a pay stub, its pay statement's pay
 *   run and employee. Opening a pay stub at all needs payroll access.
 */

import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { documentAccessPredicate, requireDocumentAccess } from "./documents";
import { principalHasPermission, requirePermissionPortable, type Permission } from "./permissions";
import { canReadPayrollRecordsAs, sourceEvidenceForReader } from "./payrollRecordAccess";

/** At most this many provenance rows per record; imports write one or two. */
const SOURCE_RECORD_LIMIT = 50;
/** A receipt is attached to a handful of bank lines at most. */
const RECEIPT_LINK_LIMIT = 25;

/** Each table the panel can show, and the read permission(s) its records need. "document" uses document access. */
const SOURCE_TARGETS: Record<string, readonly Permission[] | "document"> = {
  bills: ["financials:read"],
  accountingCounterparties: ["financials:read"],
  financialTransactions: ["financials:read"],
  financialAccounts: ["financials:read"],
  financialConnections: ["financials:read"],
  journalEntries: ["financials:read"],
  payRuns: ["financials:read"],
  payStatements: ["financials:read", "employees:read"],
  employees: ["employees:read"],
  documents: "document",
};

export const SOURCE_RECORD_TABLES = Object.keys(SOURCE_TARGETS);

type EvidenceRow = PortableDoc & {
  societyId: string;
  sourceDocumentId?: string;
  externalSystem: string;
  externalId?: string;
  sourceTitle: string;
  sourceDate?: string;
  evidenceKind: string;
  targetTable?: string;
  targetId?: string;
  sensitivity: string;
  accessLevel: string;
  summary: string;
  excerpt?: string;
  excerptWithheld?: boolean;
  status: string;
  notes?: string;
  createdAtISO: string;
};

type DocumentRow = PortableDoc & { societyId: string; title?: string; fileName?: string };
type TransactionRow = PortableDoc & {
  societyId: string;
  date: string;
  description: string;
  counterparty?: string;
  amountCents: number;
  method?: string;
  matchedKind?: string;
  matchedId?: string;
  receiptDocumentId?: string;
};
type BillRow = PortableDoc & { societyId: string; vendorName?: string; billNumber?: string; billDate: string; provider?: string; journalEntryId?: string };
type PayRunRow = PortableDoc & { societyId: string; periodStart: string; periodEnd: string; payDate: string; netCents: number; providerName?: string };
type EmployeeRow = PortableDoc & { societyId: string; firstName: string; lastName: string };
type PayStatementRow = PortableDoc & {
  societyId: string;
  payRunId?: string;
  employeeId?: string;
  provider: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  statement: { employee: { name: string }; totals: { netCents: number } };
};

export type SourceRecordView = {
  _id: string;
  externalSystem: string;
  externalId?: string;
  sourceTitle: string;
  sourceDate?: string;
  evidenceKind: string;
  status: string;
  summary: string;
  sensitivity: string;
  /** The raw source payload as imported (usually JSON). Absent when withheld. */
  excerpt?: string;
  /** Restricted payload the reader may not open (payroll records need payroll access). */
  excerptWithheld: boolean;
  notes?: string;
  createdAtISO: string;
  /** The source document, when the reader may open it. */
  sourceDocument: { _id: string; title: string } | null;
  /** A source document exists but the reader may not open it. */
  sourceDocumentWithheld: boolean;
};

export type MatchedRecordLink =
  | { kind: "bill"; id: string; label: string; date: string; imported: boolean }
  | { kind: "payRun"; id: string; label: string; date: string }
  | { kind: "employee"; id: string; label: string };

export type ReceiptTransactionLink = { _id: string; date: string; payee: string; amountCents: number; method?: string };
export type PayStubLink = {
  _id: string;
  provider: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  netCents: number;
  payRun: { _id: string; label: string } | null;
  employee: { _id: string; name: string } | null;
};

function documentTitle(document: DocumentRow) {
  return String(document.title ?? document.fileName ?? "Document");
}

function employeeName(employee: EmployeeRow) {
  return `${employee.firstName} ${employee.lastName}`.trim();
}

function payRunLabel(run: PayRunRow) {
  return `Pay run ${run.periodStart} to ${run.periodEnd}, paid ${run.payDate}`;
}

/** The target exists in this workspace and the reader may read it; returns the reader's membership. */
async function requireTargetRead(ctx: PortableQueryCtx, societyId: string, targetTable: string, targetId: string) {
  const rule = SOURCE_TARGETS[targetTable];
  if (!rule) throw new Error("Source records aren't kept for that kind of record.");
  if (rule === "document") {
    const document = await requireDocumentAccess(ctx, targetId);
    if (String(document.societyId) !== societyId) throw new Error("documents not found.");
    return requireSocietyMembership(ctx, societyId);
  }
  let user = await requireSocietyMembership(ctx, societyId);
  for (const permission of rule) user = await requirePermissionPortable(ctx, societyId, permission);
  await getOwned(ctx, targetTable, targetId, societyId);
  return user;
}

/** Where one record came from: its provenance rows, newest first, shaped for the reader. */
export async function sourceRecordsPortable(
  ctx: PortableQueryCtx,
  { societyId, targetTable, targetId }: { societyId: string; targetTable: string; targetId: string },
): Promise<SourceRecordView[]> {
  const user = await requireTargetRead(ctx, societyId, targetTable, targetId);
  const rows = (await ctx.db
    .query<EvidenceRow>("sourceEvidence")
    .withIndex("by_target", (q) => q.eq("targetTable", targetTable).eq("targetId", targetId))
    .take(SOURCE_RECORD_LIMIT + 1))
    .filter((row) => String(row.societyId) === societyId);
  if (rows.length > SOURCE_RECORD_LIMIT) rows.length = SOURCE_RECORD_LIMIT;
  const payrollRecords = canReadPayrollRecordsAs(ctx, user);
  const opens = await documentAccessPredicate(ctx, societyId);
  const documentIds = [...new Set(rows.map((row) => row.sourceDocumentId).filter((id): id is string => Boolean(id)))];
  const documents = new Map<string, DocumentRow | null>();
  for (const id of documentIds) {
    const document = await ctx.db.get<DocumentRow>(id, "documents");
    documents.set(id, document && String(document.societyId) === societyId && opens(document) ? document : null);
  }
  return rows
    .map((raw) => {
      const row = sourceEvidenceForReader(raw, payrollRecords);
      const document = row.sourceDocumentId ? documents.get(row.sourceDocumentId) ?? null : null;
      return {
        _id: String(row._id),
        externalSystem: row.externalSystem,
        ...(row.externalId ? { externalId: row.externalId } : {}),
        sourceTitle: row.sourceTitle,
        ...(row.sourceDate ? { sourceDate: row.sourceDate } : {}),
        evidenceKind: row.evidenceKind,
        status: row.status,
        summary: row.summary,
        sensitivity: row.sensitivity,
        ...(row.excerpt !== undefined ? { excerpt: row.excerpt } : {}),
        excerptWithheld: row.excerptWithheld === true,
        ...(row.notes ? { notes: row.notes } : {}),
        createdAtISO: row.createdAtISO,
        sourceDocument: document ? { _id: String(document._id), title: documentTitle(document) } : null,
        sourceDocumentWithheld: Boolean(row.sourceDocumentId && !document),
      };
    })
    .sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO));
}

/** What a bank line is matched to, named: a bill, a pay run or (for older manual matches) an employee. */
export async function transactionLinksPortable(ctx: PortableQueryCtx, { id }: { id: string }): Promise<{ matched: MatchedRecordLink | null }> {
  const txn = await ctx.db.get<TransactionRow>(id, "financialTransactions");
  if (!txn || typeof txn.societyId !== "string") throw new Error("financialTransactions not found.");
  const user = await requirePermissionPortable(ctx, txn.societyId, "financials:read");
  const matchedId = txn.matchedId ? String(txn.matchedId) : "";
  if (!matchedId) return { matched: null };
  if (txn.matchedKind === "bill") {
    const bill = await ctx.db.get<BillRow>(matchedId, "bills");
    if (!bill || bill.societyId !== txn.societyId) return { matched: null };
    const label = [bill.vendorName ?? "Bill", bill.billNumber].filter(Boolean).join(" · ");
    return { matched: { kind: "bill", id: String(bill._id), label, date: bill.billDate, imported: Boolean(bill.provider) && !bill.journalEntryId } };
  }
  if (txn.matchedKind === "payroll") {
    // Payroll matches name a pay run; older manual matches named an employee.
    const run = await ctx.db.get<PayRunRow>(matchedId, "payRuns");
    if (run && run.societyId === txn.societyId) return { matched: { kind: "payRun", id: String(run._id), label: payRunLabel(run), date: run.payDate } };
    if (!principalHasPermission(ctx, user, "employees:read")) return { matched: null };
    const employee = await ctx.db.get<EmployeeRow>(matchedId, "employees");
    if (employee && employee.societyId === txn.societyId) return { matched: { kind: "employee", id: String(employee._id), label: employeeName(employee) } };
  }
  return { matched: null };
}

/** What a document is attached to: bank lines it is the receipt for, and the pay statement a pay stub belongs to. */
export async function documentLinksPortable(
  ctx: PortableQueryCtx,
  { id }: { id: string },
): Promise<{ transactions: ReceiptTransactionLink[]; moreTransactions: boolean; payStubs: PayStubLink[] }> {
  // Payroll documents (pay stubs) are refused here unless the reader has payroll access.
  const document = await requireDocumentAccess(ctx, id);
  const societyId = String(document.societyId);
  const user = await requireSocietyMembership(ctx, societyId);
  const finance = principalHasPermission(ctx, user, "financials:read");
  const employees = principalHasPermission(ctx, user, "employees:read");

  let transactions: ReceiptTransactionLink[] = [];
  let moreTransactions = false;
  if (finance) {
    const rows = (await ctx.db
      .query<TransactionRow>("financialTransactions")
      .withIndex("by_receipt_document", (q) => q.eq("receiptDocumentId", id))
      .take(RECEIPT_LINK_LIMIT + 1))
      .filter((row) => row.societyId === societyId);
    moreTransactions = rows.length > RECEIPT_LINK_LIMIT;
    transactions = rows
      .slice(0, RECEIPT_LINK_LIMIT)
      .map((row) => ({ _id: String(row._id), date: row.date, payee: row.counterparty || row.description, amountCents: row.amountCents, ...(row.method ? { method: row.method } : {}) }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  const payStubs: PayStubLink[] = [];
  if (finance && employees) {
    const statements = (await ctx.db
      .query<PayStatementRow>("payStatements")
      .withIndex("by_original_document", (q) => q.eq("originalDocumentId", id))
      .take(RECEIPT_LINK_LIMIT))
      .filter((row) => row.societyId === societyId);
    for (const statement of statements) {
      const run = statement.payRunId ? await ctx.db.get<PayRunRow>(statement.payRunId, "payRuns") : null;
      const employee = statement.employeeId ? await ctx.db.get<EmployeeRow>(statement.employeeId, "employees") : null;
      payStubs.push({
        _id: String(statement._id),
        provider: statement.provider,
        periodStart: statement.periodStart,
        periodEnd: statement.periodEnd,
        payDate: statement.payDate,
        netCents: statement.statement.totals.netCents,
        payRun: run && run.societyId === societyId ? { _id: String(run._id), label: payRunLabel(run) } : null,
        employee: employee && employee.societyId === societyId ? { _id: String(employee._id), name: employeeName(employee) } : null,
      });
    }
  }
  return { transactions, moreTransactions, payStubs };
}

/* ------------------------------------------------------------ imported data */

/** Records a finance import can create; a source counts as a finance import when it fed one of these. */
const FINANCE_IMPORT_TABLES = new Set(["bills", "accountingCounterparties", "financialTransactions", "financialAccounts", "financialConnections", "journalEntries", "payRuns", "payStatements", "employees"]);
/** Provenance rows read to build the source list (imports write one or two per record). */
const IMPORTED_SCAN_LIMIT = 12_000;
/** Lines the Imported data table lists. */
const IMPORTED_LINES_LIMIT = 6_000;

export type ImportedSourceSummary = {
  /** `${externalSystem}|${sourceDocumentId}`: the source document an import was read from. */
  key: string;
  externalSystem: string;
  title: string;
  sourceDocument: { _id: string; title: string } | null;
  rows: number;
  linked: number;
  needsReview: number;
  firstDate?: string;
  lastDate?: string;
  /** Rows per record kind (bills, financialTransactions, payRuns…). */
  tables: Record<string, number>;
};

export type ImportedSourceRow = {
  _id: string;
  externalId?: string;
  sourceTitle: string;
  sourceDate?: string;
  targetTable?: string;
  targetId?: string;
  status: string;
  summary: string;
  excerpt?: string;
  excerptWithheld: boolean;
  notes?: string;
};

function importedSourceKey(row: Pick<EvidenceRow, "externalSystem" | "sourceDocumentId">) {
  return `${row.externalSystem}|${row.sourceDocumentId ?? ""}`;
}

/** The rows a reader may see: each target table's own read rule, documents by document access. */
async function importedRowReader(ctx: PortableQueryCtx, societyId: string) {
  const user = await requirePermissionPortable(ctx, societyId, "financials:read");
  const opens = await documentAccessPredicate(ctx, societyId);
  const allowed = new Map<string, boolean>();
  for (const [table, rule] of Object.entries(SOURCE_TARGETS)) {
    if (rule === "document") continue;
    allowed.set(table, rule.every((permission) => principalHasPermission(ctx, user, permission)));
  }
  const documents = new Map<string, boolean>();
  const targetPresence = new Map<string, Promise<boolean>>();
  return {
    user,
    async canRead(row: EvidenceRow) {
      if (!row.targetTable || !row.targetId) return true;
      if (row.targetTable === "documents") {
        if (!documents.has(row.targetId)) {
          const document = await ctx.db.get<DocumentRow>(row.targetId, "documents");
          documents.set(row.targetId, Boolean(document && String(document.societyId) === societyId && opens(document)));
        }
        return documents.get(row.targetId) === true;
      }
      return allowed.get(row.targetTable) === true;
    },
    async displayLink(row: EvidenceRow) {
      const { status, targetTable, targetId, notes } = row;
      if (!targetTable || !targetId || targetTable === "documents") return { status, targetId, notes };
      const key = `${targetTable}:${targetId}`;
      let exists = targetPresence.get(key);
      if (!exists) {
        exists = ctx.db.get(targetId, targetTable).then((target) => Boolean(target && String(target.societyId) === societyId));
        targetPresence.set(key, exists);
      }
      if (await exists) return { status, targetId, notes };
      return {
        status: status === "Linked" || status === "Verified" ? "NeedsReview" : status,
        targetId: undefined,
        notes: ["The linked record is missing from this workspace.", notes].filter(Boolean).join("\n"),
      };
    },
  };
}

/**
 * Every finance import the workspace holds, one entry per source document
 * (the Wave history export, a Vancity statement, a later CSV…): how many
 * records it fed, how many are linked or still need review. Provider-agnostic,
 * so a new import shows up here without code for it. Finance read.
 */
export async function importedSourcesPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<{ sources: ImportedSourceSummary[]; truncated: boolean }> {
  const reader = await importedRowReader(ctx, societyId);
  const rows = await ctx.db.query<EvidenceRow>("sourceEvidence").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(IMPORTED_SCAN_LIMIT + 1);
  const truncated = rows.length > IMPORTED_SCAN_LIMIT;
  if (truncated) rows.length = IMPORTED_SCAN_LIMIT;
  const groups = new Map<string, EvidenceRow[]>();
  for (const row of rows) groups.set(importedSourceKey(row), [...(groups.get(importedSourceKey(row)) ?? []), row]);
  const opens = await documentAccessPredicate(ctx, societyId);
  const sources: ImportedSourceSummary[] = [];
  for (const [key, members] of groups) {
    if (!members.some((row) => row.targetTable && FINANCE_IMPORT_TABLES.has(row.targetTable))) continue;
    const visible: EvidenceRow[] = [];
    for (const row of members) if (await reader.canRead(row)) visible.push(row);
    if (!visible.length) continue;
    const links = await Promise.all(visible.map((row) => reader.displayLink(row)));
    const first = visible[0];
    const document = first.sourceDocumentId ? await ctx.db.get<DocumentRow>(first.sourceDocumentId, "documents") : null;
    const readable = document && String(document.societyId) === societyId && opens(document) ? document : null;
    const dates = visible.map((row) => row.sourceDate).filter((date): date is string => Boolean(date)).sort();
    const tables: Record<string, number> = {};
    for (const row of visible) if (row.targetTable) tables[row.targetTable] = (tables[row.targetTable] ?? 0) + 1;
    sources.push({
      key,
      externalSystem: first.externalSystem,
      title: readable ? documentTitle(readable) : `${first.externalSystem} import`,
      sourceDocument: readable ? { _id: String(readable._id), title: documentTitle(readable) } : null,
      rows: visible.length,
      linked: links.filter((row) => row.status === "Linked" || row.status === "Verified").length,
      needsReview: links.filter((row) => row.status === "NeedsReview").length,
      ...(dates.length ? { firstDate: dates[0], lastDate: dates[dates.length - 1] } : {}),
      tables,
    });
  }
  sources.sort((a, b) => (b.lastDate ?? "").localeCompare(a.lastDate ?? "") || a.title.localeCompare(b.title));
  return { sources, truncated };
}

/** One imported line across every finance import, tagged with where it came from. */
export type ImportedLine = ImportedSourceRow & {
  externalSystem: string;
  /** The file it was read from, when the reader may open it. */
  sourceFile: { _id: string; title: string } | null;
};

/**
 * Every finance import's lines in one list (Imported data): each tagged with
 * its system and source file, what it became and its review status. Sources
 * that only fed governance records (Paperless minutes, filings) are left to
 * their own pages. Finance read; rows follow each target's read rule.
 */
export async function importedLinesPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<{ rows: ImportedLine[]; truncated: boolean }> {
  const reader = await importedRowReader(ctx, societyId);
  const candidates = await ctx.db.query<EvidenceRow>("sourceEvidence").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(IMPORTED_SCAN_LIMIT + 1);
  let truncated = candidates.length > IMPORTED_SCAN_LIMIT;
  if (truncated) candidates.length = IMPORTED_SCAN_LIMIT;
  const financeSources = new Set(candidates.filter((row) => row.targetTable && FINANCE_IMPORT_TABLES.has(row.targetTable)).map(importedSourceKey));
  const opens = await documentAccessPredicate(ctx, societyId);
  const files = new Map<string, { _id: string; title: string } | null>();
  const payrollRecords = canReadPayrollRecordsAs(ctx, reader.user);
  const rows: ImportedLine[] = [];
  for (const raw of candidates) {
    if (!financeSources.has(importedSourceKey(raw)) || !(await reader.canRead(raw))) continue;
    if (rows.length >= IMPORTED_LINES_LIMIT) { truncated = true; break; }
    const fileId = raw.sourceDocumentId;
    if (fileId && !files.has(fileId)) {
      const document = await ctx.db.get<DocumentRow>(fileId, "documents");
      files.set(fileId, document && String(document.societyId) === societyId && opens(document) ? { _id: String(document._id), title: documentTitle(document) } : null);
    }
    const row = sourceEvidenceForReader(raw, payrollRecords);
    const link = await reader.displayLink(row);
    rows.push({
      _id: String(row._id),
      externalSystem: row.externalSystem,
      sourceFile: fileId ? files.get(fileId) ?? null : null,
      ...(row.externalId ? { externalId: row.externalId } : {}),
      sourceTitle: row.sourceTitle,
      ...(row.sourceDate ? { sourceDate: row.sourceDate } : {}),
      ...(row.targetTable ? { targetTable: row.targetTable } : {}),
      ...(link.targetId ? { targetId: link.targetId } : {}),
      status: link.status,
      summary: row.summary,
      ...(row.excerpt !== undefined ? { excerpt: row.excerpt } : {}),
      excerptWithheld: row.excerptWithheld === true,
      ...(link.notes ? { notes: link.notes } : {}),
    });
  }
  return { rows, truncated };
}
