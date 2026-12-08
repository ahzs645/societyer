import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const schemaPath = path.join(root, "convex/schema.ts");
const tablesDir = path.join(root, "convex/tables");
const exportsPath = path.join(root, "convex/exports.ts");

// The schema is modularized: schema.ts spreads table groups from convex/tables/*.ts.
// Scan all of them so table coverage reflects the full data model.
const schemaSources = [readFileSync(schemaPath, "utf8")];
if (existsSync(tablesDir)) {
  for (const file of readdirSync(tablesDir)) {
    if (file.endsWith(".ts")) schemaSources.push(readFileSync(path.join(tablesDir, file), "utf8"));
  }
}
const exportsSource = readFileSync(exportsPath, "utf8");

const schemaTables = schemaSources.flatMap((src) =>
  Array.from(src.matchAll(/^\s+([A-Za-z0-9_]+):\s*defineTable\b/gm)).map((match) => match[1]),
);
const exportList = exportsSource.match(/export const EXPORTABLE_TABLES = \[([\s\S]*?)\] as const;/);
if (!exportList) {
  throw new Error("Could not find EXPORTABLE_TABLES in convex/exports.ts.");
}

const exportTables = Array.from(exportList[1].matchAll(/"([^"]+)"/g)).map((match) => match[1]);
const portableSource = readFileSync(path.join(root, "shared/functions/exports.ts"), "utf8");
const portableList = portableSource.match(/export const EXPORTABLE_TABLES = \[([\s\S]*?)\] as const;/);
const portableTables = Array.from((portableList?.[1] ?? "").matchAll(/"([^"]+)"/g)).map(match => match[1]);
if (JSON.stringify(portableTables) !== JSON.stringify(exportTables)) {
  throw new Error("Portable and Convex export table lists must match, including table order.");
}
// Authorization capabilities, synchronization receipts and derived projections
// cannot be restored as business records. Native meetings/agendas/minutes remain
// exportable; device-authored pending work uses the offline recovery export.
const NON_WORKSPACE_EXPORT_TABLES = new Set([
  "documentUploadHandles", "storageOwnership", "externalIdentities", "powersync_checkpoints",
  // Employee pay page links: bearer credentials (token and session hashes) for this deployment.
  "payrollEmployeeLinks",
  "offlineMeetingAggregates", "offlineMeetingReceipts", "offlineMeetingDownloads", "offlineMeetingScopes",
  // Sign-in throttle buckets for the Convex-hosted broker; transient, not workspace records.
  "authRateLimits",
  // Customers' payment links hold live bearer tokens.
  "invoicePayLinks",
  // AI connector token hashes and the opt-in: authorization capabilities, not records to restore.
  "agentGrants", "agentConnectorSettings",
  // OAuth clients, pending requests, token hashes and sessions for the MCP endpoint: authorization state.
  "mcpOAuthClients", "mcpOAuthRequests", "mcpOAuthTokens", "mcpOAuthFamilies", "mcpOAuthEvents",
  // Development-only sign-in mail outbox (verification and reset links, one-hour expiry).
  // It has no workspace and holds live sign-in links, so it is never exported.
  "developmentAuthEmails",
  // Meeting source files: transfer state bound to this deployment's SharePoint drive
  // (upload session URL, leases, pending digests, item/version pins). The originals
  // live in SharePoint, not Convex, and a restored row could not be rebound to them.
  "meetingSources",
  // Broker delivery state contains expiring sign-in links, never business data.
  "authEmailOutbox",
  // Processor credentials, leases and deployment-bound page receipts are not
  // portable records. Transcript export is handled by the transcript workspace.
  "meetingTranscriptionConnections", "meetingTranscriptionJobs", "meetingTranscriptPages",
  // Read-only projections of the retained SharePoint publication. Re-import on
  // the destination; restoring rows would retain invalid site/version bindings.
  "procurementCatalogs", "procurementSearch", "procurementSyncRuns",
  "procurementRecords", "procurementDetails", "procurementTaxonomyReleases",
  "procurementTaxonomyTerms", "procurementDocuments", "procurementEvidence",
  // Publication/import receipts and generation-bound analytical caches are
  // rebuilt from the upstream publication, rather than restored as records.
  "procurementSourcePublications", "procurementImportJobs", "procurementSyncBatches",
  "procurementServicePublications", "procurementServiceRollouts",
  // Server-side publisher credential (key hash) bound to this deployment.
  "procurementReaderPreferences", "procurementFeedShares",
  "procurementPublisherConnections",
  // Grants publisher credentials and deployment-bound staging/monitoring state.
  // Discovered opportunities remain exportable as workspace candidate records.
  "grantPublisherConnections", "grantDiscoveryPublications", "grantDiscoveryBatches", "grantDiscoverySourceHealth",
  "procurementAnalyticsArtifacts", "procurementAnalyticsBundles", "procurementAnalytics",
  // Short-lived maintenance ownership coordinates writes on this deployment.
  // Restoring a lease could block the destination's importer or retirement job.
  "procurementMaintenanceLeases",
  // Progress of batched bank-line work (rule runs, suggestions, undone imports).
  // Its effects are on the exported lines and the change log; the job rows are bookkeeping.
  "transactionBatchJobs",
  // Stored monthly balances and their build status are rebuilt from the exported
  // journal lines; the change counters only drive open screens.
  "ledgerBalances", "ledgerCashFlows", "ledgerRollupStates", "financeRevisions",
  // Which journal entries, lines and claims cite which documents, for the finance
  // document grant: rebuilt from the exported records by the citation backfill.
  "financeDocumentCitations",
  // Working text extracted from those originals, for meeting editors only (decision A1).
  // It is untimed, so in-camera ranges can't be redacted from it. Text adopted for
  // the meeting is exported through `transcripts` with the transcript rules.
  "meetingSourceText",
]);
const forbidden = exportTables.filter(table => NON_WORKSPACE_EXPORT_TABLES.has(table));
if (forbidden.length) throw new Error(`Internal authorization/synchronization tables must not be exported: ${forbidden.join(", ")}.`);
const staleExclusions = [...NON_WORKSPACE_EXPORT_TABLES].filter(table => !schemaTables.includes(table));
if (staleExclusions.length) throw new Error(`Export exclusions no longer exist in the schema: ${staleExclusions.join(", ")}.`);
const missing = schemaTables.filter((table) => !exportTables.includes(table) && !NON_WORKSPACE_EXPORT_TABLES.has(table));
const extra = exportTables.filter((table) => !schemaTables.includes(table));
const duplicates = exportTables.filter((table, index) => exportTables.indexOf(table) !== index);

if (missing.length || extra.length || duplicates.length) {
  const parts = [
    missing.length ? `missing: ${missing.join(", ")}` : "",
    extra.length ? `extra: ${extra.join(", ")}` : "",
    duplicates.length ? `duplicates: ${Array.from(new Set(duplicates)).join(", ")}` : "",
  ].filter(Boolean);
  throw new Error(`Export table coverage does not match schema (${parts.join("; ")}).`);
}

console.log(`Export coverage ok: ${exportTables.length} business tables covered; ${NON_WORKSPACE_EXPORT_TABLES.size} internal authorization/synchronization tables excluded.`);
