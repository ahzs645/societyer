/**
 * The apply half of the workspace transfer, shared by the operator CLI
 * (scripts/lib/workspaceTransfer.ts, internal `workspaceTransfer:*` functions)
 * and the browser's "Start from a backup" (src/lib/backupImport.ts, the
 * authorized `workspaceImport:*` wrappers).
 *
 * A plan is the source rows of one workspace, keyed by source id, plus the
 * files they reference. `applyPlan` uploads the files, inserts rows in
 * dependency layers (pass 1, references that already resolve) and then replaces
 * every row with its final document (pass 2, every typed and string-held
 * reference rewritten). Every pass recomputes from the plan and the
 * destination's id map, so a resumed or repeated run writes the same documents.
 *
 * Browser-safe: WebCrypto only, no Node modules.
 */
import { applyPolicy, TRANSFER_TOTALS, type TransferRow } from "./policy";
import { rewriteIdTokens, sha256Hex, transformValue, type TableValidators } from "./validators";

export type Severity = "blocking" | "warning" | "info";
export type Finding = { severity: Severity; code: string; table?: string; path?: string; count: number; samples: string[]; message: string };
export type SourceRow = { table: string; id: string; doc: TransferRow };
export type Totals = Record<string, Record<string, Record<string, number>>>;

const MAX_SAMPLES = 10;

export class Findings {
  private readonly byKey = new Map<string, Finding>();
  add(severity: Severity, code: string, message: string, detail: { table?: string; path?: string; sample?: string } = {}) {
    const key = `${severity}|${code}|${detail.table ?? ""}|${detail.path ?? ""}`;
    const found = this.byKey.get(key) ?? { severity, code, message, count: 0, samples: [], ...(detail.table ? { table: detail.table } : {}), ...(detail.path ? { path: detail.path } : {}) };
    found.count += 1;
    if (detail.sample && found.samples.length < MAX_SAMPLES) found.samples.push(detail.sample);
    this.byKey.set(key, found);
  }
  list(): Finding[] {
    const order: Record<Severity, number> = { blocking: 0, warning: 1, info: 2 };
    return [...this.byKey.values()].sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code) || (a.table ?? "").localeCompare(b.table ?? ""));
  }
}

export type TransferPlanReport = {
  kind: "societyer.workspaceTransferPlan";
  version: 1;
  /** `convex-export` (npx convex export) or `app-backup` (the in-app Data export ZIP). */
  sourceLayout?: "convex-export" | "app-backup";
  exportPath: string;
  exportDigest: string;
  schemaDigest: string;
  planDigest: string;
  sourceSocietyId: string;
  sourceSocietyName: string;
  ok: boolean;
  rows: number;
  files: { count: number; bytes: number };
  layers: number;
  tables: Record<string, { policy: string; copied: number; excluded: number; adopted: number }>;
  stringRewrites: Record<string, number>;
  externalFiles: Record<string, number>;
  totals: Totals;
  components: string[];
  findings: Finding[];
};

export function computeTotals(rows: Iterable<{ table: string; doc: TransferRow | null }>): Totals {
  const totals: Totals = {};
  for (const { table, doc } of rows) {
    const spec = TRANSFER_TOTALS.find((candidate) => candidate.table === table);
    if (!spec || !doc) continue;
    const group = spec.groupBy ? String(doc[spec.groupBy] ?? "(none)") : "all";
    const bucket = ((totals[table] ??= {})[group] ??= {});
    for (const field of spec.sum) bucket[field] = (bucket[field] ?? 0) + (typeof doc[field] === "number" ? doc[field] : 0);
    bucket.rows = (bucket.rows ?? 0) + 1;
  }
  return totals;
}

/** One file to copy: its source id (a `_storage` id, or a synthetic one for backup files), checksum and size. */
export type PlanFile = { id: string; sha256: string | null; size: number; contentType?: string };

export type TransferPlan<F extends PlanFile = PlanFile> = {
  report: TransferPlanReport;
  validators: TableValidators;
  rows: Map<string, SourceRow>;
  files: Map<string, F>;
  sourceSocietyId: string;
  /** The file's bytes from the source archive. */
  readFile(file: F): Promise<Uint8Array>;
};

