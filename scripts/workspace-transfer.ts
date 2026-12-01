/**
 * Moves one workspace from a Convex export ZIP, or from the in-app backup ZIP
 * (Data export → Export ZIP; the layout is detected), into a destination
 * deployment that already holds other workspaces, without touching their data.
 * Runbook: docs/shared-workspaces/migration-and-cutover.md#workspace-transfer
 *
 *   plan     --export <zip> [--society <sourceSocietyId>] [--out plan.json]
 *   apply    --export <zip> [--society <id>] --url <destination> --admin-key-env <VAR> --run <label> --source <label> [--note <text>]
 *   verify   --export <zip> [--society <id>] --url <destination> --admin-key-env <VAR> --run <label> [--out report.json]
 *
 * `--society` is required for a Convex export; an in-app backup names its workspace.
 *   bind     --url <destination> --admin-key-env <VAR> --run <label> --mapping <csv> [--reason <text>]
 *   finalize --url <destination> --admin-key-env <VAR> --run <label> [--drop-public-slug]
 *            [--sealed-secrets <secrets.sealed.json|backup.zip> [--secrets-password-env <VAR>]]
 *   restore-secrets --url <destination> --admin-key-env <VAR> --run <label> --sealed-secrets <file> [--secrets-password-env <VAR>]
 *   abort    --url <destination> --admin-key-env <VAR> --run <label>
 *   status   --url <destination> --admin-key-env <VAR> --run <label>
 *
 * The admin key and the backup password are read only from the named environment
 * variables and never printed. `restore-secrets` (or `finalize --sealed-secrets`)
 * opens a password-sealed backup from the in-app export locally and re-seals each
 * value with the destination's vault key onto the vault rows this run wrote.
 * A backup exported without a password needs no --secrets-password-env.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { secretsFileNeedsPassword } from "../shared/sealedSecrets";
import { ConvexHttpClient } from "convex/browser";
import type { Value } from "convex/values";
import {
  abortTransfer, applyTransfer, bindMemberships, finalizeTransfer, parseBindCsv, planTransfer, readSealedSecretsFile, restoreSealedSecrets,
  transferStatus, verifyTransfer, type TransferDestination, type TransferPlanReport,
} from "./lib/workspaceTransfer";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    export: { type: "string" }, society: { type: "string" }, out: { type: "string" },
    url: { type: "string" }, "admin-key-env": { type: "string" }, run: { type: "string" },
    source: { type: "string" }, note: { type: "string" }, mapping: { type: "string" }, reason: { type: "string" },
    "drop-public-slug": { type: "boolean" },
    "sealed-secrets": { type: "string" }, "secrets-password-env": { type: "string" },
  },
});
const command = positionals[0];
const log = (line: string) => console.log(line);

function need(name: keyof typeof values): string {
  const value = values[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`--${name} is required for ${command}.`);
  return value.trim();
}

function destination(): TransferDestination {
  const url = need("url");
  if (!/^https?:\/\/[^/\s]+\/?$/.test(url)) throw new Error("--url must be the destination's Convex URL (https://<name>.convex.cloud).");
  const adminKey = envValue("admin-key-env");
  const client = new ConvexHttpClient(url, { logger: false });
  // @internal in the installed SDK (absent from its declarations); `npx convex run`
  // uses the same pair (node_modules/convex/src/cli/lib/run.ts) to call internal functions.
  const admin = client as ConvexHttpClient & {
    setAdminAuth(token: string): void;
    function(name: string, component: undefined, args: Record<string, Value>): Promise<Value>;
  };
  admin.setAdminAuth(adminKey);
  const call = (name: string, args: Record<string, unknown>) => admin.function(name, undefined, args as Record<string, Value>);
  return {
    query: call,
    mutation: call,
    async uploadFile(runId, bytes, contentType) {
      const uploadUrl = await call("workspaceTransfer:generateUploadUrl", { runId });
      if (typeof uploadUrl !== "string") throw new Error("The destination returned no upload URL.");
      const response = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": contentType ?? "application/octet-stream" }, body: bytes });
      const body: unknown = await response.json().catch(() => null);
      const storageId = (body as { storageId?: unknown } | null)?.storageId;
      if (!response.ok || typeof storageId !== "string") throw new Error(`File upload failed (HTTP ${response.status}).`);
      return storageId;
    },
  };
}

function envValue(option: "admin-key-env" | "secrets-password-env"): string {
  const envName = need(option);
  if (!/^[A-Z_][A-Z0-9_]*$/.test(envName)) throw new Error(`--${option} takes an environment variable NAME, not a value.`);
  const value = process.env[envName];
  if (!value) throw new Error(`Environment variable ${envName} is empty.`);
  return value;
}

/** Restores sealed secrets when --sealed-secrets is given (with the password option unless it was exported without one). */
async function restoreSecrets(dest: TransferDestination, required: boolean) {
  const file = values["sealed-secrets"];
  if (!file && !required) {
    if (values["secrets-password-env"]) throw new Error("--secrets-password-env needs --sealed-secrets.");
    return;
  }
  const sealed = await readSealedSecretsFile(need("sealed-secrets"));
  const password = secretsFileNeedsPassword(sealed) ? envValue("secrets-password-env") : "";
  const report = await restoreSealedSecrets(dest, need("run"), sealed, password, log);
  log(`Secrets: ${report.restored} restored, ${report.kept} kept (already set on the destination), ${report.unmapped} not part of this run; ${report.settingsRestored} AI settings back to their status; ${report.connectionsReady.length} connections no longer need their credential re-entered.`);
}

