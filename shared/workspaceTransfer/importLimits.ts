import { TRANSFER_BATCH_ACCEPT } from "./batchLimits";

/** Caps for a backup imported into a hosted deployment (also checked again by the server). */
export const BACKUP_IMPORT_LIMITS = {
  /** The ZIP file itself. */
  zipBytes: 2 * 1024 ** 3,
  /** Everything inside it, expanded. */
  expandedBytes: 4 * 1024 ** 3,
  rows: 200_000,
  files: 20_000,
  fileBytes: 250 * 1024 ** 2,
  totalFileBytes: 2 * 1024 ** 3,
  /** Rows per upload batch and the size of one batch call (shared/workspaceTransfer/batchLimits.ts). */
  batchRows: TRANSFER_BATCH_ACCEPT.rows,
  batchChars: TRANSFER_BATCH_ACCEPT.chars,
  /**
   * Pieces the ZIP is uploaded in for the server-side copy
   * (convex/workspaceImportJob.ts): each is read whole by the copy, so they stay
   * small next to a Node action's 512 MiB, and a dropped upload resumes by piece.
   */
  chunkBytes: 8 * 1024 ** 2,
  /**
   * Records (everything but `files/`) the server-side copy parses in one action;
   * a larger backup is copied from the browser instead.
   */
  serverRecordBytes: 160 * 1024 ** 2,
  /** `secrets.sealed.json` sent for restore. */
  sealedChars: 4 * 1024 ** 2,
  /** Unfinished imports one person may have at a time. */
  openImportsPerPerson: 3,
} as const;
export type BackupImportLimits = { [K in keyof typeof BACKUP_IMPORT_LIMITS]: number };