/** Calls the destination's transfer functions by name (`workspaceTransfer:<name>`), plus a raw file upload. */
export type TransferDestination = {
  query(name: string, args: Record<string, unknown>): Promise<unknown>;
  mutation(name: string, args: Record<string, unknown>): Promise<unknown>;
  uploadFile(runId: string, bytes: Uint8Array, contentType: string | undefined): Promise<string>;
};

export type Mapping = { sourceTable: string; destId: string; rewritten: boolean };

export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Unexpected ${what} from the destination.`);
  return value as Record<string, unknown>;
}

export async function loadIdMap(dest: TransferDestination, runId: string): Promise<Map<string, Mapping>> {
  const map = new Map<string, Mapping>();
  let cursor: string | null = null;
  for (;;) {
    const page = record(await dest.query("workspaceTransfer:idMapPage", { runId, cursor }), "id map page");
    for (const row of page.page as Array<{ sourceTable: string; sourceId: string; destId: string; rewritten: boolean }>) {
      map.set(row.sourceId, { sourceTable: row.sourceTable, destId: row.destId, rewritten: row.rewritten });
    }
    if (page.isDone) return map;
    cursor = String(page.continueCursor);
  }
}

/** Pass 1 document: references that resolve now are mapped, the rest omitted where the schema allows. */
export function pass1Doc(plan: TransferPlan<PlanFile>, row: SourceRow, map: Map<string, Mapping>): TransferRow | null {
  const result = transformValue(plan.validators.get(row.table)!, applyPolicy(row.table, row.doc), (_t, ref) => map.get(ref)?.destId ?? null, (s) => s);
  return result.ok ? result.value as TransferRow : null;
}

/** Final document: every typed reference mapped (excluded ones dropped) and string-held ids rewritten. */
export function finalDoc(plan: TransferPlan<PlanFile>, row: SourceRow, map: Map<string, Mapping>, rewrites?: Record<string, number>): TransferRow {
  const result = transformValue(plan.validators.get(row.table)!, applyPolicy(row.table, row.doc), (target, ref, path) => {
    const mapped = map.get(ref);
    if (mapped) return mapped.destId;
    if (plan.rows.has(ref) || plan.files.has(ref)) throw new Error(`${row.table}.${path} of ${row.id} points at ${target} ${ref}, which is not written yet.`);
    return null;
  }, (value, path) => {
    const rewritten = rewriteIdTokens(value, (token) => map.get(token)?.destId);
    if (rewritten.count && rewrites) rewrites[`${row.table}.${path}`] = (rewrites[`${row.table}.${path}`] ?? 0) + rewritten.count;
    return rewritten.value;
  });
  if (!result.ok) throw new Error(`${row.table} ${row.id}: required reference ${result.path} can't be resolved.`);
  return result.value as TransferRow;
}

export const MAX_BATCH_ROWS = 100;
export const MAX_BATCH_BYTES = 512 * 1024;

export function batches<T>(items: T[], size: (item: T) => number): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const itemBytes = size(item);
    if (current.length && (current.length >= MAX_BATCH_ROWS || bytes + itemBytes > MAX_BATCH_BYTES)) { out.push(current); current = []; bytes = 0; }
    current.push(item);
    bytes += itemBytes;
  }
  if (current.length) out.push(current);
  return out;
}

export type ApplyProgress = { phase: "files" | "insert" | "rewrite"; done: number; total: number };

export type ApplyPlanOptions = {
  /** Starts or resumes the run on the destination and returns its id. */
  begin: () => Promise<string>;
  log?: (line: string) => void;
  onProgress?: (progress: ApplyProgress) => void;
  /** Test hook: throw after this many destination write batches. */
  failAfterWrites?: number;
};

