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
import { idTokens, rewriteIdTokens, sha256Hex, transformValue, visitIds, type TableValidators } from "./validators";
import { TRANSFER_BATCH, TRANSFER_BATCH_ACCEPT } from "./batchLimits";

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

/** Calls the destination's transfer functions by name (`workspaceTransfer:<name>`), plus raw file uploads. */
export type TransferDestination = {
  query(name: string, args: Record<string, unknown>): Promise<unknown>;
  mutation(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** Stores a few files (in parallel) and returns their storage ids, in order. Recording them is the engine's next call. */
  uploadFiles(runId: string, files: Array<{ bytes: Uint8Array; contentType?: string }>): Promise<string[]>;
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

/**
 * The final document already, when everything it references (typed or held in
 * text) is written: then pass 1 inserts it as final and pass 2 skips it. Null
 * when something it points at comes later. The workspace row always goes
 * through pass 2.
 */
export function finalDocNow(plan: TransferPlan<PlanFile>, row: SourceRow, map: Map<string, Mapping>): TransferRow | null {
  if (row.table === "societies") return null;
  const later = (id: string) => !map.has(id) && (plan.rows.has(id) || plan.files.has(id));
  let waiting = false;
  const result = transformValue(plan.validators.get(row.table)!, applyPolicy(row.table, row.doc), (_target, ref) => {
    const mapped = map.get(ref);
    if (mapped) return mapped.destId;
    if (later(ref)) waiting = true;
    return null;
  }, (value) => {
    if (idTokens(value, later).length) waiting = true;
    return rewriteIdTokens(value, (token) => map.get(token)?.destId).value;
  });
  return result.ok && !waiting ? result.value as TransferRow : null;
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

/** Item sizes the batcher sees: JSON length and estimated index lookups (see shared/workspaceTransfer/batchLimits.ts). */
export type BatchMeasure<T> = (item: T) => { chars: number; lookups: number };

/** Cuts items into batches bounded by rows, characters and estimated lookups (at least one item each). */
export function batches<T>(items: T[], measure: BatchMeasure<T>, limits: { rows: number; chars: number; lookups: number } = TRANSFER_BATCH): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  let lookups = 0;
  for (const item of items) {
    const size = measure(item);
    if (current.length && (current.length >= limits.rows || chars + size.chars > limits.chars || lookups + size.lookups > limits.lookups)) {
      out.push(current);
      current = [];
      chars = 0;
      lookups = 0;
    }
    current.push(item);
    chars += size.chars;
    lookups += size.lookups;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * Runs `task` over `items` with at most `workers` in flight; each worker passes
 * its own index (the write slot). On the first failure no new item starts, the
 * ones in flight finish, and the failure is thrown.
 */
export async function inPool<T>(items: T[], workers: number, task: (item: T, worker: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async (index: number) => {
    while (!failure && next < items.length) {
      const item = items[next++];
      try {
        await task(item, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, (_, index) => worker(index)));
  if (failure) throw (failure as { error: unknown }).error;
}

/** A transaction limit (rows read or written, bytes, time, argument size): the same rows fit in smaller batches. */
function isLimitError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /too many|too large|exceed|limit|timed? ?out/i.test(text);
}

/** Uploads through upload URLs (the browser and the CLI): one POST per file, all at once. */
export async function postUploads(urls: string[], files: Array<{ bytes: Uint8Array; contentType?: string }>): Promise<string[]> {
  if (urls.length !== files.length) throw new Error("The destination returned the wrong number of upload addresses.");
  return Promise.all(files.map(async (file, index) => {
    const response = await fetch(urls[index], { method: "POST", headers: { "Content-Type": file.contentType || "application/octet-stream" }, body: file.bytes as BlobPart });
    const body: unknown = await response.json().catch(() => null);
    const storageId = body && typeof body === "object" ? (body as { storageId?: unknown }).storageId : undefined;
    if (!response.ok || typeof storageId !== "string") throw new Error(`A file upload failed (HTTP ${response.status}). Try again to continue where it stopped.`);
    return storageId;
  }));
}

export type ApplyProgress = { phase: "files" | "insert" | "rewrite"; done: number; total: number };

/** Thrown by `applyPlan` when `deadline` passes: everything written so far is kept, and running it again continues. */
export class ApplyPaused extends Error {
  constructor() {
    super("The copy paused; it continues where it stopped.");
  }
}

export type ApplyPlanOptions<F extends PlanFile = PlanFile> = {
  /** Starts or resumes the run on the destination and returns its id. */
  begin: () => Promise<string>;
  log?: (line: string) => void;
  onProgress?: (progress: ApplyProgress) => void;
  /** Test hook: throw after this many destination write batches. */
  failAfterWrites?: number;
  /** Batches in flight at once (default TRANSFER_BATCH.slots). */
  concurrency?: number;
  /** Bytes of files read and uploaded at once (default 64 MB). */
  fileGroupBytes?: number;
  /** Epoch ms after which no new batch starts and `ApplyPaused` is thrown (a server job re-schedules itself). */
  deadline?: number;
  /**
   * Stores files straight from the source (a server job reading the archive from
   * storage), returning their storage ids in order, instead of reading and
   * hashing them here and calling `dest.uploadFiles`. The destination's own
   * checksum is then the check against the plan's.
   */
  storeFiles?: (files: F[]) => Promise<string[]>;
};

export async function applyPlan<F extends PlanFile>(plan: TransferPlan<F>, dest: TransferDestination, options: ApplyPlanOptions<F>): Promise<{ runId: string; inserted: number; files: number; rewritten: number }> {
  if (!plan.report.ok) throw new Error("The plan has blocking findings; resolve them before apply.");
  const log = options.log ?? (() => undefined);
  const progress = options.onProgress ?? (() => undefined);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? TRANSFER_BATCH.slots, TRANSFER_BATCH.slots));
  const fileGroupBytes = options.fileGroupBytes ?? 64 * 1024 * 1024;
  let writes = 0;
  const wrote = () => {
    writes += 1;
    if (options.failAfterWrites !== undefined && writes >= options.failAfterWrites) throw new Error("Simulated interruption.");
  };
  const checkDeadline = () => {
    if (options.deadline !== undefined && Date.now() > options.deadline) throw new ApplyPaused();
  };
  const runId = await options.begin();
  const map = await loadIdMap(dest, runId);
  const before = { rows: [...map.values()].filter((m) => m.sourceTable !== "_storage").length, files: [...map.values()].filter((m) => m.sourceTable === "_storage").length };
  log(`run ${runId}: ${before.rows}/${plan.rows.size} rows and ${before.files}/${plan.files.size} files already written`);

  type Item = { table: string; sourceId: string; doc: TransferRow; final?: true };
  const measure: BatchMeasure<Item> = (item) => {
    let refs = 0;
    const validator = plan.validators.get(item.table);
    if (validator) visitIds(validator, item.doc, () => { refs += 1; });
    return { chars: JSON.stringify(item).length, lookups: 2 + refs };
  };
  /** One batch call; a batch that hits a transaction limit is retried as two halves (each row is written once either way). */
  const send = async <R>(items: Item[], slot: number, call: (items: Item[], slot: number) => Promise<R>, merge: (results: R[]) => R): Promise<R> => {
    try {
      const result = await call(items, slot);
      wrote();
      return result;
    } catch (error) {
      if (items.length < 2 || !isLimitError(error)) throw error;
      const half = Math.ceil(items.length / 2);
      log(`batch of ${items.length} hit a limit; retrying as ${half} + ${items.length - half}`);
      return merge([await send(items.slice(0, half), slot, call, merge), await send(items.slice(half), slot, call, merge)]);
    }
  };

  const insertCall = async (items: Item[], slot: number) => {
    const results = await dest.mutation("workspaceTransfer:insertBatch", { runId, slot, items }) as Array<{ sourceId: string; destId: string; rewritten?: boolean }>;
    const tables = new Map(items.map((item) => [item.sourceId, item.table]));
    for (const result of results) map.set(result.sourceId, { sourceTable: tables.get(result.sourceId)!, destId: result.destId, rewritten: result.rewritten === true });
    return results.length;
  };
  const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0);

  const society = plan.rows.get(plan.sourceSocietyId)!;
  if (!map.has(society.id)) await send([{ table: "societies", sourceId: society.id, doc: pass1Doc(plan, society, map)! }], 0, insertCall, sum);

  // Files: a few read, checked and uploaded at once, then recorded in one call.
  const files = [...plan.files.values()].sort((a, b) => a.id.localeCompare(b.id));
  let filesDone = files.filter((file) => map.has(file.id)).length;
  progress({ phase: "files", done: filesDone, total: files.length });
  const pendingFiles = files.filter((file) => !map.has(file.id));
  for (let start = 0; start < pendingFiles.length;) {
    checkDeadline();
    const group: F[] = [];
    let groupBytes = 0;
    while (start < pendingFiles.length && group.length < Math.min(concurrency, TRANSFER_BATCH_ACCEPT.files)
      && (!group.length || groupBytes + pendingFiles[start].size <= fileGroupBytes)) {
      groupBytes += pendingFiles[start].size;
      group.push(pendingFiles[start++]);
    }
    let uploaded: Array<{ sourceId: string; destStorageId: string; sha256: string; size: number }>;
    if (options.storeFiles) {
      // Stored straight from the archive; the destination checks its own SHA-256 and size against the plan's.
      const storageIds = await options.storeFiles(group);
      uploaded = group.map((file, index) => {
        if (!file.sha256) throw new Error(`File ${file.id} has no checksum in the export.`);
        return { sourceId: file.id, destStorageId: storageIds[index], sha256: file.sha256, size: file.size };
      });
    } else {
      const read = await Promise.all(group.map(async (file) => {
        const bytes = await plan.readFile(file);
        const sha256 = await sha256Hex(bytes);
        if (sha256 !== file.sha256 || bytes.length !== file.size) throw new Error(`File ${file.id} in the export doesn't match its checksum.`);
        return { file, bytes, sha256 };
      }));
      const storageIds = await dest.uploadFiles(runId, read.map(({ file, bytes }) => ({ bytes, ...(file.contentType ? { contentType: file.contentType } : {}) })));
      uploaded = read.map(({ file, bytes, sha256 }, index) => ({ sourceId: file.id, destStorageId: storageIds[index], sha256, size: bytes.length }));
    }
    const recorded = await dest.mutation("workspaceTransfer:recordFiles", { runId, slot: 0, files: uploaded }) as Array<{ sourceId: string; destId: string }>;
    for (const result of recorded) map.set(result.sourceId, { sourceTable: "_storage", destId: String(result.destId), rewritten: true });
    wrote();
    filesDone += group.length;
    progress({ phase: "files", done: filesDone, total: files.length });
  }
  log(`files: ${plan.files.size} uploaded and verified`);

  // Pass 1 in dependency layers: a layer's batches only need earlier layers' ids, so they run side by side.
  const rowTotal = plan.rows.size;
  let insertedCount = [...plan.rows.keys()].filter((id) => map.has(id)).length;
  progress({ phase: "insert", done: insertedCount, total: rowTotal });
  for (let layer = 1; ; layer++) {
    const ready: Item[] = [];
    let waiting = 0;
    for (const row of plan.rows.values()) {
      if (map.has(row.id)) continue;
      const doc = pass1Doc(plan, row, map);
      if (!doc) { waiting += 1; continue; }
      const final = finalDocNow(plan, row, map);
      ready.push(final ? { table: row.table, sourceId: row.id, doc: final, final: true } : { table: row.table, sourceId: row.id, doc });
    }
    if (!ready.length) {
      if (waiting) throw new Error(`${waiting} rows can't be inserted; their required references never resolve.`);
      break;
    }
    await inPool(batches(ready, measure), concurrency, async (batch, slot) => {
      checkDeadline();
      await send(batch, slot, insertCall, sum);
      insertedCount += batch.length;
      progress({ phase: "insert", done: insertedCount, total: rowTotal });
    });
    log(`pass 1 layer ${layer}: ${ready.length} rows`);
  }

  // Pass 2: final documents. Every id is mapped now, so the batches are independent;
  // the workspace row goes first and alone (its rewrite also updates the run row).
  let rewritten = 0;
  const pending = [...plan.rows.values()].filter((row) => !map.get(row.id)?.rewritten).map((row) => ({ table: row.table, sourceId: row.id, doc: finalDoc(plan, row, map) }));
  let rewriteDone = rowTotal - pending.length;
  progress({ phase: "rewrite", done: rewriteDone, total: rowTotal });
  const rewriteCall = async (items: Item[], slot: number) => {
    const count = Number(await dest.mutation("workspaceTransfer:rewriteBatch", { runId, slot, items }));
    for (const item of items) map.get(item.sourceId)!.rewritten = true;
    return count;
  };
  const rewriteBatches = [
    ...pending.filter((item) => item.table === "societies").map((item) => [item]),
    ...batches(pending.filter((item) => item.table !== "societies"), measure),
  ];
  const first = rewriteBatches[0]?.[0]?.table === "societies" ? rewriteBatches.shift() : undefined;
  const rewriteOne = async (batch: Item[], slot: number) => {
    checkDeadline();
    rewritten += await send(batch, slot, rewriteCall, sum);
    rewriteDone += batch.length;
    progress({ phase: "rewrite", done: rewriteDone, total: rowTotal });
  };
  if (first) await rewriteOne(first, 0);
  await inPool(rewriteBatches, concurrency, rewriteOne);
  log(`pass 2: ${pending.length} rows rewritten`);
  checkDeadline();
  await dest.mutation("workspaceTransfer:completeApply", { runId });
  return { runId, inserted: plan.rows.size - before.rows, files: plan.files.size - before.files, rewritten };
}

/** sha256 over `${id}\n` for the sorted ids: the selection part of a plan digest. */
export async function selectionDigest(ids: Iterable<string>): Promise<string> {
  return sha256Hex([...ids].sort().map((id) => `${id}\n`).join(""));
}
