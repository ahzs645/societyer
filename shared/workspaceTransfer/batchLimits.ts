/**
 * How the transfer engine (shared/workspaceTransfer/engine.ts) cuts its writes,
 * and what every destination mutation accepts (convex/workspaceTransfer.ts).
 *
 * Sized against Convex's per-transaction limits
 * (https://docs.convex.dev/production/state/limits): 16 MiB of arguments,
 * 16 MiB read and 16 MiB written, 16,000 documents written, 4,096 index
 * ranges read (each `db.get` / `db.query`), 1 s of function code.
 *
 * - `rows`: a batch writes each row plus its id-map entry (2 × 500 documents).
 * - `chars`: the batch's JSON, kept well under the 16 MiB argument and write
 *   limits (a rewrite also reads the rows it replaces).
 * - `lookups`: an estimate of index ranges a batch reads: 2 per row (its id-map
 *   entry and, on rewrite, the row) plus 1 per typed reference it holds (the
 *   id-map check; repeated references are looked up once per batch).
 * - `slots`: batches in flight at once. Each writes its own progress row
 *   (`workspaceTransferProgress`), so concurrent batches never write the
 *   same document.
 */
export const TRANSFER_BATCH = {
  rows: 500,
  chars: 3_000_000,
  lookups: 2_400,
  slots: 4,
} as const;

/** What the server accepts in one batch call (a little above what the engine sends). */
export const TRANSFER_BATCH_ACCEPT = {
  rows: TRANSFER_BATCH.rows,
  chars: 4_000_000,
  /** Files recorded by one `recordFiles` call, and upload URLs handed out by one call. */
  files: 10,
} as const;