export async function applyPlan<F extends PlanFile>(plan: TransferPlan<F>, dest: TransferDestination, options: ApplyPlanOptions): Promise<{ runId: string; inserted: number; files: number; rewritten: number }> {
  if (!plan.report.ok) throw new Error("The plan has blocking findings; resolve them before apply.");
  const log = options.log ?? (() => undefined);
  const progress = options.onProgress ?? (() => undefined);
  let writes = 0;
  const wrote = () => {
    writes += 1;
    if (options.failAfterWrites !== undefined && writes >= options.failAfterWrites) throw new Error("Simulated interruption.");
  };
  const runId = await options.begin();
  const map = await loadIdMap(dest, runId);
  const before = { rows: [...map.values()].filter((m) => m.sourceTable !== "_storage").length, files: [...map.values()].filter((m) => m.sourceTable === "_storage").length };
  log(`run ${runId}: ${before.rows}/${plan.rows.size} rows and ${before.files}/${plan.files.size} files already written`);

  const insert = async (items: Array<{ table: string; sourceId: string; doc: TransferRow }>) => {
    const results = await dest.mutation("workspaceTransfer:insertBatch", { runId, items }) as Array<{ sourceId: string; destId: string }>;
    const tables = new Map(items.map((item) => [item.sourceId, item.table]));
    for (const result of results) map.set(result.sourceId, { sourceTable: tables.get(result.sourceId)!, destId: result.destId, rewritten: false });
    wrote();
  };

  const society = plan.rows.get(plan.sourceSocietyId)!;
  if (!map.has(society.id)) await insert([{ table: "societies", sourceId: society.id, doc: pass1Doc(plan, society, map)! }]);

  const files = [...plan.files.values()].sort((a, b) => a.id.localeCompare(b.id));
  let filesDone = files.filter((file) => map.has(file.id)).length;
  progress({ phase: "files", done: filesDone, total: files.length });
  for (const file of files) {
    if (map.has(file.id)) continue;
    const bytes = await plan.readFile(file);
    const sha256 = await sha256Hex(bytes);
    if (sha256 !== file.sha256 || bytes.length !== file.size) throw new Error(`File ${file.id} in the export doesn't match its checksum.`);
    const destStorageId = await dest.uploadFile(runId, bytes, file.contentType);
    const recorded = record(await dest.mutation("workspaceTransfer:recordFile", { runId, sourceId: file.id, destStorageId, sha256, size: bytes.length }), "file record");
    map.set(file.id, { sourceTable: "_storage", destId: String(recorded.destId), rewritten: true });
    wrote();
    progress({ phase: "files", done: ++filesDone, total: files.length });
  }
  log(`files: ${plan.files.size} uploaded and verified`);

  // Pass 1 in dependency layers.
  const rowTotal = plan.rows.size;
  let insertedCount = [...plan.rows.keys()].filter((id) => map.has(id)).length;
  progress({ phase: "insert", done: insertedCount, total: rowTotal });
  for (let layer = 1; ; layer++) {
    const ready: Array<{ table: string; sourceId: string; doc: TransferRow }> = [];
    let waiting = 0;
    for (const row of plan.rows.values()) {
      if (map.has(row.id)) continue;
      const doc = pass1Doc(plan, row, map);
      if (doc) ready.push({ table: row.table, sourceId: row.id, doc });
      else waiting += 1;
    }
    if (!ready.length) {
      if (waiting) throw new Error(`${waiting} rows can't be inserted; their required references never resolve.`);
      break;
    }
    for (const batch of batches(ready, (item) => JSON.stringify(item).length)) {
      await insert(batch);
      insertedCount += batch.length;
      progress({ phase: "insert", done: insertedCount, total: rowTotal });
    }
    log(`pass 1 layer ${layer}: ${ready.length} rows`);
  }

  // Pass 2: final documents.
  let rewritten = 0;
  const pending = [...plan.rows.values()].filter((row) => !map.get(row.id)?.rewritten).map((row) => ({ table: row.table, sourceId: row.id, doc: finalDoc(plan, row, map) }));
  let rewriteDone = rowTotal - pending.length;
  progress({ phase: "rewrite", done: rewriteDone, total: rowTotal });
  for (const batch of batches(pending, (item) => JSON.stringify(item).length)) {
    rewritten += Number(await dest.mutation("workspaceTransfer:rewriteBatch", { runId, items: batch }));
    for (const item of batch) map.get(item.sourceId)!.rewritten = true;
    wrote();
    rewriteDone += batch.length;
    progress({ phase: "rewrite", done: rewriteDone, total: rowTotal });
  }
  log(`pass 2: ${pending.length} rows rewritten`);
  await dest.mutation("workspaceTransfer:completeApply", { runId });
  return { runId, inserted: plan.rows.size - before.rows, files: plan.files.size - before.files, rewritten };
}

/** sha256 over `${id}\n` for the sorted ids: the selection part of a plan digest. */
export async function selectionDigest(ids: Iterable<string>): Promise<string> {
  return sha256Hex([...ids].sort().map((id) => `${id}\n`).join(""));
}