function printPlan(report: TransferPlanReport) {
  log(`Workspace ${report.sourceSocietyName || "(unnamed)"} (${report.sourceSocietyId})`);
  log(`  ${report.rows} rows in ${Object.keys(report.tables).length} tables, ${report.files.count} files (${report.files.bytes} bytes), ${report.layers} insert layers`);
  log(`  export ${report.exportDigest.slice(0, 16)}…  plan ${report.planDigest.slice(0, 16)}…`);
  for (const finding of report.findings) {
    const where = [finding.table, finding.path].filter(Boolean).join(".");
    log(`  [${finding.severity}] ${finding.code}${where ? ` ${where}` : ""} ×${finding.count}: ${finding.message}${finding.samples.length ? ` e.g. ${finding.samples.slice(0, 3).join("; ")}` : ""}`);
  }
  log(report.ok ? "Plan OK: no blocking findings." : "Plan BLOCKED: resolve the blocking findings above.");
}

async function main() {
  switch (command) {
    case "plan": {
      const state = await planTransfer(need("export"), values.society?.trim() || undefined);
      printPlan(state.report);
      if (values.out) writeFileSync(values.out, `${JSON.stringify(state.report, null, 2)}\n`);
      await state.archive.close();
      return state.report.ok ? 0 : 1;
    }
    case "apply": {
      const dest = destination();
      const state = await planTransfer(need("export"), values.society?.trim() || undefined);
      printPlan(state.report);
      if (!state.report.ok) return 1;
      const result = await applyTransfer(state, dest, { label: need("run"), sourceDeployment: need("source"), ...(values.note ? { note: values.note } : {}), log });
      log(`Applied run ${need("run")}: ${result.inserted} rows inserted, ${result.files} files, ${result.rewritten} rows rewritten. Next: verify.`);
      await state.archive.close();
      return 0;
    }
    case "verify": {
      const dest = destination();
      const state = await planTransfer(need("export"), values.society?.trim() || undefined);
      const report = await verifyTransfer(state, dest, need("run"), log);
      for (const issue of [...report.serverIssues, ...report.problems]) log(`  ✗ ${issue}`);
      log(`files ${report.files.verified}/${report.files.planned}; totals ${JSON.stringify(report.totals.destination)}`);
      if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
      log(report.ok ? "Verify PASSED. Next: finalize." : "Verify FAILED.");
      await state.archive.close();
      return report.ok ? 0 : 1;
    }
    case "bind": {
      const results = await bindMemberships(destination(), need("run"), parseBindCsv(readFileSync(need("mapping"), "utf8")), values.reason);
      for (const result of results) log(`  line ${result.line} ${result.who}: ${result.ok ? "✓" : "✗"} ${result.message}`);
      return results.every((result) => result.ok) ? 0 : 1;
    }
    case "finalize": {
      const dest = destination();
      // Read and check the sealed file before opening the workspace, so a typo doesn't leave it half done.
      if (values["sealed-secrets"]) {
        if (secretsFileNeedsPassword(await readSealedSecretsFile(need("sealed-secrets")))) envValue("secrets-password-env");
      }
      const result = await finalizeTransfer(dest, need("run"), values["drop-public-slug"] === true);
      log(`Finalized: workspace ${String(result.societyId)} is open${result.publicSlug ? ` (public slug ${String(result.publicSlug)})` : ""}. Next: bind memberships.`);
      await restoreSecrets(dest, false);
      return 0;
    }
    case "restore-secrets": {
      await restoreSecrets(destination(), true);
      return 0;
    }
    case "abort": {
      const deleted = await abortTransfer(destination(), need("run"), log);
      log(`Aborted: ${deleted} rows and files removed.`);
      return 0;
    }
    case "status": {
      const run = await transferStatus(destination(), need("run"));
      log(JSON.stringify(run, null, 2));
      return 0;
    }
    default:
      log("Usage: workspace-transfer <plan|apply|verify|bind|finalize|restore-secrets|abort|status> … (see the header of scripts/workspace-transfer.ts)");
      return 2;
  }
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
