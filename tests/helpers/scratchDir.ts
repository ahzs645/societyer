import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Where checks and browser specs write screenshots and PDFs for a person to
 * look at: SOCIETYER_SCRATCH_DIR when set, the CI machine's /workspace/scratch
 * when that exists, else the system temp folder (a laptop has no /workspace).
 */
export function scratchDir(...parts: string[]): string {
  const root = process.env.SOCIETYER_SCRATCH_DIR ?? (existsSync("/workspace") ? "/workspace/scratch" : join(tmpdir(), "societyer-scratch"));
  return join(root, ...parts);
}
